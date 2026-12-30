import type { HotkeyBinding, HotkeyModifier, HotkeysMap } from "./types";

export type HotkeyCommandId =
  | "switcher:open"
  | "app:toggle-left-sidebar"
  | "daily-notes"
  | "graph:open"
  | "app:open-settings"
  | "global-search:open"
  | "markdown:toggle-preview"
  | "editor:save-file";

export interface HotkeyCommandDef {
  id: HotkeyCommandId;
  label: string;
  shortLabel: string;
  defaultBindings: HotkeyBinding[];
}

export const HOTKEY_COMMANDS: readonly HotkeyCommandDef[] = [
  {
    id: "switcher:open",
    label: "Quick Switcher",
    shortLabel: "Switcher",
    defaultBindings: [{ modifiers: ["Mod"], key: "K" }],
  },
  {
    id: "app:toggle-left-sidebar",
    label: "Toggle Sidebar",
    shortLabel: "Sidebar",
    defaultBindings: [{ modifiers: ["Mod"], key: "\\" }],
  },
  {
    id: "daily-notes",
    label: "Today's Daily Note",
    shortLabel: "Daily",
    defaultBindings: [{ modifiers: ["Alt"], key: "D" }],
  },
  {
    id: "graph:open",
    label: "Graph View",
    shortLabel: "Graph",
    defaultBindings: [{ modifiers: ["Alt"], key: "G" }],
  },
  {
    id: "app:open-settings",
    label: "Settings",
    shortLabel: "Settings",
    defaultBindings: [{ modifiers: ["Alt"], key: "," }],
  },
  {
    id: "global-search:open",
    label: "Search Vault",
    shortLabel: "Search",
    defaultBindings: [{ modifiers: ["Mod", "Shift"], key: "F" }],
  },
  {
    id: "markdown:toggle-preview",
    label: "Cycle View Mode",
    shortLabel: "View",
    defaultBindings: [{ modifiers: ["Mod"], key: "E" }],
  },
  {
    id: "editor:save-file",
    label: "Save Note",
    shortLabel: "Save",
    defaultBindings: [{ modifiers: ["Mod"], key: "S" }],
  },
];

export type ResolvedHotkeys = Record<HotkeyCommandId, HotkeyBinding[]>;

const MODIFIER_ORDER: readonly HotkeyModifier[] = ["Mod", "Ctrl", "Meta", "Alt", "Shift"];

const CODE_TO_KEY: Record<string, string> = {
  Backslash: "\\",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "Space",
};

const BARE_MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "OS"]);

export function detectMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

export function normalizeEventKey(e: Pick<KeyboardEvent, "key" | "code">): string {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (code in CODE_TO_KEY) {
    return CODE_TO_KEY[code];
  }
  const key = e.key || "";
  if (key === " ") return "Space";
  if (key.length === 1 && key >= "a" && key <= "z") {
    return key.toUpperCase();
  }
  return key;
}

export function cloneBindings(bindings: HotkeyBinding[]): HotkeyBinding[] {
  return bindings.map((b) => ({ modifiers: [...b.modifiers], key: b.key }));
}

export function defaultHotkeys(): ResolvedHotkeys {
  const out = {} as ResolvedHotkeys;
  for (const def of HOTKEY_COMMANDS) {
    out[def.id] = cloneBindings(def.defaultBindings);
  }
  return out;
}

export function resolveHotkeys(overrides?: Record<string, HotkeyBinding[]>): ResolvedHotkeys {
  const out = defaultHotkeys();
  if (!overrides) return out;
  for (const def of HOTKEY_COMMANDS) {
    if (Object.prototype.hasOwnProperty.call(overrides, def.id) && Array.isArray(overrides[def.id])) {
      out[def.id] = cloneBindings(overrides[def.id]);
    }
  }
  return out;
}

export function matchesHotkey(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  binding: HotkeyBinding,
  isMac: boolean,
): boolean {
  let wantMeta = false;
  let wantCtrl = false;
  let wantAlt = false;
  let wantShift = false;

  for (const mod of binding.modifiers) {
    switch (mod) {
      case "Mod":
        if (isMac) wantMeta = true;
        else wantCtrl = true;
        break;
      case "Meta":
        wantMeta = true;
        break;
      case "Ctrl":
        wantCtrl = true;
        break;
      case "Alt":
        wantAlt = true;
        break;
      case "Shift":
        wantShift = true;
        break;
    }
  }

  if (
    Boolean(e.metaKey) !== wantMeta ||
    Boolean(e.ctrlKey) !== wantCtrl ||
    Boolean(e.altKey) !== wantAlt ||
    Boolean(e.shiftKey) !== wantShift
  ) {
    return false;
  }

  const eventKey = normalizeEventKey(e);
  return eventKey.toLowerCase() === binding.key.toLowerCase();
}

