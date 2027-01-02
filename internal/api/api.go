package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/rudyorre/glowink/internal/auth"
	"github.com/rudyorre/glowink/internal/git"
	"github.com/rudyorre/glowink/internal/index"
	"github.com/rudyorre/glowink/internal/vault"
)

const maxNoteBodyBytes int64 = 16 << 20 // 16 MiB

// Server wires the HTTP API contract, authentication middleware, and embedded SPA UI.
type Server struct {
	vault     *vault.Vault
	index     *index.Index
	auth      *auth.Manager
	git       *git.Client
	ui        http.Handler
	handler   http.Handler
	version   string
	changelog *changelogFetcher
	events    *eventHub
	autoSync  *autoSyncRunner
}

// New constructs a Server implementing docs/API_CONTRACT.md.
func New(v *vault.Vault, idx *index.Index, authMgr *auth.Manager, gitClient *git.Client, uiHandler http.Handler) *Server {
	s := &Server{
		vault:     v,
		index:     idx,
		auth:      authMgr,
		git:       gitClient,
		ui:        uiHandler,
		version:   "dev",
		changelog: newChangelogFetcher(defaultReleasesAPIURL),
		events:    newEventHub(idx.SyncIncrementalChanges),
	}
	s.autoSync = newAutoSyncRunner(s, v.ReadGitSyncConfig())

	mux := http.NewServeMux()

	// Health & Auth
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/auth/status", s.auth.HandleStatus)
	mux.HandleFunc("GET /api/auth/google/login", s.auth.HandleGoogleLogin)
	mux.HandleFunc("GET /api/auth/google/callback", s.auth.HandleGoogleCallback)
	mux.HandleFunc("POST /api/auth/pin", s.auth.HandlePINLogin)
	mux.HandleFunc("POST /api/auth/logout", s.auth.HandleLogout)

	// Vault Config, Events & Tree
	mux.HandleFunc("GET /api/config", s.handleConfig)
	mux.HandleFunc("PUT /api/fonts", s.handlePutFonts)
	mux.HandleFunc("PUT /api/hotkeys", s.handlePutHotkeys)
	mux.HandleFunc("GET /api/changelog", s.handleChangelog)
	mux.HandleFunc("GET /api/events", s.handleEvents)
	mux.HandleFunc("GET /api/tree", s.handleTree)

	// Notes & Folders
	mux.HandleFunc("GET /api/note", s.handleGetNote)
	mux.HandleFunc("PUT /api/note", s.handlePutNote)
	mux.HandleFunc("POST /api/note/append", s.handleAppendNote)
	mux.HandleFunc("POST /api/note/link-mention", s.handleLinkMention)
	mux.HandleFunc("DELETE /api/note", s.handleDeleteNote)
	mux.HandleFunc("POST /api/note/rename", s.handleRenameNote)
	mux.HandleFunc("POST /api/folder", s.handleCreateFolder)
	mux.HandleFunc("POST /api/daily-note", s.handleDailyNote)
	mux.HandleFunc("PUT /api/daily-note/config", s.handlePutDailyNoteConfig)

	// Assets
	mux.HandleFunc("GET /api/asset", s.handleGetAsset)
	mux.HandleFunc("POST /api/asset", s.handlePostAsset)

	// Search, Quick Switcher, Tags, Graph & Resolution
	mux.HandleFunc("GET /api/files", s.handleFiles)
	mux.HandleFunc("GET /api/search", s.handleSearch)
	mux.HandleFunc("GET /api/tags", s.handleTags)
	mux.HandleFunc("GET /api/graph", s.handleGraph)
	mux.HandleFunc("GET /api/resolve", s.handleResolve)

	// Git Sync
	mux.HandleFunc("GET /api/git/status", s.handleGitStatus)
	mux.HandleFunc("PUT /api/git/config", s.handlePutGitConfig)
	mux.HandleFunc("POST /api/git/pull", s.handleGitPull)
	mux.HandleFunc("POST /api/git/sync", s.handleGitSync)

	// Unknown API routes return JSON 404; non-API routes fall through to embedded SPA UI.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found", "not_found")
	})
	if uiHandler != nil {
		mux.Handle("/", uiHandler)
	} else {
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			http.NotFound(w, r)
		})
	}

	s.handler = auth.SecurityHeaders(s.auth.RequireAPIAuth(mux))
	return s
}

