package vault

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestHotkeysReadAndSave(t *testing.T) {
	dir := t.TempDir()
	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	// Empty map when .obsidian/glowink-hotkeys.json does not exist yet
	if got := v.ReadHotkeys(); len(got) != 0 {
		t.Fatalf("expected empty hotkeys, got %+v", got)
	}

	// Save valid Obsidian-schema bindings (normalizing casing & modifier order)
	saved, err := v.SaveHotkeys(HotkeysMap{
		"app:toggle-left-sidebar": {{Modifiers: []string{"mod"}, Key: "\\"}},
		"daily-notes":             {{Modifiers: []string{"shift", "alt"}, Key: "d"}},
		"app:open-settings":       {}, // explicitly unbound
	})
	if err != nil {
		t.Fatalf("SaveHotkeys failed: %v", err)
	}

	if got := saved["app:toggle-left-sidebar"]; len(got) != 1 || got[0].Key != "\\" || len(got[0].Modifiers) != 1 || got[0].Modifiers[0] != "Mod" {
		t.Fatalf("unexpected sidebar hotkey: %+v", got)
	}
	if got := saved["daily-notes"]; len(got) != 1 || got[0].Key != "D" || len(got[0].Modifiers) != 2 || got[0].Modifiers[0] != "Alt" || got[0].Modifiers[1] != "Shift" {
		t.Fatalf("unexpected daily-notes hotkey: %+v", got)
	}
	if got, ok := saved["app:open-settings"]; !ok || len(got) != 0 {
		t.Fatalf("expected explicit empty slice for unbound command, got %+v (ok=%v)", got, ok)
	}

	// Verify file on disk is clean JSON inside .obsidian/glowink-hotkeys.json
	raw, err := os.ReadFile(filepath.Join(dir, ".obsidian", "glowink-hotkeys.json"))
	if err != nil {
		t.Fatalf("expected glowink-hotkeys.json on disk: %v", err)
	}
	var disk map[string][]HotkeyBinding
	if err := json.Unmarshal(raw, &disk); err != nil {
		t.Fatalf("invalid json written: %v", err)
	}

	// Preserves existing custom keys when updating another command, and deletes key on nil slice
	saved2, err := v.SaveHotkeys(HotkeysMap{
		"switcher:open": {{Modifiers: []string{"Mod"}, Key: "K"}},
		"daily-notes":   nil,
	})
	if err != nil {
		t.Fatalf("second SaveHotkeys failed: %v", err)
	}
	if _, exists := saved2["daily-notes"]; exists {
		t.Fatalf("expected daily-notes to be removed on nil value, got %+v", saved2)
	}
	if len(saved2["app:toggle-left-sidebar"]) != 1 || len(saved2["switcher:open"]) != 1 {
		t.Fatalf("expected preserved + new keys, got %+v", saved2)
	}

	// Rejects invalid modifier
	if _, err := v.SaveHotkeys(HotkeysMap{
		"switcher:open": {{Modifiers: []string{"Hyper"}, Key: "K"}},
	}); err == nil {
		t.Fatalf("expected invalid modifier to fail")
	}
}
