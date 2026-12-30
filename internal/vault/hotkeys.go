package vault

import (
	"encoding/json"
	"strings"
)

const hotkeysConfigPath = ".obsidian/glowink-hotkeys.json"

// HotkeyBinding matches Obsidian's hotkeys.json entry schema.
type HotkeyBinding struct {
	Modifiers []string `json:"modifiers"`
	Key       string   `json:"key"`
}

// HotkeysMap maps Obsidian-style command IDs to their configured bindings.
type HotkeysMap map[string][]HotkeyBinding

var allowedModifierOrder = []string{"Mod", "Ctrl", "Meta", "Alt", "Shift"}

// ReadHotkeys reads Glowink's Obsidian-compatible hotkeys override file
// (.obsidian/glowink-hotkeys.json). Returns an empty map if absent or malformed.
func (v *Vault) ReadHotkeys() HotkeysMap {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.readHotkeysLocked()
}

func (v *Vault) readHotkeysLocked() HotkeysMap {
	out := HotkeysMap{}
	raw, err := v.root.ReadFile(hotkeysConfigPath)
	if err != nil {
		return out
	}
	var parsed map[string][]HotkeyBinding
	if json.Unmarshal(raw, &parsed) != nil {
		return out
	}
	for cmd, bindings := range parsed {
		cleanCmd := strings.TrimSpace(cmd)
		if !isValidCommandID(cleanCmd) {
			continue
		}
		norm, ok := normalizeBindings(bindings)
		if ok {
			out[cleanCmd] = norm
		}
	}
	return out
}

// SaveHotkeys validates and atomically writes .obsidian/glowink-hotkeys.json in
// Obsidian's hotkeys.json schema while preserving unknown command keys already on disk.
func (v *Vault) SaveHotkeys(updates HotkeysMap) (HotkeysMap, error) {
	normalized := make(HotkeysMap, len(updates))
	for cmd, bindings := range updates {
		cleanCmd := strings.TrimSpace(cmd)
		if !isValidCommandID(cleanCmd) {
			return nil, ErrInvalidPath
		}
		norm, ok := normalizeBindings(bindings)
		if !ok {
			return nil, ErrInvalidPath
		}
		normalized[cleanCmd] = norm
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	if err := v.root.MkdirAll(".obsidian", 0o755); err != nil {
		return nil, mapRootErr(err)
	}

	merged := v.readHotkeysLocked()
	for cmd, bindings := range normalized {
		if bindings == nil {
			delete(merged, cmd)
		} else {
			merged[cmd] = bindings
		}
	}

	encoded, err := json.MarshalIndent(merged, "", "  ")
	if err != nil {
		return nil, err
	}
	encoded = append(encoded, '\n')

	if err := v.atomicWriteLocked(hotkeysConfigPath, encoded, 0o644); err != nil {
		return nil, err
	}
	return v.readHotkeysLocked(), nil
}

func isValidCommandID(cmd string) bool {
	if cmd == "" || len(cmd) > 96 {
		return false
	}
	for _, r := range cmd {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == ':' || r == '-' || r == '_' || r == '.' {
			continue
		}
		return false
	}
	return true
}

func normalizeBindings(bindings []HotkeyBinding) ([]HotkeyBinding, bool) {
	if bindings == nil {
		return nil, true
	}
	if len(bindings) > 8 {
		return nil, false
	}
	out := make([]HotkeyBinding, 0, len(bindings))
	for _, b := range bindings {
		key := strings.TrimSpace(b.Key)
		if key == "" || len(key) > 32 {
			return nil, false
		}
		if len(key) == 1 && key[0] >= 'a' && key[0] <= 'z' {
			key = strings.ToUpper(key)
		}
		mods, ok := normalizeModifiers(b.Modifiers)
		if !ok {
			return nil, false
		}
		out = append(out, HotkeyBinding{
			Modifiers: mods,
			Key:       key,
		})
	}
	return out, true
}

func normalizeModifiers(mods []string) ([]string, bool) {
	seen := make(map[string]bool, len(mods))
	for _, raw := range mods {
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "mod":
			seen["Mod"] = true
		case "ctrl", "control":
			seen["Ctrl"] = true
		case "meta", "cmd", "command":
			seen["Meta"] = true
		case "alt", "opt", "option":
			seen["Alt"] = true
		case "shift":
			seen["Shift"] = true
		default:
			return nil, false
		}
	}
	out := make([]string, 0, len(seen))
	for _, m := range allowedModifierOrder {
		if seen[m] {
			out = append(out, m)
		}
	}
	return out, true
}
