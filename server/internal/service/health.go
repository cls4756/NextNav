package service

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"nextnav/internal/slogx"
	"nextnav/internal/store"
)

const (
	// settingCheckInterval 存储管理端配置的定时检测频率。
	settingCheckInterval = "check.interval"
	// defaultCheckInterval 为未配置时的默认检测频率。
	defaultCheckInterval = "1d"
)

type CheckStatus struct {
	Running   bool  `json:"running"`
	Done      int   `json:"done"`
	Total     int   `json:"total"`
	StartedAt int64 `json:"startedAt"`
}

type checkerState struct {
	mu        sync.RWMutex
	running   bool
	done      int
	total     int
	startedAt int64
}

var globalChecker checkerState

func newCheckClient(policy FetchPolicy) *http.Client {
	dialer := &net.Dialer{Timeout: policy.DialTimeout, KeepAlive: policy.KeepAlive}
	return newSafeHTTPClientWithOptions(
		policy, net.DefaultResolver, dialer.DialContext,
		policy.HealthTimeout, policy.HealthMaxRedirects, policy.HealthAllowPrivate,
		func(transport *http.Transport) {
			transport.DisableKeepAlives = true
			transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: policy.InsecureSkipVerify}
			transport.ResponseHeaderTimeout = policy.HealthTimeout
		},
	)
}

// applyHealthHeaders 为健康检测请求附加标准浏览器请求头，避免被目标站 WAF/反爬误拦。
func applyHealthHeaders(req *http.Request, ua string) {
	req.Header.Set("User-Agent", ua)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	req.Header.Set("Sec-Fetch-Dest", "document")
	req.Header.Set("Sec-Fetch-Mode", "navigate")
	req.Header.Set("Sec-Fetch-Site", "none")
	req.Header.Set("Sec-Fetch-User", "?1")
	req.Header.Set("Upgrade-Insecure-Requests", "1")
}

// PerformCheck conducts a single URL health check and classifies the outcome.
func (s *Service) PerformCheck(targetURL string) (status string, ok bool, httpStatus *int, latencyMs *int64, errorType *string) {
	policy, _ := s.fetchRuntime()
	client := newCheckClient(policy)

	start := time.Now()
	req, err := http.NewRequest(http.MethodHead, targetURL, nil)
	if err != nil {
		lat := time.Since(start).Milliseconds()
		errStr := "other"
		return "dead", false, nil, &lat, &errStr
	}
	applyHealthHeaders(req, policy.HealthUserAgent)

	resp, err := client.Do(req)

	// HEAD 返回 403/404/405/501 时回退 GET，避免部分服务器对 HEAD 响应异常导致误判
	shouldFallbackGet := false
	if err == nil {
		if resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusNotImplemented || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound {
			shouldFallbackGet = true
			_ = resp.Body.Close()
		}
	}

	if shouldFallbackGet {
		slogx.Debug("健康检测回退 GET", "url", targetURL, "headStatus", resp.StatusCode)
		getReq, getErr := http.NewRequest(http.MethodGet, targetURL, nil)
		if getErr == nil {
			applyHealthHeaders(getReq, policy.HealthUserAgent)
			getResp, gErr := client.Do(getReq)
			if gErr == nil {
				resp = getResp
				err = nil
			}
		}
	}

	lat := time.Since(start).Milliseconds()
	latencyMs = &lat

	if err != nil {
		errClass, st := classifyError(err)
		slogx.Warn("健康检测异常: 网络或服务不可达", "url", targetURL, "status", st, "errorType", errClass, "latencyMs", *latencyMs, "err", err)
		return st, false, nil, latencyMs, &errClass
	}
	defer resp.Body.Close()
	// Drain a small amount to prevent lingering socket resources
	_, _ = io.CopyN(io.Discard, resp.Body, policy.HealthDrainBytes)

	code := resp.StatusCode
	httpStatus = &code

	// 200 OK 为最常见健康状态，不打印告警日志，仅在 debug 级别记录
	if code == http.StatusOK {
		slogx.Debug("健康检测正常", "url", targetURL, "status", "ok", "httpStatus", code, "latencyMs", *latencyMs)
		return "ok", true, httpStatus, latencyMs, nil
	}

	// 2xx（除200外）及 3xx（重定向）视为正常可达，但除200外均按要求打印告警日志
	if code >= 200 && code < 400 {
		slogx.Warn("健康检测异常: 返回非正常状态码", "url", targetURL, "status", "ok", "httpStatus", code, "errorType", "http", "latencyMs", *latencyMs)
		return "ok", true, httpStatus, latencyMs, nil
	}

	// 401（需鉴权）与 403（受限/WAF反爬拦截）：服务器在线且网络联通，判定为正常（标绿），同时保留异常日志
	if code == http.StatusUnauthorized || code == http.StatusForbidden {
		slogx.Warn("健康检测异常: 返回非正常状态码", "url", targetURL, "status", "ok", "httpStatus", code, "errorType", "http", "latencyMs", *latencyMs)
		return "ok", true, httpStatus, latencyMs, nil
	}

	errType := "http"
	st := "dead"
	slogx.Warn("健康检测异常: 返回非正常状态码", "url", targetURL, "status", st, "httpStatus", code, "errorType", errType, "latencyMs", *latencyMs)
	return st, false, httpStatus, latencyMs, &errType
}

