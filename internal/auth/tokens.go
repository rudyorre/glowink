package auth

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"
)

// TokenPrefix identifies generated glowink Bearer API tokens.
const TokenPrefix = "glk_"

// AccessLevel controls whether an API token is read-only or read-write.
type AccessLevel string

const (
	AccessRead      AccessLevel = "read"
	AccessReadWrite AccessLevel = "read-write"
)

// TokenConfig defines a single scoped API token loaded from config or a tokens file.
type TokenConfig struct {
	Name               string      `json:"name"`
	Hash               string      `json:"hash"`
	Access             AccessLevel `json:"access,omitempty"`
	Allow              []string    `json:"allow,omitempty"`
	Deny               []string    `json:"deny,omitempty"`
	RespectFrontmatter *bool       `json:"respectFrontmatter,omitempty"`
	ExpiresAt          string      `json:"expiresAt,omitempty"`
}

// TokenScope describes the effective permissions and vault boundaries for a Bearer API token.
// A nil *TokenScope represents unrestricted interactive access.
type TokenScope struct {
	Access             AccessLevel `json:"access"`
	Allow              []string    `json:"allow,omitempty"`
	Deny               []string    `json:"deny,omitempty"`
	RespectFrontmatter bool        `json:"respectFrontmatter"`

	allowPats [][]string
	denyPats  [][]string
}

type compiledToken struct {
	name      string
	digest    [32]byte
	scope     *TokenScope
	expiresAt time.Time
}

// GenerateAPIToken creates a cryptographically random glowink API token (256 bits of entropy)
// along with its sha256$<hex> hash suitable for storing in a tokens config file.
func GenerateAPIToken() (plaintext string, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", fmt.Errorf("generate api token: %w", err)
	}
	plaintext = TokenPrefix + base64.RawURLEncoding.EncodeToString(b)
	hash, err = HashAPIToken(plaintext)
	if err != nil {
		return "", "", err
	}
	return plaintext, hash, nil
}

// HashAPIToken computes the sha256$<hex> digest stored for a high-entropy Bearer API token.
func HashAPIToken(plaintext string) (string, error) {
	if plaintext == "" || strings.TrimSpace(plaintext) != plaintext {
		return "", errors.New("api token must be non-empty without leading or trailing whitespace")
	}
	sum := sha256.Sum256([]byte(plaintext))
	return "sha256$" + hex.EncodeToString(sum[:]), nil
}

// LoadTokensFile parses and validates a JSON tokens file.
// Supports either {"tokens": [...]} or a top-level JSON array [...].
func LoadTokensFile(filePath string) ([]TokenConfig, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("open tokens file: %w", err)
	}
	defer f.Close()

	const maxTokensFileBytes = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxTokensFileBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read tokens file: %w", err)
	}
	if len(raw) > maxTokensFileBytes {
		return nil, errors.New("tokens file exceeds 4 MiB limit")
	}

	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, errors.New("tokens file is empty")
	}

	var configs []TokenConfig
	if trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &configs); err != nil {
			return nil, fmt.Errorf("parse tokens array: %w", err)
		}
	} else {
		var wrapper struct {
			Tokens []TokenConfig `json:"tokens"`
		}
		if err := json.Unmarshal(trimmed, &wrapper); err != nil {
			return nil, fmt.Errorf("parse tokens object: %w", err)
		}
		configs = wrapper.Tokens
	}

	if _, err := compileTokens(configs); err != nil {
		return nil, err
	}
	return configs, nil
}

