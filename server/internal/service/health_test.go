package service

import (
	"context"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"nextnav/internal/store"
)

func TestParseCheckInterval(t *testing.T) {
	cases := []struct {
		input    string
		expected time.Duration
		enabled  bool
	}{
		{"off", 0, false},
		{"0", 0, false},
		{"false", 0, false},
		{"", 0, false},
		{"1d", 24 * time.Hour, true},
		{"2d", 48 * time.Hour, true},
		{"6h", 6 * time.Hour, true},
		{"30m", 30 * time.Minute, true},
		{"invalid", 0, false},
	}

	for _, c := range cases {
		dur, enabled := ParseCheckInterval(c.input)
		if enabled != c.enabled {
			t.Errorf("ParseCheckInterval(%q) enabled = %v, want %v", c.input, enabled, c.enabled)
		}
		if dur != c.expected {
			t.Errorf("ParseCheckInterval(%q) dur = %v, want %v", c.input, dur, c.expected)
		}
	}
}

func TestCheckIntervalConfigurable(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := New(st)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc.StartPeriodicChecker(ctx)

	if got := svc.GetFetchSettings().CheckInterval; got != defaultCheckInterval {
		t.Fatalf("expected default %q, got %q", defaultCheckInterval, got)
	}

	off := "off"
	updated, err := svc.UpdateFetchSettings(UpdateFetchSettingsInput{CheckInterval: &off})
	if err != nil {
		t.Fatalf("update check interval: %v", err)
	}
	if updated.CheckInterval != off {
		t.Fatalf("expected %q, got %q", off, updated.CheckInterval)
	}

	svc.checkMu.Lock()
	enabled := svc.checkOn
	svc.checkMu.Unlock()
	if enabled {
		t.Fatal("expected checker disabled after off")
	}

	if got := New(st).GetFetchSettings().CheckInterval; got != off {
		t.Fatalf("check interval not persisted: %q", got)
	}

	empty := ""
	reset, err := svc.UpdateFetchSettings(UpdateFetchSettingsInput{CheckInterval: &empty})
	if err != nil {
		t.Fatalf("reset check interval: %v", err)
	}
	if reset.CheckInterval != defaultCheckInterval {
		t.Fatalf("expected fallback to default %q, got %q", defaultCheckInterval, reset.CheckInterval)
	}
}

