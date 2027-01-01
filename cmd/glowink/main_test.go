package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rudyorre/glowink/internal/auth"
)

func TestStartupSecurityGuard(t *testing.T) {
	cases := []struct {
		name           string
		addr           string
		trustProxy     bool
		insecureNoAuth bool
		anyAuth        bool
		wantErr        bool
	}{
		{"loopback no auth ok", "127.0.0.1:8087", false, false, false, false},
		{"localhost no auth ok", "localhost:8087", false, false, false, false},
		{"ipv6 loopback no auth ok", "[::1]:8087", false, false, false, false},
		{"loopback trust-proxy no auth blocked", "127.0.0.1:8087", true, false, false, true},
		{"wildcard bind no auth blocked", "0.0.0.0:8087", false, false, false, true},
		{"empty host bind no auth blocked", ":8087", false, false, false, true},
		{"lan ip no auth blocked", "192.168.1.10:8087", false, false, false, true},
		{"wildcard bind with auth ok", "0.0.0.0:8087", false, false, true, false},
		{"trust-proxy with auth ok", "127.0.0.1:8087", true, false, true, false},
		{"wildcard bind with insecure override ok", "0.0.0.0:8087", true, true, false, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateStartupSecurity(tc.addr, tc.trustProxy, tc.insecureNoAuth, tc.anyAuth)
			if (err != nil) != tc.wantErr {
				t.Fatalf("validateStartupSecurity(%q, trust=%t, insecure=%t, auth=%t) err=%v, wantErr=%t",
					tc.addr, tc.trustProxy, tc.insecureNoAuth, tc.anyAuth, err, tc.wantErr)
			}
		})
	}
}

func TestRunCreateToken(t *testing.T) {
	var stdout, stderr bytes.Buffer
	expiresAt := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)
	err := runCreateToken([]string{
		"--name", "claude-projects",
		"--access", "read",
		"--allow", "Projects/,README.md",
		"--deny", "Projects/Secret/**",
		"--expires", expiresAt,
	}, &stdout, &stderr)
	if err != nil {
		t.Fatalf("runCreateToken failed: %v", err)
	}

	var entry auth.TokenConfig
	if err := json.Unmarshal(stdout.Bytes(), &entry); err != nil {
		t.Fatalf("invalid json on stdout: %v\n%s", err, stdout.String())
	}
	if entry.Name != "claude-projects" || entry.Access != auth.AccessRead {
		t.Fatalf("unexpected entry: %+v", entry)
	}
	if len(entry.Allow) != 2 || entry.Allow[0] != "Projects/**" || entry.Allow[1] != "README.md" {
		t.Fatalf("unexpected allow globs: %v", entry.Allow)
	}
	if entry.RespectFrontmatter == nil || !*entry.RespectFrontmatter {
		t.Fatalf("expected respectFrontmatter=true by default: %+v", entry)
	}

	// Extract emitted plaintext token from stderr and verify it authenticates against entry.
	var plaintext string
	for _, line := range strings.Split(stderr.String(), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), auth.TokenPrefix) {
			plaintext = strings.TrimSpace(line)
			break
		}
	}
	if plaintext == "" {
		t.Fatalf("missing generated token on stderr: %s", stderr.String())
	}

	mgr, err := auth.New(auth.Config{APITokens: []auth.TokenConfig{entry}})
	if err != nil {
		t.Fatalf("auth.New failed with generated token entry: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "http://vault.test/api/tree", nil)
	req.Header.Set("Authorization", "Bearer "+plaintext)
	user, ok := mgr.Authenticate(req)
	if !ok || user.Method != "token" || user.Name != "claude-projects" {
		t.Fatalf("generated token failed to authenticate: user=%+v ok=%t", user, ok)
	}

	// Validation errors fail cleanly.
	for _, badArgs := range [][]string{
		{},
		{"--name", "x", "--access", "admin"},
		{"--name", "x", "--allow", "../escape/**"},
		{"--name", "x", "--expires", "bad-time"},
	} {
		stdout.Reset()
		stderr.Reset()
		if err := runCreateToken(badArgs, &stdout, &stderr); err == nil {
			t.Errorf("expected error for args %v", badArgs)
		}
	}
}