func classifyError(err error) (string, string) {
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "timeout", "dead"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "timeout", "dead"
	}

	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return "dns", "dead"
	}

	var certErr *tls.CertificateVerificationError
	if errors.As(err, &certErr) {
		return "tls", "dead"
	}
	var x509Unknown x509.UnknownAuthorityError
	if errors.As(err, &x509Unknown) {
		return "tls", "dead"
	}
	var x509Hostname x509.HostnameError
	if errors.As(err, &x509Hostname) {
		return "tls", "dead"
	}

	if errors.Is(err, syscall.ECONNREFUSED) || strings.Contains(strings.ToLower(err.Error()), "connection refused") {
		return "refused", "dead"
	}
	if strings.Contains(strings.ToLower(err.Error()), "redirect") {
		return "redirect", "dead"
	}

	return "other", "dead"
}

// StartCheckAll runs health check for all links in the background with the configured concurrency.
func (s *Service) StartCheckAll() (int, error) {
	globalChecker.mu.Lock()
	if globalChecker.running {
		globalChecker.mu.Unlock()
		return 0, ErrAlreadyRunning
	}

	allLinks, err := s.store.ListLinks(true)
	if err != nil {
		globalChecker.mu.Unlock()
		slogx.Error("全站健康检测获取链接列表失败", "err", err)
		return 0, err
	}
	links := make([]store.Link, 0, len(allLinks))
	for _, l := range allLinks {
		if !l.SkipCheck {
			links = append(links, l)
		}
	}

	total := len(links)
	globalChecker.running = true
	globalChecker.done = 0
	globalChecker.total = total
	globalChecker.startedAt = time.Now().UnixMilli()
	globalChecker.mu.Unlock()

	go func() {
		defer func() {
			globalChecker.mu.Lock()
			globalChecker.running = false
			globalChecker.mu.Unlock()
		}()

		policy, _ := s.fetchRuntime()
		concurrency := policy.HealthConcurrency
		slogx.Debug("开始全站健康检测",
			"total", total,
			"concurrency", concurrency,
			"proxy", proxyRedacted(policy.ProxyURL),
			"userAgent", policy.HealthUserAgent,
			"allowPrivate", policy.HealthAllowPrivate,
			"timeoutMs", policy.HealthTimeout.Milliseconds(),
			"maxRedirects", policy.HealthMaxRedirects,
		)
		sem := make(chan struct{}, concurrency)
		var wg sync.WaitGroup
		var unhealthyCount atomic.Int64

		for _, l := range links {
			sem <- struct{}{}
			wg.Add(1)

			linkItem := l
			go func() {
				defer func() {
					<-sem
					wg.Done()
					globalChecker.mu.Lock()
					globalChecker.done++
					globalChecker.mu.Unlock()
				}()

				status, ok, httpStatus, latencyMs, errorType := s.PerformCheck(linkItem.URL)
				if !ok {
					unhealthyCount.Add(1)
				}
				if err := s.store.RecordLinkCheck(linkItem.ID, httpStatus, latencyMs, errorType, status); err != nil {
					slogx.Error("保存健康检测结果失败", "linkId", linkItem.ID, "url", linkItem.URL, "err", err)
				}
			}()
		}

		wg.Wait()
		slogx.Info("全站链接健康检测完成", "total", total, "unhealthy", unhealthyCount.Load())
	}()

	return total, nil
}

// ErrCheckSkipped 表示链接已设为跳过检测，不允许单独触发健康检查。
var ErrCheckSkipped = errors.New("link health check is skipped")

