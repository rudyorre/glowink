package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func boolPtr(b bool) *bool { return &b }

func TestGenerateAndHashAPIToken(t *testing.T) {
	plain, hash, err := GenerateAPIToken()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(plain, TokenPrefix) || len(plain) < 40 {
		t.Fatalf("unexpected generated token format: %q", plain)
	}
	if !strings.HasPrefix(hash, "sha256$") || len(hash) != len("sha256$")+64 {
		t.Fatalf("unexpected token hash format: %q", hash)
	}
	gotHash, err := HashAPIToken(plain)
	if err != nil || gotHash != hash {
		t.Fatalf("HashAPIToken mismatch: got=%q want=%q err=%v", gotHash, hash, err)
	}
	if _, err := HashAPIToken(""); err == nil {
		t.Fatal("expected error for empty token")
	}
	if _, err := HashAPIToken(" leading-space"); err == nil {
		t.Fatal("expected error for padded token")
	}
}

func TestLoadTokensFileAndValidation(t *testing.T) {
	_, hash, err := GenerateAPIToken()
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()

	// Supports {"tokens": [...]} wrapper.
	objPath := filepath.Join(dir, "tokens.json")
	objJSON := `{"tokens":[{"name":"agent-1","hash":"` + hash + `","access":"read","allow":["Projects/"],"deny":["Projects/Secret/**"]}]}`
	if err := os.WriteFile(objPath, []byte(objJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := LoadTokensFile(objPath)
	if err != nil || len(loaded) != 1 || loaded[0].Name != "agent-1" {
		t.Fatalf("LoadTokensFile(object) = %+v, err=%v", loaded, err)
	}

	// Supports bare JSON array [...].
	arrPath := filepath.Join(dir, "tokens-arr.json")
	arrJSON := `[{"name":"agent-2","hash":"` + hash + `"}]`
	if err := os.WriteFile(arrPath, []byte(arrJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err = LoadTokensFile(arrPath)
	if err != nil || len(loaded) != 1 || loaded[0].Name != "agent-2" {
		t.Fatalf("LoadTokensFile(array) = %+v, err=%v", loaded, err)
	}

	// Rejects malformed configs fail-closed.
	badConfigs := []struct {
		label string
		cfgs  []TokenConfig
	}{
		{"empty name", []TokenConfig{{Name: "", Hash: hash}}},
		{"duplicate name", []TokenConfig{{Name: "Bot", Hash: hash}, {Name: "bot", Hash: hash}}},
		{"bad hash", []TokenConfig{{Name: "a", Hash: "md5$1234"}}},
		{"bad access", []TokenConfig{{Name: "a", Hash: hash, Access: "admin"}}},
		{"dotdot glob", []TokenConfig{{Name: "a", Hash: hash, Allow: []string{"../Private/**"}}}},
		{"backslash glob", []TokenConfig{{Name: "a", Hash: hash, Allow: []string{`Projects\**`}}}},
		{"malformed bracket glob", []TokenConfig{{Name: "a", Hash: hash, Allow: []string{"Projects/[unclosed"}}}},
		{"bad expiresAt", []TokenConfig{{Name: "a", Hash: hash, ExpiresAt: "not-a-date"}}},
	}
	for _, tc := range badConfigs {
		t.Run(tc.label, func(t *testing.T) {
			if _, err := New(Config{APITokens: tc.cfgs}); err == nil {
				t.Fatalf("expected New() error for %s", tc.label)
			}
		})
	}
}

func TestTokenScopePathAndFrontmatterEvaluation(t *testing.T) {
	_, hash, _ := GenerateAPIToken()
	compiled, err := compileTokens([]TokenConfig{
		{
			Name:  "scoped",
			Hash:  hash,
			Allow: []string{"Projects/", "README.md", "Docs/**/*.md"},
			Deny:  []string{"Projects/Secret/**", "**/private-*.md"},
		},
		{
			Name:               "ignore-fm",
			Hash:               hash,
			RespectFrontmatter: boolPtr(false),
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	scope := compiled[0].scope

	pathCases := []struct {
		path string
		want bool
	}{
		{"Projects/Spec.md", true},
		{"Projects/Sub/Deep/Note.md", true},
		{"Projects", true},
		{"README.md", true},
		{"Docs/Guide.md", true},
		{"Docs/A/B/Guide.md", true},
		{"Docs/A/image.png", false},
		{"Projects/Secret/Classified.md", false},
		{"Projects/Secret", false},
		{"Projects/Sub/private-keys.md", false},
		{"Private/Diary.md", false},
		{"Other.md", false},
		{"", false},
	}
	for _, tc := range pathCases {
		if got := scope.AllowPath(tc.path); got != tc.want {
			t.Errorf("AllowPath(%q) = %t, want %t", tc.path, got, tc.want)
		}
	}

	fmCases := []struct {
		label string
		fm    map[string]any
		want  bool
	}{
		{"empty", nil, true},
		{"public note", map[string]any{"tags": []any{"work"}, "private": false, "agent": true}, true},
		{"private bool true", map[string]any{"private": true}, false},
		{"private string true", map[string]any{"Private": "true"}, false},
		{"agent bool false", map[string]any{"agent": false}, false},
		{"agent string false", map[string]any{"Agent": "false"}, false},
		{"agent string none", map[string]any{"agent": "none"}, false},
		{"agent string deny", map[string]any{"agent": "deny"}, false},
	}
	for _, tc := range fmCases {
		if got := scope.AllowFrontmatter(tc.fm); got != tc.want {
			t.Errorf("AllowFrontmatter(%s) = %t, want %t", tc.label, got, tc.want)
		}
	}

	if !compiled[1].scope.AllowFrontmatter(map[string]any{"private": true, "agent": false}) {
		t.Error("expected RespectFrontmatter=false token to ignore frontmatter opt-outs")
	}

	if !scope.MayContainAllowed("Projects") || !scope.MayContainAllowed("Docs") || !scope.MayContainAllowed("") {
		t.Error("expected Projects, Docs, and root (via README.md) to be allowed prefixes")
	}
	if scope.MayContainAllowed("Projects/Secret") || scope.MayContainAllowed("Work") {
		t.Error("expected Projects/Secret and Work to be excluded prefixes")
	}
}

func TestBearerTokenAuthenticationExpiryAndReadOnlyMiddleware(t *testing.T) {
	readTok, readHash, _ := GenerateAPIToken()
	rwTok, rwHash, _ := GenerateAPIToken()
	expTok, expHash, _ := GenerateAPIToken()
	pinHash, _ := HashPIN("123456")

	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	mgr, err := New(Config{
		AllowedEmails: []string{"rudyorre@gmail.com"},
		PinHash:       pinHash,
		APITokens: []TokenConfig{
			{Name: "reader", Hash: readHash, Access: AccessRead, Allow: []string{"Projects/**"}},
			{Name: "writer", Hash: rwHash, Access: AccessReadWrite, Allow: []string{"Projects/**"}},
			{Name: "temp", Hash: expHash, Access: AccessRead, ExpiresAt: now.Add(time.Hour).Format(time.RFC3339)},
		},
		SessionSecret: []byte("bearer-test-session-secret-32byt"),
		Now:           func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if !mgr.Methods().Token || !mgr.AnyMethodConfigured() || !mgr.AuthRequired() {
		t.Fatalf("unexpected manager state: methods=%+v required=%t", mgr.Methods(), mgr.AuthRequired())
	}

	// Valid Bearer token (case-insensitive scheme) authenticates and surfaces scope in /api/auth/status.
	statusReq := httptest.NewRequest(http.MethodGet, "http://vault.test/api/auth/status", nil)
	statusReq.Header.Set("Authorization", "bearer "+readTok)
	rr := httptest.NewRecorder()
	mgr.HandleStatus(rr, statusReq)
	var st Status
	if err := json.Unmarshal(rr.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if !st.Authenticated || st.User == nil || st.User.Method != "token" || st.User.Name != "reader" || st.User.Scope == nil {
		t.Fatalf("unexpected status for Bearer token: %+v", st)
	}
	if st.User.Scope.Access != AccessRead || !st.User.Scope.RespectFrontmatter {
		t.Fatalf("unexpected scope in status: %+v", st.User.Scope)
	}

	// Invalid Bearer token fails closed even if a valid session cookie is also attached.
	loginReq := httptest.NewRequest(http.MethodPost, "http://vault.test/api/auth/pin", strings.NewReader(`{"pin":"123456"}`))
	loginReq.Header.Set("Origin", "http://vault.test")
	loginRR := httptest.NewRecorder()
	mgr.HandlePINLogin(loginRR, loginReq)
	cookie := loginRR.Result().Cookies()[0]

	badBearerWithCookie := httptest.NewRequest(http.MethodGet, "http://vault.test/api/tree", nil)
	badBearerWithCookie.AddCookie(cookie)
	badBearerWithCookie.Header.Set("Authorization", "Bearer glk_invalid_token_value")
	if _, ok := mgr.Authenticate(badBearerWithCookie); ok {
		t.Fatal("invalid Bearer token must fail closed even when session cookie is present")
	}

	// Expiring token succeeds before expiry and fails at/after expiry.
	expReq := httptest.NewRequest(http.MethodGet, "http://vault.test/api/tree", nil)
	expReq.Header.Set("Authorization", "Bearer "+expTok)
	if _, ok := mgr.Authenticate(expReq); !ok {
		t.Fatal("expected non-expired token to authenticate")
	}
	now = now.Add(time.Hour)
	if _, ok := mgr.Authenticate(expReq); ok {
		t.Fatal("expected expired token to be rejected")
	}

	// RequireAPIAuth enforces read-only scope (403) and bypasses cookie CSRF for read-write tokens.
	handler := mgr.RequireAPIAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ScopeFromContext(r.Context()) == nil {
			t.Error("expected TokenScope in request context")
		}
		w.WriteHeader(http.StatusOK)
	}))

	// Read-only token GET succeeds; PUT returns 403 insufficient_scope.
	getReq := httptest.NewRequest(http.MethodGet, "http://vault.test/api/tree", nil)
	getReq.Header.Set("Authorization", "Bearer "+readTok)
	rr = httptest.NewRecorder()
	handler.ServeHTTP(rr, getReq)
	if rr.Code != http.StatusOK {
		t.Fatalf("read token GET = %d, want 200", rr.Code)
	}

	putReadReq := httptest.NewRequest(http.MethodPut, "http://vault.test/api/note?path=Projects/A.md", strings.NewReader(`{"content":"x"}`))
	putReadReq.Header.Set("Authorization", "Bearer "+readTok)
	rr = httptest.NewRecorder()
	handler.ServeHTTP(rr, putReadReq)
	if rr.Code != http.StatusForbidden {
		t.Fatalf("read token PUT = %d, want 403", rr.Code)
	}

	// Read-write token PUT succeeds even with cross-origin headers (no cookie CSRF).
	putRWReq := httptest.NewRequest(http.MethodPut, "http://vault.test/api/note?path=Projects/A.md", strings.NewReader(`{"content":"x"}`))
	putRWReq.Header.Set("Authorization", "Bearer "+rwTok)
	putRWReq.Header.Set("Origin", "https://agent.example")
	putRWReq.Header.Set("Sec-Fetch-Site", "cross-site")
	rr = httptest.NewRecorder()
	handler.ServeHTTP(rr, putRWReq)
	if rr.Code != http.StatusOK {
		t.Fatalf("read-write token PUT = %d, want 200", rr.Code)
	}

	// Invalid Bearer token also fails closed in --insecure-no-auth mode.
	noAuthMgr, err := New(Config{
		InsecureNoAuth: true,
		APITokens:      []TokenConfig{{Name: "reader", Hash: readHash, Access: AccessRead}},
	})
	if err != nil {
		t.Fatal(err)
	}
	badNoAuthReq := httptest.NewRequest(http.MethodGet, "http://vault.test/api/tree", nil)
	badNoAuthReq.Header.Set("Authorization", "Bearer glk_wrong")
	if _, ok := noAuthMgr.Authenticate(badNoAuthReq); ok {
		t.Fatal("invalid Bearer token must fail closed even when InsecureNoAuth is true")
	}
}
