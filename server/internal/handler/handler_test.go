package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"nextnav/internal/httpx"
	"nextnav/internal/service"
	"nextnav/internal/store"
	"testing/fstest"
)

// newTestAPI creates an isolated install with a fresh SQLite file per test.
func newTestAPI(t *testing.T) (*API, http.Handler) {
	t.Helper()
	return newTestAPIWithFaviconDomains(t, "*")
}

func newTestAPIWithFaviconDomains(t *testing.T, faviconAllowedDomains string) (*API, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	svc := service.New(st)
	if _, err := svc.UpdateFetchSettings(service.UpdateFetchSettingsInput{FaviconAllowedDomains: &faviconAllowedDomains}); err != nil {
		t.Fatalf("set favicon allowed domains: %v", err)
	}
	mockFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")},
	}
	api := NewAPI(svc, mockFS)
	return api, NewRouter(api)
}

type reqOpts struct {
	cookie    *http.Cookie
	token     string
	origin    string
	fetchSite string
	body      any
}

func do(t *testing.T, h http.Handler, method, path string, o reqOpts) *httptest.ResponseRecorder {
	t.Helper()
	var body io.Reader
	if o.body != nil {
		raw, err := json.Marshal(o.body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		body = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, body)
	if o.body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if o.cookie != nil {
		req.AddCookie(o.cookie)
	}
	if o.token != "" {
		req.Header.Set("Authorization", "Bearer "+o.token)
	}
	if o.origin != "" {
		req.Header.Set("Origin", o.origin)
	}
	if o.fetchSite != "" {
		req.Header.Set("Sec-Fetch-Site", o.fetchSite)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func sessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, c := range rec.Result().Cookies() {
		if c.Name == sessionCookieName {
			return &http.Cookie{Name: c.Name, Value: c.Value}
		}
	}
	t.Fatalf("no session cookie in response")
	return nil
}

func TestSessionCookieSecureFollowsRequest(t *testing.T) {
	cases := []struct {
		name       string
		forwarded  string
		tls        bool
		wantSecure bool
	}{
		{name: "http"},
		{name: "https via proxy", forwarded: "https", wantSecure: true},
		{name: "proxy chain", forwarded: "https,http", wantSecure: true},
		{name: "http via proxy", forwarded: "http"},
		{name: "direct https", tls: true, wantSecure: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			api, h := newTestAPI(t)
			if err := api.Service.InitAdmin("admin", "nextnav123", false); err != nil {
				t.Fatalf("init admin: %v", err)
			}
			req := httptest.NewRequest("POST", "/api/login",
				bytes.NewBufferString(`{"username":"admin","password":"nextnav123"}`))
			req.Header.Set("Content-Type", "application/json")
			if c.forwarded != "" {
				req.Header.Set("X-Forwarded-Proto", c.forwarded)
			}
			if c.tls {
				req.TLS = &tls.ConnectionState{}
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("login: %d %s", rec.Code, rec.Body)
			}
			found := false
			for _, cookie := range rec.Result().Cookies() {
				if cookie.Name == sessionCookieName {
					found = true
					if cookie.Secure != c.wantSecure {
						t.Fatalf("Secure = %v, want %v", cookie.Secure, c.wantSecure)
					}
				}
			}
			if !found {
				t.Fatal("no session cookie in response")
			}
		})
	}
}

func TestSessionCookieTTLFollowsSecuritySettings(t *testing.T) {
	api, h := newTestAPI(t)
	if err := api.Service.InitAdmin("admin", "nextnav123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	if _, err := api.Service.UpdateSecuritySettings(24); err != nil {
		t.Fatalf("update session TTL: %v", err)
	}

	before := time.Now().UnixMilli()
	rec := do(t, h, "POST", "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "nextnav123"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}

	var cookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == sessionCookieName {
			cookie = c
			break
		}
	}
	if cookie == nil {
		t.Fatal("no session cookie in response")
	}
	if cookie.MaxAge != 24*60*60 {
		t.Errorf("MaxAge = %d，期望 %d", cookie.MaxAge, 24*60*60)
	}
	body := decode[struct {
		ExpiresAt int64 `json:"expiresAt"`
	}](t, rec)
	if body.ExpiresAt < before+24*time.Hour.Milliseconds()-1000 || body.ExpiresAt > time.Now().Add(24*time.Hour).UnixMilli() {
		t.Errorf("会话到期时间 %d 不在 24h 范围内", body.ExpiresAt)
	}
}

func setupAdmin(t *testing.T, api *API, seedSample bool) *http.Cookie {
	t.Helper()
	if err := api.Service.InitAdmin("admin", "nextnav123", seedSample); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	h := NewRouter(api)
	rec := do(t, h, "POST", "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "nextnav123"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login: got %d, body %s", rec.Code, rec.Body)
	}
	return sessionCookie(t, rec)
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return v
}

// --- tests ---

func TestInitAdminIsOneShot(t *testing.T) {
	api, _ := newTestAPI(t)

	err := api.Service.InitAdmin("admin", "nextnav123", false)
	if err != nil {
		t.Fatalf("init admin: %v", err)
	}

	err = api.Service.InitAdmin("other", "another123", false)
	if err != nil {
		t.Fatalf("second init admin: %v", err)
	}

	user, ok := api.Service.Authenticate("admin", "nextnav123")
	if !ok || user != "admin" {
		t.Fatalf("original admin credentials should remain valid")
	}
	_, ok = api.Service.Authenticate("other", "another123")
	if ok {
		t.Fatalf("second credentials should not have taken effect")
	}
}

func TestInitAdminDefaultWithoutSeedSample(t *testing.T) {
	api, h := newTestAPI(t)

	if err := api.Service.InitAdmin("admin", "nextnav123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	rec := do(t, h, "GET", "/api/home", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("home: %d", rec.Code)
	}

	type homeResp struct {
		Groups []any `json:"groups"`
	}
	var res homeResp
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("parse home response: %v", err)
	}
	if len(res.Groups) != 0 {
		t.Fatalf("expected empty groups without seedSample, got %d", len(res.Groups))
	}
}

func TestInitAdminRejectsShortPassword(t *testing.T) {
	api, _ := newTestAPI(t)
	err := api.Service.InitAdmin("admin", "short", false)
	if err == nil {
		t.Fatalf("expected error for short password, got nil")
	}
}