// ServeHTTP satisfies http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.handler.ServeHTTP(w, r)
}

// Close stops active SSE streams and background vault watchers cleanly during shutdown.
func (s *Server) Close() {
	if s.autoSync != nil {
		s.autoSync.close()
	}
	if s.events != nil {
		s.events.close()
	}
}

// SetEventPollInterval overrides the disk-change polling interval for SSE subscribers (useful in tests).
func (s *Server) SetEventPollInterval(d time.Duration) {
	if s.events != nil {
		s.events.setPollInterval(d)
	}
}

// SetAutoSyncIntervalForTest overrides the git auto-sync interval (useful in tests).
func (s *Server) SetAutoSyncIntervalForTest(d time.Duration) {
	if s.autoSync != nil {
		s.autoSync.setIntervalOverride(d)
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// SetVersion configures the running server version exposed by GET /api/config.
func (s *Server) SetVersion(v string) {
	if trimmed := strings.TrimSpace(v); trimmed != "" {
		s.version = trimmed
	}
}

func scopeFilter(scope *auth.TokenScope) *index.Filter {
	if scope == nil || !scope.IsRestricted() {
		return nil
	}
	return &index.Filter{
		AllowPath: scope.AllowPath,
		AllowNote: scope.AllowNote,
	}
}

func (s *Server) existingNoteOptedOut(clean string, scope *auth.TokenScope) bool {
	if scope == nil || !scope.RespectFrontmatter || !vault.IsMarkdownPath(clean) {
		return false
	}
	note, err := s.vault.ReadNote(clean)
	if err != nil {
		return false
	}
	parsed := index.ParseMarkdown(note.Path, note.Content)
	return !scope.AllowFrontmatter(parsed.Frontmatter)
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	cfg := s.vault.ReadConfig()
	gitEnabled := s.git != nil && s.git.Enabled()
	if scope := auth.ScopeFromContext(r.Context()); scope != nil && scope.IsRestricted() {
		gitEnabled = false
		cfg.GitSync = vault.GitSyncConfig{}
		filteredDaily := make([]vault.DailyNoteConfig, 0, len(cfg.DailyNotes))
		for _, dn := range cfg.DailyNotes {
			dailyDir := strings.Trim(path.Join(dn.Vault, dn.Folder), "/")
			if dailyDir == "." {
				dailyDir = ""
			}
			if scope.MayContainAllowed(dailyDir) {
				filteredDaily = append(filteredDaily, dn)
			}
		}
		cfg.DailyNotes = filteredDaily

		filteredFonts := make([]vault.FontConfig, 0, len(cfg.Fonts))
		for _, f := range cfg.Fonts {
			if scope.MayContainAllowed(f.Vault) {
				filteredFonts = append(filteredFonts, f)
			}
		}
		cfg.Fonts = filteredFonts
	}
	writeJSON(w, http.StatusOK, struct {
		vault.Config
		GitEnabled bool   `json:"gitEnabled"`
		Version    string `json:"version"`
		RepoURL    string `json:"repoUrl"`
	}{
		Config:     cfg,
		GitEnabled: gitEnabled,
		Version:    s.version,
		RepoURL:    defaultRepoURL,
	})
}

func (s *Server) handlePutFonts(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot modify vault settings", "forbidden")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req vault.FontConfig
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}
	updated, err := s.vault.SaveFontConfig(req.Vault, req)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"config": updated,
		"fonts":  s.vault.FontConfigs(),
	})
}

func (s *Server) handlePutHotkeys(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot modify vault settings", "forbidden")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		Hotkeys vault.HotkeysMap `json:"hotkeys"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}
	if req.Hotkeys == nil {
		writeError(w, http.StatusBadRequest, "hotkeys object is required", "bad_request")
		return
	}
	saved, err := s.vault.SaveHotkeys(req.Hotkeys)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"hotkeys": saved,
	})
}

func (s *Server) handleTree(w http.ResponseWriter, r *http.Request) {
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, s.index.Tree(scopeFilter(scope)))
}

func (s *Server) handleGraph(w http.ResponseWriter, r *http.Request) {
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, s.index.Graph(scopeFilter(scope)))
}