func compileTokens(configs []TokenConfig) ([]compiledToken, error) {
	out := make([]compiledToken, 0, len(configs))
	seenNames := make(map[string]struct{}, len(configs))

	for i, cfg := range configs {
		name := strings.TrimSpace(cfg.Name)
		if name == "" {
			return nil, fmt.Errorf("api token[%d]: name is required", i)
		}
		lowerName := strings.ToLower(name)
		if _, dup := seenNames[lowerName]; dup {
			return nil, fmt.Errorf("api token %q: duplicate token name", name)
		}
		seenNames[lowerName] = struct{}{}

		digest, err := parseTokenHash(cfg.Hash)
		if err != nil {
			return nil, fmt.Errorf("api token %q: %w", name, err)
		}

		access := cfg.Access
		if access == "" {
			access = AccessRead
		}
		if access != AccessRead && access != AccessReadWrite {
			return nil, fmt.Errorf("api token %q: unsupported access %q (expected %q or %q)", name, access, AccessRead, AccessReadWrite)
		}

		allowCanon := make([]string, 0, len(cfg.Allow))
		allowPats := make([][]string, 0, len(cfg.Allow))
		for _, rawPat := range cfg.Allow {
			canon, segs, err := parseGlobPattern(rawPat)
			if err != nil {
				return nil, fmt.Errorf("api token %q: invalid allow pattern %q: %w", name, rawPat, err)
			}
			allowCanon = append(allowCanon, canon)
			allowPats = append(allowPats, segs)
		}

		denyCanon := make([]string, 0, len(cfg.Deny))
		denyPats := make([][]string, 0, len(cfg.Deny))
		for _, rawPat := range cfg.Deny {
			canon, segs, err := parseGlobPattern(rawPat)
			if err != nil {
				return nil, fmt.Errorf("api token %q: invalid deny pattern %q: %w", name, rawPat, err)
			}
			denyCanon = append(denyCanon, canon)
			denyPats = append(denyPats, segs)
		}

		respectFM := true
		if cfg.RespectFrontmatter != nil {
			respectFM = *cfg.RespectFrontmatter
		}

		var expiresAt time.Time
		if rawExp := strings.TrimSpace(cfg.ExpiresAt); rawExp != "" {
			t, err := time.Parse(time.RFC3339, rawExp)
			if err != nil {
				return nil, fmt.Errorf("api token %q: invalid expiresAt %q (expected RFC3339): %w", name, rawExp, err)
			}
			expiresAt = t.UTC()
		}

		out = append(out, compiledToken{
			name:   name,
			digest: digest,
			scope: &TokenScope{
				Access:             access,
				Allow:              allowCanon,
				Deny:               denyCanon,
				RespectFrontmatter: respectFM,
				allowPats:          allowPats,
				denyPats:           denyPats,
			},
			expiresAt: expiresAt,
		})
	}

	return out, nil
}

func parseTokenHash(encoded string) ([32]byte, error) {
	var zero [32]byte
	trimmed := strings.TrimSpace(encoded)
	hexPart, ok := strings.CutPrefix(trimmed, "sha256$")
	if !ok || len(hexPart) != 64 {
		return zero, errors.New("hash must be formatted as sha256$<64-hex-chars>")
	}
	raw, err := hex.DecodeString(hexPart)
	if err != nil || len(raw) != 32 {
		return zero, errors.New("hash contains invalid hex bytes")
	}
	var digest [32]byte
	copy(digest[:], raw)
	return digest, nil
}

// ValidateGlobPattern validates a token path glob pattern and returns its canonical form.
func ValidateGlobPattern(raw string) (string, error) {
	canon, _, err := parseGlobPattern(raw)
	return canon, err
}

func parseGlobPattern(raw string) (string, []string, error) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "", nil, errors.New("pattern must not be empty")
	}
	if strings.ContainsRune(p, 0) || strings.ContainsRune(p, '\\') {
		return "", nil, errors.New("pattern must use POSIX forward slashes")
	}
	p = strings.TrimLeft(p, "/")
	if p == "" {
		return "", nil, errors.New("pattern must not be empty")
	}
	if strings.HasSuffix(p, "/") {
		p += "**"
	}

	rawSegs := strings.Split(p, "/")
	segs := make([]string, 0, len(rawSegs))
	for _, seg := range rawSegs {
		if seg == "" {
			continue
		}
		if seg == "." || seg == ".." {
			return "", nil, errors.New("pattern must not contain '.' or '..' segments")
		}
		if seg == "**" {
			if len(segs) > 0 && segs[len(segs)-1] == "**" {
				continue
			}
			segs = append(segs, seg)
			continue
		}
		if _, err := path.Match(seg, ""); err != nil {
			return "", nil, fmt.Errorf("malformed glob segment %q: %w", seg, err)
		}
		segs = append(segs, seg)
	}
	if len(segs) == 0 {
		return "", nil, errors.New("pattern must not be empty")
	}
	return strings.Join(segs, "/"), segs, nil
}

// CanWrite reports whether this scope permits mutating operations.
func (s *TokenScope) CanWrite() bool {
	if s == nil {
		return true
	}
	return s.Access == AccessReadWrite
}

// IsRestricted reports whether this scope filters vault paths or frontmatter.
func (s *TokenScope) IsRestricted() bool {
	if s == nil {
		return false
	}
	return len(s.allowPats) > 0 || len(s.denyPats) > 0 || s.RespectFrontmatter
}