func TestCheckIntervalHotReload(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	globalChecker.mu.Lock()
	globalChecker.startedAt = 0
	globalChecker.mu.Unlock()

	svc := New(st)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc.StartPeriodicChecker(ctx)

	fast := "50ms"
	if _, err := svc.UpdateFetchSettings(UpdateFetchSettingsInput{CheckInterval: &fast}); err != nil {
		t.Fatalf("update check interval: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		globalChecker.mu.RLock()
		started := globalChecker.startedAt
		globalChecker.mu.RUnlock()
		if started > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("频率变更后定时检测未立即生效")
}

func TestValidateCheckInterval(t *testing.T) {
	valid := []string{"", "off", "0", "false", "30m", "6h", "1d", "3d"}
	for _, spec := range valid {
		if err := validateCheckInterval(spec); err != nil {
			t.Errorf("validateCheckInterval(%q) = %v, want nil", spec, err)
		}
	}
	invalid := []string{"abc", "5", "-1h", "0h"}
	for _, spec := range invalid {
		if err := validateCheckInterval(spec); err == nil {
			t.Errorf("validateCheckInterval(%q) = nil, want error", spec)
		}
	}
}

func TestClassifyError(t *testing.T) {
	errType, status := classifyError(context.DeadlineExceeded)
	if errType != "timeout" || status != "dead" {
		t.Errorf("expected timeout/dead, got %s/%s", errType, status)
	}

	errType, status = classifyError(x509.UnknownAuthorityError{})
	if errType != "tls" || status != "dead" {
		t.Errorf("expected tls/dead, got %s/%s", errType, status)
	}

	errType, status = classifyError(&net.DNSError{})
	if errType != "dns" || status != "dead" {
		t.Errorf("expected dns/dead, got %s/%s", errType, status)
	}

	errType, status = classifyError(syscall.ECONNREFUSED)
	if errType != "refused" || status != "dead" {
		t.Errorf("expected refused/dead, got %s/%s", errType, status)
	}

	errType, status = classifyError(errors.New("stopped after 5 redirects"))
	if errType != "redirect" || status != "dead" {
		t.Errorf("expected redirect/dead, got %s/%s", errType, status)
	}
}

func TestPerformCheck(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	svc := New(st)

	// Test HTTP 200 OK and Headers verification
	var receivedHeaders http.Header
	tsOk := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedHeaders = r.Header.Clone()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer tsOk.Close()

	status, ok, httpStatus, latency, errType := svc.PerformCheck(tsOk.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 200 || errType != nil {
		t.Fatalf("expected ok 200, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}
	if latency == nil || *latency < 0 {
		t.Fatalf("expected valid latency, got %v", latency)
	}
	if receivedHeaders.Get("Sec-Fetch-Dest") != "document" || receivedHeaders.Get("Accept") == "" {
		t.Fatalf("expected browser headers, got %+v", receivedHeaders)
	}

	// Test HTTP 204 (2xx non-200)
	ts204 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer ts204.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(ts204.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 204 || errType != nil {
		t.Fatalf("expected ok 204, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}

	// Test HTTP 401 & 403 OK (alive)
	ts401 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer ts401.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(ts401.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 401 || errType != nil {
		t.Fatalf("expected ok 401, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}

	ts403 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer ts403.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(ts403.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 403 || errType != nil {
		t.Fatalf("expected ok 403, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}

	// Test HTTP 404 Dead
	ts404 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer ts404.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(ts404.URL)
	if status != "dead" || ok || httpStatus == nil || *httpStatus != 404 || errType == nil || *errType != "http" {
		t.Fatalf("expected dead 404, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}

	// HEAD 返回 404 但 GET 正常时回退 GET 判定为 ok
	tsHead404 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer tsHead404.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(tsHead404.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 200 || errType != nil {
		t.Fatalf("expected ok 200 via GET fallback, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}

	// Test HTTP 500 Dead
	ts500 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer ts500.Close()

	status, ok, httpStatus, _, errType = svc.PerformCheck(ts500.URL)
	if status != "dead" || ok || httpStatus == nil || *httpStatus != 500 || errType == nil || *errType != "http" {
		t.Fatalf("expected dead 500, got status=%s, ok=%v, http=%v, errType=%v", status, ok, httpStatus, errType)
	}
}

func TestListChecks(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := New(st)

	// Create test category and link
	catID, err := st.CreateCategory(&store.Category{Name: "Test Category", Sort: 10})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer ts.Close()

	linkID, err := st.CreateLink(&store.Link{
		CategoryID: catID,
		Title:      "Test Link",
		URL:        ts.URL,
		Sort:       10,
		Host:       "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("create link: %v", err)
	}

	status, ok, httpStatus, latencyMs, errorType := svc.PerformCheck(ts.URL)
	if status != "ok" || !ok || httpStatus == nil || *httpStatus != 200 {
		t.Fatalf("unexpected check result: status=%s, ok=%v, http=%v", status, ok, httpStatus)
	}
	if err := st.RecordLinkCheck(linkID, httpStatus, latencyMs, errorType, status); err != nil {
		t.Fatalf("record check: %v", err)
	}

	link, err := st.GetLink(linkID)
	if err != nil {
		t.Fatalf("get link: %v", err)
	}
	if link.LastStatus != "ok" || link.LastCheckedAt == nil {
		t.Fatalf("link not updated: status=%s, lastCheckedAt=%v", link.LastStatus, link.LastCheckedAt)
	}

	items, total, err := svc.ListChecks("ok", nil, 1, 10)
	if err != nil {
		t.Fatalf("list checks: %v", err)
	}
	if total != 1 || len(items) != 1 {
		t.Fatalf("expected 1 item, got total=%d, len=%d", total, len(items))
	}
	if items[0].LinkID != linkID || items[0].Status != "ok" {
		t.Fatalf("unexpected check item: %+v", items[0])
	}
	if items[0].HTTPStatus == nil || *items[0].HTTPStatus != 200 {
		t.Fatalf("expected http status 200, got %v", items[0].HTTPStatus)
	}

	const editedAt int64 = 1764000000000
	if _, err := st.DB.Exec(`UPDATE link SET updated_at = ? WHERE id = ?`, editedAt, linkID); err != nil {
		t.Fatalf("set edited at: %v", err)
	}

	latency := int64(120)
	errType := "dns"
	if err := st.RecordLinkCheck(linkID, nil, &latency, &errType, "dead"); err != nil {
		t.Fatalf("record failed check: %v", err)
	}

	link, err = st.GetLink(linkID)
	if err != nil {
		t.Fatalf("get link after failed check: %v", err)
	}
	if link.UpdatedAt != editedAt {
		t.Fatalf("health check must not change updated_at: got %d, want %d", link.UpdatedAt, editedAt)
	}

	items, _, err = svc.ListChecks("dead", nil, 1, 10)
	if err != nil {
		t.Fatalf("list failed checks: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 failed item, got %d", len(items))
	}
	if items[0].HTTPStatus != nil {
		t.Fatalf("stale http status after failed check: %v", *items[0].HTTPStatus)
	}
	if items[0].ErrorType == nil || *items[0].ErrorType != "dns" {
		t.Fatalf("unexpected error type: %v", items[0].ErrorType)
	}
	if items[0].LatencyMs == nil || *items[0].LatencyMs != latency {
		t.Fatalf("unexpected latency: %v", items[0].LatencyMs)
	}
	if err := st.RecordLinkCheck(999999, nil, nil, nil, "dead"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing link, got %v", err)
	}
}

func TestCheckClientUsesHealthTimeoutForResponseHeaders(t *testing.T) {
	policy := defaultFetchPolicy()
	policy.HealthTimeout = 42 * time.Second
	client := newCheckClient(policy)
	if client.Timeout != policy.HealthTimeout {
		t.Fatalf("client timeout = %v, want %v", client.Timeout, policy.HealthTimeout)
	}
	safe, ok := client.Transport.(safeOutboundTransport)
	if !ok {
		t.Fatalf("unexpected transport type %T", client.Transport)
	}
	transport, ok := safe.base.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected base transport type %T", safe.base)
	}
	if transport.ResponseHeaderTimeout != policy.HealthTimeout {
		t.Fatalf("response header timeout = %v, want %v", transport.ResponseHeaderTimeout, policy.HealthTimeout)
	}
	if transport.TLSClientConfig == nil || !transport.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("expected health client to skip certificate verification by default")
	}

	policy.InsecureSkipVerify = false
	client = newCheckClient(policy)
	safe, ok = client.Transport.(safeOutboundTransport)
	if !ok {
		t.Fatalf("unexpected transport type %T", client.Transport)
	}
	transport, ok = safe.base.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected base transport type %T", safe.base)
	}
	if transport.TLSClientConfig == nil || transport.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("expected health client to verify certificates when disabled")
	}
}

func TestCheckClientUsesConfiguredProxy(t *testing.T) {
	var hits atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer proxy.Close()

	u, err := url.Parse(proxy.URL)
	if err != nil {
		t.Fatalf("parse proxy url: %v", err)
	}
	policy := defaultFetchPolicy()
	policy.ProxyURL = u
	client := newCheckClient(policy)

	resp, err := client.Get("http://public.test/health")
	if err != nil {
		t.Fatalf("get via proxy: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("unexpected status: %d", resp.StatusCode)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("expected proxy to receive one request, got %d", got)
	}
}

func TestPerformCheckBlocksPrivateTargetWhenDisabled(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	svc := New(st)
	deny := PrivateAccessNone
	if _, err := svc.UpdateFetchSettings(UpdateFetchSettingsInput{PrivateAccess: &deny}); err != nil {
		t.Fatalf("disable private address checks: %v", err)
	}

	var hits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer ts.Close()

	status, ok, httpStatus, _, errType := svc.PerformCheck(ts.URL)
	if ok || status != "dead" || httpStatus != nil {
		t.Fatalf("private target must be blocked: status=%s ok=%v http=%v", status, ok, httpStatus)
	}
	if errType == nil || *errType != "other" {
		t.Fatalf("unexpected error type: %v", errType)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("private target was contacted %d times", got)
	}
}

func TestSkipCheckHardSkipsHealthChecks(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := New(st)
	catID, err := st.CreateCategory(&store.Category{Name: "c", Sort: 10})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	var hits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer ts.Close()

	normalID, err := st.CreateLink(&store.Link{
		CategoryID: catID, Title: "normal", URL: ts.URL, Sort: 10, Host: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("create normal link: %v", err)
	}
	skippedID, err := st.CreateLink(&store.Link{
		CategoryID: catID, Title: "skipped", URL: ts.URL + "/skip", Sort: 20,
		Host: "127.0.0.1", SkipCheck: true,
	})
	if err != nil {
		t.Fatalf("create skipped link: %v", err)
	}

	// 单条检测必须拒绝跳过检测的链接，且不发起请求。
	if _, err := svc.CheckLink(skippedID); !errors.Is(err, ErrCheckSkipped) {
		t.Fatalf("CheckLink on skipped link: got %v, want ErrCheckSkipped", err)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("skipped link triggered %d requests", got)
	}

	// 全站检测的总数应排除跳过检测的链接。
	total, err := svc.StartCheckAll()
	if err != nil {
		t.Fatalf("StartCheckAll: %v", err)
	}
	if total != 1 {
		t.Fatalf("check total = %d, want 1 (skipped link excluded)", total)
	}
	for svc.GetCheckStatus().Running {
		time.Sleep(5 * time.Millisecond)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("expected exactly 1 request for normal link, got %d", got)
	}

	skipped, err := st.GetLink(skippedID)
	if err != nil {
		t.Fatalf("get skipped link: %v", err)
	}
	if skipped.LastStatus != "unknown" || skipped.LastCheckedAt != nil {
		t.Fatalf("skipped link check fields were written: status=%s checked=%v", skipped.LastStatus, skipped.LastCheckedAt)
	}

	// 检测记录列表应排除跳过检测的链接。
	items, total, err := svc.ListChecks("all", nil, 1, 10)
	if err != nil {
		t.Fatalf("ListChecks: %v", err)
	}
	if total != 1 || len(items) != 1 {
		t.Fatalf("checks list should contain only normal link: total=%d len=%d", total, len(items))
	}
	if items[0].LinkID != normalID {
		t.Fatalf("unexpected check item: %+v", items[0])
	}

	// 对一条正常链接记录失效结果，再开启跳过检测，旧字段应被清除。
	latency := int64(120)
	if err := st.RecordLinkCheck(normalID, nil, &latency, nil, "dead"); err != nil {
		t.Fatalf("record stale check: %v", err)
	}
	enabled := true
	if _, err := svc.UpdateLink(normalID, UpdateLinkInput{SkipCheck: &enabled}); err != nil {
		t.Fatalf("enable skip check: %v", err)
	}
	cleared, err := st.GetLink(normalID)
	if err != nil {
		t.Fatalf("get link after skip enable: %v", err)
	}
	if !cleared.SkipCheck {
		t.Fatalf("skipCheck was not persisted")
	}
	if cleared.LastStatus != "unknown" || cleared.LastCheckedAt != nil {
		t.Fatalf("stale check fields not cleared on skip enable: status=%s checked=%v",
			cleared.LastStatus, cleared.LastCheckedAt)
	}
	var latencyMs, httpStatus any
	if err := st.DB.QueryRow(`SELECT latency_ms, http_status FROM link WHERE id = ?`, normalID).Scan(&latencyMs, &httpStatus); err != nil {
		t.Fatalf("query check fields: %v", err)
	}
	if latencyMs != nil || httpStatus != nil {
		t.Fatalf("stale check fields not cleared: latency=%v http=%v", latencyMs, httpStatus)
	}
}