func (s *Server) handleGetNote(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	scope := auth.ScopeFromContext(r.Context())
	if scope != nil {
		clean, err := vault.ValidateNotePath(rel)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(clean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}

	note, err := s.vault.ReadNote(rel)
	if err != nil {
		writeVaultError(w, err)
		return
	}

	meta := s.index.NoteMetaFiltered(note.Path, scopeFilter(scope), note.Content)
	if scope != nil && !scope.AllowFrontmatter(meta.Frontmatter) {
		// Return 404 rather than 403 so frontmatter opt-out notes cannot be enumerated.
		writeError(w, http.StatusNotFound, "not found", "not_found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":             note.Path,
		"name":             note.Name,
		"content":          note.Content,
		"etag":             note.ETag,
		"mtime":            note.Mtime.Format(time.RFC3339),
		"size":             note.Size,
		"isExcalidraw":     meta.IsExcalidraw,
		"frontmatter":      meta.Frontmatter,
		"headings":         meta.Headings,
		"blocks":           meta.Blocks,
		"links":            meta.Links,
		"backlinks":        meta.Backlinks,
		"unlinkedMentions": meta.UnlinkedMentions,
		"tags":             meta.Tags,
	})
}

func (s *Server) handlePutNote(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	scope := auth.ScopeFromContext(r.Context())
	if scope != nil {
		clean, err := vault.ValidateNotePath(rel)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(clean) || s.existingNoteOptedOut(clean, scope) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxNoteBodyBytes)

	var req struct {
		Content string `json:"content"`
		ETag    string `json:"etag"`
		Force   bool   `json:"force"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "note exceeds maximum size", "too_large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	res, err := s.vault.WriteNote(rel, req.Content, req.ETag, req.Force)
	if err != nil {
		var conflict *vault.ConflictError
		if errors.As(err, &conflict) {
			mtimeStr := ""
			if !conflict.CurrentMtime.IsZero() {
				mtimeStr = conflict.CurrentMtime.Format(time.RFC3339)
			}
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":        "note modified externally",
				"code":         "conflict",
				"currentEtag":  conflict.CurrentETag,
				"currentMtime": mtimeStr,
			})
			return
		}
		writeVaultError(w, err)
		return
	}

	_ = s.index.UpdateNote(res.Path)
	s.events.publish(VaultEvent{Type: "note_updated", Path: res.Path, ETag: res.ETag})

	status := http.StatusOK
	if res.Created {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]any{
		"path":  res.Path,
		"etag":  res.ETag,
		"mtime": res.Mtime.Format(time.RFC3339),
		"size":  res.Size,
	})
}

func (s *Server) handleAppendNote(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxNoteBodyBytes)
	var req struct {
		Path            string  `json:"path"`
		Content         string  `json:"content"`
		Heading         string  `json:"heading"`
		CreateIfMissing bool    `json:"createIfMissing"`
		CreateHeading   bool    `json:"createHeading"`
		HeadingLevel    int     `json:"headingLevel"`
		ETag            string  `json:"etag"`
		Daily           bool    `json:"daily"`
		Vault           *string `json:"vault"`
		From            string  `json:"from"`
		Date            string  `json:"date"`
		Time            string  `json:"time"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "payload exceeds maximum size", "too_large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	if strings.TrimSpace(req.Content) == "" {
		writeError(w, http.StatusBadRequest, "content is required", "bad_request")
		return
	}

	scope := auth.ScopeFromContext(r.Context())
	targetPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if targetPath == "" {
		targetPath = strings.TrimSpace(req.Path)
	}

	dailyCreated := false
	if req.Daily {
		now, ok := parseDailyDateTime(w, req.Date, req.Time)
		if !ok {
			return
		}
		explicitVault := req.Vault != nil
		vaultName := ""
		if explicitVault {
			vaultName = *req.Vault
		}
		if scope != nil {
			if strings.TrimSpace(req.From) != "" {
				cleanFrom, err := vault.ValidatePath(req.From)
				if err != nil {
					writeVaultError(w, err)
					return
				}
				if !scope.AllowPath(cleanFrom) {
					writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
					return
				}
			}
			cfg, err := s.vault.ResolveDailyNoteConfig(vaultName, req.From, explicitVault)
			if err != nil {
				writeVaultError(w, err)
				return
			}
			resolvedDailyPath, err := vault.DailyNotePath(cfg, now)
			if err != nil {
				writeVaultError(w, err)
				return
			}
			if !scope.AllowPath(resolvedDailyPath) || s.existingNoteOptedOut(resolvedDailyPath, scope) {
				writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
				return
			}
		}
		dailyRes, err := s.vault.EnsureDailyNote(vaultName, req.From, explicitVault, now)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		targetPath = dailyRes.Path
		dailyCreated = dailyRes.Created
	} else {
		clean, err := vault.ValidateNotePath(targetPath)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		targetPath = clean
		if scope != nil {
			if !scope.AllowPath(clean) || s.existingNoteOptedOut(clean, scope) {
				writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
				return
			}
		}
	}

	res, err := s.vault.AppendNote(targetPath, req.Content, vault.AppendOptions{
		Heading:         req.Heading,
		CreateIfMissing: req.CreateIfMissing || req.Daily,
		CreateHeading:   req.CreateHeading,
		HeadingLevel:    req.HeadingLevel,
		ExpectedETag:    req.ETag,
	})
	if err != nil {
		var conflict *vault.ConflictError
		if errors.As(err, &conflict) {
			mtimeStr := ""
			if !conflict.CurrentMtime.IsZero() {
				mtimeStr = conflict.CurrentMtime.Format(time.RFC3339)
			}
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":        "note modified externally",
				"code":         "conflict",
				"currentEtag":  conflict.CurrentETag,
				"currentMtime": mtimeStr,
			})
			return
		}
		if errors.Is(err, vault.ErrHeadingNotFound) {
			writeError(w, http.StatusNotFound, "target heading not found", "heading_not_found")
			return
		}
		writeVaultError(w, err)
		return
	}

	_ = s.index.UpdateNote(res.Path)
	s.events.publish(VaultEvent{Type: "note_updated", Path: res.Path, ETag: res.ETag})

	created := res.Created || dailyCreated
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]any{
		"path":           res.Path,
		"etag":           res.ETag,
		"mtime":          res.Mtime.Format(time.RFC3339),
		"size":           res.Size,
		"created":        created,
		"headingCreated": res.HeadingCreated,
	})
}

