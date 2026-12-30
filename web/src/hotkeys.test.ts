import { describe, expect, it } from "vitest";
import {
  buildHotkeysPayload,
  defaultHotkeys,
  formatHotkey,
  hotkeyFromKeyboardEvent,
  matchHotkeyCommand,
  resolveHotkeys,
} from "./hotkeys";

describe("hotkeys", () => {
  it("matches browser-safe macOS defaults and keeps Ctrl free for Vim on macOS", () => {
    const hk = defaultHotkeys();

    // Cmd+\ toggles sidebar on macOS
    expect(
      matchHotkeyCommand(
        { key: "\\", code: "Backslash", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        hk,
        true,
      ),
    ).toBe("app:toggle-left-sidebar");

    // Option+D (macOS produces "∂" as e.key) opens daily note via e.code
    expect(
      matchHotkeyCommand(
        { key: "∂", code: "KeyD", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false },
        hk,
        true,
      ),
    ).toBe("daily-notes");

    // Option+, (macOS produces "≤" as e.key) opens settings via e.code
    expect(
      matchHotkeyCommand(
        { key: "≤", code: "Comma", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false },
        hk,
        true,
      ),
    ).toBe("app:open-settings");

    // Vim Ctrl+D, Ctrl+E, Ctrl+K, Ctrl+\ must NOT trigger Mod shortcuts on macOS
    for (const [key, code] of [
      ["d", "KeyD"],
      ["e", "KeyE"],
      ["k", "KeyK"],
      ["\\", "Backslash"],
    ]) {
      expect(
        matchHotkeyCommand(
          { key, code, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
          hk,
          true,
        ),
      ).toBeNull();
    }

    // On Linux/Windows, Ctrl+\ and Ctrl+K DO match Mod
    expect(
      matchHotkeyCommand(
        { key: "\\", code: "Backslash", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        hk,
        false,
      ),
    ).toBe("app:toggle-left-sidebar");
  });

  it("records macOS Option combos using physical e.code and rejects unmodified keys", () => {
    expect(
      hotkeyFromKeyboardEvent(
        { key: "∂", code: "KeyD", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false },
        true,
      ),
    ).toEqual({ modifiers: ["Alt"], key: "D" });

    expect(
      hotkeyFromKeyboardEvent(
        { key: "\\", code: "Backslash", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        true,
      ),
    ).toEqual({ modifiers: ["Mod"], key: "\\" });

    // Bare modifier or plain Shift+A rejected
    expect(
      hotkeyFromKeyboardEvent(
        { key: "Meta", code: "MetaLeft", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        true,
      ),
    ).toBeNull();
    expect(
      hotkeyFromKeyboardEvent(
        { key: "A", code: "KeyA", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true },
        true,
      ),
    ).toBeNull();
  });

  it("formats bindings per platform and builds minimal save payloads", () => {
    expect(formatHotkey({ modifiers: ["Mod"], key: "\\" }, true)).toBe("⌘\\");
    expect(formatHotkey({ modifiers: ["Alt"], key: "D" }, true)).toBe("⌥D");
    expect(formatHotkey({ modifiers: ["Alt"], key: "," }, true)).toBe("⌥,");
    expect(formatHotkey({ modifiers: ["Mod"], key: "\\" }, false)).toBe("Ctrl+\\");

    const resolved = resolveHotkeys({
      "daily-notes": [{ modifiers: ["Mod", "Shift"], key: "J" }],
      "app:open-settings": [],
    });
    const payload = buildHotkeysPayload(resolved);
    expect(payload["daily-notes"]).toEqual([{ modifiers: ["Mod", "Shift"], key: "J" }]);
    expect(payload["app:open-settings"]).toEqual([]);
    expect(payload["switcher:open"]).toBeNull();
  });
});
