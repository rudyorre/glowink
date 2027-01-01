package ui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestHandlerSPAAndAPI404(t *testing.T) {
	h := Handler()

	// Root serves index.html.
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/", nil))
	if rr.Code != http.StatusOK || !strings.Contains(rr.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("GET / = %d %q", rr.Code, rr.Header().Get("Content-Type"))
	}

	// Non-API unknown route falls back to index.html.
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/notes/README.md", nil))
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), "<html") {
		t.Fatalf("SPA fallback failed: %d", rr.Code)
	}

	// .gitkeep is never served.
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/.gitkeep", nil))
	if rr.Code != http.StatusNotFound {
		t.Fatalf("GET /.gitkeep = %d, want 404", rr.Code)
	}

	// Unknown /api/* route returns JSON 404.
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/missing", nil))
	if rr.Code != http.StatusNotFound || !strings.Contains(rr.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("GET /api/missing = %d %q", rr.Code, rr.Header().Get("Content-Type"))
	}
}

func TestHandlerPWAAssetHeaders(t *testing.T) {
	h := newHandler(fstest.MapFS{
		"index.html":           {Data: []byte("<!doctype html><html></html>")},
		"manifest.webmanifest": {Data: []byte(`{"name":"glowink"}`)},
		"apple-touch-icon.png": {Data: []byte("\x89PNG\r\n\x1a\n")},
		"icon-192.png":         {Data: []byte("\x89PNG\r\n\x1a\n")},
		"icon-512.png":         {Data: []byte("\x89PNG\r\n\x1a\n")},
		"assets/app-abc.js":    {Data: []byte("console.log('ok');")},
	})

	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil))
	if rr.Code != http.StatusOK {
		t.Fatalf("GET /manifest.webmanifest = %d", rr.Code)
	}
	if got := rr.Header().Get("Content-Type"); !strings.HasPrefix(got, "application/manifest+json") {
		t.Fatalf("manifest Content-Type = %q, want application/manifest+json", got)
	}
	if got := rr.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("manifest Cache-Control = %q, want no-cache", got)
	}

	for _, iconPath := range []string{"/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"} {
		rr = httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, iconPath, nil))
		if rr.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", iconPath, rr.Code)
		}
		if got := rr.Header().Get("Content-Type"); got != "image/png" {
			t.Fatalf("%s Content-Type = %q, want image/png", iconPath, got)
		}
		if got := rr.Header().Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("%s Cache-Control = %q, want no-cache", iconPath, got)
		}
	}

	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/assets/app-abc.js", nil))
	if got := rr.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Fatalf("hashed asset Cache-Control = %q", got)
	}
}