// CheckLink 对单条链接执行一次健康检测并写回结果，返回更新后的链接。
func (s *Service) CheckLink(id int64) (*LinkDTO, error) {
	link, err := s.store.GetLink(id)
	if err != nil {
		return nil, err
	}
	if link.SkipCheck {
		return nil, ErrCheckSkipped
	}
	status, _, httpStatus, latencyMs, errorType := s.PerformCheck(link.URL)
	if err := s.store.RecordLinkCheck(id, httpStatus, latencyMs, errorType, status); err != nil {
		return nil, err
	}
	updated, err := s.store.GetLink(id)
	if err != nil {
		return nil, err
	}
	return s.toLinkDTO(updated)
}

// PingDB 检查数据库连通性，供健康检查接口与容器探针使用。
func (s *Service) PingDB(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return s.store.DB.PingContext(ctx)
}

// GetCheckStatus returns the current background check progress.
func (s *Service) GetCheckStatus() CheckStatus {
	globalChecker.mu.RLock()
	defer globalChecker.mu.RUnlock()
	return CheckStatus{
		Running:   globalChecker.running,
		Done:      globalChecker.done,
		Total:     globalChecker.total,
		StartedAt: globalChecker.startedAt,
	}
}

// ListChecks returns paginated check results.
func (s *Service) ListChecks(status string, categoryID *int64, page, pageSize int) ([]store.CheckItem, int, error) {
	return s.store.ListChecks(status, categoryID, page, pageSize)
}

// ParseCheckInterval parses interval configuration like "1d", "6h", "off".
func ParseCheckInterval(interval string) (time.Duration, bool) {
	interval = strings.TrimSpace(strings.ToLower(interval))
	if interval == "" || interval == "off" || interval == "0" || interval == "false" {
		return 0, false
	}
	if interval == "1d" {
		return 24 * time.Hour, true
	}
	if strings.HasSuffix(interval, "d") {
		dStr := strings.TrimSuffix(interval, "d")
		dur, err := time.ParseDuration(dStr + "h")
		if err == nil {
			return dur * 24, true
		}
	}
	dur, err := time.ParseDuration(interval)
	if err != nil || dur <= 0 {
		return 0, false
	}
	return dur, true
}

// validateCheckInterval 校验管理端提交的频率配置；空字符串表示恢复默认值。
func validateCheckInterval(interval string) error {
	v := strings.TrimSpace(strings.ToLower(interval))
	if v == "" || v == "off" || v == "0" || v == "false" {
		return nil
	}
	if _, ok := ParseCheckInterval(v); !ok {
		return fmt.Errorf("checkInterval 需为 6h、1d 等时长或 off")
	}
	return nil
}

// currentCheckInterval 返回当前生效的频率配置；未配置时使用默认值。
func (s *Service) currentCheckInterval() string {
	if v := strings.TrimSpace(s.store.GetSetting(settingCheckInterval, "")); v != "" {
		return v
	}
	return defaultCheckInterval
}

// applyCheckSettings 重新加载频率配置并唤醒调度协程，使改动即时生效。
func (s *Service) applyCheckSettings() {
	spec := s.currentCheckInterval()
	dur, enabled := ParseCheckInterval(spec)

	s.checkMu.Lock()
	changed := s.checkSpec != spec
	s.checkSpec, s.checkDur, s.checkOn = spec, dur, enabled
	s.checkMu.Unlock()

	if changed {
		if enabled {
			slogx.Info("periodic link checker enabled", "interval", spec, "duration", dur.String())
		} else {
			slogx.Info("periodic link checker disabled", "interval", spec)
		}
	}

	select {
	case s.checkReload <- struct{}{}:
	default:
	}
}

// StartPeriodicChecker 启动定时健康检测调度，频率按管理端配置动态生效。
func (s *Service) StartPeriodicChecker(ctx context.Context) {
	s.applyCheckSettings()
	go s.runPeriodicChecker(ctx)
}

func (s *Service) runPeriodicChecker(ctx context.Context) {
	timer := time.NewTimer(time.Hour)
	if !timer.Stop() {
		<-timer.C
	}
	defer timer.Stop()

	for {
		s.checkMu.Lock()
		dur, enabled := s.checkDur, s.checkOn
		s.checkMu.Unlock()

		if !enabled {
			select {
			case <-ctx.Done():
				slogx.Info("periodic link checker stopped")
				return
			case <-s.checkReload:
				continue
			}
		}

		timer.Reset(dur)
		select {
		case <-ctx.Done():
			slogx.Info("periodic link checker stopped")
			return
		case <-s.checkReload:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		case <-timer.C:
			slogx.Info("执行定时健康检测任务")
			if _, err := s.StartCheckAll(); err != nil && !errors.Is(err, ErrAlreadyRunning) {
				slogx.Error("定时健康检测启动失败", "err", err)
			}
		}
	}
}
