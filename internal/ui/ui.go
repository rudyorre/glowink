package ui

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var distFS embed.FS

// Handler serves the embedded SPA assets with index.html fallback for non-API routes.
func Handler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic("ui: failed to open embedded dist: " + err.Error())
	}
	return newHandler(sub)
}

func newHandler(sub fs.FS) http.Handler {
	fileServer := http.FileServerFS(sub)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"not found","code":"not_found"}`))
			return
		}

		clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if clean == "" || clean == "." {
			serveIndex(w, r, sub)
			return
		}
		if path.Base(clean) == ".gitkeep" {
			http.NotFound(w, r)
			return
		}

		info, err := fs.Stat(sub, clean)
		if err == nil && !info.IsDir() {
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				switch clean {
				case "index.html", "favicon.svg", "manifest.webmanifest",
					"apple-touch-icon.png", "icon-192.png", "icon-512.png":
					w.Header().Set("Cache-Control", "no-cache")
				}
			}
			if clean == "manifest.webmanifest" {
				// Avoid relying on host /etc/mime.types under X-Content-Type-Options: nosniff.
				w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
			}
			fileServer.ServeHTTP(w, r)
			return
		}

		// SPA client-side route fallback.
		serveIndex(w, r, sub)
	})
}

func serveIndex(w http.ResponseWriter, r *http.Request, sub fs.FS) {
	data, err := fs.ReadFile(sub, "index.html")
	if err != nil {
		http.Error(w, "ui not built", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