func (s *Server) handleLinkMention(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		SourcePath string `json:"sourcePath"`
		TargetPath string `json:"targetPath"`
		Line       int    `json:"line"`
		Matched    string `json:"matched"`
		Start      *int   `json:"start"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	sourceClean, err := vault.ValidateNotePath(req.SourcePath)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	targetClean, err := vault.ValidateNotePath(req.TargetPath)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	if req.Line < 1 || strings.TrimSpace(req.Matched) == "" {
		writeError(w, http.StatusBadRequest, "line and matched text are required", "bad_request")
		return
	}

	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		if !scope.AllowPath(sourceClean) || !scope.AllowPath(targetClean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
		if s.existingNoteOptedOut(sourceClean, scope) || s.existingNoteOptedOut(targetClean, scope) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}

	// Ensure target note exists before creating a link to it.
	if _, err := s.vault.ReadNote(targetClean); err != nil {
		writeVaultError(w, err)
		return
	}

	sourceNote, err := s.vault.ReadNote(sourceClean)
	if err != nil {
		writeVaultError(w, err)
		return
	}

	wikilink := s.index.FormatShortestWikilink(targetClean, req.Matched)
	preferredStart := -1
	if req.Start != nil {
		preferredStart = *req.Start
	}
	updated, replaced := index.ReplaceMentionInMarkdown(
		sourceNote.Content,
		req.Line,
		req.Matched,
		wikilink,
		preferredStart,
	)
	if !replaced {
		writeError(w, http.StatusConflict, "unlinked mention no longer exists on that line", "mention_not_found")
		return
	}

	writeRes, err := s.vault.WriteNote(sourceClean, updated, sourceNote.ETag, false)
	if err != nil {
		var conflict *vault.ConflictError
		if errors.As(err, &conflict) {
			writeError(w, http.StatusConflict, "note modified externally", "conflict")
			return
		}
		writeVaultError(w, err)
		return
	}

	_ = s.index.UpdateNote(writeRes.Path)
	s.events.publish(VaultEvent{Type: "note_updated", Path: writeRes.Path, ETag: writeRes.ETag})

	writeJSON(w, http.StatusOK, map[string]any{
		"sourcePath": writeRes.Path,
		"line":       req.Line,
		"link":       wikilink,
		"etag":       writeRes.ETag,
	})
}

func (s *Server) handleRenameNote(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req struct {
		From        string `json:"from"`
		To          string `json:"to"`
		UpdateLinks *bool  `json:"updateLinks"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	updateLinks := true
	if req.UpdateLinks != nil {
		updateLinks = *req.UpdateLinks
	}

	scope := auth.ScopeFromContext(r.Context())
	var allowRewrite func(rel string, raw []byte) bool
	if scope != nil {
		cleanFrom, err := vault.ValidatePath(strings.TrimSuffix(req.From, "/"))
		if err != nil {
			writeVaultError(w, err)
			return
		}
		cleanTo, err := vault.ValidatePath(strings.TrimSuffix(req.To, "/"))
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(cleanFrom) || !scope.AllowPath(cleanTo) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
		if s.existingNoteOptedOut(cleanFrom, scope) {
			writeError(w, http.StatusNotFound, "not found", "not_found")
			return
		}
		if s.existingNoteOptedOut(cleanTo, scope) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
		// If moving a directory, verify every contained path and its destination are permitted.
		var blocked bool
		prefix := cleanFrom + "/"
		_ = s.vault.Walk(func(rel string, d fs.DirEntry) error {
			if blocked || !strings.HasPrefix(rel, prefix) {
				return nil
			}
			dest := cleanTo + "/" + strings.TrimPrefix(rel, prefix)
			if !scope.AllowPath(rel) || !scope.AllowPath(dest) {
				blocked = true
				return nil
			}
			if !d.IsDir() && s.existingNoteOptedOut(rel, scope) {
				blocked = true
			}
			return nil
		})
		if blocked {
			writeError(w, http.StatusForbidden, "directory contains paths outside token scope", "forbidden")
			return
		}
		if scope.IsRestricted() {
			allowRewrite = func(rel string, raw []byte) bool {
				if !scope.AllowPath(rel) {
					return false
				}
				if !scope.RespectFrontmatter {
					return true
				}
				parsed := index.ParseMarkdown(rel, string(raw))
				return scope.AllowFrontmatter(parsed.Frontmatter)
			}
		}
	}

	updatedFiles, err := s.vault.RenameFiltered(req.From, req.To, updateLinks, allowRewrite)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	_ = s.index.Rebuild()
	s.events.publish(VaultEvent{
		Type: "note_renamed",
		From: strings.TrimSuffix(req.From, "/"),
		To:   strings.TrimSuffix(req.To, "/"),
	})

	if updatedFiles == nil {
		updatedFiles = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"from":         strings.TrimSuffix(req.From, "/"),
		"to":           strings.TrimSuffix(req.To, "/"),
		"updatedFiles": updatedFiles,
	})
}