export function matchHotkeyCommand(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  hotkeys: ResolvedHotkeys,
  isMac: boolean,
): HotkeyCommandId | null {
  for (const def of HOTKEY_COMMANDS) {
    const bindings = hotkeys[def.id] ?? [];
    for (const b of bindings) {
      if (matchesHotkey(e, b, isMac)) {
        return def.id;
      }
    }
  }
  return null;
}

/**
 * Converts a keyboard press in the Settings shortcut recorder into a HotkeyBinding.
 * Returns null for bare modifier presses or unmodified typing keys.
 */
export function hotkeyFromKeyboardEvent(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  isMac: boolean,
): HotkeyBinding | null {
  if (BARE_MODIFIER_KEYS.has(e.key)) return null;
  const key = normalizeEventKey(e);
  if (!key) return null;

  const mods = new Set<HotkeyModifier>();
  if (isMac) {
    if (e.metaKey) mods.add("Mod");
    if (e.ctrlKey) mods.add("Ctrl");
  } else {
    if (e.ctrlKey) mods.add("Mod");
    if (e.metaKey) mods.add("Meta");
  }
  if (e.altKey) mods.add("Alt");
  if (e.shiftKey) mods.add("Shift");

  // Require at least one non-Shift modifier so normal typing is never captured as a global hotkey.
  if (!mods.has("Mod") && !mods.has("Alt") && !mods.has("Ctrl") && !mods.has("Meta")) {
    return null;
  }

  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  return { modifiers: ordered, key };
}

export function formatHotkey(binding: HotkeyBinding, isMac: boolean): string {
  const keyLabel = binding.key === "Space" ? "Space" : binding.key.length === 1 ? binding.key.toUpperCase() : binding.key;
  if (isMac) {
    const sym: Record<HotkeyModifier, string> = {
      Mod: "⌘",
      Meta: "⌘",
      Ctrl: "⌃",
      Alt: "⌥",
      Shift: "⇧",
    };
    const prefix = binding.modifiers.map((m) => sym[m]).join("");
    return `${prefix}${keyLabel}`;
  }
  const names: Record<HotkeyModifier, string> = {
    Mod: "Ctrl",
    Meta: "Meta",
    Ctrl: "Ctrl",
    Alt: "Alt",
    Shift: "Shift",
  };
  return [...binding.modifiers.map((m) => names[m]), keyLabel].join("+");
}

export function formatCommandHotkey(
  hotkeys: ResolvedHotkeys,
  id: HotkeyCommandId,
  isMac: boolean,
): string {
  const first = hotkeys[id]?.[0];
  return first ? formatHotkey(first, isMac) : "";
}

export function bindingsEqual(a: HotkeyBinding[], b: HotkeyBinding[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key.toLowerCase() !== b[i].key.toLowerCase()) return false;
    if (a[i].modifiers.length !== b[i].modifiers.length) return false;
    for (let j = 0; j < a[i].modifiers.length; j++) {
      if (a[i].modifiers[j] !== b[i].modifiers[j]) return false;
    }
  }
  return true;
}

/**
 * Builds the minimal PATCH payload for PUT /api/hotkeys:
 * - Commands matching default emit `null` (removes override key from glowink-hotkeys.json)
 * - Commands differing from default emit their explicit binding array (including `[]` if unbound)
 */
export function buildHotkeysPayload(draft: ResolvedHotkeys): HotkeysMap {
  const defaults = defaultHotkeys();
  const payload: HotkeysMap = {};
  for (const def of HOTKEY_COMMANDS) {
    const current = draft[def.id] ?? [];
    if (bindingsEqual(current, defaults[def.id])) {
      payload[def.id] = null;
    } else {
      payload[def.id] = cloneBindings(current);
    }
  }
  return payload;
}

export function hotkeysChanged(a: ResolvedHotkeys, b: ResolvedHotkeys): boolean {
  return HOTKEY_COMMANDS.some((def) => !bindingsEqual(a[def.id] ?? [], b[def.id] ?? []));
}
