import {
  combineDailyNotePath,
  previewDailyNotePath,
  splitDailyNotePath,
} from "../daily";
import {
  DEFAULT_BASE_FONT_SIZE,
  DEFAULT_FONT_SETTINGS,
  MAX_SLIDER_FONT_SIZE,
  MIN_SLIDER_FONT_SIZE,
  clearPreviewWebFonts,
  ensurePreviewWebFontsLoaded,
  fontsEqual,
  formatCatalogPreviewFontFamily,
  getCachedLocalFonts,
  getFontCatalogForRole,
  isLocalFontAccessSupported,
  normalizeFontSettings,
  parseFontList,
  queryInstalledLocalFonts,
  type FontCatalogEntry,
  type FontRole,
  type FontSettings,
} from "../fonts";
import {
  HOTKEY_COMMANDS,
  cloneBindings,
  defaultHotkeys,
  detectMacPlatform,
  formatHotkey,
  hotkeyFromKeyboardEvent,
  hotkeysChanged,
  type HotkeyCommandId,
  type ResolvedHotkeys,
} from "../hotkeys";
import { icons } from "../icons";
import {
  COLOR_THEMES,
  DEFAULT_COLOR_THEME,
  type ColorThemeId,
  type ThemeMode,
} from "../themes";
import type {
  DailyNoteConfig,
  GitAutoSyncStatus,
  GitSyncConfig,
  VaultFontConfig,
} from "../types";
import {
  AUTO_SYNC_INTERVAL_PRESETS,
  DEFAULT_AUTO_SYNC_INTERVAL_MINUTES,
  formatAutoSyncInterval,
  formatSyncTimestamp,
} from "./gitChanges";
import {
  DEFAULT_HOME_ASCII,
  HOME_ASCII_STYLES,
  type ActiveHomeAsciiStyleId,
  type HomeAsciiStyleId,
} from "./homeAscii";
import { bindVisualViewport } from "./modal";

export type SettingsTabId = "general" | "appearance" | "editor" | "shortcuts";

export interface SettingsSavePayload {
  activeVault: string;
  folder: string;
  format: string;
  template: string;
  gitSync: GitSyncConfig;
  themeMode: ThemeMode;
  colorTheme: ColorThemeId;
  homeAscii: HomeAsciiStyleId;
  fonts: FontSettings;
  vimMode: boolean;
  showLineNumber: boolean;
  hotkeys: ResolvedHotkeys;
}

export interface SettingsDialogOptions {
  configs: DailyNoteConfig[];
  activeVault: string;
  gitEnabled?: boolean;
  gitSync?: GitSyncConfig;
  gitAutoSyncStatus?: GitAutoSyncStatus;
  themeMode?: ThemeMode;
  colorTheme?: ColorThemeId;
  homeAscii?: HomeAsciiStyleId;
  fonts?: FontSettings;
  vaultFonts?: VaultFontConfig[];
  vimMode: boolean;
  showLineNumber: boolean;
  hideVimOption?: boolean;
  hotkeys?: ResolvedHotkeys;
  initialTab?: SettingsTabId;
  initialScrollTops?: Partial<Record<SettingsTabId, number>>;
  onStateSnapshot?: (tab: SettingsTabId, scrollTops: Partial<Record<SettingsTabId, number>>) => void;
  onPreviewTheme?: (mode: ThemeMode, colorTheme: ColorThemeId) => void;
  onPreviewHomeAscii?: (style: HomeAsciiStyleId) => void;
  onPreviewFonts?: (fonts: FontSettings) => void;
  onSave: (payload: SettingsSavePayload) => Promise<void>;
}

interface FontComboboxHandle {
  wrap: HTMLDivElement;
  input: HTMLInputElement;
  setValue: (value: string) => void;
  setExtraLocalFonts: (families: readonly string[]) => void;
  isOpen: () => boolean;
  close: () => void;
}

interface ComboboxOptionItem {
  kind: "default" | "catalog" | "installed" | "custom";
  value: string;
  label: string;
  meta: string;
  selected: boolean;
  previewFontFamily?: string;
}

const CATEGORY_LABELS: Record<FontCatalogEntry["category"], string> = {
  sans: "Sans",
  serif: "Serif",
  mono: "Mono",
};

function splitActiveFontSegment(raw: string): { prefix: string; query: string } {
  const lastComma = raw.lastIndexOf(",");
  if (lastComma < 0) {
    return { prefix: "", query: raw.trim() };
  }
  const prefix = raw.slice(0, lastComma).trim();
  const query = raw.slice(lastComma + 1).trim();
  return { prefix, query };
}

