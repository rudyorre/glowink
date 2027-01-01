package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/rudyorre/glowink/internal/api"
	"github.com/rudyorre/glowink/internal/auth"
	"github.com/rudyorre/glowink/internal/git"
	"github.com/rudyorre/glowink/internal/index"
	"github.com/rudyorre/glowink/internal/ui"
	"github.com/rudyorre/glowink/internal/vault"
)

// version is injected at build time via -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	switch os.Args[1] {
	case "serve":
		if err := runServe(os.Args[2:]); err != nil {
			fmt.Fprintf(os.Stderr, "glowink serve: %v\n", err)
			os.Exit(1)
		}
	case "hash-pin":
		if err := runHashPIN(os.Args[2:]); err != nil {
			fmt.Fprintf(os.Stderr, "glowink hash-pin: %v\n", err)
			os.Exit(1)
		}
	case "create-token":
		if err := runCreateToken(os.Args[2:], os.Stdout, os.Stderr); err != nil {
			fmt.Fprintf(os.Stderr, "glowink create-token: %v\n", err)
			os.Exit(1)
		}
	case "version", "-v", "--version":
		fmt.Printf("glowink %s\n", version)
	case "-h", "--help", "help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand %q\n\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, `glowink - minimal Obsidian-compatible vault server and web editor

Usage:
  glowink serve [flags]
  glowink hash-pin [pin]
  glowink create-token --name <name> [flags]
  glowink version