func TestPasswordChangeRevokesOtherSessions(t *testing.T) {
	api, h := newTestAPI(t)
	firstCookie := setupAdmin(t, api, false)

	rec := do(t, h, "POST", "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "nextnav123"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("second login: %d %s", rec.Code, rec.Body)
	}
	secondCookie := sessionCookie(t, rec)

	rec = do(t, h, "POST", "/api/settings/account", reqOpts{
		cookie:    firstCookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
		body: map[string]string{
			"currentPassword": "nextnav123",
			"newPassword":     "changedpass123",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("change password: %d %s", rec.Code, rec.Body)
	}
	currentCookie := sessionCookie(t, rec)

	for _, oldCookie := range []*http.Cookie{firstCookie, secondCookie} {
		rec = do(t, h, "GET", "/api/me", reqOpts{cookie: oldCookie})
		if rec.Code != http.StatusOK {
			t.Fatalf("old session me: %d %s", rec.Code, rec.Body)
		}
		if got := decode[map[string]any](t, rec)["auth"]; got != "guest" {
			t.Fatalf("expected old session to be revoked, got %v", got)
		}
	}

	rec = do(t, h, "GET", "/api/me", reqOpts{cookie: currentCookie})
	if got := decode[map[string]any](t, rec)["auth"]; got != "admin" {
		t.Fatalf("expected current session to remain valid, got %v", got)
	}

	rec = do(t, h, "POST", "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "nextnav123"},
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("old password login: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, h, "POST", "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "changedpass123"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("new password login: %d %s", rec.Code, rec.Body)
	}

	rec = do(t, h, "POST", "/api/settings/account", reqOpts{
		cookie:    currentCookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
		body: map[string]string{
			"currentPassword": "changedpass123",
			"username":        "newname",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("change username: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, h, "GET", "/api/me", reqOpts{cookie: currentCookie})
	me := decode[map[string]any](t, rec)
	if me["auth"] != "admin" || me["username"] != "newname" {
		t.Fatalf("username-only change should keep session valid, got %v", me)
	}
}

func TestSeedDataIsPublicAndComplete(t *testing.T) {
	api, h := newTestAPI(t)
	if err := api.Service.InitAdmin("admin", "nextnav123", true); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	rec := do(t, h, "GET", "/api/home", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("home: %d", rec.Code)
	}

	var home struct {
		Groups []struct {
			Name       string `json:"name"`
			Links      []any  `json:"links"`
			Categories []struct {
				Links []any `json:"links"`
			} `json:"categories"`
		} `json:"groups"`
	}
	home = decode[struct {
		Groups []struct {
			Name       string `json:"name"`
			Links      []any  `json:"links"`
			Categories []struct {
				Links []any `json:"links"`
			} `json:"categories"`
		} `json:"groups"`
	}](t, rec)

	if len(home.Groups) != 5 {
		t.Fatalf("groups: got %d, want 5", len(home.Groups))
	}
	var links, cats int
	for _, g := range home.Groups {
		links += len(g.Links)
		cats += len(g.Categories)
		for _, c := range g.Categories {
			links += len(c.Links)
		}
	}
	if cats != 11 || links != 49 {
		t.Fatalf("seed: got %d categories / %d links, want 11 / 49", cats, links)
	}
}

func TestGuestCannotWrite(t *testing.T) {
	api, h := newTestAPI(t)
	if err := api.Service.InitAdmin("admin", "nextnav123", true); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	rec := do(t, h, "POST", "/api/links", reqOpts{
		body: map[string]any{"categoryId": 2, "title": "X", "url": "https://example.com"},
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("guest write: got %d, want 401", rec.Code)
	}
	rec = do(t, h, "POST", "/api/links/reorder", reqOpts{
		body: map[string]any{"categoryId": 2, "ids": []int64{1, 2}},
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("访客排序：得到 %d，期望 401", rec.Code)
	}
}

func TestPrivateContentHiddenFromGuests(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// Mark the whole "开发" group private (id 3 from seeding order).
	rec := do(t, h, "PATCH", "/api/categories/3", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"isPrivate": true},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch category: %d %s", rec.Code, rec.Body)
	}

	type homeShape struct {
		Groups []struct {
			Name       string `json:"name"`
			Links      []any  `json:"links"`
			Categories []struct {
				Links []any `json:"links"`
			} `json:"categories"`
		} `json:"groups"`
	}

	adminHome := decode[homeShape](t, do(t, h, "GET", "/api/home", reqOpts{cookie: cookie}))
	guestHome := decode[homeShape](t, do(t, h, "GET", "/api/home", reqOpts{}))

	count := func(hs homeShape) int {
		var n int
		for _, g := range hs.Groups {
			n += len(g.Links)
			for _, c := range g.Categories {
				n += len(c.Links)
			}
		}
		return n
	}

	if count(adminHome) != 49 {
		t.Fatalf("admin sees %d links, want 49", count(adminHome))
	}
	if count(guestHome) != 49-15 {
		t.Fatalf("guest sees %d links, want %d", count(guestHome), 49-15)
	}
	for _, g := range guestHome.Groups {
		if g.Name == "开发" {
			t.Fatalf("private group still visible to guests")
		}
	}
	_ = api
}

func TestPrivateLinkHidesOnlyItself(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// Link 1 is Google inside 搜索引擎 (category 2).
	rec := do(t, h, "PATCH", "/api/links/1", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"isPrivate": true},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch link: %d %s", rec.Code, rec.Body)
	}

	type homeShape struct {
		Groups []struct {
			Links      []any `json:"links"`
			Categories []struct {
				Links []any `json:"links"`
			} `json:"categories"`
		} `json:"groups"`
	}
	guestHome := decode[homeShape](t, do(t, h, "GET", "/api/home", reqOpts{}))
	var n int
	for _, g := range guestHome.Groups {
		n += len(g.Links)
		for _, c := range g.Categories {
			n += len(c.Links)
		}
	}
	if n != 48 {
		t.Fatalf("guest sees %d links, want 48", n)
	}
}

func TestCSRFOnlyAppliesToCookieWrites(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	t.Run("cross-site cookie write rejected", func(t *testing.T) {
		rec := do(t, h, "POST", "/api/categories", reqOpts{
			cookie: cookie, fetchSite: "cross-site",
			body: map[string]any{"name": "blocked"},
		})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("got %d, want 403", rec.Code)
		}
	})

	t.Run("same-origin cookie write allowed", func(t *testing.T) {
		rec := do(t, h, "POST", "/api/categories", reqOpts{
			cookie: cookie, fetchSite: "same-origin",
			body: map[string]any{"name": "allowed"},
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("got %d, want 201", rec.Code)
		}
	})

	t.Run("cookie read without origin allowed", func(t *testing.T) {
		rec := do(t, h, "GET", "/api/home", reqOpts{cookie: cookie})
		if rec.Code != http.StatusOK {
			t.Fatalf("got %d, want 200", rec.Code)
		}
	})
}

func TestDuplicateLinkScopedToCategory(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	body := map[string]any{"categoryId": 2, "title": "重复站", "url": "https://dup.example.com"}
	rec := do(t, h, "POST", "/api/links", reqOpts{cookie: cookie, fetchSite: "same-origin", body: body})
	if rec.Code != http.StatusCreated {
		t.Fatalf("first create: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, h, "POST", "/api/links", reqOpts{cookie: cookie, fetchSite: "same-origin", body: body})
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate: %d, want 409", rec.Code)
	}

	// Same URL in a different category is allowed.
	other := map[string]any{"categoryId": 4, "title": "重复站", "url": "https://dup.example.com"}
	rec = do(t, h, "POST", "/api/links", reqOpts{cookie: cookie, fetchSite: "same-origin", body: other})
	if rec.Code != http.StatusCreated {
		t.Fatalf("other category: %d, want 201", rec.Code)
	}

	// Updating an existing link's URL to an existing URL in the same category is rejected.
	patchDup := map[string]any{"url": "https://dup.example.com"}
	rec = do(t, h, "PATCH", "/api/links/1", reqOpts{cookie: cookie, fetchSite: "same-origin", body: patchDup})
	if rec.Code != http.StatusConflict {
		t.Fatalf("patch duplicate URL: expected 409, got %d %s", rec.Code, rec.Body)
	}
}

func TestDeleteCategoryRequiresDisposition(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	rec := do(t, h, "DELETE", "/api/categories/2", reqOpts{cookie: cookie, fetchSite: "same-origin"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("no disposition: %d, want 409", rec.Code)
	}

	rec = do(t, h, "DELETE", "/api/categories/2?links=move&moveToCategoryId=4",
		reqOpts{cookie: cookie, fetchSite: "same-origin"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("move disposition: %d, want 204", rec.Code)
	}
}

func TestSPAFallback(t *testing.T) {
	_, h := newTestAPI(t)

	rec := do(t, h, "GET", "/", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("index: %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct[:9] != "text/html" {
		t.Fatalf("index content type: %s", ct)
	}

	rec = do(t, h, "GET", "/settings", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("client route: %d", rec.Code)
	}

	rec = do(t, h, "GET", "/api/does-not-exist", reqOpts{})
	if rec.Code != http.StatusNotFound && rec.Code != http.StatusOK {
		t.Fatalf("unknown api path: %d", rec.Code)
	}
}

// 缺失的构建资源必须 404：若返回入口 HTML，浏览器会以 MIME 不匹配拒绝执行脚本，
// 且该 200 响应会被 Service Worker 缓存，导致页面持续白屏。
func TestMissingAssetsReturn404(t *testing.T) {
	_, h := newTestAPI(t)

	for _, path := range []string{
		"/assets/index-CGJfS-YA.js",
		"/assets/index-DORxnI84.css",
		"/templates/default2/assets/index.js",
		"/sw.js",
	} {
		rec := do(t, h, "GET", path, reqOpts{})
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s status = %d, want 404", path, rec.Code)
		}
		if body := rec.Body.String(); strings.Contains(body, "<!doctype") {
			t.Fatalf("%s 返回了入口 HTML: %s", path, body)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
			t.Fatalf("%s cache-control = %q, want no-store", path, cc)
		}
	}
}

func TestIconPathTraversalBlocked(t *testing.T) {
	api, h := newTestAPI(t)

	// Write a file outside the icons dir that must never be served.
	secret := filepath.Join(api.Service.DataDir(), "secret.txt")
	if err := os.WriteFile(secret, []byte("top secret"), 0o600); err != nil {
		t.Fatal(err)
	}

	for _, p := range []string{"/icons/../secret.txt", "/icons/%2e%2e/secret.txt", "/icons/"} {
		rec := do(t, h, "GET", p, reqOpts{})
		if rec.Code == http.StatusOK {
			t.Fatalf("%s was served: %d", p, rec.Code)
		}
	}

	// A real icon file is served.
	iconDir := filepath.Join(api.Service.DataDir(), "icons", "asset", "ab", "cd")
	if err := os.MkdirAll(iconDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(iconDir, "x.png"), []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do(t, h, "GET", "/icons/asset/ab/cd/x.png", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("icon: %d", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
		t.Fatalf("cache-control: %s", cc)
	}
}

// Ensure the request context carries the identity for handlers.
func TestIdentityInContext(t *testing.T) {
	api, _ := newTestAPI(t)
	var got httpx.Identity
	h := api.Auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = httpx.IdentityFrom(r.Context())
	}))
	req := httptest.NewRequest("GET", "/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if got.Method != httpx.AuthNone || got.Admin {
		t.Fatalf("anonymous identity: %+v", got)
	}
	_ = context.Background()
}

func TestCategoryFieldsCRUD(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	// Create root group with icon, sort, description
	rec := do(t, h, "POST", "/api/categories", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"name":        "AI 工具",
			"icon":        "Sparkles",
			"sort":        500,
			"description": "常用人工智能与大模型工具",
			"isPrivate":   false,
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create category: %d %s", rec.Code, rec.Body)
	}
	var created struct {
		ID int64 `json:"id"`
	}
	created = decode[struct {
		ID int64 `json:"id"`
	}](t, rec)

	// Update category fields
	rec = do(t, h, "PATCH", fmt.Sprintf("/api/categories/%d", created.ID), reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"name":        "人工智能与模型",
			"icon":        "🤖",
			"sort":        300,
			"description": "更新后的大模型工具描述",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch category: %d %s", rec.Code, rec.Body)
	}

	// Verify in /api/home
	type homeWithCatMeta struct {
		Groups []struct {
			ID          int64   `json:"id"`
			Name        string  `json:"name"`
			IconURL     *string `json:"iconUrl"`
			Description *string `json:"description"`
			Sort        int64   `json:"sort"`
		} `json:"groups"`
	}
	home := decode[homeWithCatMeta](t, do(t, h, "GET", "/api/home", reqOpts{cookie: cookie}))
	var found bool
	for _, g := range home.Groups {
		if g.ID == created.ID {
			found = true
			if g.Name != "人工智能与模型" {
				t.Errorf("name = %q, want 人工智能与模型", g.Name)
			}
			if g.IconURL == nil || *g.IconURL != "🤖" {
				t.Errorf("icon = %v, want 🤖", g.IconURL)
			}
			if g.Sort != 300 {
				t.Errorf("sort = %d, want 300", g.Sort)
			}
			if g.Description == nil || *g.Description != "更新后的大模型工具描述" {
				t.Errorf("desc = %v, want 更新后的大模型工具描述", g.Description)
			}
		}
	}
	if !found {
		t.Fatalf("created category %d not found in /api/home", created.ID)
	}
}

func TestLinkSortCRUD(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	// Create root group first
	rec := do(t, h, "POST", "/api/categories", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"name": "分类1"},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create category: %d %s", rec.Code, rec.Body)
	}
	cat := decode[struct {
		ID int64 `json:"id"`
	}](t, rec)

	// Create link with custom sort 50
	rec = do(t, h, "POST", "/api/links", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId": cat.ID,
			"title":      "测试链接1",
			"url":        "https://example1.com",
			"sort":       50,
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create link: %d %s", rec.Code, rec.Body)
	}
	link := decode[struct {
		ID   int64 `json:"id"`
		Sort int64 `json:"sort"`
	}](t, rec)
	if link.Sort != 50 {
		t.Fatalf("link sort = %d, want 50", link.Sort)
	}

	// Update link sort to 200
	rec = do(t, h, "PATCH", fmt.Sprintf("/api/links/%d", link.ID), reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"sort": 200,
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch link: %d %s", rec.Code, rec.Body)
	}
	updated := decode[struct {
		ID   int64 `json:"id"`
		Sort int64 `json:"sort"`
	}](t, rec)
	if updated.Sort != 200 {
		t.Fatalf("updated link sort = %d, want 200", updated.Sort)
	}
}

func TestCSRFWithForwardedHost(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	req := httptest.NewRequest("POST", "/api/categories", bytes.NewReader([]byte(`{"name":"代理分类"}`)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://nav.mydomain.com")
	req.Header.Set("X-Forwarded-Host", "nav.mydomain.com")
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 when X-Forwarded-Host matches Origin, got %d: %s", rec.Code, rec.Body)
	}
}

func TestClientIPSecurity(t *testing.T) {
	// 1. 公网直连客户端伪造 XFF 应当被忽略
	pubReq := httptest.NewRequest("GET", "/api/health", nil)
	pubReq.RemoteAddr = "203.0.113.195:4321"
	pubReq.Header.Set("X-Forwarded-For", "1.1.1.1, 8.8.8.8")
	if ip := clientIP(pubReq); ip != "203.0.113.195" {
		t.Fatalf("public client IP should ignore forged XFF, got %q", ip)
	}

	// 2. 本地/内网反代转发时应信任 XFF
	proxyReq := httptest.NewRequest("GET", "/api/health", nil)
	proxyReq.RemoteAddr = "127.0.0.1:54321"
	proxyReq.Header.Set("X-Forwarded-For", "198.51.100.22, 10.0.0.1")
	if ip := clientIP(proxyReq); ip != "198.51.100.22" {
		t.Fatalf("proxied client IP should resolve first XFF, got %q", ip)
	}
}

func TestBatchOperations(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	// Create Category A & B
	rec := do(t, h, "POST", "/api/categories", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"name": "分类A"},
	})
	catA := decode[struct{ ID int64 }](t, rec)

	rec = do(t, h, "POST", "/api/categories", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"name": "分类B"},
	})
	catB := decode[struct{ ID int64 }](t, rec)

	// Create 3 links in CatA
	var linkIDs []int64
	for i := 1; i <= 3; i++ {
		rec = do(t, h, "POST", "/api/links", reqOpts{
			cookie: cookie, origin: "http://example.com",
			body: map[string]any{
				"categoryId": catA.ID,
				"title":      fmt.Sprintf("Link %d", i),
				"url":        fmt.Sprintf("https://test%d.com", i),
			},
		})
		l := decode[struct{ ID int64 }](t, rec)
		linkIDs = append(linkIDs, l.ID)
	}

	// Batch move 2 links to CatB
	rec = do(t, h, "POST", "/api/links/batch-move", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"ids":        linkIDs[:2],
			"categoryId": catB.ID,
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch move failed: %d %s", rec.Code, rec.Body)
	}
	moveRes := decode[struct{ MovedCount int64 }](t, rec)
	if moveRes.MovedCount != 2 {
		t.Fatalf("moved count = %d, want 2", moveRes.MovedCount)
	}

	// Batch delete
	rec = do(t, h, "POST", "/api/links/batch-delete", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"ids": []int64{linkIDs[2]},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch delete failed: %d %s", rec.Code, rec.Body)
	}
	delRes := decode[struct{ DeletedCount int64 }](t, rec)
	if delRes.DeletedCount != 1 {
		t.Fatalf("deleted count = %d, want 1", delRes.DeletedCount)
	}
}

func TestBatchCreateLinksAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	rec := do(t, h, "POST", "/api/categories", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"name": "书签"},
	})
	catID := decode[struct{ ID int64 }](t, rec).ID

	rec = do(t, h, "POST", "/api/links", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId": catID,
			"title":      "已有站点",
			"url":        "https://existing.example.com",
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create existing link: %d %s", rec.Code, rec.Body)
	}

	rec = do(t, h, "POST", "/api/links/batch-create", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId": catID,
			"links": []map[string]string{
				{"title": "重复站点", "url": "https://existing.example.com"},
				{"title": "", "url": "https://one.example.com"},
				{"title": "重复新增", "url": "https://one.example.com"},
				{"title": "第二个", "url": "https://two.example.com"},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch create failed: %d %s", rec.Code, rec.Body)
	}
	result := decode[service.BatchCreateLinkResult](t, rec)
	if result.CreatedCount != 2 || result.SkippedCount != 2 {
		t.Fatalf("result = %+v, want created 2 skipped 2", result)
	}

	rec = do(t, h, "GET", "/api/admin/links", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("list links: %d %s", rec.Code, rec.Body)
	}
	links := decode[struct{ Items []service.LinkDTO }](t, rec).Items
	foundFallbackTitle := false
	for _, link := range links {
		if link.URL == "https://one.example.com" {
			if link.Title != "one.example.com" {
				t.Fatalf("fallback title = %q, want one.example.com", link.Title)
			}
			foundFallbackTitle = true
		}
	}
	if !foundFallbackTitle {
		t.Fatal("missing imported link with fallback title")
	}

	rec = do(t, h, "POST", "/api/links/batch-create", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId": catID,
			"links": []map[string]string{
				{"title": "无效", "url": "javascript:alert(1)"},
			},
		},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid url status = %d, want 400", rec.Code)
	}
	if field := decode[httpx.ErrorBody](t, rec).Error.Field; field != "links" {
		t.Fatalf("invalid url field = %q, want links", field)
	}
}

func TestTokensAndBearerAuth(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	// Initially no token
	rec := do(t, h, "GET", "/api/tokens", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("get tokens: %d %s", rec.Code, rec.Body)
	}

	// Generate token
	rec = do(t, h, "POST", "/api/tokens", reqOpts{cookie: cookie, origin: "http://example.com"})
	if rec.Code != http.StatusOK {
		t.Fatalf("create token: %d %s", rec.Code, rec.Body)
	}
	tokRes := decode[struct {
		Token string `json:"token"`
	}](t, rec)
	if len(tokRes.Token) != 32 || strings.Trim(tokRes.Token, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") != "" {
		t.Fatalf("unexpected token format: %q", tokRes.Token)
	}

	// Plain token is readable on subsequent requests
	rec = do(t, h, "GET", "/api/tokens", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("get tokens after create: %d %s", rec.Code, rec.Body)
	}
	current := decode[struct {
		Token string `json:"token"`
	}](t, rec)
	if current.Token != tokRes.Token {
		t.Fatalf("plain token = %q, want %q", current.Token, tokRes.Token)
	}

	// Access with Bearer token (no cookie, no origin needed)
	rec = do(t, h, "POST", "/api/categories", reqOpts{
		token: tokRes.Token,
		body:  map[string]any{"name": "Token分类"},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create category with token failed: %d %s", rec.Code, rec.Body)
	}

	// Revoke token
	rec = do(t, h, "DELETE", "/api/tokens", reqOpts{cookie: cookie, origin: "http://example.com"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete token: %d %s", rec.Code, rec.Body)
	}

	// Old token rejected
	rec = do(t, h, "POST", "/api/categories", reqOpts{
		token: tokRes.Token,
		body:  map[string]any{"name": "Reject"},
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after token revocation, got %d", rec.Code)
	}

	// No token remains after revocation
	rec = do(t, h, "GET", "/api/tokens", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("get tokens after revoke: %d %s", rec.Code, rec.Body)
	}
	current = decode[struct {
		Token string `json:"token"`
	}](t, rec)
	if current.Token != "" {
		t.Fatalf("token after revocation = %q, want empty", current.Token)
	}
}

func TestBackupExportImport(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// Export
	rec := do(t, h, "GET", "/api/backup/export", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("backup export: %d %s", rec.Code, rec.Body)
	}
	var backupData store.BackupData
	if err := json.Unmarshal(rec.Body.Bytes(), &backupData); err != nil {
		t.Fatalf("unmarshal backup: %v", err)
	}
	if len(backupData.Categories) == 0 || len(backupData.Links) == 0 {
		t.Fatalf("expected non-empty backup from seeded sample, got %d cats, %d links",
			len(backupData.Categories), len(backupData.Links))
	}

	// Import overwrite
	rec = do(t, h, "POST", "/api/backup/import?mode=overwrite", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: backupData,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import overwrite failed: %d %s", rec.Code, rec.Body)
	}
}

// 超过常规 JSON 上限的备份仍能导入，避免大体量站点无法恢复。
func TestBackupImportAcceptsLargePayload(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	description := strings.Repeat("大", 700000)
	data := store.BackupData{
		Version:    1,
		Categories: []store.BackupCategory{{ID: 1, Name: "备份分类"}},
		Links: []store.BackupLink{{
			ID:          1,
			CategoryID:  1,
			Title:       "大备份",
			URL:         "https://big.example.com",
			Description: &description,
			Sort:        10,
		}},
	}
	rec := do(t, h, "POST", "/api/backup/import", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin", body: data,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("large import: %d %s", rec.Code, rec.Body)
	}
	if res := decode[store.ImportResult](t, rec); res.ImportedLinks != 1 {
		t.Fatalf("imported links = %d, want 1", res.ImportedLinks)
	}
}

func TestHealthCheckAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// 1. Get check status initially
	rec := do(t, h, "GET", "/api/check/status", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("get check status: %d %s", rec.Code, rec.Body)
	}

	// 2. Trigger check all
	rec = do(t, h, "POST", "/api/links/check-all", reqOpts{cookie: cookie, origin: "http://example.com"})
	if rec.Code != http.StatusOK {
		t.Fatalf("check-all: %d %s", rec.Code, rec.Body)
	}
	var checkAllResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &checkAllResp); err != nil {
		t.Fatalf("unmarshal check-all: %v", err)
	}
	if checkAllResp["started"] != true {
		t.Fatalf("expected started true, got %v", checkAllResp)
	}

	// 3. Single link check
	catID, err := api.Service.Store().CreateCategory(&store.Category{Name: "Dev", Sort: 10})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}
	// 私网地址被出站策略拦截，检测必然失败，避免测试依赖外部网络。
	linkID, err := api.Service.Store().CreateLink(&store.Link{
		CategoryID: catID,
		Title:      "Local Server",
		URL:        "http://127.0.0.1:1/",
		Sort:       10,
		Host:       "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("create link: %v", err)
	}

	rec = do(t, h, "POST", fmt.Sprintf("/api/links/%d/check", linkID), reqOpts{cookie: cookie, origin: "http://example.com"})
	if rec.Code != http.StatusOK {
		t.Fatalf("single link check: %d %s", rec.Code, rec.Body)
	}
	checked := decode[struct {
		ID     int64  `json:"id"`
		Status string `json:"status"`
	}](t, rec)
	if checked.ID != linkID || checked.Status != "dead" {
		t.Fatalf("single link check result: id=%d status=%q", checked.ID, checked.Status)
	}

	// 4. Query checks list
	rec = do(t, h, "GET", "/api/checks?status=all&page=1&pageSize=10", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("list checks: %d %s", rec.Code, rec.Body)
	}
	var listResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal list checks: %v", err)
	}
	if listResp["items"] == nil {
		t.Fatalf("expected items array in checks list")
	}
}

func TestFetchMetaAPIRejectsPrivateAddress(t *testing.T) {
	var hits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<!DOCTYPE html><html><head><title>Meta API Title</title><meta name="description" content="Meta API Desc"/></head><body></body></html>`))
	}))
	defer ts.Close()

	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// 1. Guest request rejected
	rec := do(t, h, "POST", "/api/meta", reqOpts{body: map[string]string{"url": ts.URL}})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for guest, got %d", rec.Code)
	}

	// 2. Admin request success
	rec = do(t, h, "POST", "/api/meta", reqOpts{
		cookie:    cookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
		body:      map[string]string{"url": ts.URL},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d %s", rec.Code, rec.Body)
	}

	var metaResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &metaResp); err != nil {
		t.Fatalf("unmarshal meta resp: %v", err)
	}
	if metaResp["title"] != "" || metaResp["description"] != "" {
		t.Errorf("expected empty metadata for blocked target, got %v", metaResp)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("expected no requests to private target, got %d", got)
	}
}

func TestUploadAndRemoveLogoAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	pngBytes := []byte{
		0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
		0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
		0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
		0x42, 0x60, 0x82,
	}

	// 1. Upload valid PNG logo
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	part, err := writer.CreateFormFile("file", "logo.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(pngBytes); err != nil {
		t.Fatal(err)
	}
	_ = writer.Close()

	req := httptest.NewRequest("POST", "/api/settings/logo", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Origin", "http://example.com")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for upload logo, got %d %s", rec.Code, rec.Body)
	}

	var uploadResp map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &uploadResp); err != nil {
		t.Fatalf("unmarshal upload resp: %v", err)
	}
	if uploadResp["logoUrl"] == "" {
		t.Fatalf("expected non-empty logoUrl")
	}

	// Verify public settings reflects logo
	recHome := do(t, h, "GET", "/api/home", reqOpts{})
	var homeResp map[string]any
	_ = json.Unmarshal(recHome.Body.Bytes(), &homeResp)
	site := homeResp["site"].(map[string]any)
	if site["logoUrl"] != uploadResp["logoUrl"] {
		t.Fatalf("expected logoUrl %v, got %v", uploadResp["logoUrl"], site["logoUrl"])
	}

	// 2. Remove Logo
	recDel := do(t, h, "DELETE", "/api/settings/logo", reqOpts{
		cookie:    cookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
	})
	if recDel.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for delete logo, got %d %s", recDel.Code, recDel.Body)
	}

	recHomeAfter := do(t, h, "GET", "/api/home", reqOpts{})
	var homeRespAfter map[string]any
	_ = json.Unmarshal(recHomeAfter.Body.Bytes(), &homeRespAfter)
	siteAfter := homeRespAfter["site"].(map[string]any)
	if siteAfter["logoUrl"] != nil {
		t.Fatalf("expected nil logoUrl, got %v", siteAfter["logoUrl"])
	}
}

var dummyPNG = []byte{
	0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
	0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
	0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
	0x42, 0x60, 0x82,
}

// seedFaviconCache 按 /api/favicon 的域名哈希路径预置图标文件。
func seedFaviconCache(t *testing.T, api *API, domain string, data []byte) {
	t.Helper()
	ext, err := service.DetectImageType(data, "")
	if err != nil {
		t.Fatalf("detect icon type: %v", err)
	}
	sum := sha256.Sum256([]byte(domain))
	hash := hex.EncodeToString(sum[:])
	rel := filepath.ToSlash(filepath.Join("icons", "favicon", hash[:2], hash[2:4], hash+ext))
	full := filepath.Join(api.Service.DataDir(), filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir favicon cache: %v", err)
	}
	if err := os.WriteFile(full, data, 0o644); err != nil {
		t.Fatalf("write favicon cache: %v", err)
	}
}

// uploadIcon posts a PNG as the icon of the given link.
func uploadIcon(t *testing.T, h http.Handler, cookie *http.Cookie, linkID int) *httptest.ResponseRecorder {
	t.Helper()
	return uploadIconData(t, h, cookie, linkID, dummyPNG)
}

// uploadIconData posts arbitrary bytes as the icon of the given link.
func uploadIconData(t *testing.T, h http.Handler, cookie *http.Cookie, linkID int, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	return uploadIconNamed(t, h, cookie, linkID, "icon.png", data)
}

// uploadIconNamed posts data as the link icon using the given upload filename.
func uploadIconNamed(t *testing.T, h http.Handler, cookie *http.Cookie, linkID int, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	part, err := writer.CreateFormFile("file", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatal(err)
	}
	_ = writer.Close()

	req := httptest.NewRequest("POST", fmt.Sprintf("/api/links/%d/icon", linkID), body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Origin", "http://example.com")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestUploadLinkIconAndClear(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	rec := uploadIcon(t, h, cookie, 1)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload icon: got %d %s", rec.Code, rec.Body)
	}
	d := decode[service.LinkDTO](t, rec)
	if d.IconURL == nil || !strings.HasPrefix(*d.IconURL, "/icons/") {
		t.Fatalf("expected icon url, got %v", d.IconURL)
	}
	iconURL := *d.IconURL

	// The icon must be served and visible in the home payload.
	if recIcon := do(t, h, "GET", iconURL, reqOpts{}); recIcon.Code != http.StatusOK {
		t.Fatalf("serve icon: got %d", recIcon.Code)
	}
	home := decode[map[string]any](t, do(t, h, "GET", "/api/home", reqOpts{cookie: cookie}))
	groups := home["groups"].([]any)
	firstLink := groups[0].(map[string]any)["categories"].([]any)[0].(map[string]any)["links"].([]any)[0].(map[string]any)
	if firstLink["iconUrl"] != iconURL {
		t.Fatalf("home iconUrl = %v, want %v", firstLink["iconUrl"], iconURL)
	}

	// Clearing removes the reference and the now-unreferenced file.
	recClear := do(t, h, "DELETE", "/api/links/1/icon", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
	})
	if recClear.Code != http.StatusOK {
		t.Fatalf("clear icon: got %d %s", recClear.Code, recClear.Body)
	}
	d = decode[service.LinkDTO](t, recClear)
	if d.IconPath != nil {
		t.Fatalf("expected nil iconPath after clear, got %v", *d.IconPath)
	}
	if d.IconURL == nil || *d.IconURL == iconURL || !strings.HasPrefix(*d.IconURL, "/api/favicon/") {
		t.Fatalf("expected fallback favicon url after clear, got %v", d.IconURL)
	}
	if recIcon := do(t, h, "GET", iconURL, reqOpts{}); recIcon.Code != http.StatusNotFound {
		t.Fatalf("expected icon file deleted, got %d", recIcon.Code)
	}
}

func TestUploadLinkIconRejectsBadInput(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	if rec := uploadIcon(t, h, cookie, 9999); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown link: got %d %s", rec.Code, rec.Body)
	}
	if rec := uploadIconNamed(t, h, cookie, 1, "evil.txt", []byte("plain text")); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsupported type, got %d %s", rec.Code, rec.Body)
	}
}

func TestUploadLinkIconAcceptsSVGWithSandbox(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	svg := `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>`
	rec := uploadIconNamed(t, h, cookie, 1, "icon.svg", []byte(svg))
	if rec.Code != http.StatusOK {
		t.Fatalf("upload svg: got %d %s", rec.Code, rec.Body)
	}
	d := decode[service.LinkDTO](t, rec)
	if d.IconURL == nil || !strings.HasSuffix(*d.IconURL, ".svg") {
		t.Fatalf("expected .svg icon url, got %v", d.IconURL)
	}
	full := filepath.Join(api.Service.DataDir(), filepath.FromSlash(strings.TrimPrefix(*d.IconURL, "/")))
	if data, err := os.ReadFile(full); err != nil || string(data) != svg {
		t.Fatalf("stored svg mismatch: err=%v body=%q", err, data)
	}

	recIcon := do(t, h, "GET", *d.IconURL, reqOpts{})
	if recIcon.Code != http.StatusOK {
		t.Fatalf("serve svg: got %d", recIcon.Code)
	}
	if ct := recIcon.Header().Get("Content-Type"); ct != "image/svg+xml" {
		t.Fatalf("svg content-type = %q", ct)
	}
	if csp := recIcon.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Fatalf("svg should carry sandbox CSP, got %q", csp)
	}
}

func TestUploadLinkIconHonorsConfiguredLimit(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	oversized := append(append([]byte{}, dummyPNG...), make([]byte, 1200*1024)...)
	if rec := uploadIconData(t, h, cookie, 1, oversized); rec.Code != http.StatusBadRequest {
		t.Fatalf("default limit: got %d %s", rec.Code, rec.Body)
	}

	limit := 2 * 1024 * 1024
	if _, err := api.Service.UpdateFetchSettings(service.UpdateFetchSettingsInput{IconMaxBytes: &limit}); err != nil {
		t.Fatalf("raise icon limit: %v", err)
	}
	if rec := uploadIconData(t, h, cookie, 1, oversized); rec.Code != http.StatusOK {
		t.Fatalf("raised limit: got %d %s", rec.Code, rec.Body)
	}
}

func TestLinkIconPathMustExistInStore(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// A path that was never stored must not be accepted.
	rec := do(t, h, "PATCH", "/api/links/1", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"iconPath": "icons/asset/ab/cd/not-real.png"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for missing icon, got %d %s", rec.Code, rec.Body)
	}

	// Traversal is rejected too.
	rec = do(t, h, "PATCH", "/api/links/1", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"iconPath": "icons/../../etc/passwd"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for traversal, got %d %s", rec.Code, rec.Body)
	}
}

func TestDeleteLinkPurgesUnreferencedIcon(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	d := decode[service.LinkDTO](t, uploadIcon(t, h, cookie, 1))
	iconURL := *d.IconURL

	// Two links sharing the same icon file: deleting one must keep the file.
	recDup := do(t, h, "POST", "/api/links", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{
			"categoryId": 2, "title": "Google Mirror", "url": "https://google.example.com",
			"iconPath": strings.TrimPrefix(iconURL, "/"),
		},
	})
	if recDup.Code != http.StatusCreated {
		t.Fatalf("create duplicate-icon link: got %d %s", recDup.Code, recDup.Body)
	}

	if rec := do(t, h, "DELETE", "/api/links/1", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
	}); rec.Code != http.StatusNoContent {
		t.Fatalf("delete link: got %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, h, "GET", iconURL, reqOpts{}); rec.Code != http.StatusOK {
		t.Fatalf("shared icon should survive, got %d", rec.Code)
	}

	mirrorID := int(decode[service.LinkDTO](t, recDup).ID)
	if rec := do(t, h, "DELETE", fmt.Sprintf("/api/links/%d", mirrorID), reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
	}); rec.Code != http.StatusNoContent {
		t.Fatalf("delete mirror: got %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, h, "GET", iconURL, reqOpts{}); rec.Code != http.StatusNotFound {
		t.Fatalf("last reference deleted should purge file, got %d", rec.Code)
	}
}

func TestPurgeOrphanIconsAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	d := decode[service.LinkDTO](t, uploadIcon(t, h, cookie, 1))
	iconURL := *d.IconURL

	// Drop the reference behind the API's back to simulate a stale file.
	if _, err := api.Service.Store().DB.Exec(`UPDATE link SET icon_path = NULL, icon_source = NULL WHERE id = 1`); err != nil {
		t.Fatalf("clear icon ref: %v", err)
	}

	rec := do(t, h, "POST", "/api/icons/purge", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("purge: got %d %s", rec.Code, rec.Body)
	}
	if got := decode[map[string]int](t, rec)["removed"]; got != 1 {
		t.Fatalf("expected 1 removed file, got %d", got)
	}
	if rec := do(t, h, "GET", iconURL, reqOpts{}); rec.Code != http.StatusNotFound {
		t.Fatalf("orphan icon should be gone, got %d", rec.Code)
	}
}

func TestManageSVGFaviconCache(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8"/></svg>`
	seedFaviconCache(t, api, "svg.example.com", []byte(svg))

	recList := do(t, h, "GET", "/api/admin/icons?page=1&pageSize=100", reqOpts{cookie: cookie})
	if recList.Code != http.StatusOK {
		t.Fatalf("list icons: got %d %s", recList.Code, recList.Body)
	}
	svgPath := ""
	for _, item := range decode[service.IconOverviewDTO](t, recList).Items {
		if strings.HasSuffix(item.Path, ".svg") {
			svgPath = item.Path
		}
	}
	if svgPath == "" {
		t.Fatalf("svg cache file missing from list: %s", recList.Body)
	}

	recPreview := do(t, h, "GET", "/api/admin/icons/preview?path="+svgPath, reqOpts{cookie: cookie})
	if recPreview.Code != http.StatusOK {
		t.Fatalf("preview svg: got %d %s", recPreview.Code, recPreview.Body)
	}
	if ct := recPreview.Header().Get("Content-Type"); ct != "image/svg+xml" {
		t.Fatalf("content-type = %q", ct)
	}
	if csp := recPreview.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Fatalf("svg preview should carry sandbox CSP, got %q", csp)
	}
	if recPreview.Body.String() != svg {
		t.Fatalf("preview body = %q", recPreview.Body.String())
	}

	recDel := do(t, h, "DELETE", "/api/icons?path="+svgPath, reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
	})
	if recDel.Code != http.StatusOK {
		t.Fatalf("delete svg cache: got %d %s", recDel.Code, recDel.Body)
	}
	if _, err := os.Stat(filepath.Join(api.Service.DataDir(), filepath.FromSlash(svgPath))); !os.IsNotExist(err) {
		t.Fatalf("deleted svg cache should be gone, stat err = %v", err)
	}
}