func (s *Server) handleDeleteNote(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	clean, err := vault.ValidatePath(rel)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		if !scope.AllowPath(clean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
		if s.existingNoteOptedOut(clean, scope) {
			writeError(w, http.StatusNotFound, "not found", "not_found")
			return
		}
	}

	trashedTo, err := s.vault.Delete(clean)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	s.index.RemovePath(clean)
	s.events.publish(VaultEvent{Type: "note_deleted", Path: clean})

	writeJSON(w, http.StatusOK, map[string]string{
		"deleted":   clean,
		"trashedTo": trashedTo,
	})
}

func (s *Server) handleCreateFolder(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		clean, err := vault.ValidatePath(strings.TrimSuffix(req.Path, "/"))
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(clean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}

	clean, err := s.vault.Mkdir(req.Path)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	s.index.AddDir(clean)
	s.events.publish(VaultEvent{Type: "vault_changed", Updated: []string{clean}})

	writeJSON(w, http.StatusCreated, map[string]string{"path": clean})
}

func parseDailyDateTime(w http.ResponseWriter, rawDate, rawTime string) (time.Time, bool) {
	now := time.Now()
	if strings.TrimSpace(rawDate) == "" {
		return now, true
	}
	parsedDate, err := time.Parse("2006-01-02", strings.TrimSpace(rawDate))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid date format (expected YYYY-MM-DD)", "bad_request")
		return time.Time{}, false
	}
	hour, min, sec := now.Hour(), now.Minute(), now.Second()
	if t := strings.TrimSpace(rawTime); t != "" {
		if pt, err := time.Parse("15:04:05", t); err == nil {
			hour, min, sec = pt.Hour(), pt.Minute(), pt.Second()
		} else if pt, err := time.Parse("15:04", t); err == nil {
			hour, min, sec = pt.Hour(), pt.Minute(), 0
		} else {
			writeError(w, http.StatusBadRequest, "invalid time format (expected HH:mm)", "bad_request")
			return time.Time{}, false
		}
	}
	return time.Date(parsedDate.Year(), parsedDate.Month(), parsedDate.Day(), hour, min, sec, 0, time.UTC), true
}

