package api

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	defaultRepoURL         = "https://github.com/rudyorre/glowink"
	defaultReleasesAPIURL  = "https://api.github.com/repos/rudyorre/glowink/releases?per_page=3"
	changelogSuccessTTL    = time.Hour
	changelogErrorTTL      = 5 * time.Minute
	changelogFetchTimeout  = 3 * time.Second
	maxChangelogHighlights = 5
)

type changelogRelease struct {
	Tag         string   `json:"tag"`
	Name        string   `json:"name"`
	PublishedAt string   `json:"publishedAt"`
	URL         string   `json:"url"`
	Highlights  []string `json:"highlights"`
}

type changelogResponse struct {
	RepoURL  string             `json:"repoUrl"`
	Releases []changelogRelease `json:"releases"`
}

type changelogFetcher struct {
	apiURL string
	client *http.Client

	mu        sync.Mutex
	cached    []changelogRelease
	expiresAt time.Time
}

func newChangelogFetcher(apiURL string) *changelogFetcher {
	return &changelogFetcher{
		apiURL: apiURL,
		client: &http.Client{Timeout: changelogFetchTimeout},
	}
}

func (s *Server) handleChangelog(w http.ResponseWriter, r *http.Request) {
	releases := s.changelog.Fetch(r.Context(), s.version)
	writeJSON(w, http.StatusOK, changelogResponse{
		RepoURL:  defaultRepoURL,
		Releases: releases,
	})
}

func (f *changelogFetcher) Fetch(ctx context.Context, version string) []changelogRelease {
	now := time.Now()
	f.mu.Lock()
	if !f.expiresAt.IsZero() && now.Before(f.expiresAt) {
		out := append([]changelogRelease(nil), f.cached...)
		f.mu.Unlock()
		return out
	}
	f.mu.Unlock()

	releases, err := f.fetchRemote(ctx, version)

	f.mu.Lock()
	defer f.mu.Unlock()
	if err != nil {
		// Keep any stale cached releases if GitHub is temporarily unreachable.
		f.expiresAt = time.Now().Add(changelogErrorTTL)
		if f.cached != nil {
			return append([]changelogRelease(nil), f.cached...)
		}
		return []changelogRelease{}
	}
	f.cached = releases
	f.expiresAt = time.Now().Add(changelogSuccessTTL)
	return append([]changelogRelease(nil), releases...)
}

func (f *changelogFetcher) fetchRemote(ctx context.Context, version string) ([]changelogRelease, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.apiURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "glowink/"+version)

	resp, err := f.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, http.ErrNotSupported
	}

	var raw []struct {
		TagName     string `json:"tag_name"`
		Name        string `json:"name"`
		Body        string `json:"body"`
		HTMLURL     string `json:"html_url"`
		PublishedAt string `json:"published_at"`
		Draft       bool   `json:"draft"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}

	out := make([]changelogRelease, 0, len(raw))
	for _, r := range raw {
		if r.Draft || strings.TrimSpace(r.TagName) == "" {
			continue
		}
		name := strings.TrimSpace(r.Name)
		if name == "" {
			name = r.TagName
		}
		out = append(out, changelogRelease{
			Tag:         r.TagName,
			Name:        name,
			PublishedAt: r.PublishedAt,
			URL:         r.HTMLURL,
			Highlights:  extractReleaseHighlights(r.Body, maxChangelogHighlights),
		})
	}
	return out, nil
}

var ghPRLineSuffix = regexp.MustCompile(`\s+by\s+@[A-Za-z0-9-]+\s+in\s+https?://\S+$`)

func extractReleaseHighlights(body string, limit int) []string {
	var highlights []string
	for _, line := range strings.Split(body, "\n") {
		s := strings.TrimSpace(line)
		if s == "" || strings.HasPrefix(s, "#") || strings.HasPrefix(s, "**Full Changelog**") {
			continue
		}
		switch {
		case strings.HasPrefix(s, "- "):
			s = strings.TrimSpace(s[2:])
		case strings.HasPrefix(s, "* "):
			s = strings.TrimSpace(s[2:])
		default:
			continue
		}
		s = strings.TrimSpace(ghPRLineSuffix.ReplaceAllString(s, ""))
		if s == "" {
			continue
		}
		highlights = append(highlights, s)
		if len(highlights) >= limit {
			break
		}
	}
	if highlights == nil {
		return []string{}
	}
	return highlights
}