func TestServeFaviconAPI(t *testing.T) {
	api, h := newTestAPI(t)

	// 1. 无效域名返回 400
	rec := do(t, h, "GET", "/api/favicon/", reqOpts{})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("expected 400 for empty domain, got %d", rec.Code)
	}

	// 2. 有效路径请求并命中预设缓存
	seedFaviconCache(t, api, "www.baidu.com", dummyPNG)

	// 请求 /api/favicon/www.baidu.com.png
	rec = do(t, h, "GET", "/api/favicon/www.baidu.com.png", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for cached favicon, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("expected image/png content type, got %s", ct)
	}

	// 请求 /api/favicon/www.baidu.com.ico（同一个缓存）
	rec = do(t, h, "GET", "/api/favicon/www.baidu.com.ico", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for cached favicon, got %d", rec.Code)
	}
}

func TestServeFaviconMissIsCachedForRetryDelay(t *testing.T) {
	_, h := newTestAPI(t)

	// 已取消的 context 让抓取立即失败，覆盖未命中时的响应头且不触发外网请求。
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodGet, "/api/favicon/unknown.example.png", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unfetchable favicon, got %d", rec.Code)
	}
	want := "private, max-age=" + strconv.Itoa(int(service.FaviconRetryDelay.Seconds()))
	if got := rec.Header().Get("Cache-Control"); got != want {
		t.Fatalf("miss Cache-Control = %q, want %q", got, want)
	}
}

func TestCreateLinkWithCustomIconURLAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// 创建带独立图标链接 (iconUrl) 的链接
	customURL := "https://img.example.com/logo.webp"
	rec := do(t, h, "POST", "/api/links", reqOpts{
		cookie:    cookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
		body: map[string]any{
			"categoryId": 1,
			"title":      "测试外链图标",
			"url":        "https://example.com/custom-icon",
			"iconUrl":    customURL,
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 created, got %d: %s", rec.Code, rec.Body)
	}
	d := decode[service.LinkDTO](t, rec)
	if d.IconURL == nil || *d.IconURL != customURL {
		t.Errorf("expected iconUrl %q, got %#v", customURL, d.IconURL)
	}
	if d.CustomIconURL == nil || *d.CustomIconURL != customURL {
		t.Errorf("expected customIconUrl %q, got %#v", customURL, d.CustomIconURL)
	}
}

func TestPatchLinkNullableFields(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	const customURL = "https://img.example.com/logo.webp"
	rec := do(t, h, "POST", "/api/links", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId":  1,
			"title":       "图标链接测试",
			"url":         "https://example.com/icon-link",
			"iconUrl":     customURL,
			"description": "原描述",
			"backupUrl":   "https://backup.example.com",
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create link: %d %s", rec.Code, rec.Body)
	}
	linkID := decode[service.LinkDTO](t, rec).ID
	patchPath := fmt.Sprintf("/api/links/%d", linkID)

	// 字段未出现时保留原值。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"title": "改名"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch title: %d %s", rec.Code, rec.Body)
	}
	kept := decode[service.LinkDTO](t, rec)
	if kept.CustomIconURL == nil || *kept.CustomIconURL != customURL {
		t.Errorf("omitted iconUrl should be kept, got %#v", kept.CustomIconURL)
	}
	if kept.Description == nil || *kept.Description != "原描述" {
		t.Errorf("omitted description should be kept, got %#v", kept.Description)
	}

	// 显式 null 清空图标链接、描述与备用地址。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"iconUrl":     nil,
			"description": nil,
			"backupUrl":   nil,
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch nulls: %d %s", rec.Code, rec.Body)
	}
	cleared := decode[service.LinkDTO](t, rec)
	if cleared.CustomIconURL != nil {
		t.Errorf("iconUrl should be cleared, got %#v", cleared.CustomIconURL)
	}
	if cleared.Description != nil {
		t.Errorf("description should be cleared, got %#v", cleared.Description)
	}
	if cleared.BackupURL != nil {
		t.Errorf("backupUrl should be cleared, got %#v", cleared.BackupURL)
	}

	// 空串与 null 等价，均按清空处理。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"iconUrl": customURL},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("restore iconUrl: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"iconUrl": ""},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch empty iconUrl: %d %s", rec.Code, rec.Body)
	}
	if got := decode[service.LinkDTO](t, rec).CustomIconURL; got != nil {
		t.Errorf("empty iconUrl should be cleared, got %#v", got)
	}
}