// AllowPath reports whether relPath is permitted by this scope's allow/deny path globs.
func (s *TokenScope) AllowPath(relPath string) bool {
	if s == nil {
		return true
	}
	clean := strings.Trim(strings.TrimSpace(relPath), "/")
	if clean == "" {
		return false
	}
	segs := strings.Split(clean, "/")
	if len(s.allowPats) > 0 {
		matched := false
		for _, pat := range s.allowPats {
			if matchGlobSegments(pat, segs) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	for _, pat := range s.denyPats {
		if matchGlobSegments(pat, segs) {
			return false
		}
	}
	return true
}

// AllowFrontmatter reports whether a note's YAML frontmatter allows access under this scope.
// When RespectFrontmatter is enabled, notes with `private: true` or `agent: false` are excluded.
func (s *TokenScope) AllowFrontmatter(fm map[string]any) bool {
	if s == nil || !s.RespectFrontmatter || len(fm) == 0 {
		return true
	}
	for k, v := range fm {
		switch strings.ToLower(strings.TrimSpace(k)) {
		case "private":
			if isFrontmatterTruthy(v) {
				return false
			}
		case "agent":
			if isFrontmatterOptOut(v) {
				return false
			}
		}
	}
	return true
}

// AllowNote reports whether a markdown note at relPath with frontmatter fm is accessible.
func (s *TokenScope) AllowNote(relPath string, fm map[string]any) bool {
	return s.AllowPath(relPath) && s.AllowFrontmatter(fm)
}

// MayContainAllowed reports whether a vault prefix ("" for root, or a sub-vault directory
// like "Projects") may contain at least one path permitted by this scope.
func (s *TokenScope) MayContainAllowed(vaultPrefix string) bool {
	if s == nil {
		return true
	}
	clean := strings.Trim(strings.TrimSpace(vaultPrefix), "/")
	if clean == "" {
		for _, pat := range s.denyPats {
			if len(pat) == 1 && pat[0] == "**" {
				return false
			}
		}
		if len(s.allowPats) == 0 {
			return true
		}
		for _, pat := range s.allowPats {
			if pat[0] == "**" || len(pat) == 1 {
				return true
			}
		}
		return false
	}

	segs := strings.Split(clean, "/")
	for _, pat := range s.denyPats {
		if matchGlobSegments(pat, segs) {
			return false
		}
	}
	if len(s.allowPats) == 0 {
		return true
	}
	for _, pat := range s.allowPats {
		if matchGlobSegments(pat, segs) || patternHasDirPrefix(pat, segs) {
			return true
		}
	}
	return false
}

// patternHasDirPrefix reports whether pat could match any descendant path under dirSegs.
func patternHasDirPrefix(pat, dirSegs []string) bool {
	for i, ds := range dirSegs {
		if i >= len(pat) {
			return false
		}
		if pat[i] == "**" {
			return true
		}
		ok, err := path.Match(pat[i], ds)
		if err != nil || !ok {
			return false
		}
	}
	return true
}

// matchGlobSegments matches POSIX path segments against a validated glob pattern supporting **, *, ?, [...].
// Uses dynamic programming in O(len(pat) * len(segs)) time to avoid exponential backtracking.
func matchGlobSegments(pat, segs []string) bool {
	m, n := len(pat), len(segs)
	next := make([]bool, n+1)
	cur := make([]bool, n+1)
	next[n] = true

	for i := m - 1; i >= 0; i-- {
		for j := range cur {
			cur[j] = false
		}
		if pat[i] == "**" {
			cur[n] = next[n]
			for j := n - 1; j >= 0; j-- {
				cur[j] = next[j] || cur[j+1]
			}
		} else {
			for j := n - 1; j >= 0; j-- {
				ok, err := path.Match(pat[i], segs[j])
				cur[j] = err == nil && ok && next[j+1]
			}
		}
		next, cur = cur, next
	}
	return next[0]
}

func isFrontmatterTruthy(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case string:
		return strings.EqualFold(strings.TrimSpace(t), "true")
	default:
		return false
	}
}

func isFrontmatterOptOut(v any) bool {
	switch t := v.(type) {
	case bool:
		return !t
	case string:
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "false", "none", "deny", "no":
			return true
		}
	}
	return false
}

func parseBearerToken(header string) (string, bool) {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(header), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return "", false
	}
	tok := strings.TrimSpace(rest)
	if tok == "" || strings.ContainsAny(tok, " \t\r\n") {
		return "", false
	}
	return tok, true
}