func (s *Server) handleDailyNote(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		Vault *string `json:"vault"`
		From  string  `json:"from"`
		Date  string  `json:"date"`
		Time  string  `json:"time"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	now, ok := parseDailyDateTime(w, req.Date, req.Time)
	if !ok {
		return
	}

	explicitVault := req.Vault != nil
	vaultName := ""
	if explicitVault {
		vaultName = *req.Vault
	}

	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		if strings.TrimSpace(req.From) != "" {
			cleanFrom, err := vault.ValidatePath(req.From)
			if err != nil {
				writeVaultError(w, err)
				return
			}
			if !scope.AllowPath(cleanFrom) {
				writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
				return
			}
		}
		cfg, err := s.vault.ResolveDailyNoteConfig(vaultName, req.From, explicitVault)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		targetPath, err := vault.DailyNotePath(cfg, now)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(targetPath) || s.existingNoteOptedOut(targetPath, scope) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}

	res, err := s.vault.EnsureDailyNote(vaultName, req.From, explicitVault, now)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	if res.Created {
		_ = s.index.UpdateNote(res.Path)
		s.events.publish(VaultEvent{Type: "note_updated", Path: res.Path})
	}

	status := http.StatusOK
	if res.Created {
		status = http.StatusCreated
	}
	writeJSON(w, status, res)
}

func (s *Server) handlePutDailyNoteConfig(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot modify vault settings", "forbidden")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		Vault    string `json:"vault"`
		Folder   string `json:"folder"`
		Format   string `json:"format"`
		Template string `json:"template"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	updated, err := s.vault.SaveDailyNoteConfig(req.Vault, req.Folder, req.Format, req.Template)
	if err != nil {
		writeVaultError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"config":     updated,
		"dailyNotes": s.vault.DailyNoteConfigs(),
	})
}

func (s *Server) handleGetAsset(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		clean, err := vault.ValidatePath(rel)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(clean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}
	data, mimeType, modTime, err := s.vault.ReadAsset(rel)
	if err != nil {
		writeVaultError(w, err)
		return
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=60")
	if mimeType == "image/svg+xml" {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	http.ServeContent(w, r, rel, modTime, bytes.NewReader(data))
}

func (s *Server) handlePostAsset(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	if scope := auth.ScopeFromContext(r.Context()); scope != nil {
		clean, err := vault.ValidatePath(rel)
		if err != nil {
			writeVaultError(w, err)
			return
		}
		if !scope.AllowPath(clean) {
			writeError(w, http.StatusForbidden, "path outside token scope", "forbidden")
			return
		}
	}
	ow := r.URL.Query().Get("overwrite")
	overwrite := ow == "1" || strings.EqualFold(ow, "true")

	// Allow reading max+1 byte inside WriteAsset so we accurately return 413.
	r.Body = http.MaxBytesReader(w, r.Body, vault.MaxAssetSize+1024)
	clean, size, err := s.vault.WriteAsset(rel, r.Body, vault.MaxAssetSize, overwrite)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "asset exceeds 15 MiB limit", "too_large")
			return
		}
		writeVaultError(w, err)
		return
	}
	s.index.UpdateAsset(clean, size, time.Now().UTC())
	s.events.publish(VaultEvent{Type: "vault_changed", Updated: []string{clean}})

	writeJSON(w, http.StatusCreated, map[string]any{
		"path": clean,
		"size": size,
	})
}

func (s *Server) handleFiles(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"files": s.index.Files(q, scopeFilter(scope)),
	})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	tag := r.URL.Query().Get("tag")
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, s.index.Search(q, tag, limit, scopeFilter(scope)))
}

func (s *Server) handleTags(w http.ResponseWriter, r *http.Request) {
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"tags": s.index.Tags(scopeFilter(scope)),
	})
}