func TestLinkOpenInNewTab(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	// 不指定时跟随站点全局设置。
	rec := do(t, h, "POST", "/api/links", reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{
			"categoryId": 1,
			"title":      "打开方式测试",
			"url":        "https://example.com/open-mode",
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create link: %d %s", rec.Code, rec.Body)
	}
	created := decode[service.LinkDTO](t, rec)
	if created.OpenInNewTab != nil {
		t.Fatalf("未指定 openInNewTab 时应为 nil，实际 %#v", created.OpenInNewTab)
	}
	patchPath := fmt.Sprintf("/api/links/%d", created.ID)

	// 设为当前标签页。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"openInNewTab": false},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch false: %d %s", rec.Code, rec.Body)
	}
	if got := decode[service.LinkDTO](t, rec).OpenInNewTab; got == nil || *got {
		t.Fatalf("openInNewTab 应为 false，实际 %#v", got)
	}

	// 字段缺失时保留原值。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"title": "改名"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch title: %d %s", rec.Code, rec.Body)
	}
	if got := decode[service.LinkDTO](t, rec).OpenInNewTab; got == nil || *got {
		t.Fatalf("省略 openInNewTab 时应保留 false，实际 %#v", got)
	}

	// 设为新标签页。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"openInNewTab": true},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch true: %d %s", rec.Code, rec.Body)
	}
	if got := decode[service.LinkDTO](t, rec).OpenInNewTab; got == nil || !*got {
		t.Fatalf("openInNewTab 应为 true，实际 %#v", got)
	}

	// 显式 null 恢复为跟随全局设置。
	rec = do(t, h, "PATCH", patchPath, reqOpts{
		cookie: cookie, origin: "http://example.com",
		body: map[string]any{"openInNewTab": nil},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch null: %d %s", rec.Code, rec.Body)
	}
	if got := decode[service.LinkDTO](t, rec).OpenInNewTab; got != nil {
		t.Fatalf("openInNewTab 应恢复为 nil，实际 %#v", got)
	}
}

