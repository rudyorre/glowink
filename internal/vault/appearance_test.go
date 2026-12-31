package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFontConfigsReadAndSubvaults(t *testing.T) {
	dir := t.TempDir()
	mustWrite := func(rel, content string) {
		t.Helper()
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite(".obsidian/appearance.json", `{"accentColor":"#de38ff","interfaceFontFamily":"Source Code Pro","theme":"moonstone"}`)
	mustWrite("GoogleX/.obsidian/appearance.json", `{"interfaceFontFamily":"Source Code Pro, Inter","textFontFamily":"\"Lora\", serif","baseFontSize":18.4}`)
	mustWrite("Work/.obsidian/appearance.json", "{\r\n  \"textFontFamily\": \"Source Code Pro\",\r\n  \"monospaceFontFamily\": \"JetBrains Mono\",\r\n  \"baseFontSize\": 14\r\n}\r\n")

	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	cfg := v.ReadConfig()
	if cfg.InterfaceFontFamily != "Source Code Pro" || cfg.TextFontFamily != "" || cfg.MonospaceFontFamily != "" || cfg.BaseFontSize != DefaultBaseFontSize {
		t.Fatalf("unexpected root font config on ReadConfig: %+v", cfg)
	}
	if len(cfg.Fonts) != 3 {
		t.Fatalf("len(cfg.Fonts) = %d, want 3: %+v", len(cfg.Fonts), cfg.Fonts)
	}

	if cfg.Fonts[0].Vault != "" || cfg.Fonts[0].InterfaceFontFamily != "Source Code Pro" || cfg.Fonts[0].BaseFontSize != 16 {
		t.Fatalf("unexpected root Fonts[0]: %+v", cfg.Fonts[0])
	}
	if cfg.Fonts[1].Vault != "GoogleX" || cfg.Fonts[1].InterfaceFontFamily != "Source Code Pro, Inter" || cfg.Fonts[1].TextFontFamily != "Lora, serif" || cfg.Fonts[1].BaseFontSize != 18 {
		t.Fatalf("unexpected GoogleX Fonts[1]: %+v", cfg.Fonts[1])
	}
	if cfg.Fonts[2].Vault != "Work" || cfg.Fonts[2].InterfaceFontFamily != "" || cfg.Fonts[2].TextFontFamily != "Source Code Pro" || cfg.Fonts[2].MonospaceFontFamily != "JetBrains Mono" || cfg.Fonts[2].BaseFontSize != 14 {
		t.Fatalf("unexpected Work Fonts[2]: %+v", cfg.Fonts[2])
	}
}

func TestSaveFontConfigPreservesUnknownKeysAndCRLF(t *testing.T) {
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, ".obsidian"), 0o755)
	_ = os.MkdirAll(filepath.Join(dir, "Work/.obsidian"), 0o755)
	_ = os.WriteFile(
		filepath.Join(dir, ".obsidian/appearance.json"),
		[]byte("{\n  \"accentColor\": \"#de38ff\",\n  \"cssTheme\": \"Things\",\n  \"enabledCssSnippets\": [\"checkboxes\"],\n  \"theme\": \"moonstone\",\n  \"translucency\": true\n}\n"),
		0o644,
	)
	_ = os.WriteFile(
		filepath.Join(dir, "Work/.obsidian/appearance.json"),
		[]byte("{\r\n  \"accentColor\": \"#e35cf5\",\r\n  \"cssTheme\": \"Tokyo Night\"\r\n}\r\n"),
		0o644,
	)

	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	// Save root font settings (normalizing quotes & duplicates)
	saved, err := v.SaveFontConfig("", FontConfig{
		InterfaceFontFamily: `"Source Code Pro", Inter, source code pro`,
		TextFontFamily:      "Lora",
		MonospaceFontFamily: "JetBrains Mono",
		BaseFontSize:        18,
	})
	if err != nil {
		t.Fatalf("SaveFontConfig root: %v", err)
	}
	if saved.InterfaceFontFamily != "Source Code Pro, Inter" || saved.TextFontFamily != "Lora" || saved.MonospaceFontFamily != "JetBrains Mono" || saved.BaseFontSize != 18 {
		t.Fatalf("unexpected saved root config: %+v", saved)
	}

	rawRoot, err := os.ReadFile(filepath.Join(dir, ".obsidian/appearance.json"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(rawRoot, []byte("\r\n")) {
		t.Error("LF appearance.json should remain LF")
	}
	var rootObj map[string]any
	if err := json.Unmarshal(rawRoot, &rootObj); err != nil {
		t.Fatal(err)
	}
	if rootObj["accentColor"] != "#de38ff" || rootObj["cssTheme"] != "Things" || rootObj["translucency"] != true {
		t.Fatalf("unknown keys were not preserved: %+v", rootObj)
	}
	if rootObj["interfaceFontFamily"] != "Source Code Pro, Inter" || rootObj["textFontFamily"] != "Lora" || rootObj["monospaceFontFamily"] != "JetBrains Mono" || rootObj["baseFontSize"] != float64(18) {
		t.Fatalf("font keys mismatch on disk: %+v", rootObj)
	}

	// Clearing fonts & resetting baseFontSize to 16 removes font keys while keeping unknown keys
	cleared, err := v.SaveFontConfig("", FontConfig{BaseFontSize: DefaultBaseFontSize})
	if err != nil {
		t.Fatalf("SaveFontConfig clear: %v", err)
	}
	if cleared.InterfaceFontFamily != "" || cleared.TextFontFamily != "" || cleared.MonospaceFontFamily != "" || cleared.BaseFontSize != 16 {
		t.Fatalf("unexpected cleared config: %+v", cleared)
	}
	rawCleared, _ := os.ReadFile(filepath.Join(dir, ".obsidian/appearance.json"))
	var clearedObj map[string]any
	_ = json.Unmarshal(rawCleared, &clearedObj)
	for _, key := range []string{"interfaceFontFamily", "textFontFamily", "monospaceFontFamily", "baseFontSize"} {
		if _, exists := clearedObj[key]; exists {
			t.Errorf("expected key %q to be omitted when reset to default", key)
		}
	}
	if clearedObj["accentColor"] != "#de38ff" || clearedObj["cssTheme"] != "Things" {
		t.Fatalf("unknown keys lost after reset: %+v", clearedObj)
	}

	// Sub-vault CRLF preservation
	if _, err := v.SaveFontConfig("Work", FontConfig{TextFontFamily: "Source Code Pro", BaseFontSize: 17}); err != nil {
		t.Fatalf("SaveFontConfig Work: %v", err)
	}
	rawWork, err := os.ReadFile(filepath.Join(dir, "Work/.obsidian/appearance.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(rawWork, []byte("\r\n")) {
		t.Errorf("expected Work appearance.json CRLF to be preserved: %q", string(rawWork))
	}

	// Validation checks
	if _, err := v.SaveFontConfig("", FontConfig{InterfaceFontFamily: "Inter; color: red", BaseFontSize: 16}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for semicolon injection, got %v", err)
	}
	if _, err := v.SaveFontConfig("", FontConfig{TextFontFamily: strings.Repeat("a", maxFontFamilyLength+1), BaseFontSize: 16}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for overlong font family, got %v", err)
	}
	if _, err := v.SaveFontConfig("", FontConfig{BaseFontSize: 5}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for too-small font size, got %v", err)
	}
	if _, err := v.SaveFontConfig("", FontConfig{BaseFontSize: 99}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for too-large font size, got %v", err)
	}
	if _, err := v.SaveFontConfig("MissingVault", FontConfig{BaseFontSize: 16}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for unknown sub-vault, got %v", err)
	}
}