Run "glowink serve -h" for server flags and GLOWINK_* environment variables.`)
}

func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)

	addr := fs.String("addr", envStr("GLOWINK_ADDR", "127.0.0.1:8087"), "listen address (env: GLOWINK_ADDR)")
	vaultDir := fs.String("vault", envStr("GLOWINK_VAULT", ""), "path to Obsidian vault directory (required; env: GLOWINK_VAULT)")
	allowedEmails := fs.String("allowed-emails", envStr("GLOWINK_ALLOWED_EMAILS", "rudyorre@gmail.com"), "comma-separated allowlisted emails (env: GLOWINK_ALLOWED_EMAILS)")

	googleClientID := fs.String("google-client-id", envStr("GLOWINK_GOOGLE_CLIENT_ID", ""), "Google OAuth client ID (env: GLOWINK_GOOGLE_CLIENT_ID)")
	googleClientSecret := fs.String("google-client-secret", envStr("GLOWINK_GOOGLE_CLIENT_SECRET", ""), "Google OAuth client secret (env: GLOWINK_GOOGLE_CLIENT_SECRET)")
	googleRedirectURL := fs.String("google-redirect-url", envStr("GLOWINK_GOOGLE_REDIRECT_URL", ""), "Google OAuth redirect URL (env: GLOWINK_GOOGLE_REDIRECT_URL)")
	publicURL := fs.String("public-url", envStr("GLOWINK_PUBLIC_URL", ""), "public base URL used to derive OAuth redirect URL (env: GLOWINK_PUBLIC_URL)")

	cfTeamDomain := fs.String("cf-access-team-domain", envStr("GLOWINK_CF_ACCESS_TEAM_DOMAIN", ""), "Cloudflare Access team domain (env: GLOWINK_CF_ACCESS_TEAM_DOMAIN)")
	cfAud := fs.String("cf-access-aud", envStr("GLOWINK_CF_ACCESS_AUD", ""), "Cloudflare Access application AUD tag (env: GLOWINK_CF_ACCESS_AUD)")

	pinHash := fs.String("pin-hash", envStr("GLOWINK_PIN_HASH", ""), "scrypt PIN hash from `glowink hash-pin` (env: GLOWINK_PIN_HASH)")
	pinPlain := fs.String("pin", envStr("GLOWINK_PIN", ""), "dev-only plaintext PIN hashed in memory (env: GLOWINK_PIN)")
	tokensFile := fs.String("tokens-file", envStr("GLOWINK_TOKENS_FILE", ""), "path to JSON file defining scoped Bearer API tokens (env: GLOWINK_TOKENS_FILE)")
	sessionSecret := fs.String("session-secret", envStr("GLOWINK_SESSION_SECRET", ""), "HMAC session signing secret (env: GLOWINK_SESSION_SECRET)")

	trustProxy := fs.Bool("trust-proxy", envBool("GLOWINK_TRUST_PROXY", false), "trust X-Forwarded-* / CF-Connecting-IP headers from reverse proxy (env: GLOWINK_TRUST_PROXY)")
	insecureNoAuth := fs.Bool("insecure-no-auth", envBool("GLOWINK_INSECURE_NO_AUTH", false), "explicitly allow running without auth (dev/loopback/tailnet only; env: GLOWINK_INSECURE_NO_AUTH)")

	if err := fs.Parse(args); err != nil {
		return err
	}

	if strings.TrimSpace(*vaultDir) == "" {
		return errors.New("--vault (or GLOWINK_VAULT) is required")
	}

	effectivePinHash := strings.TrimSpace(*pinHash)
	if effectivePinHash == "" && *pinPlain != "" {
		log.Println("WARNING: --pin / GLOWINK_PIN is for development convenience only; use `glowink hash-pin` and GLOWINK_PIN_HASH in production")
		h, err := auth.HashPIN(*pinPlain)
		if err != nil {
			return fmt.Errorf("hash dev pin: %w", err)
		}
		effectivePinHash = h
	}

	var apiTokens []auth.TokenConfig
	if tf := strings.TrimSpace(*tokensFile); tf != "" {
		loaded, err := auth.LoadTokensFile(tf)
		if err != nil {
			return fmt.Errorf("load tokens file: %w", err)
		}
		apiTokens = loaded
	}

	var emails []string
	for _, e := range strings.Split(*allowedEmails, ",") {
		if trimmed := strings.TrimSpace(e); trimmed != "" {
			emails = append(emails, trimmed)
		}
	}

	authMgr, err := auth.New(auth.Config{
		AllowedEmails:      emails,
		GoogleClientID:     strings.TrimSpace(*googleClientID),
		GoogleClientSecret: strings.TrimSpace(*googleClientSecret),
		GoogleRedirectURL:  strings.TrimSpace(*googleRedirectURL),
		PublicURL:          strings.TrimSpace(*publicURL),
		CFAccessTeamDomain: strings.TrimSpace(*cfTeamDomain),
		CFAccessAud:        strings.TrimSpace(*cfAud),
		PinHash:            effectivePinHash,
		APITokens:          apiTokens,
		SessionSecret:      []byte(*sessionSecret),
		TrustProxy:         *trustProxy,
		InsecureNoAuth:     *insecureNoAuth,
	})
	if err != nil {
		return err
	}

	if err := validateStartupSecurity(*addr, *trustProxy, *insecureNoAuth, authMgr.AnyMethodConfigured()); err != nil {
		return err
	}

	if !authMgr.AuthRequired() {
		log.Printf("WARNING: running WITHOUT authentication on %s (loopback/dev mode)", *addr)
	} else if authMgr.EphemeralSecret() {
		log.Println("WARNING: GLOWINK_SESSION_SECRET is unset; using an ephemeral random secret (sessions will reset on restart)")
	}

	v, err := vault.Open(*vaultDir)
	if err != nil {
		return err
	}
	defer v.Close()

	if tf := strings.TrimSpace(*tokensFile); tf != "" {
		if absTokens, err := filepath.Abs(tf); err == nil {
			if rel, err := filepath.Rel(v.RootDir(), absTokens); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				log.Printf("WARNING: tokens file %q is inside the vault directory %q; move it outside the vault to avoid committing token hashes to Git", absTokens, v.RootDir())
			}
		}
	}

	idx, err := index.New(v)
	if err != nil {
		return fmt.Errorf("index vault: %w", err)
	}

	gitClient := git.New(v.RootDir())
	srv := api.New(v, idx, authMgr, gitClient, ui.Handler())
	srv.SetVersion(version)

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		return fmt.Errorf("listen %s: %w", *addr, err)
	}

	m := authMgr.Methods()
	log.Printf("glowink listening on http://%s (vault=%s notes=%d git=%t auth[google=%t cloudflare=%t pin=%t token=%t])",
		ln.Addr().String(), v.RootDir(), idx.Tree().NoteCount, gitClient.Enabled(), m.Google, m.Cloudflare, m.Pin, m.Token)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		if err := httpServer.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		log.Println("glowink shutting down...")
		srv.Close()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return httpServer.Shutdown(shutdownCtx)
	}
}

// validateStartupSecurity enforces fail-closed startup when binding non-loopback or behind a proxy with no auth.
func validateStartupSecurity(addr string, trustProxy, insecureNoAuth, anyAuth bool) error {
	if anyAuth || insecureNoAuth {
		return nil
	}
	if !isLoopbackAddr(addr) || trustProxy {
		return fmt.Errorf("refusing to start without authentication on addr=%q (trust-proxy=%t): configure Cloudflare Access (--cf-access-team-domain/--cf-access-aud), Google OAuth (--google-client-id/--google-client-secret), a PIN (--pin-hash via `glowink hash-pin`), API tokens (--tokens-file), or pass --insecure-no-auth for trusted local/tailnet dev", addr, trustProxy)
	}
	return nil
}

func isLoopbackAddr(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func runHashPIN(args []string) error {
	var pin string
	if len(args) > 1 {
		return errors.New("usage: glowink hash-pin [pin] (or pipe PIN on stdin)")
	}
	if len(args) == 1 {
		pin = args[0]
	} else {
		if fi, err := os.Stdin.Stat(); err == nil && (fi.Mode()&os.ModeCharDevice) != 0 {
			fmt.Fprint(os.Stderr, "Enter PIN: ")
		}
		r := bufio.NewReader(os.Stdin)
		line, err := r.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return fmt.Errorf("read pin from stdin: %w", err)
		}
		pin = strings.TrimRight(line, "\r\n")
	}

	if pin == "" {
		return errors.New("pin cannot be empty")
	}
	hash, err := auth.HashPIN(pin)
	if err != nil {
		return err
	}
	fmt.Println(hash)
	return nil
}

type csvFlag []string

func (f *csvFlag) String() string { return strings.Join(*f, ",") }

func (f *csvFlag) Set(v string) error {
	for _, part := range strings.Split(v, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			*f = append(*f, trimmed)
		}
	}
	return nil
}

func runCreateToken(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("create-token", flag.ContinueOnError)
	fs.SetOutput(stderr)

	name := fs.String("name", "", "token name (required, e.g. claude-projects)")
	access := fs.String("access", string(auth.AccessRead), "access level: read or read-write")
	var allow, deny csvFlag
	fs.Var(&allow, "allow", "allowed vault path glob (repeatable or comma-separated, e.g. Projects/**)")
	fs.Var(&deny, "deny", "denied vault path glob (repeatable or comma-separated, e.g. Private/**)")
	noFMOptOut := fs.Bool("no-frontmatter-opt-out", false, "ignore private:true / agent:false frontmatter exclusions")
	expires := fs.String("expires", "", "optional RFC3339 expiration timestamp (e.g. 2027-01-01T00:00:00Z)")

	if err := fs.Parse(args); err != nil {
		return err
	}

	trimmedName := strings.TrimSpace(*name)
	if trimmedName == "" {
		return errors.New("--name is required")
	}
	acc := auth.AccessLevel(strings.TrimSpace(*access))
	if acc != auth.AccessRead && acc != auth.AccessReadWrite {
		return fmt.Errorf("invalid --access %q (expected %q or %q)", *access, auth.AccessRead, auth.AccessReadWrite)
	}

	allowCanon := make([]string, 0, len(allow))
	for _, raw := range allow {
		canon, err := auth.ValidateGlobPattern(raw)
		if err != nil {
			return fmt.Errorf("invalid --allow pattern %q: %w", raw, err)
		}
		allowCanon = append(allowCanon, canon)
	}
	denyCanon := make([]string, 0, len(deny))
	for _, raw := range deny {
		canon, err := auth.ValidateGlobPattern(raw)
		if err != nil {
			return fmt.Errorf("invalid --deny pattern %q: %w", raw, err)
		}
		denyCanon = append(denyCanon, canon)
	}

	expStr := strings.TrimSpace(*expires)
	if expStr != "" {
		if _, err := time.Parse(time.RFC3339, expStr); err != nil {
			return fmt.Errorf("invalid --expires %q (expected RFC3339): %w", expStr, err)
		}
	}

	plaintext, hash, err := auth.GenerateAPIToken()
	if err != nil {
		return err
	}

	respectFM := !*noFMOptOut
	entry := auth.TokenConfig{
		Name:               trimmedName,
		Hash:               hash,
		Access:             acc,
		Allow:              allowCanon,
		Deny:               denyCanon,
		RespectFrontmatter: &respectFM,
		ExpiresAt:          expStr,
	}

	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(entry); err != nil {
		return err
	}

	fmt.Fprintf(stderr, "Bearer token (save now — it will not be shown again):\n%s\n", plaintext)
	return nil
}

func envStr(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return def
}

func envBool(key string, def bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return def
	}
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return def
	}
	return b
}
