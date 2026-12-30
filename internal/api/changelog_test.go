package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestChangelogEndpointParsesAndCachesGitHubReleases(t *testing.T) {
	var calls atomic.Int32
	gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[
			{
				"tag_name": "v0.1.0",
				"name": "v0.1.0",
				"html_url": "https://github.com/rudyorre/glowink/releases/tag/v0.1.0",
				"published_at": "2026-12-30T20:00:00Z",
				"draft": false,
				"body": "## What's Changed\n* feat: home screen and versioning by @rudyorre in https://github.com/rudyorre/glowink/pull/3\n* feat: teal glowink theme by @rudyorre in https://github.com/rudyorre/glowink/pull/2\n\n**Full Changelog**: https://github.com/rudyorre/glowink/commits/v0.1.0"
			},
			{
				"tag_name": "v0.2.0-draft",
				"name": "Draft",
				"draft": true,
				"body": "- ignored"
			}
		]`))
	}))
	defer gh.Close()

	srv, _ := setupTestServer(t, "")
	srv.SetVersion("v0.1.0")
	srv.changelog = newChangelogFetcher(gh.URL)

	// Config exposes injected version & repoUrl.
	cfgRes := httptest.NewRecorder()
	srv.ServeHTTP(cfgRes, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	if cfgRes.Code != http.StatusOK {
		t.Fatalf("GET /api/config = %d", cfgRes.Code)
	}
	var cfg map[string]any
	if err := json.Unmarshal(cfgRes.Body.Bytes(), &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg["version"] != "v0.1.0" || cfg["repoUrl"] != defaultRepoURL {
		t.Fatalf("unexpected version/repoUrl: %v %v", cfg["version"], cfg["repoUrl"])
	}

	// First changelog fetch hits mock GitHub server.
	rr1 := httptest.NewRecorder()
	srv.ServeHTTP(rr1, httptest.NewRequest(http.MethodGet, "/api/changelog", nil))
	if rr1.Code != http.StatusOK {
		t.Fatalf("GET /api/changelog = %d", rr1.Code)
	}
	var body changelogResponse
	if err := json.Unmarshal(rr1.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Releases) != 1 || body.Releases[0].Tag != "v0.1.0" {
		t.Fatalf("unexpected releases: %+v", body.Releases)
	}
	if len(body.Releases[0].Highlights) != 2 || body.Releases[0].Highlights[0] != "feat: home screen and versioning" {
		t.Fatalf("unexpected highlights: %+v", body.Releases[0].Highlights)
	}

	// Second call serves from cache without hitting GitHub again.
	rr2 := httptest.NewRecorder()
	srv.ServeHTTP(rr2, httptest.NewRequest(http.MethodGet, "/api/changelog", nil))
	if rr2.Code != http.StatusOK {
		t.Fatalf("cached GET /api/changelog = %d", rr2.Code)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 upstream GitHub call, got %d", calls.Load())
	}
}
