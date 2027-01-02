package vault

import (
	"bytes"
	"encoding/json"
)

const (
	gitSyncConfigPath = ".obsidian/glowink-git.json"

	// DefaultAutoSyncIntervalMinutes defaults to once per day (24 hours).
	DefaultAutoSyncIntervalMinutes = 1440
	MinAutoSyncIntervalMinutes     = 5
	MaxAutoSyncIntervalMinutes     = 10080 // 7 days
)

// GitSyncConfig controls background git auto-sync stored in .obsidian/glowink-git.json.
type GitSyncConfig struct {
	AutoSyncEnabled         bool `json:"autoSyncEnabled"`
	AutoSyncIntervalMinutes int  `json:"autoSyncIntervalMinutes"`
}

// DefaultGitSyncConfig returns safe defaults when .obsidian/glowink-git.json is absent.
func DefaultGitSyncConfig() GitSyncConfig {
	return GitSyncConfig{
		AutoSyncEnabled:         false,
		AutoSyncIntervalMinutes: DefaultAutoSyncIntervalMinutes,
	}
}

// ReadGitSyncConfig reads Glowink's git auto-sync config (.obsidian/glowink-git.json).
// Returns defaults if absent or malformed.
func (v *Vault) ReadGitSyncConfig() GitSyncConfig {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.readGitSyncConfigLocked()
}

func (v *Vault) readGitSyncConfigLocked() GitSyncConfig {
	cfg := DefaultGitSyncConfig()
	raw, err := v.root.ReadFile(gitSyncConfigPath)
	if err != nil {
		return cfg
	}
	var parsed struct {
		AutoSyncEnabled         *bool `json:"autoSyncEnabled"`
		AutoSyncIntervalMinutes *int  `json:"autoSyncIntervalMinutes"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return cfg
	}
	if parsed.AutoSyncEnabled != nil {
		cfg.AutoSyncEnabled = *parsed.AutoSyncEnabled
	}
	if parsed.AutoSyncIntervalMinutes != nil {
		mins := *parsed.AutoSyncIntervalMinutes
		if mins <= 0 {
			mins = DefaultAutoSyncIntervalMinutes
		} else if mins < MinAutoSyncIntervalMinutes {
			mins = MinAutoSyncIntervalMinutes
		} else if mins > MaxAutoSyncIntervalMinutes {
			mins = MaxAutoSyncIntervalMinutes
		}
		cfg.AutoSyncIntervalMinutes = mins
	}
	return cfg
}

// SaveGitSyncConfig validates and atomically writes .obsidian/glowink-git.json,
// preserving any unknown keys and existing CRLF line endings.
func (v *Vault) SaveGitSyncConfig(update GitSyncConfig) (GitSyncConfig, error) {
	mins := update.AutoSyncIntervalMinutes
	if mins == 0 {
		mins = DefaultAutoSyncIntervalMinutes
	}
	if mins < MinAutoSyncIntervalMinutes || mins > MaxAutoSyncIntervalMinutes {
		return GitSyncConfig{}, ErrInvalidPath
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	if err := v.root.MkdirAll(".obsidian", 0o755); err != nil {
		return GitSyncConfig{}, mapRootErr(err)
	}

	payload := map[string]any{}
	preserveCRLF := false
	if raw, err := v.root.ReadFile(gitSyncConfigPath); err == nil {
		preserveCRLF = bytes.Contains(raw, []byte("\r\n"))
		_ = json.Unmarshal(raw, &payload)
	}

	payload["autoSyncEnabled"] = update.AutoSyncEnabled
	payload["autoSyncIntervalMinutes"] = mins

	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return GitSyncConfig{}, err
	}
	encoded = append(encoded, '\n')
	if preserveCRLF {
		encoded = bytes.ReplaceAll(encoded, []byte("\n"), []byte("\r\n"))
	}

	if err := v.atomicWriteLocked(gitSyncConfigPath, encoded, 0o644); err != nil {
		return GitSyncConfig{}, err
	}
	return v.readGitSyncConfigLocked(), nil
}