func (s *Server) handleResolve(w http.ResponseWriter, r *http.Request) {
	target := r.URL.Query().Get("target")
	from := r.URL.Query().Get("from")
	scope := auth.ScopeFromContext(r.Context())
	writeJSON(w, http.StatusOK, s.index.Resolve(target, from, scopeFilter(scope)))
}

func (s *Server) handleGitStatus(w http.ResponseWriter, r *http.Request) {
	if scope := auth.ScopeFromContext(r.Context()); scope != nil && scope.IsRestricted() {
		writeError(w, http.StatusForbidden, "scoped api tokens cannot access git status", "forbidden")
		return
	}
	if s.git == nil || !s.git.Enabled() {
		writeJSON(w, http.StatusOK, git.Status{Enabled: false, Files: []string{}, Changes: []git.FileChange{}})
		return
	}
	st, err := s.git.Status(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error(), "git_error")
		return
	}
	if s.autoSync != nil {
		st.AutoSync = s.autoSync.status()
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handlePutGitConfig(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot modify vault settings", "forbidden")
		return
	}
	if s.git == nil || !s.git.Enabled() {
		writeError(w, http.StatusBadRequest, "git is not enabled for this vault", "git_disabled")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req vault.GitSyncConfig
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}
	saved, err := s.vault.SaveGitSyncConfig(req)
	if err != nil {
		writeVaultError(w, err)
		return
	}
	if s.autoSync != nil {
		s.autoSync.configure(saved)
	}
	s.events.publish(VaultEvent{Type: "git_status"})
	writeJSON(w, http.StatusOK, map[string]any{
		"gitSync": saved,
	})
}

func (s *Server) handleGitPull(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot run git operations", "forbidden")
		return
	}
	if s.git == nil || !s.git.Enabled() {
		writeError(w, http.StatusBadRequest, "git is not enabled for this vault", "git_disabled")
		return
	}
	res, err := s.git.Pull(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error(), "git_error")
		return
	}
	if s.autoSync != nil {
		s.autoSync.configure(s.vault.ReadGitSyncConfig())
	}
	changes, _ := s.index.SyncIncrementalChanges()
	if !changes.Empty() {
		s.events.publish(VaultEvent{Type: "vault_changed", Updated: changes.Updated, Deleted: changes.Deleted})
	}
	s.events.publish(VaultEvent{Type: "git_status"})
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGitSync(w http.ResponseWriter, r *http.Request) {
	if auth.ScopeFromContext(r.Context()) != nil {
		writeError(w, http.StatusForbidden, "api tokens cannot run git operations", "forbidden")
		return
	}
	if s.git == nil || !s.git.Enabled() {
		writeError(w, http.StatusBadRequest, "git is not enabled for this vault", "git_disabled")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid json body", "bad_request")
		return
	}

	res, err := s.git.Sync(r.Context(), req.Message)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error(), "git_error")
		return
	}
	if s.autoSync != nil {
		s.autoSync.configure(s.vault.ReadGitSyncConfig())
		s.autoSync.notifyManualSync()
	}
	changes, _ := s.index.SyncIncrementalChanges()
	if !changes.Empty() {
		s.events.publish(VaultEvent{Type: "vault_changed", Updated: changes.Updated, Deleted: changes.Deleted})
	}
	s.events.publish(VaultEvent{Type: "git_status"})
	writeJSON(w, http.StatusOK, res)
}

func writeVaultError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, vault.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found", "not_found")
	case errors.Is(err, vault.ErrInvalidPath):
		writeError(w, http.StatusBadRequest, "invalid or disallowed path", "invalid_path")
	case errors.Is(err, vault.ErrUnsupportedMediaType):
		writeError(w, http.StatusUnsupportedMediaType, "unsupported file type", "unsupported_media_type")
	case errors.Is(err, vault.ErrAlreadyExists):
		writeError(w, http.StatusConflict, "target already exists", "already_exists")
	case errors.Is(err, vault.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "asset exceeds 15 MiB limit", "too_large")
	case errors.Is(err, vault.ErrNotEmpty):
		writeError(w, http.StatusBadRequest, "directory is not empty", "dir_not_empty")
	default:
		writeError(w, http.StatusInternalServerError, err.Error(), "internal_error")
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg, code string) {
	writeJSON(w, status, map[string]string{
		"error": msg,
		"code":  code,
	})
}