function createFontCombobox(opts: {
  id: string;
  name: string;
  label: string;
  hint: string;
  placeholder: string;
  defaultOptionLabel: string;
  role: FontRole;
  initialLocalFonts?: readonly string[];
  onChange: (value: string) => void;
  onOpen?: () => void;
}): FontComboboxHandle {
  const catalog = getFontCatalogForRole(opts.role);
  let extraLocalFonts: string[] = [...(opts.initialLocalFonts ?? [])];
  const listboxId = `${opts.id}-listbox`;
  const hintId = `${opts.id}-hint`;

  const wrap = document.createElement("div");
  wrap.className = "settings-font-field";

  const labelEl = document.createElement("label");
  labelEl.className = "dialog-label";
  labelEl.htmlFor = opts.id;
  labelEl.textContent = opts.label;

  const combobox = document.createElement("div");
  combobox.className = "font-combobox";

  const inputWrap = document.createElement("div");
  inputWrap.className = "font-combobox-input-wrap";

  const input = document.createElement("input");
  input.type = "text";
  input.id = opts.id;
  input.className = "input font-combobox-input";
  input.name = opts.name;
  input.placeholder = opts.placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", listboxId);
  input.setAttribute("aria-describedby", hintId);

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "font-combobox-btn font-combobox-clear is-hidden";
  clearBtn.title = `Reset ${opts.label.toLowerCase()} to default`;
  clearBtn.setAttribute("aria-label", `Clear ${opts.label.toLowerCase()}`);
  clearBtn.tabIndex = -1;
  clearBtn.innerHTML = `<span aria-hidden="true">${icons.close}</span>`;

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "font-combobox-btn font-combobox-toggle";
  toggleBtn.title = `Show ${opts.label.toLowerCase()} options`;
  toggleBtn.setAttribute("aria-hidden", "true");
  toggleBtn.tabIndex = -1;
  toggleBtn.innerHTML = icons.chevronDown;

  inputWrap.append(input, clearBtn, toggleBtn);

  const menu = document.createElement("div");
  menu.id = listboxId;
  menu.className = "font-combobox-menu is-hidden";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", `${opts.label} options`);

  const liveStatus = document.createElement("div");
  liveStatus.className = "sr-only";
  liveStatus.setAttribute("role", "status");
  liveStatus.setAttribute("aria-live", "polite");
  liveStatus.setAttribute("aria-atomic", "true");

  combobox.append(inputWrap, menu, liveStatus);

  const hintEl = document.createElement("p");
  hintEl.id = hintId;
  hintEl.className = "settings-hint";
  hintEl.textContent = opts.hint;

  wrap.append(labelEl, combobox, hintEl);

  let open = false;
  let filterActive = false;
  let items: ComboboxOptionItem[] = [];
  let activeIdx = 0;

  const syncClearBtn = () => {
    clearBtn.classList.toggle("is-hidden", input.value.trim() === "");
  };

  const buildItems = (): ComboboxOptionItem[] => {
    const raw = input.value;
    const { prefix, query } = splitActiveFontSegment(raw);
    const activeQuery = filterActive ? query.toLowerCase() : "";
    const currentFamilies = new Set(parseFontList(raw).map((f) => f.toLowerCase()));
    const result: ComboboxOptionItem[] = [];

    if (!prefix && (!activeQuery || opts.defaultOptionLabel.toLowerCase().includes(activeQuery) || "default".includes(activeQuery))) {
      result.push({
        kind: "default",
        value: "",
        label: opts.defaultOptionLabel,
        meta: "Default",
        selected: currentFamilies.size === 0,
      });
    }

    for (const entry of catalog) {
      if (activeQuery && !entry.name.toLowerCase().includes(activeQuery)) {
        continue;
      }
      result.push({
        kind: "catalog",
        value: entry.name,
        label: entry.name,
        meta: entry.source === "system" ? `${CATEGORY_LABELS[entry.category]} · Local` : CATEGORY_LABELS[entry.category],
        selected: currentFamilies.has(entry.name.toLowerCase()),
        previewFontFamily: formatCatalogPreviewFontFamily(entry),
      });
    }

    for (const family of extraLocalFonts) {
      if (activeQuery && !family.toLowerCase().includes(activeQuery)) {
        continue;
      }
      const escaped = family.replace(/"/g, '\\"');
      result.push({
        kind: "installed",
        value: family,
        label: family,
        meta: "Installed",
        selected: currentFamilies.has(family.toLowerCase()),
        previewFontFamily: `"${escaped}", sans-serif`,
      });
    }

    if (activeQuery) {
      const exactMatch =
        catalog.some((e) => e.name.toLowerCase() === activeQuery) ||
        extraLocalFonts.some((f) => f.toLowerCase() === activeQuery);
      if (!exactMatch) {
        result.push({
          kind: "custom",
          value: query,
          label: `Use "${query}"`,
          meta: "Local font",
          selected: false,
        });
      }
    }

    return result;
  };

  const announceCount = () => {
    if (!open) {
      liveStatus.textContent = "";
      return;
    }
    const fontMatches = items.filter((item) => item.kind !== "custom").length;
    if (fontMatches === 0) {
      const { query } = splitActiveFontSegment(input.value);
      liveStatus.textContent = query
        ? `No catalog matches. Press Enter to use ${query}.`
        : "No matching fonts.";
      return;
    }
    liveStatus.textContent =
      fontMatches === 1 ? "1 font option available." : `${fontMatches} font options available.`;
  };

  const renderMenu = () => {
    menu.innerHTML = "";
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "font-combobox-empty";
      empty.textContent = "No matching fonts. Press Enter to use a local font name.";
      menu.appendChild(empty);
      input.removeAttribute("aria-activedescendant");
      announceCount();
      return;
    }

    activeIdx = Math.max(0, Math.min(activeIdx, items.length - 1));
    items.forEach((item, idx) => {
      // Non-tabbable role="option" managed via aria-activedescendant (WAI-ARIA APG Combobox).
      const optionEl = document.createElement("div");
      optionEl.id = `${listboxId}-opt-${idx}`;
      optionEl.className = `font-combobox-option${idx === activeIdx ? " is-active" : ""}${item.selected ? " is-selected" : ""}`;
      optionEl.setAttribute("role", "option");
      optionEl.setAttribute("aria-selected", String(item.selected));
      optionEl.dataset.fontValue = item.value;

      const nameEl = document.createElement("span");
      nameEl.className = `font-combobox-name${item.previewFontFamily ? " is-specimen" : ""}`;
      nameEl.textContent = item.label;
      if (item.previewFontFamily) {
        nameEl.style.fontFamily = item.previewFontFamily;
      }

      const metaEl = document.createElement("span");
      metaEl.className = "font-combobox-meta";
      if (item.selected) {
        const check = document.createElement("span");
        check.className = "font-combobox-check";
        check.setAttribute("aria-hidden", "true");
        check.textContent = "✓";
        metaEl.append(check, document.createTextNode(` ${item.meta}`));
      } else {
        metaEl.textContent = item.meta;
      }

      optionEl.append(nameEl, metaEl);
      optionEl.addEventListener("mouseenter", () => {
        activeIdx = idx;
        syncActiveHighlight(false);
      });
      // Prevent blur on input so click always fires cleanly.
      optionEl.addEventListener("mousedown", (e) => e.preventDefault());
      optionEl.addEventListener("click", () => selectItem(item));
      menu.appendChild(optionEl);
    });
    input.setAttribute("aria-activedescendant", `${listboxId}-opt-${activeIdx}`);
    announceCount();
  };

  const syncActiveHighlight = (scroll = true) => {
    const rows = menu.querySelectorAll<HTMLElement>(".font-combobox-option");
    rows.forEach((el, idx) => {
      el.classList.toggle("is-active", idx === activeIdx);
      if (scroll && idx === activeIdx && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    });
    if (rows[activeIdx]) {
      input.setAttribute("aria-activedescendant", rows[activeIdx].id);
    }
  };

  const closeMenu = () => {
    if (!open) return;
    open = false;
    filterActive = false;
    menu.classList.add("is-hidden");
    combobox.classList.remove("is-open");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    liveStatus.textContent = "";
  };

  const openMenu = (filter: boolean) => {
    ensurePreviewWebFontsLoaded();
    filterActive = filter;
    items = buildItems();
    const selectedIdx = items.findIndex((item) => item.selected);
    activeIdx = !filter && selectedIdx >= 0 ? selectedIdx : 0;
    if (!open) {
      opts.onOpen?.();
      open = true;
      menu.classList.remove("is-hidden");
      combobox.classList.add("is-open");
      input.setAttribute("aria-expanded", "true");
    }
    renderMenu();
    if (typeof menu.scrollIntoView === "function") {
      menu.scrollIntoView({ block: "nearest" });
    }
  };

  const selectItem = (item: ComboboxOptionItem) => {
    let nextValue = "";
    if (item.kind !== "default") {
      const { prefix } = splitActiveFontSegment(input.value);
      nextValue = prefix && filterActive ? `${prefix}, ${item.value}` : item.value;
    }
    input.value = nextValue;
    syncClearBtn();
    opts.onChange(nextValue);
    closeMenu();
  };

  input.addEventListener("focus", () => {
    openMenu(false);
  });

  input.addEventListener("click", () => {
    if (!open) {
      openMenu(false);
    }
  });

  input.addEventListener("input", () => {
    syncClearBtn();
    opts.onChange(input.value);
    openMenu(true);
  });

  input.addEventListener("blur", () => {
    closeMenu();
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        openMenu(false);
      } else if (!e.altKey && items.length > 0) {
        activeIdx = (activeIdx + 1) % items.length;
        syncActiveHighlight(true);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        openMenu(false);
      } else if (items.length > 0) {
        activeIdx = (activeIdx - 1 + items.length) % items.length;
        syncActiveHighlight(true);
      }
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      const target = items[activeIdx];
      if (target) {
        selectItem(target);
      } else {
        closeMenu();
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    }
  });

  toggleBtn.addEventListener("mousedown", (e) => e.preventDefault());
  toggleBtn.addEventListener("click", () => {
    if (open) {
      closeMenu();
    } else {
      input.focus();
      openMenu(false);
    }
  });

  clearBtn.addEventListener("mousedown", (e) => e.preventDefault());
  clearBtn.addEventListener("click", () => {
    input.value = "";
    syncClearBtn();
    opts.onChange("");
    input.focus();
    openMenu(false);
  });

  return {
    wrap,
    input,
    setValue(value: string) {
      input.value = value;
      syncClearBtn();
    },
    setExtraLocalFonts(families: readonly string[]) {
      extraLocalFonts = [...families];
      if (open) {
        items = buildItems();
        renderMenu();
      }
    },
    isOpen: () => open,
    close: closeMenu,
  };
}

