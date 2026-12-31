package vault

import (
	"bytes"
	"encoding/json"
	"math"
	"strings"
)

const (
	// DefaultBaseFontSize matches Obsidian's default editor/reading font size (16px).
	DefaultBaseFontSize = 16
	MinBaseFontSize     = 8
	MaxBaseFontSize     = 48
	maxFontFamilyLength = 256
)

// FontConfig matches Obsidian's font keys in <vault>/.obsidian/appearance.json.
type FontConfig struct {
	Vault               string `json:"vault"`
	InterfaceFontFamily string `json:"interfaceFontFamily"`
	TextFontFamily      string `json:"textFontFamily"`
	MonospaceFontFamily string `json:"monospaceFontFamily"`
	BaseFontSize        int    `json:"baseFontSize"`
}

// FontConfigs reads font settings from .obsidian/appearance.json for the root vault
// and any discovered nested sub-vaults. Root is always listed first.
func (v *Vault) FontConfigs() []FontConfig {
	prefixes := v.discoverVaultPrefixes()
	configs := make([]FontConfig, 0, len(prefixes))
	for _, prefix := range prefixes {
		configs = append(configs, v.readFontConfig(prefix))
	}
	return configs
}

func (v *Vault) readFontConfig(prefix string) FontConfig {
	cfg := FontConfig{
		Vault:        prefix,
		BaseFontSize: DefaultBaseFontSize,
	}

	obsDir := ".obsidian"
	if prefix != "" {
		obsDir = prefix + "/.obsidian"
	}

	data, err := v.root.ReadFile(obsDir + "/appearance.json")
	if err != nil {
		return cfg
	}

	var raw struct {
		InterfaceFontFamily string   `json:"interfaceFontFamily"`
		TextFontFamily      string   `json:"textFontFamily"`
		MonospaceFontFamily string   `json:"monospaceFontFamily"`
		BaseFontSize        *float64 `json:"baseFontSize"`
	}
	if json.Unmarshal(data, &raw) != nil {
		return cfg
	}

	cfg.InterfaceFontFamily = sanitizeFontFamilyBestEffort(raw.InterfaceFontFamily)
	cfg.TextFontFamily = sanitizeFontFamilyBestEffort(raw.TextFontFamily)
	cfg.MonospaceFontFamily = sanitizeFontFamilyBestEffort(raw.MonospaceFontFamily)
	if raw.BaseFontSize != nil && !math.IsNaN(*raw.BaseFontSize) && !math.IsInf(*raw.BaseFontSize, 0) && *raw.BaseFontSize > 0 {
		size := int(math.Round(*raw.BaseFontSize))
		if size < MinBaseFontSize {
			size = MinBaseFontSize
		} else if size > MaxBaseFontSize {
			size = MaxBaseFontSize
		}
		cfg.BaseFontSize = size
	}

	return cfg
}

// SaveFontConfig validates and atomically writes Obsidian's font keys into
// <vault>/.obsidian/appearance.json, preserving all other existing keys and CRLF line endings.
// Only the root vault ("") or an existing discovered sub-vault may be updated.
func (v *Vault) SaveFontConfig(vaultName string, update FontConfig) (FontConfig, error) {
	target := strings.Trim(strings.TrimSpace(vaultName), "/")
	found := false
	for _, prefix := range v.discoverVaultPrefixes() {
		if prefix == target {
			found = true
			break
		}
	}
	if !found {
		return FontConfig{}, ErrNotFound
	}

	cleanInterface, err := normalizeFontFamily(update.InterfaceFontFamily)
	if err != nil {
		return FontConfig{}, err
	}
	cleanText, err := normalizeFontFamily(update.TextFontFamily)
	if err != nil {
		return FontConfig{}, err
	}
	cleanMono, err := normalizeFontFamily(update.MonospaceFontFamily)
	if err != nil {
		return FontConfig{}, err
	}

	size := update.BaseFontSize
	if size == 0 {
		size = DefaultBaseFontSize
	}
	if size < MinBaseFontSize || size > MaxBaseFontSize {
		return FontConfig{}, ErrInvalidPath
	}

	obsDir := ".obsidian"
	if target != "" {
		obsDir = target + "/.obsidian"
	}
	relPath := obsDir + "/appearance.json"

	v.mu.Lock()
	defer v.mu.Unlock()

	payload := map[string]any{}
	preserveCRLF := false
	if raw, readErr := v.root.ReadFile(relPath); readErr == nil {
		preserveCRLF = bytes.Contains(raw, []byte("\r\n"))
		_ = json.Unmarshal(raw, &payload)
	}

	setOrDeleteString(payload, "interfaceFontFamily", cleanInterface)
	setOrDeleteString(payload, "textFontFamily", cleanText)
	setOrDeleteString(payload, "monospaceFontFamily", cleanMono)
	if size == DefaultBaseFontSize {
		delete(payload, "baseFontSize")
	} else {
		payload["baseFontSize"] = size
	}

	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return FontConfig{}, err
	}
	encoded = append(encoded, '\n')
	if preserveCRLF {
		encoded = bytes.ReplaceAll(encoded, []byte("\n"), []byte("\r\n"))
	}

	if err := v.atomicWriteLocked(relPath, encoded, 0o644); err != nil {
		return FontConfig{}, err
	}

	return v.readFontConfig(target), nil
}

func setOrDeleteString(payload map[string]any, key, value string) {
	if value != "" {
		payload[key] = value
	} else {
		delete(payload, key)
	}
}

func normalizeFontFamily(raw string) (string, error) {
	if len(raw) > maxFontFamilyLength {
		return "", ErrInvalidPath
	}
	for _, r := range raw {
		if r < 0x20 || r == 0x7f || r == ';' || r == '{' || r == '}' || r == '\\' {
			return "", ErrInvalidPath
		}
	}
	return joinNormalizedFontParts(raw), nil
}

func sanitizeFontFamilyBestEffort(raw string) string {
	if len(raw) > maxFontFamilyLength {
		raw = raw[:maxFontFamilyLength]
	}
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r < 0x20 || r == 0x7f || r == ';' || r == '{' || r == '}' || r == '\\' {
			continue
		}
		b.WriteRune(r)
	}
	return joinNormalizedFontParts(b.String())
}

func joinNormalizedFontParts(raw string) string {
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		clean := strings.TrimSpace(p)
		if len(clean) >= 2 && ((clean[0] == '"' && clean[len(clean)-1] == '"') || (clean[0] == '\'' && clean[len(clean)-1] == '\'')) {
			clean = strings.TrimSpace(clean[1 : len(clean)-1])
		}
		if clean == "" {
			continue
		}
		key := strings.ToLower(clean)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, clean)
	}
	return strings.Join(out, ", ")
}