func TestHomeCacheScopeHeaders(t *testing.T) {
	api, h := newTestAPI(t)
	if err := api.Service.InitAdmin("admin", "nextnav123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	cookie := setupAdmin(t, api, false)

	for _, tc := range []struct {
		name    string
		options reqOpts
		scope   string
	}{
		{name: "访客", options: reqOpts{}, scope: "public"},
		{name: "管理员", options: reqOpts{cookie: cookie}, scope: "private"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := do(t, h, http.MethodGet, "/api/home", tc.options)
			if rec.Code != http.StatusOK {
				t.Fatalf("状态码 = %d，期望 200", rec.Code)
			}
			if got := rec.Header().Get("X-NextNav-Data-Scope"); got != tc.scope {
				t.Fatalf("缓存范围 = %q，期望 %q", got, tc.scope)
			}
			if tc.scope == "private" {
				if got := rec.Header().Get("X-NextNav-Session-Expires-At"); got == "" {
					t.Fatal("私有首页缺少会话到期时间")
				}
			}
			if got := rec.Header().Get("Cache-Control"); got != "private, no-cache" {
				t.Fatalf("Cache-Control = %q", got)
			}
			if got := rec.Header().Values("Vary"); len(got) != 1 || got[0] != "Cookie" {
				t.Fatalf("Vary = %v，期望 Cookie", got)
			}
		})
	}
}

func TestRequireLoginHidesHomeFromGuests(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, true)

	requireLogin := true
	if _, err := api.Service.UpdateSettings(service.UpdateSettingsInput{RequireLogin: &requireLogin}); err != nil {
		t.Fatalf("enable require login: %v", err)
	}

	rec := do(t, h, "GET", "/api/home", reqOpts{})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("guest home: got %d %s", rec.Code, rec.Body)
	}
	if got := decode[httpx.ErrorBody](t, rec).Error.Code; got != "login_required" {
		t.Fatalf("error code = %q，期望 login_required", got)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("guest home Cache-Control = %q，期望 no-store", cc)
	}

	rec = do(t, h, "GET", "/api/categories", reqOpts{})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("guest categories: got %d", rec.Code)
	}

	rec = do(t, h, "GET", "/api/home", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("admin home: got %d %s", rec.Code, rec.Body)
	}
}