function createToggleRow(
  name: string,
  labelText: string,
  hintText: string,
  checked: boolean,
): { row: HTMLLabelElement; input: HTMLInputElement } {
  const row = document.createElement("label");
  row.className = "settings-toggle";

  const textWrap = document.createElement("span");
  textWrap.className = "settings-toggle-text";
  const labelEl = document.createElement("span");
  labelEl.className = "settings-toggle-label";
  labelEl.textContent = labelText;
  const hintEl = document.createElement("span");
  hintEl.className = "settings-toggle-hint";
  hintEl.textContent = hintText;
  textWrap.append(labelEl, hintEl);

  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.className = "toggle-switch";
  input.name = name;
  input.checked = checked;

  row.append(textWrap, input);
  return { row, input };
}

export function openSettingsDialog(opts: SettingsDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "modal dialog-modal settings-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Settings");

    // Fixed Header
    const head = document.createElement("div");
    head.className = "settings-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "settings-title-wrap";
    const title = document.createElement("h3");
    title.className = "dialog-title";
    title.textContent = "Settings";
    titleWrap.appendChild(title);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn settings-close-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close settings");
    closeBtn.innerHTML = icons.close;

    head.append(titleWrap, closeBtn);

    // Tab bar (General / Appearance / Editor / Shortcuts)
    const tabsBar = document.createElement("div");
    tabsBar.className = "settings-tabs";
    tabsBar.setAttribute("role", "tablist");

    const tabDefs: Array<{ id: SettingsTabId; label: string }> = [
      { id: "general", label: "General" },
      { id: "appearance", label: "Appearance" },
      { id: "editor", label: "Editor" },
      ...(opts.hideVimOption ? [] : [{ id: "shortcuts" as const, label: "Shortcuts" }]),
    ];

    let activeTab: SettingsTabId =
      opts.initialTab && tabDefs.some((t) => t.id === opts.initialTab)
        ? opts.initialTab
        : "general";
    const tabBtns = new Map<SettingsTabId, HTMLButtonElement>();
    const tabPanels = new Map<SettingsTabId, HTMLElement>();
    const tabScrollTops: Partial<Record<SettingsTabId, number>> = {
      ...(opts.initialScrollTops ?? {}),
    };

    const form = document.createElement("form");
    form.className = "settings-form";

    const body = document.createElement("div");
    body.className = "settings-body";

    const setActiveTab = (tab: SettingsTabId, savePrevScroll = true) => {
      if (savePrevScroll) {
        tabScrollTops[activeTab] = body.scrollTop;
      }
      activeTab = tab;
      for (const [id, btn] of tabBtns.entries()) {
        const isCurrent = id === tab;
        btn.classList.toggle("is-active", isCurrent);
        btn.setAttribute("aria-selected", String(isCurrent));
      }
      for (const [id, panel] of tabPanels.entries()) {
        panel.classList.toggle("is-hidden", id !== tab);
      }
      body.scrollTop = tabScrollTops[tab] ?? 0;
    };

    for (const def of tabDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `settings-tab${def.id === activeTab ? " is-active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(def.id === activeTab));
      btn.textContent = def.label;
      btn.addEventListener("click", () => setActiveTab(def.id));
      tabsBar.appendChild(btn);
      tabBtns.set(def.id, btn);
    }

    // --- Tab 1: General (Vault + Daily Notes) ---
    const generalPanel = document.createElement("div");
    generalPanel.className = "settings-panel";

    const vaultGroup = document.createElement("div");
    vaultGroup.className = "settings-group";

    const vaultLabel = document.createElement("label");
    vaultLabel.className = "dialog-label";
    vaultLabel.textContent = "Active vault";

    const vaultSelect = document.createElement("select");
    vaultSelect.className = "input";
    vaultSelect.name = "activeVault";
    for (const cfg of opts.configs) {
      const option = document.createElement("option");
      option.value = cfg.vault;
      option.textContent = cfg.vault === "" ? `${cfg.label} (root)` : cfg.label;
      vaultSelect.appendChild(option);
    }
    const initialActiveVault = opts.configs.some((c) => c.vault === opts.activeVault)
      ? opts.activeVault
      : (opts.configs[0]?.vault ?? "");
    vaultSelect.value = initialActiveVault;

    const vaultHint = document.createElement("p");
    vaultHint.className = "settings-hint";
    vaultHint.textContent = "Scopes the file tree, Quick Switcher, and Today's Daily Note target.";
    vaultGroup.append(vaultLabel, vaultSelect, vaultHint);

    const dailyGroup = document.createElement("div");
    dailyGroup.className = "settings-group";

    const dailyHeading = document.createElement("div");
    dailyHeading.className = "settings-section-title";

    const pathLabel = document.createElement("label");
    pathLabel.className = "dialog-label";
    pathLabel.textContent = "Daily note path";
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.className = "input";
    pathInput.name = "dailyPath";
    pathInput.placeholder = "e.g. Daily/YYYY/MM/YYYY-MM-DD-dddd";
    pathInput.autocomplete = "off";

    const pathHint = document.createElement("p");
    pathHint.className = "settings-hint";
    pathHint.textContent =
      "Relative to the active vault. Tokens: YYYY, MM, DD, dddd (e.g. Daily/YYYY/MM/YYYY-MM-DD-dddd).";

    const templateLabel = document.createElement("label");
    templateLabel.className = "dialog-label";
    templateLabel.textContent = "Template note (optional)";
    const templateInput = document.createElement("input");
    templateInput.type = "text";
    templateInput.className = "input";
    templateInput.name = "template";
    templateInput.placeholder = "e.g. Templates/Daily";
    templateInput.autocomplete = "off";

    const previewBox = document.createElement("div");
    previewBox.className = "settings-preview";
    const previewLabel = document.createElement("span");
    previewLabel.className = "settings-preview-label";
    previewLabel.textContent = "Today's note:";
    const previewPath = document.createElement("code");
    previewPath.className = "settings-preview-path";
    previewBox.append(previewLabel, previewPath);

    dailyGroup.append(
      dailyHeading,
      pathLabel,
      pathInput,
      pathHint,
      templateLabel,
      templateInput,
      previewBox,
    );

    const initialGitSync: GitSyncConfig = {
      autoSyncEnabled: Boolean(opts.gitSync?.autoSyncEnabled),
      autoSyncIntervalMinutes:
        opts.gitSync?.autoSyncIntervalMinutes && opts.gitSync.autoSyncIntervalMinutes > 0
          ? opts.gitSync.autoSyncIntervalMinutes
          : DEFAULT_AUTO_SYNC_INTERVAL_MINUTES,
    };

    const autoSyncToggle = createToggleRow(
      "autoSyncEnabled",
      "Auto-commit & push",
      "Periodically commits and pushes uncommitted vault edits from the host.",
      initialGitSync.autoSyncEnabled,
    );

    const autoSyncIntervalSelect = document.createElement("select");
    autoSyncIntervalSelect.className = "input";
    autoSyncIntervalSelect.name = "autoSyncIntervalMinutes";

    const hasPreset = AUTO_SYNC_INTERVAL_PRESETS.some(
      (p) => p.minutes === initialGitSync.autoSyncIntervalMinutes,
    );
    if (!hasPreset) {
      const customOpt = document.createElement("option");
      customOpt.value = String(initialGitSync.autoSyncIntervalMinutes);
      customOpt.textContent = formatAutoSyncInterval(initialGitSync.autoSyncIntervalMinutes);
      autoSyncIntervalSelect.appendChild(customOpt);
    }
    for (const preset of AUTO_SYNC_INTERVAL_PRESETS) {
      const option = document.createElement("option");
      option.value = String(preset.minutes);
      option.textContent = preset.label;
      autoSyncIntervalSelect.appendChild(option);
    }
    autoSyncIntervalSelect.value = String(initialGitSync.autoSyncIntervalMinutes);
    autoSyncIntervalSelect.disabled = !initialGitSync.autoSyncEnabled;

    if (opts.gitEnabled) {
      const gitGroup = document.createElement("div");
      gitGroup.className = "settings-group";

      const gitHeading = document.createElement("div");
      gitHeading.className = "settings-section-title";
      gitHeading.textContent = "Git Auto-Sync";

      const intervalLabel = document.createElement("label");
      intervalLabel.className = "dialog-label";
      intervalLabel.textContent = "Sync frequency";

      const gitHint = document.createElement("p");
      gitHint.className = "settings-hint";
      const statusParts: string[] = [
        "Saved to .obsidian/glowink-git.json. Skips sync when nothing has changed.",
      ];
      if (opts.gitAutoSyncStatus?.lastSyncAt) {
        statusParts.push(`Last auto-sync: ${formatSyncTimestamp(opts.gitAutoSyncStatus.lastSyncAt)}.`);
      }
      if (opts.gitAutoSyncStatus?.enabled && opts.gitAutoSyncStatus.nextSyncAt) {
        statusParts.push(`Next: ${formatSyncTimestamp(opts.gitAutoSyncStatus.nextSyncAt)}.`);
      }
      gitHint.textContent = statusParts.join(" ");

      gitGroup.append(
        gitHeading,
        autoSyncToggle.row,
        intervalLabel,
        autoSyncIntervalSelect,
        gitHint,
      );

      if (opts.gitAutoSyncStatus?.lastError) {
        const gitErr = document.createElement("p");
        gitErr.className = "settings-hint settings-git-error";
        gitErr.textContent = `Last auto-sync error: ${opts.gitAutoSyncStatus.lastError}`;
        gitGroup.appendChild(gitErr);
      }

      generalPanel.append(vaultGroup, dailyGroup, gitGroup);
    } else {
      generalPanel.append(vaultGroup, dailyGroup);
    }
    tabPanels.set("general", generalPanel);

    // --- Tab 2: Appearance (Color mode + Built-in color themes with live preview) ---
    const initialThemeMode: ThemeMode = opts.themeMode ?? "light";
    const initialColorTheme: ColorThemeId = opts.colorTheme ?? DEFAULT_COLOR_THEME;
    let draftThemeMode: ThemeMode = initialThemeMode;
    let draftColorTheme: ColorThemeId = initialColorTheme;

    const appearancePanel = document.createElement("div");
    appearancePanel.className = "settings-panel is-hidden";

    const modeGroup = document.createElement("div");
    modeGroup.className = "settings-group";

    const modeHeading = document.createElement("div");
    modeHeading.className = "settings-section-title";
    modeHeading.textContent = "Color mode";

    const modeSeg = document.createElement("div");
    modeSeg.className = "theme-mode-segment";
    modeSeg.setAttribute("role", "radiogroup");
    modeSeg.setAttribute("aria-label", "Color mode");

    const modeBtns = new Map<ThemeMode, HTMLButtonElement>();
    const themeCards = new Map<ColorThemeId, HTMLButtonElement>();

    const renderAppearanceState = () => {
      for (const [m, btn] of modeBtns.entries()) {
        const active = m === draftThemeMode;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-checked", String(active));
      }
      for (const preset of COLOR_THEMES) {
        const card = themeCards.get(preset.id);
        if (!card) continue;
        const active = preset.id === draftColorTheme;
        card.classList.toggle("is-active", active);
        card.setAttribute("aria-checked", String(active));

        const sw = preset.preview[draftThemeMode];
        const previewEl = card.querySelector<HTMLElement>(".theme-swatch");
        if (previewEl) {
          previewEl.style.setProperty("--sw-bg", sw.bg);
          previewEl.style.setProperty("--sw-sidebar", sw.sidebar);
          previewEl.style.setProperty("--sw-accent", sw.accent);
          previewEl.style.setProperty("--sw-text", sw.text);
          previewEl.style.setProperty("--sw-border", sw.border);
        }
      }
    };

    const previewDraftTheme = () => {
      renderAppearanceState();
      opts.onPreviewTheme?.(draftThemeMode, draftColorTheme);
      syncSaveButton();
    };

    for (const def of [
      { mode: "light" as const, label: "Light", icon: icons.sun },
      { mode: "dark" as const, label: "Dark", icon: icons.moon },
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "theme-mode-btn";
      btn.setAttribute("role", "radio");
      btn.dataset.themeMode = def.mode;
      btn.innerHTML = `${def.icon}<span>${def.label}</span>`;
      btn.addEventListener("click", () => {
        if (draftThemeMode === def.mode) return;
        draftThemeMode = def.mode;
        previewDraftTheme();
      });
      modeBtns.set(def.mode, btn);
      modeSeg.appendChild(btn);
    }

    modeGroup.append(modeHeading, modeSeg);

    const themeGroup = document.createElement("div");
    themeGroup.className = "settings-group";

    const themeHeading = document.createElement("div");
    themeHeading.className = "settings-section-title";
    themeHeading.textContent = "Color theme";

    const themeHint = document.createElement("p");
    themeHint.className = "settings-hint";
    themeHint.textContent = "Previews live as you pick. Cancel reverts to your previous theme.";

    const themeGrid = document.createElement("div");
    themeGrid.className = "theme-grid";
    themeGrid.setAttribute("role", "radiogroup");
    themeGrid.setAttribute("aria-label", "Color theme");

    for (const preset of COLOR_THEMES) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "theme-card";
      card.setAttribute("role", "radio");
      card.dataset.colorTheme = preset.id;

      const swatch = document.createElement("div");
      swatch.className = "theme-swatch";
      swatch.setAttribute("aria-hidden", "true");
      swatch.innerHTML =
        `<span class="theme-swatch-side"></span>` +
        `<span class="theme-swatch-main">` +
        `<span class="theme-swatch-bar is-accent"></span>` +
        `<span class="theme-swatch-bar"></span>` +
        `<span class="theme-swatch-bar is-short"></span>` +
        `</span>`;

      const meta = document.createElement("div");
      meta.className = "theme-card-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "theme-card-name";
      nameEl.textContent = preset.name;
      const descEl = document.createElement("span");
      descEl.className = "theme-card-desc";
      descEl.textContent = preset.description;
      meta.append(nameEl, descEl);

      card.append(swatch, meta);
      card.addEventListener("click", () => {
        if (draftColorTheme === preset.id) return;
        draftColorTheme = preset.id;
        previewDraftTheme();
      });

      themeCards.set(preset.id, card);
      themeGrid.appendChild(card);
    }

    renderAppearanceState();
    themeGroup.append(themeHeading, themeHint, themeGrid);

    // Homepage interactive ASCII art background (optional, live preview)
    const initialHomeAscii: HomeAsciiStyleId = opts.homeAscii ?? DEFAULT_HOME_ASCII;
    let draftHomeAscii: HomeAsciiStyleId = initialHomeAscii;
    let lastActiveAsciiStyle: ActiveHomeAsciiStyleId =
      initialHomeAscii !== "off"
        ? initialHomeAscii
        : DEFAULT_HOME_ASCII !== "off"
          ? DEFAULT_HOME_ASCII
          : "drip";

    const homeBgGroup = document.createElement("div");
    homeBgGroup.className = "settings-group";

    const homeBgHeading = document.createElement("div");
    homeBgHeading.className = "settings-section-title";
    homeBgHeading.textContent = "Homepage background";

    const homeAsciiToggle = createToggleRow(
      "homeAsciiEnabled",
      "ASCII art background",
      "Interactive muted ASCII art behind the home dashboard. Previews live; Cancel reverts.",
      initialHomeAscii !== "off",
    );

    const asciiStyleGrid = document.createElement("div");
    asciiStyleGrid.className = "ascii-style-grid";
    asciiStyleGrid.setAttribute("role", "radiogroup");
    asciiStyleGrid.setAttribute("aria-label", "Homepage ASCII art style");

    const asciiStyleCards = new Map<ActiveHomeAsciiStyleId, HTMLButtonElement>();

    const renderHomeAsciiState = () => {
      const enabled = draftHomeAscii !== "off";
      homeAsciiToggle.input.checked = enabled;
      asciiStyleGrid.classList.toggle("is-disabled", !enabled);
      for (const preset of HOME_ASCII_STYLES) {
        const card = asciiStyleCards.get(preset.id);
        if (!card) continue;
        const active = enabled && draftHomeAscii === preset.id;
        card.classList.toggle("is-active", active);
        card.setAttribute("aria-checked", String(active));
      }
    };

    const previewDraftHomeAscii = () => {
      renderHomeAsciiState();
      opts.onPreviewHomeAscii?.(draftHomeAscii);
      syncSaveButton();
    };

    homeAsciiToggle.input.addEventListener("change", () => {
      draftHomeAscii = homeAsciiToggle.input.checked ? lastActiveAsciiStyle : "off";
      previewDraftHomeAscii();
    });

    for (const preset of HOME_ASCII_STYLES) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "ascii-style-card";
      card.setAttribute("role", "radio");
      card.dataset.homeAsciiStyle = preset.id;

      const glyphEl = document.createElement("span");
      glyphEl.className = "ascii-style-glyph";
      glyphEl.setAttribute("aria-hidden", "true");
      glyphEl.textContent = preset.glyph;

      const meta = document.createElement("div");
      meta.className = "ascii-style-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "ascii-style-name";
      nameEl.textContent = preset.name;
      const descEl = document.createElement("span");
      descEl.className = "ascii-style-desc";
      descEl.textContent = preset.description;
      meta.append(nameEl, descEl);

      card.append(glyphEl, meta);
      card.addEventListener("click", () => {
        lastActiveAsciiStyle = preset.id;
        if (draftHomeAscii === preset.id) return;
        draftHomeAscii = preset.id;
        previewDraftHomeAscii();
      });

      asciiStyleCards.set(preset.id, card);
      asciiStyleGrid.appendChild(card);
    }

    renderHomeAsciiState();
    homeBgGroup.append(homeBgHeading, homeAsciiToggle.row, asciiStyleGrid);

    // Font settings (Obsidian appearance.json parity)
    const getFontsForVault = (vaultName: string): FontSettings => {
      const matched = opts.vaultFonts?.find((f) => f.vault === vaultName);
      if (matched) return normalizeFontSettings(matched);
      if (vaultName === initialActiveVault && opts.fonts) {
        return normalizeFontSettings(opts.fonts);
      }
      return { ...DEFAULT_FONT_SETTINGS };
    };

    const initialFonts = getFontsForVault(initialActiveVault);
    let draftFonts: FontSettings = { ...initialFonts };

    const fontGroup = document.createElement("div");
    fontGroup.className = "settings-group";

    const fontHeaderRow = document.createElement("div");
    fontHeaderRow.className = "settings-section-row";

    const fontHeading = document.createElement("div");
    fontHeading.className = "settings-section-title";

    const fontHeaderActions = document.createElement("div");
    fontHeaderActions.className = "settings-font-header-actions";

    const cachedLocal = getCachedLocalFonts();
    let detectLocalBtn: HTMLButtonElement | null = null;
    if (isLocalFontAccessSupported()) {
      detectLocalBtn = document.createElement("button");
      detectLocalBtn.type = "button";
      detectLocalBtn.className = "settings-link-btn settings-detect-fonts-btn";
      detectLocalBtn.textContent =
        cachedLocal.length > 0 ? `Local fonts (${cachedLocal.length})` : "Detect local fonts";
      fontHeaderActions.appendChild(detectLocalBtn);
    }

    const resetFontsBtn = document.createElement("button");
    resetFontsBtn.type = "button";
    resetFontsBtn.className = "settings-link-btn";
    resetFontsBtn.textContent = "Reset defaults";

    fontHeaderActions.appendChild(resetFontsBtn);
    fontHeaderRow.append(fontHeading, fontHeaderActions);

    const fontGroupHint = document.createElement("p");
    fontGroupHint.className = "settings-hint";
    fontGroupHint.textContent =
      "Saved to .obsidian/appearance.json. Previews live as you edit; Cancel reverts.";

    const localFontStatus = document.createElement("div");
    localFontStatus.className = "sr-only";
    localFontStatus.setAttribute("role", "status");
    localFontStatus.setAttribute("aria-live", "polite");

    const fontComboboxes: FontComboboxHandle[] = [];
    const closeAllFontComboboxes = (except?: FontComboboxHandle): boolean => {
      let closedAny = false;
      for (const cb of fontComboboxes) {
        if (cb !== except && cb.isOpen()) {
          cb.close();
          closedAny = true;
        }
      }
      return closedAny;
    };

    const syncSizeMeta = () => {
      sizeBadge.textContent = `${draftFonts.baseFontSize}px`;
      sizeInput.setAttribute("aria-valuetext", `${draftFonts.baseFontSize} pixels`);
      sizeResetBtn.classList.toggle("is-hidden", draftFonts.baseFontSize === DEFAULT_BASE_FONT_SIZE);
    };

    const previewDraftFonts = () => {
      syncSizeMeta();
      opts.onPreviewFonts?.(normalizeFontSettings(draftFonts));
      syncSaveButton();
    };

    const interfaceFontField = createFontCombobox({
      id: "settings-font-interface",
      name: "interfaceFontFamily",
      label: "Interface font",
      hint: "Base font for the interface. Comma-separated fallbacks supported.",
      placeholder: "Default (system UI)",
      defaultOptionLabel: "Default (system UI)",
      role: "interface",
      initialLocalFonts: cachedLocal,
      onOpen: () => closeAllFontComboboxes(interfaceFontField),
      onChange: (value) => {
        draftFonts = { ...draftFonts, interfaceFontFamily: value };
        previewDraftFonts();
      },
    });

    const textFontField = createFontCombobox({
      id: "settings-font-text",
      name: "textFontFamily",
      label: "Text font",
      hint: "Font for editing and reading views. Inherits interface font when blank.",
      placeholder: "Default (inherits interface font)",
      defaultOptionLabel: "Default (inherits interface font)",
      role: "text",
      initialLocalFonts: cachedLocal,
      onOpen: () => closeAllFontComboboxes(textFontField),
      onChange: (value) => {
        draftFonts = { ...draftFonts, textFontFamily: value };
        previewDraftFonts();
      },
    });

    const monoFontField = createFontCombobox({
      id: "settings-font-monospace",
      name: "monospaceFontFamily",
      label: "Monospace font",
      hint: "Font for code blocks, inline code, and frontmatter.",
      placeholder: "Default (system monospace)",
      defaultOptionLabel: "Default (system monospace)",
      role: "monospace",
      initialLocalFonts: cachedLocal,
      onOpen: () => closeAllFontComboboxes(monoFontField),
      onChange: (value) => {
        draftFonts = { ...draftFonts, monospaceFontFamily: value };
        previewDraftFonts();
      },
    });

    fontComboboxes.push(interfaceFontField, textFontField, monoFontField);

    if (detectLocalBtn) {
      const btn = detectLocalBtn;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "Detecting…";
        try {
          const detected = await queryInstalledLocalFonts();
          for (const cb of fontComboboxes) {
            cb.setExtraLocalFonts(detected);
          }
          btn.textContent = detected.length > 0 ? `Local fonts (${detected.length})` : "No extra local fonts";
          localFontStatus.textContent =
            detected.length > 0
              ? `Added ${detected.length} installed local fonts to font lists.`
              : "No additional installed local fonts found.";
        } catch {
          btn.textContent = "Detect local fonts";
          localFontStatus.textContent = "Local font detection was cancelled or blocked.";
        } finally {
          btn.disabled = false;
        }
      });
    }

    const sizeWrap = document.createElement("div");
    sizeWrap.className = "settings-font-field";

    const sizeHeader = document.createElement("div");
    sizeHeader.className = "settings-slider-header";

    const sizeLabel = document.createElement("label");
    sizeLabel.className = "dialog-label";
    sizeLabel.htmlFor = "settings-font-size";
    sizeLabel.textContent = "Font size";

    const sizeControls = document.createElement("div");
    sizeControls.className = "settings-size-controls";

    const sizeResetBtn = document.createElement("button");
    sizeResetBtn.type = "button";
    sizeResetBtn.className = "settings-link-btn settings-size-reset is-hidden";
    sizeResetBtn.textContent = "Reset";
    sizeResetBtn.setAttribute("aria-label", `Reset font size to ${DEFAULT_BASE_FONT_SIZE} pixels`);

    const sizeBadge = document.createElement("span");
    sizeBadge.className = "settings-size-badge";
    sizeBadge.setAttribute("aria-hidden", "true");

    sizeControls.append(sizeResetBtn, sizeBadge);
    sizeHeader.append(sizeLabel, sizeControls);

    const sizeHintId = "settings-font-size-hint";
    const sizeInput = document.createElement("input");
    sizeInput.type = "range";
    sizeInput.id = "settings-font-size";
    sizeInput.name = "baseFontSize";
    sizeInput.className = "settings-slider";
    sizeInput.step = "1";
    sizeInput.setAttribute("aria-describedby", sizeHintId);

    const sizeHint = document.createElement("p");
    sizeHint.id = sizeHintId;
    sizeHint.className = "settings-hint";
    sizeHint.textContent = "Font size in pixels that affects reading view and editor.";

    sizeWrap.append(sizeHeader, sizeInput, sizeHint);

    const fontPreview = document.createElement("div");
    fontPreview.className = "font-preview-card";
    fontPreview.setAttribute("aria-hidden", "true");
    const fontPreviewText = document.createElement("span");
    fontPreviewText.className = "font-preview-sample";
    fontPreviewText.textContent = "The quick brown fox jumps over the lazy dog. ";
    const fontPreviewCode = document.createElement("code");
    fontPreviewCode.className = "font-preview-code";
    fontPreviewCode.textContent = "[[wikilink]]";
    fontPreview.append(fontPreviewText, fontPreviewCode);

    const syncFontInputs = () => {
      interfaceFontField.setValue(draftFonts.interfaceFontFamily);
      textFontField.setValue(draftFonts.textFontFamily);
      monoFontField.setValue(draftFonts.monospaceFontFamily);
      const minBound = Math.min(MIN_SLIDER_FONT_SIZE, draftFonts.baseFontSize);
      const maxBound = Math.max(MAX_SLIDER_FONT_SIZE, draftFonts.baseFontSize);
      sizeInput.min = String(minBound);
      sizeInput.max = String(maxBound);
      sizeInput.value = String(draftFonts.baseFontSize);
      syncSizeMeta();
    };

    sizeInput.addEventListener("input", () => {
      const parsed = Number.parseInt(sizeInput.value, 10);
      draftFonts = {
        ...draftFonts,
        baseFontSize: Number.isFinite(parsed) ? parsed : DEFAULT_BASE_FONT_SIZE,
      };
      previewDraftFonts();
    });
    sizeResetBtn.addEventListener("click", () => {
      draftFonts = { ...draftFonts, baseFontSize: DEFAULT_BASE_FONT_SIZE };
      syncFontInputs();
      previewDraftFonts();
      sizeInput.focus();
    });
    resetFontsBtn.addEventListener("click", () => {
      closeAllFontComboboxes();
      draftFonts = { ...DEFAULT_FONT_SETTINGS };
      syncFontInputs();
      previewDraftFonts();
    });

    fontGroup.append(
      fontHeaderRow,
      fontGroupHint,
      localFontStatus,
      interfaceFontField.wrap,
      textFontField.wrap,
      monoFontField.wrap,
      sizeWrap,
      fontPreview,
    );
    appearancePanel.append(modeGroup, themeGroup, homeBgGroup, fontGroup);
    tabPanels.set("appearance", appearancePanel);

    // --- Tab 2: Editor ---
    const editorPanel = document.createElement("div");
    editorPanel.className = "settings-panel is-hidden";

    const editorGroup = document.createElement("div");
    editorGroup.className = "settings-group";

    const editorHeading = document.createElement("div");
    editorHeading.className = "settings-section-title";
    editorHeading.textContent = "Editor";

    const vimToggle = createToggleRow(
      "vimMode",
      "Vim keybindings",
      "Use modal Vim editing inside the markdown editor.",
      opts.vimMode,
    );
    const lineNumToggle = createToggleRow(
      "showLineNumber",
      "Line numbers",
      "Display line numbers in the editor gutter.",
      opts.showLineNumber,
    );

    editorGroup.append(
      editorHeading,
      ...(opts.hideVimOption ? [] : [vimToggle.row]),
      lineNumToggle.row,
    );
    editorPanel.appendChild(editorGroup);
    tabPanels.set("editor", editorPanel);

    // --- Tab 3: Shortcuts ---
    const isMac = detectMacPlatform();
    const initialHotkeys: ResolvedHotkeys = opts.hotkeys
      ? (Object.fromEntries(
          HOTKEY_COMMANDS.map((def) => [def.id, cloneBindings(opts.hotkeys![def.id] ?? [])]),
        ) as ResolvedHotkeys)
      : defaultHotkeys();
    const draftHotkeys: ResolvedHotkeys = Object.fromEntries(
      HOTKEY_COMMANDS.map((def) => [def.id, cloneBindings(initialHotkeys[def.id])]),
    ) as ResolvedHotkeys;

    const shortcutsPanel = document.createElement("div");
    shortcutsPanel.className = "settings-panel is-hidden";

    const hotkeysHeaderRow = document.createElement("div");
    hotkeysHeaderRow.className = "settings-section-row";

    const hotkeysHeading = document.createElement("div");
    hotkeysHeading.className = "settings-section-title";
    hotkeysHeading.textContent = "Keyboard shortcuts";

    const resetHotkeysBtn = document.createElement("button");
    resetHotkeysBtn.type = "button";
    resetHotkeysBtn.className = "settings-link-btn";
    resetHotkeysBtn.textContent = "Reset defaults";

    hotkeysHeaderRow.append(hotkeysHeading, resetHotkeysBtn);

    const hotkeysHint = document.createElement("p");
    hotkeysHint.className = "settings-hint";
    hotkeysHint.textContent =
      "Saved to .obsidian/glowink-hotkeys.json. Click a shortcut to record, or Backspace to clear.";

    const hotkeysList = document.createElement("div");
    hotkeysList.className = "settings-hotkeys-list";

    let recordingCmd: HotkeyCommandId | null = null;
    const hotkeyPillBtns = new Map<HotkeyCommandId, HTMLButtonElement>();

    const renderHotkeyPills = () => {
      for (const def of HOTKEY_COMMANDS) {
        const btn = hotkeyPillBtns.get(def.id);
        if (!btn) continue;
        const isRecording = recordingCmd === def.id;
        btn.classList.toggle("is-recording", isRecording);
        if (isRecording) {
          btn.textContent = "Press keys…";
          btn.classList.remove("is-unset");
        } else {
          const first = draftHotkeys[def.id]?.[0];
          if (first) {
            btn.textContent = formatHotkey(first, isMac);
            btn.classList.remove("is-unset");
          } else {
            btn.textContent = "Unset";
            btn.classList.add("is-unset");
          }
        }
      }
    };

    for (const def of HOTKEY_COMMANDS) {
      const row = document.createElement("div");
      row.className = "settings-hotkey-row";

      const labelEl = document.createElement("span");
      labelEl.className = "settings-hotkey-label";
      labelEl.textContent = def.label;

      const pillBtn = document.createElement("button");
      pillBtn.type = "button";
      pillBtn.className = "hotkey-pill";
      pillBtn.dataset.command = def.id;
      pillBtn.setAttribute("aria-label", `Shortcut for ${def.label}`);
      pillBtn.addEventListener("click", () => {
        recordingCmd = recordingCmd === def.id ? null : def.id;
        renderHotkeyPills();
      });

      hotkeyPillBtns.set(def.id, pillBtn);
      row.append(labelEl, pillBtn);
      hotkeysList.appendChild(row);
    }

    resetHotkeysBtn.addEventListener("click", () => {
      recordingCmd = null;
      const defs = defaultHotkeys();
      for (const def of HOTKEY_COMMANDS) {
        draftHotkeys[def.id] = cloneBindings(defs[def.id]);
      }
      renderHotkeyPills();
    });
    renderHotkeyPills();

    if (!opts.hideVimOption) {
      shortcutsPanel.append(hotkeysHeaderRow, hotkeysHint, hotkeysList);
      tabPanels.set("shortcuts", shortcutsPanel);
    }

    body.append(
      generalPanel,
      appearancePanel,
      editorPanel,
      ...(opts.hideVimOption ? [] : [shortcutsPanel]),
    );
    setActiveTab(activeTab, false);

    // Sticky Footer
    const footer = document.createElement("div");
    footer.className = "settings-footer";

    const errorEl = document.createElement("div");
    errorEl.className = "settings-error is-hidden";
    errorEl.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "dialog-actions settings-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-secondary";
    cancelBtn.textContent = "Cancel";

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "btn btn-primary";
    saveBtn.textContent = "Save";
    saveBtn.disabled = true;

    actions.append(cancelBtn, saveBtn);
    footer.append(errorEl, actions);

    form.append(body, footer);
    dialog.append(head, tabsBar, form);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const now = new Date();
    const getSelectedConfig = (): DailyNoteConfig =>
      opts.configs.find((c) => c.vault === vaultSelect.value) ?? {
        vault: vaultSelect.value,
        label: vaultSelect.value || "vault",
        enabled: true,
        folder: "",
        format: "YYYY-MM-DD",
        template: "",
        hasCustomConfig: false,
      };

    let saving = false;

    const hasChanges = (): boolean => {
      if (vaultSelect.value !== initialActiveVault) return true;

      const cfg = getSelectedConfig();
      const { folder, format } = splitDailyNotePath(pathInput.value);
      const normFolder = folder.trim().replace(/^\/+|\/+$/g, "");
      const normFormat = format.trim() || "YYYY-MM-DD";
      const normTemplate = templateInput.value.trim().replace(/^\/+/, "");

      const origFolder = cfg.folder.trim().replace(/^\/+|\/+$/g, "");
      const origFormat = cfg.format.trim() || "YYYY-MM-DD";
      const origTemplate = cfg.template.trim().replace(/^\/+/, "");

      if (normFolder !== origFolder || normFormat !== origFormat || normTemplate !== origTemplate) {
        return true;
      }

      if (opts.gitEnabled) {
        const draftInterval =
          Number.parseInt(autoSyncIntervalSelect.value, 10) || DEFAULT_AUTO_SYNC_INTERVAL_MINUTES;
        if (
          autoSyncToggle.input.checked !== initialGitSync.autoSyncEnabled ||
          draftInterval !== initialGitSync.autoSyncIntervalMinutes
        ) {
          return true;
        }
      }

      if (draftThemeMode !== initialThemeMode || draftColorTheme !== initialColorTheme) return true;
      if (draftHomeAscii !== initialHomeAscii) return true;
      if (!fontsEqual(draftFonts, getFontsForVault(vaultSelect.value))) return true;
      if (!opts.hideVimOption && vimToggle.input.checked !== opts.vimMode) return true;
      if (lineNumToggle.input.checked !== opts.showLineNumber) return true;
      if (!opts.hideVimOption && hotkeysChanged(initialHotkeys, draftHotkeys)) return true;

      return false;
    };

    function syncSaveButton(): void {
      saveBtn.disabled = saving || !hasChanges();
    }

    const updatePreview = () => {
      const base = getSelectedConfig();
      const { folder, format } = splitDailyNotePath(pathInput.value);
      const draft: DailyNoteConfig = {
        ...base,
        folder,
        format,
        template: templateInput.value.trim().replace(/^\/+/, ""),
      };
      previewPath.textContent = previewDailyNotePath(draft, now);
      syncSaveButton();
    };

    const loadVaultFields = (previewFonts = false) => {
      const cfg = getSelectedConfig();
      dailyHeading.textContent = `Daily Notes (${cfg.label})`;
      fontHeading.textContent = `Font (${cfg.label})`;
      pathInput.value = combineDailyNotePath(cfg);
      templateInput.value = cfg.template;
      draftFonts = getFontsForVault(vaultSelect.value);
      syncFontInputs();
      if (previewFonts) {
        opts.onPreviewFonts?.(normalizeFontSettings(draftFonts));
      }
      errorEl.textContent = "";
      errorEl.classList.add("is-hidden");
      updatePreview();
    };

    vaultSelect.addEventListener("change", () => loadVaultFields(true));
    pathInput.addEventListener("input", updatePreview);
    templateInput.addEventListener("input", updatePreview);
    autoSyncToggle.input.addEventListener("change", () => {
      autoSyncIntervalSelect.disabled = !autoSyncToggle.input.checked;
      syncSaveButton();
    });
    autoSyncIntervalSelect.addEventListener("change", syncSaveButton);
    vimToggle.input.addEventListener("change", syncSaveButton);
    lineNumToggle.input.addEventListener("change", syncSaveButton);
    resetHotkeysBtn.addEventListener("click", syncSaveButton);
    loadVaultFields(false);

    const unbindViewport = bindVisualViewport(backdrop);

    const finish = (saved: boolean) => {
      tabScrollTops[activeTab] = body.scrollTop;
      opts.onStateSnapshot?.(activeTab, { ...tabScrollTops });
      clearPreviewWebFonts();
      if (!saved) {
        opts.onPreviewTheme?.(initialThemeMode, initialColorTheme);
        opts.onPreviewHomeAscii?.(initialHomeAscii);
        opts.onPreviewFonts?.(initialFonts);
      }
      unbindViewport();
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      resolve(saved);
    };

    const onKey = (e: KeyboardEvent) => {
      if (recordingCmd) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          recordingCmd = null;
          renderHotkeyPills();
          return;
        }
        if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
          draftHotkeys[recordingCmd] = [];
          recordingCmd = null;
          renderHotkeyPills();
          syncSaveButton();
          return;
        }
        const recorded = hotkeyFromKeyboardEvent(e, isMac);
        if (recorded) {
          draftHotkeys[recordingCmd] = [recorded];
          recordingCmd = null;
          renderHotkeyPills();
          syncSaveButton();
        }
        return;
      }

      if (e.key === "Escape" && closeAllFontComboboxes()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (e.key === "Escape" && !saving) {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };

    closeBtn.addEventListener("click", () => {
      if (!saving) finish(false);
    });
    cancelBtn.addEventListener("click", () => {
      if (!saving) finish(false);
    });
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop && !saving) {
        e.preventDefault();
        finish(false);
      }
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saving || !hasChanges()) return;
      saving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving…";
      errorEl.textContent = "";
      errorEl.classList.add("is-hidden");

      const { folder, format } = splitDailyNotePath(pathInput.value);
      const draftAutoSyncInterval =
        Number.parseInt(autoSyncIntervalSelect.value, 10) || DEFAULT_AUTO_SYNC_INTERVAL_MINUTES;
      try {
        await opts.onSave({
          activeVault: vaultSelect.value,
          folder,
          format,
          template: templateInput.value.trim(),
          gitSync: {
            autoSyncEnabled: opts.gitEnabled ? autoSyncToggle.input.checked : initialGitSync.autoSyncEnabled,
            autoSyncIntervalMinutes: opts.gitEnabled
              ? draftAutoSyncInterval
              : initialGitSync.autoSyncIntervalMinutes,
          },
          themeMode: draftThemeMode,
          colorTheme: draftColorTheme,
          homeAscii: draftHomeAscii,
          fonts: normalizeFontSettings(draftFonts),
          vimMode: opts.hideVimOption ? opts.vimMode : vimToggle.input.checked,
          showLineNumber: lineNumToggle.input.checked,
          hotkeys: draftHotkeys,
        });
        finish(true);
      } catch (err) {
        saving = false;
        saveBtn.textContent = "Save";
        syncSaveButton();
        errorEl.textContent = err instanceof Error ? err.message : "Failed to save settings";
        errorEl.classList.remove("is-hidden");
      }
    });

    window.addEventListener("keydown", onKey, true);
    const savedScrollTop = tabScrollTops[activeTab] ?? 0;
    body.scrollTop = savedScrollTop;
    // Focus the active tab rather than vaultSelect so iOS Safari doesn't immediately open the native picker.
    tabBtns.get(activeTab)?.focus({ preventScroll: true });
    if (savedScrollTop > 0) {
      requestAnimationFrame(() => {
        if (body.isConnected) {
          body.scrollTop = savedScrollTop;
        }
      });
    }
  });
}