func TestUpdateAppearanceSettingsAPI(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	rec := do(t, h, "PATCH", "/api/settings/appearance", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"defaultTheme": "neon"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid theme: got %d %s", rec.Code, rec.Body)
	}

	rec = do(t, h, "PATCH", "/api/settings/appearance", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"logoMode": "banner"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid logo mode: got %d %s", rec.Code, rec.Body)
	}

	rec = do(t, h, "PATCH", "/api/settings/appearance", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"logoMode": service.LogoModeImage},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("image logo without upload: got %d %s", rec.Code, rec.Body)
	}

	rec = do(t, h, "PATCH", "/api/settings/appearance", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{
			"defaultTheme":         "dark",
			"logoMode":             service.LogoModeTextOnly,
			"logoText":             "阿蛮导航",
			"cardDensity":          "compact",
			"sidebarWidth":         "narrow",
			"categoryInitialState": "collapsed",
			"categoryAccordion":    true,
			"searchEnabled":        false,
			"searchEngines": []map[string]string{
				{"name": "示例", "url": "https://example.com/?q="},
			},
			"searchEngine": 1,
			"announcement": " 内部导航  仅限办公网访问 ",
			"footerText":   "版权所有",
			"customCss":    ".nav-card { opacity: 0.9; }",
			"customHeader": "<div class=\"banner\">顶部</div>",
			"customFooter": "<p>底部</p>",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update appearance: got %d %s", rec.Code, rec.Body)
	}
	appearance := decode[struct {
		Appearance service.AppearanceSettingsDTO `json:"appearance"`
	}](t, rec).Appearance
	if appearance.DefaultTheme != service.ThemeDark || appearance.CardDensity != service.CardDensityCompact {
		t.Errorf("外观设置未写入: %+v", appearance)
	}
	if appearance.LogoMode != service.LogoModeTextOnly {
		t.Errorf("Logo 展示方式未写入: %q", appearance.LogoMode)
	}
	if appearance.LogoText != "阿蛮导航" {
		t.Errorf("标识文字未写入: %q", appearance.LogoText)
	}
	if appearance.SidebarWidth != service.SidebarWidthNarrow {
		t.Errorf("侧边栏宽度未写入: %q", appearance.SidebarWidth)
	}
	if appearance.CategoryInitialState != service.CategoryInitialStateCollapsed || !appearance.CategoryAccordion {
		t.Errorf("分类展开配置未写入: %+v", appearance)
	}
	if appearance.SearchEnabled || appearance.SearchEngine != 1 || len(appearance.SearchEngines) != 1 {
		t.Errorf("搜索设置未写入: %+v", appearance)
	}
	if appearance.Announcement != "内部导航 仅限办公网访问" || appearance.FooterText != "版权所有" {
		t.Errorf("公告与页脚未写入: %q / %q", appearance.Announcement, appearance.FooterText)
	}
	if appearance.CustomCSS == "" {
		t.Errorf("自定义样式未写入: %q", appearance.CustomCSS)
	}
	if appearance.CustomHeader == "" || appearance.CustomFooter == "" {
		t.Errorf("自定义页头页脚未写入: %q / %q", appearance.CustomHeader, appearance.CustomFooter)
	}

	fetched := decode[struct {
		Appearance service.AppearanceSettingsDTO `json:"appearance"`
	}](t, do(t, h, "GET", "/api/settings/appearance", reqOpts{cookie: cookie})).Appearance
	if fetched.DefaultTheme != appearance.DefaultTheme || fetched.SidebarWidth != appearance.SidebarWidth {
		t.Errorf("读取外观设置不一致: %+v", fetched)
	}

	// 公开基础设置只返回基础字段，外观字段由首页数据与管理端外观接口提供。
	basicRec := do(t, h, "GET", "/api/settings", reqOpts{})
	basic := decode[struct {
		Site service.BasicSettingsDTO `json:"site"`
	}](t, basicRec).Site
	if basic.Name != "NextNav" || basic.RequireLogin {
		t.Errorf("基础设置异常: %+v", basic)
	}
	basicKeys := decode[struct {
		Site map[string]json.RawMessage `json:"site"`
	}](t, basicRec).Site
	for _, key := range []string{"defaultTheme", "customCss", "mobileLayout", "logoMode", "searchEngines"} {
		if _, ok := basicKeys[key]; ok {
			t.Errorf("基础设置不应包含外观字段 %q", key)
		}
	}

	public := decode[struct {
		Site service.PublicSiteDTO `json:"site"`
	}](t, do(t, h, "GET", "/api/home", reqOpts{})).Site
	if public.DefaultTheme != service.ThemeDark || public.CardDensity != service.CardDensityCompact {
		t.Errorf("首页数据未反映外观: %+v", public)
	}
	if public.SidebarWidth != service.SidebarWidthNarrow {
		t.Errorf("首页数据未反映侧边栏宽度: %q", public.SidebarWidth)
	}
	if public.CustomHeader == "" || public.CustomFooter == "" {
		t.Errorf("首页数据未反映自定义页头页脚: %q / %q", public.CustomHeader, public.CustomFooter)
	}
	if public.LogoMode != service.LogoModeTextOnly {
		t.Errorf("首页数据未反映 Logo 展示方式: %q", public.LogoMode)
	}
	if public.LogoText != "阿蛮导航" || public.Name != "NextNav" {
		t.Errorf("标识文字未独立于站点标题: 标题 %q，标识 %q", public.Name, public.LogoText)
	}

	// 基础设置接口不再接收外观字段。
	if rec := do(t, h, "PATCH", "/api/settings", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]any{"defaultTheme": "light"},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("basic settings should reject appearance field: got %d %s", rec.Code, rec.Body)
	}
	if got := api.Service.GetAppearanceSettings().DefaultTheme; got != service.ThemeDark {
		t.Errorf("基础设置不应修改外观: 主题 %q", got)
	}
}

func TestIndexInjectsSiteMeta(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := service.New(st)
	for key, value := range map[string]string{
		"site.name":          "A & B",
		"site.subtitle":      "常用导航",
		"site.description":   "常用\"导航\"站点",
		"site.default_theme": "dark",
		"site.logo_path":     "icons/asset/ab/cd/logo.png",
	} {
		if err := svc.Store().SetSetting(key, value); err != nil {
			t.Fatalf("set %s: %v", key, err)
		}
	}

	mockFS := fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte(
		`<!doctype html><html lang="zh-CN" data-theme="light"><head>` +
			`<meta name="description" content="" />` +
			`<title>NextNav</title>` +
			`<link rel="icon" type="image/svg+xml" href="/favicon.svg" />` +
			`<link rel="apple-touch-icon" href="/apple-touch-icon.png" /></head><body></body></html>`)},
	}
	h := NewRouter(NewAPI(svc, mockFS))

	rec := do(t, h, "GET", "/", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("index: %d", rec.Code)
	}
	body := rec.Body.String()
	if !strings.Contains(body, `<title>A &amp; B - 常用导航</title>`) {
		t.Fatalf("入口未注入站点标题: %s", body)
	}
	if !strings.Contains(body, `<meta name="description" content="常用&#34;导航&#34;站点" />`) {
		t.Fatalf("入口未注入站点描述: %s", body)
	}
	if !strings.Contains(body, `data-default-theme="dark"`) {
		t.Fatalf("入口未注入默认主题: %s", body)
	}
	if !strings.Contains(body, `<link rel="icon" href="/icons/asset/ab/cd/logo.png" />`) {
		t.Fatalf("入口未注入站点图标: %s", body)
	}
	if strings.Contains(body, "apple-touch-icon.png") {
		t.Fatalf("默认触摸图标未被替换: %s", body)
	}
}

func TestMeReturnsCookieSessionExpiry(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)
	before := time.Now().Add(29 * 24 * time.Hour).UnixMilli()

	rec := do(t, h, http.MethodGet, "/api/me", reqOpts{cookie: cookie})
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d，期望 200", rec.Code)
	}
	response := decode[struct {
		Auth      string `json:"auth"`
		ExpiresAt int64  `json:"expiresAt"`
	}](t, rec)
	if response.Auth != "admin" {
		t.Fatalf("身份 = %q，期望 admin", response.Auth)
	}
	if response.ExpiresAt < before || response.ExpiresAt > time.Now().Add(30*24*time.Hour).UnixMilli()+1 {
		t.Fatalf("会话到期时间超出预期: %d", response.ExpiresAt)
	}
	if got := rec.Header().Get("X-NextNav-Data-Scope"); got != "private" {
		t.Fatalf("缓存范围 = %q，期望 private", got)
	}
	if got := rec.Header().Get("X-NextNav-Session-Expires-At"); got != strconv.FormatInt(response.ExpiresAt, 10) {
		t.Fatalf("会话到期头 = %q，期望 %d", got, response.ExpiresAt)
	}
}

func TestLoginReturnsSessionExpiry(t *testing.T) {
	api, h := newTestAPI(t)
	if err := api.Service.InitAdmin("admin", "nextnav123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	rec := do(t, h, http.MethodPost, "/api/login", reqOpts{
		body: map[string]string{"username": "admin", "password": "nextnav123"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d，期望 200", rec.Code)
	}
	response := decode[struct {
		ExpiresAt int64 `json:"expiresAt"`
	}](t, rec)
	if response.ExpiresAt <= time.Now().UnixMilli() {
		t.Fatalf("会话到期时间无效: %d", response.ExpiresAt)
	}
	if response.ExpiresAt%1000 != 0 {
		t.Fatalf("会话到期时间应与 Cookie 精度一致: %d", response.ExpiresAt)
	}
}

func TestPasswordChangeReturnsSessionExpiry(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	rec := do(t, h, http.MethodPost, "/api/settings/account", reqOpts{
		cookie:    cookie,
		origin:    "http://example.com",
		fetchSite: "same-origin",
		body: map[string]string{
			"currentPassword": "nextnav123",
			"newPassword":     "changedpass123",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d，期望 200", rec.Code)
	}
	response := decode[struct {
		ExpiresAt int64 `json:"expiresAt"`
	}](t, rec)
	if response.ExpiresAt <= time.Now().UnixMilli() {
		t.Fatalf("会话到期时间无效: %d", response.ExpiresAt)
	}
	if got := rec.Header().Get("X-NextNav-Session-Expires-At"); got != "" {
		t.Fatalf("改密响应不应包含缓存会话到期头: %q", got)
	}
}

func TestFaviconAccessPolicyMatchesDomains(t *testing.T) {
	policy := newFaviconAccessPolicy(" Nav.Example.com, *.Example.org, *, invalid.example/path ")
	if !policy.allowsHost("nav.example.com") {
		t.Fatal("exact domain should match")
	}
	if !policy.allowsHost("www.example.org") || !policy.allowsHost("example.org") {
		t.Fatal("wildcard domain should match apex and subdomains")
	}
	if !policy.allowsHost("any.example.net") {
		t.Fatal("wildcard * should match any domain")
	}
}

func TestFaviconAccessPolicyWithoutWildcard(t *testing.T) {
	policy := newFaviconAccessPolicy("example.com,*.example.org")
	if !policy.allowsHost("EXAMPLE.COM.") {
		t.Fatal("domain matching should ignore case and trailing dot")
	}
	if policy.allowsHost("sub.example.com") {
		t.Fatal("exact domain should not match subdomains")
	}
	if policy.allowsHost("example.com.evil.com") {
		t.Fatal("lookalike domain should not match")
	}
	if !policy.allowsHost("sub.example.org") {
		t.Fatal("wildcard domain should match subdomains")
	}
}

func TestFaviconAccessPolicyAcceptsLineSeparatedDomains(t *testing.T) {
	policy := newFaviconAccessPolicy("nav.example.com\n*.example.org\r\nfoo.example.net")
	if !policy.allowsHost("nav.example.com") || !policy.allowsHost("app.example.org") || !policy.allowsHost("foo.example.net") {
		t.Fatal("line-separated domains should be parsed")
	}
}

func TestFaviconAccessMiddleware(t *testing.T) {
	tests := []struct {
		name      string
		remote    string
		host      string
		referer   string
		origin    string
		fetchSite string
		xff       string
		want      int
	}{
		{name: "allowed referer", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "https://nav.example.com/page", want: http.StatusNoContent},
		{name: "allowed referer with port", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "http://nav.example.com:8080/page", want: http.StatusNoContent},
		{name: "allowed wildcard subdomain", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "https://app.example.org/page", want: http.StatusNoContent},
		{name: "allowed origin", remote: "203.0.113.10:1234", host: "nav.example.com", origin: "https://nav.example.com", want: http.StatusNoContent},
		{name: "same origin without referer", remote: "203.0.113.10:1234", host: "nav.example.com", fetchSite: "same-origin", want: http.StatusNoContent},
		{name: "disallowed referer", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "https://evil.example/page", want: http.StatusForbidden},
		{name: "lookalike referer", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "https://nav.example.com.evil.example/page", want: http.StatusForbidden},
		{name: "missing source with allowed host", remote: "203.0.113.10:1234", host: "nav.example.com", want: http.StatusNoContent},
		{name: "cross site without referer with allowed host", remote: "203.0.113.10:1234", host: "nav.example.com", fetchSite: "cross-site", want: http.StatusNoContent},
		{name: "malformed referer", remote: "203.0.113.10:1234", host: "nav.example.com", referer: "://bad", want: http.StatusForbidden},
		{name: "loopback ip with allowed host", remote: "127.0.0.1:1234", host: "nav.example.com", want: http.StatusNoContent},
		{name: "private ip with allowed host", remote: "192.168.1.20:1234", host: "nav.example.com", want: http.StatusNoContent},
		{name: "spoofed forwarded private ip with allowed host", remote: "10.0.0.2:1234", host: "nav.example.com", xff: "192.168.1.20", want: http.StatusNoContent},
		{name: "proxy forwarded public client with allowed host", remote: "127.0.0.1:1234", host: "nav.example.com", xff: "203.0.113.10", want: http.StatusNoContent},
		{name: "missing source with foreign host", remote: "203.0.113.10:1234", host: "other.example", want: http.StatusForbidden},
		{name: "cross site with foreign host", remote: "203.0.113.10:1234", host: "other.example", fetchSite: "cross-site", want: http.StatusForbidden},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			api, _ := newTestAPIWithFaviconDomains(t, "nav.example.com,*.example.org")
			called := false
			h := api.faviconAccess(func(w http.ResponseWriter, _ *http.Request) {
				called = true
				w.WriteHeader(http.StatusNoContent)
			})
			req := httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
			req.Host = tt.host
			req.RemoteAddr = tt.remote
			if tt.referer != "" {
				req.Header.Set("Referer", tt.referer)
			}
			if tt.origin != "" {
				req.Header.Set("Origin", tt.origin)
			}
			if tt.fetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", tt.fetchSite)
			}
			if tt.xff != "" {
				req.Header.Set("X-Forwarded-For", tt.xff)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d", rec.Code, tt.want)
			}
			if called != (tt.want == http.StatusNoContent) {
				t.Fatalf("next called = %v", called)
			}
		})
	}
}

func TestFaviconAccessEmptyPolicyAllowsSameHost(t *testing.T) {
	api, _ := newTestAPIWithFaviconDomains(t, "")
	h := api.faviconAccess(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	tests := []struct {
		name      string
		host      string
		referer   string
		fetchSite string
		want      int
	}{
		{name: "same host", host: "test.com:5173", referer: "http://test.com:5173/page", want: http.StatusNoContent},
		{name: "same host with port", host: "test.com", referer: "https://test.com/", want: http.StatusNoContent},
		{name: "foreign referer", host: "test.com:5173", referer: "https://evil.example/", want: http.StatusForbidden},
		{name: "same origin header", host: "test.com:5173", fetchSite: "same-origin", want: http.StatusNoContent},
		{name: "no source", host: "test.com:5173", want: http.StatusNoContent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
			req.Host = tt.host
			req.RemoteAddr = "127.0.0.1:1234"
			if tt.referer != "" {
				req.Header.Set("Referer", tt.referer)
			}
			if tt.fetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", tt.fetchSite)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d", rec.Code, tt.want)
			}
		})
	}
}

func TestFaviconAccessWildcardAllowsMissingSource(t *testing.T) {
	api, _ := newTestAPIWithFaviconDomains(t, "*")
	h := api.faviconAccess(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	req := httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
	req.RemoteAddr = "203.0.113.10:1234"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNoContent)
	}
}

func TestFaviconRouteEnforcesAccess(t *testing.T) {
	api, h := newTestAPIWithFaviconDomains(t, "nav.example.com")
	seedFaviconCache(t, api, "example.com", dummyPNG)

	req := httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
	req.RemoteAddr = "203.0.113.10:1234"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("public request without source: status = %d, want 403", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("denied response should not be cached")
	}

	req = httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("loopback request without source: status = %d, want 403", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
	req.RemoteAddr = "203.0.113.10:1234"
	req.Header.Set("Referer", "https://nav.example.com/")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("allowed request: status = %d, want 200", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != "private, max-age=86400" {
		t.Fatalf("favicon response should use private caching")
	}
	vary := strings.Join(rec.Header().Values("Vary"), ",")
	for _, header := range []string{"Referer", "Origin", "Sec-Fetch-Site"} {
		if !strings.Contains(vary, header) {
			t.Fatalf("Vary should include %s, got %q", header, vary)
		}
	}
}

func TestFaviconAccessFollowsRuntimeSettings(t *testing.T) {
	api, h := newTestAPIWithFaviconDomains(t, "nav.example.com")
	seedFaviconCache(t, api, "example.com", dummyPNG)

	requestStatus := func(referer string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/favicon/example.com.png", nil)
		req.RemoteAddr = "203.0.113.10:1234"
		if referer != "" {
			req.Header.Set("Referer", referer)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	if got := requestStatus("https://nav.example.com/"); got != http.StatusOK {
		t.Fatalf("old domain status = %d, want 200", got)
	}
	if got := requestStatus("https://new.example.com/"); got != http.StatusForbidden {
		t.Fatalf("new domain status = %d, want 403", got)
	}

	domains := "new.example.com"
	if _, err := api.Service.UpdateFetchSettings(service.UpdateFetchSettingsInput{FaviconAllowedDomains: &domains}); err != nil {
		t.Fatalf("update favicon allowed domains: %v", err)
	}

	if got := requestStatus("https://nav.example.com/"); got != http.StatusForbidden {
		t.Fatalf("old domain status after update = %d, want 403", got)
	}
	if got := requestStatus("https://new.example.com/"); got != http.StatusOK {
		t.Fatalf("new domain status after update = %d, want 200", got)
	}
}

func TestHealthEndpointReportsDatabaseState(t *testing.T) {
	_, h := newTestAPI(t)
	rec := do(t, h, "GET", "/api/health", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("health: %d %s", rec.Code, rec.Body)
	}
	body := decode[map[string]string](t, rec)
	if body["status"] != "ok" {
		t.Fatalf("health status = %q, want ok", body["status"])
	}
}

func TestUnknownAPIPathReturnsJSON404(t *testing.T) {
	_, h := newTestAPI(t)
	rec := do(t, h, "GET", "/api/does-not-exist", reqOpts{})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown api path status = %d, want 404", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("unknown api path content-type = %q, want JSON", ct)
	}
	if strings.Contains(rec.Body.String(), "<!doctype") {
		t.Fatalf("unknown api path fell through to SPA shell: %s", rec.Body)
	}
}

// 全站响应禁止被 iframe 嵌套，避免管理端被点击劫持。
func TestSecurityHeadersApplied(t *testing.T) {
	_, h := newTestAPI(t)
	rec := do(t, h, "GET", "/", reqOpts{})
	if rec.Code != http.StatusOK {
		t.Fatalf("index: %d %s", rec.Code, rec.Body)
	}
	if got := rec.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("X-Frame-Options = %q, want DENY", got)
	}
	if got := rec.Header().Get("Content-Security-Policy"); !strings.Contains(got, "frame-ancestors 'none'") {
		t.Fatalf("Content-Security-Policy = %q, want frame-ancestors 'none'", got)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "strict-origin-when-cross-origin" {
		t.Fatalf("Referrer-Policy = %q", got)
	}
}

// 导入含 javascript: 链接的备份必须整份拒绝，不能落库。
func TestBackupImportRejectsInvalidURL(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	data := store.BackupData{
		Version:    1,
		Categories: []store.BackupCategory{{ID: 1, Name: "备份分类"}},
		Links: []store.BackupLink{{
			CategoryID: 1,
			Title:      "脚本链接",
			URL:        "javascript:alert(document.domain)",
		}},
	}
	rec := do(t, h, "POST", "/api/backup/import", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin", body: data,
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("import invalid url: %d %s", rec.Code, rec.Body)
	}
	body := decode[httpx.ErrorBody](t, rec)
	if body.Error.Code != "invalid_backup" {
		t.Fatalf("error code = %q, want invalid_backup", body.Error.Code)
	}
	if !strings.Contains(body.Error.Message, "http://") {
		t.Fatalf("message should explain the allowed schemes, got %q", body.Error.Message)
	}
}

func TestUpdateAccountRejectsShortPassword(t *testing.T) {
	api, h := newTestAPI(t)
	cookie := setupAdmin(t, api, false)

	rec := do(t, h, "POST", "/api/settings/account", reqOpts{
		cookie: cookie, origin: "http://example.com", fetchSite: "same-origin",
		body: map[string]string{
			"currentPassword": "nextnav123",
			"newPassword":     "short",
		},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("weak password: %d %s", rec.Code, rec.Body)
	}
	if field := decode[httpx.ErrorBody](t, rec).Error.Field; field != "newPassword" {
		t.Fatalf("error field = %q, want newPassword", field)
	}
}
