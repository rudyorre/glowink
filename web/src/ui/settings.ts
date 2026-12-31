import {
  combineDailyNotePath,
  previewDailyNotePath,
  splitDailyNotePath,
} from "../daily";
import {
  DEFAULT_BASE_FONT_SIZE,
  DEFAULT_FONT_SETTINGS,
  INTERFACE_FONT_SUGGESTIONS,
  MAX_SLIDER_FONT_SIZE,
  MIN_SLIDER_FONT_SIZE,
  MONOSPACE_FONT_SUGGESTIONS,
  TEXT_FONT_SUGGESTIONS,
  fontsEqual,
  normalizeFontSettings,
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
import type { DailyNoteConfig, VaultFontConfig } from "../types";
import { bindVisualViewport } from "./modal";

export type SettingsTabId = "general" | "appearance" | "editor" | "shortcuts";

export interface SettingsSavePayload {
  activeVault: string;
  folder: string;
  format: string;
  template: string;
  themeMode: ThemeMode;
  colorTheme: ColorThemeId;
  fonts: FontSettings;
  vimMode: boolean;
  showLineNumber: boolean;
  hotkeys: ResolvedHotkeys;
}

export interface SettingsDialogOptions {
  configs: DailyNoteConfig[];
  activeVault: string;
  themeMode?: ThemeMode;
  colorTheme?: ColorThemeId;
  fonts?: FontSettings;
  vaultFonts?: VaultFontConfig[];
  vimMode: boolean;
  showLineNumber: boolean;
  hideVimOption?: boolean;
  hotkeys?: ResolvedHotkeys;
  initialTab?: SettingsTabId;
  onPreviewTheme?: (mode: ThemeMode, colorTheme: ColorThemeId) => void;
  onPreviewFonts?: (fonts: FontSettings) => void;
  onSave: (payload: SettingsSavePayload) => Promise<void>;
}

function createFontDatalist(id: string, suggestions: readonly string[]): HTMLDataListElement {
  const dl = document.createElement("datalist");
  dl.id = id;
  for (const font of suggestions) {
    const opt = document.createElement("option");
    opt.value = font;
    dl.appendChild(opt);
  }
  return dl;
}

function createFontField(opts: {
  id: string;
  name: string;
  label: string;
  hint: string;
  placeholder: string;
  listId: string;
}): { wrap: HTMLDivElement; input: HTMLInputElement } {
  const wrap = document.createElement("div");
  wrap.className = "settings-font-field";

  const labelEl = document.createElement("label");
  labelEl.className = "dialog-label";
  labelEl.htmlFor = opts.id;
  labelEl.textContent = opts.label;

  const input = document.createElement("input");
  input.type = "text";
  input.id = opts.id;
  input.className = "input";
  input.name = opts.name;
  input.placeholder = opts.placeholder;
  input.autocomplete = "off";
  input.setAttribute("list", opts.listId);

  const hintEl = document.createElement("p");
  hintEl.className = "settings-hint";
  hintEl.textContent = opts.hint;

  wrap.append(labelEl, input, hintEl);
  return { wrap, input };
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

    const setActiveTab = (tab: SettingsTabId) => {
      activeTab = tab;
      for (const [id, btn] of tabBtns.entries()) {
        const isCurrent = id === tab;
        btn.classList.toggle("is-active", isCurrent);
        btn.setAttribute("aria-selected", String(isCurrent));
      }
      for (const [id, panel] of tabPanels.entries()) {
        panel.classList.toggle("is-hidden", id !== tab);
      }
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

    const form = document.createElement("form");
    form.className = "settings-form";

    const body = document.createElement("div");
    body.className = "settings-body";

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
    generalPanel.append(vaultGroup, dailyGroup);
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

    const resetFontsBtn = document.createElement("button");
    resetFontsBtn.type = "button";
    resetFontsBtn.className = "settings-link-btn";
    resetFontsBtn.textContent = "Reset defaults";

    fontHeaderRow.append(fontHeading, resetFontsBtn);

    const fontGroupHint = document.createElement("p");
    fontGroupHint.className = "settings-hint";
    fontGroupHint.textContent =
      "Saved to .obsidian/appearance.json. Previews live as you edit; Cancel reverts.";

    const interfaceList = createFontDatalist("glowink-fonts-interface", INTERFACE_FONT_SUGGESTIONS);
    const textList = createFontDatalist("glowink-fonts-text", TEXT_FONT_SUGGESTIONS);
    const monoList = createFontDatalist("glowink-fonts-mono", MONOSPACE_FONT_SUGGESTIONS);

    const interfaceFontField = createFontField({
      id: "settings-font-interface",
      name: "interfaceFontFamily",
      label: "Interface font",
      hint: "Base font for the interface. Comma-separated fallbacks supported.",
      placeholder: "Default (system UI)",
      listId: interfaceList.id,
    });

    const textFontField = createFontField({
      id: "settings-font-text",
      name: "textFontFamily",
      label: "Text font",
      hint: "Font for editing and reading views. Inherits interface font when blank.",
      placeholder: "Default (inherits interface font)",
      listId: textList.id,
    });

    const monoFontField = createFontField({
      id: "settings-font-monospace",
      name: "monospaceFontFamily",
      label: "Monospace font",
      hint: "Font for code blocks, inline code, and frontmatter.",
      placeholder: "Default (system monospace)",
      listId: monoList.id,
    });

    const sizeWrap = document.createElement("div");
    sizeWrap.className = "settings-font-field";

    const sizeHeader = document.createElement("div");
    sizeHeader.className = "settings-slider-header";

    const sizeLabel = document.createElement("label");
    sizeLabel.className = "dialog-label";
    sizeLabel.htmlFor = "settings-font-size";
    sizeLabel.textContent = "Font size";

    const sizeBadge = document.createElement("span");
    sizeBadge.className = "settings-size-badge";

    sizeHeader.append(sizeLabel, sizeBadge);

    const sizeInput = document.createElement("input");
    sizeInput.type = "range";
    sizeInput.id = "settings-font-size";
    sizeInput.name = "baseFontSize";
    sizeInput.className = "settings-slider";
    sizeInput.step = "1";
    sizeInput.setAttribute("aria-label", "Font size in pixels");

    const sizeHint = document.createElement("p");
    sizeHint.className = "settings-hint";
    sizeHint.textContent = "Font size in pixels that affects reading view and editor.";

    sizeWrap.append(sizeHeader, sizeInput, sizeHint);

    const fontPreview = document.createElement("div");
    fontPreview.className = "font-preview-card";
    const fontPreviewText = document.createElement("span");
    fontPreviewText.className = "font-preview-sample";
    fontPreviewText.textContent = "The quick brown fox jumps over the lazy dog. ";
    const fontPreviewCode = document.createElement("code");
    fontPreviewCode.className = "font-preview-code";
    fontPreviewCode.textContent = "[[wikilink]]";
    fontPreview.append(fontPreviewText, fontPreviewCode);

    const syncFontInputs = () => {
      interfaceFontField.input.value = draftFonts.interfaceFontFamily;
      textFontField.input.value = draftFonts.textFontFamily;
      monoFontField.input.value = draftFonts.monospaceFontFamily;
      const minBound = Math.min(MIN_SLIDER_FONT_SIZE, draftFonts.baseFontSize);
      const maxBound = Math.max(MAX_SLIDER_FONT_SIZE, draftFonts.baseFontSize);
      sizeInput.min = String(minBound);
      sizeInput.max = String(maxBound);
      sizeInput.value = String(draftFonts.baseFontSize);
      sizeBadge.textContent = `${draftFonts.baseFontSize}px`;
    };

    const previewDraftFonts = () => {
      sizeBadge.textContent = `${draftFonts.baseFontSize}px`;
      opts.onPreviewFonts?.(normalizeFontSettings(draftFonts));
      syncSaveButton();
    };

    interfaceFontField.input.addEventListener("input", () => {
      draftFonts = { ...draftFonts, interfaceFontFamily: interfaceFontField.input.value };
      previewDraftFonts();
    });
    textFontField.input.addEventListener("input", () => {
      draftFonts = { ...draftFonts, textFontFamily: textFontField.input.value };
      previewDraftFonts();
    });
    monoFontField.input.addEventListener("input", () => {
      draftFonts = { ...draftFonts, monospaceFontFamily: monoFontField.input.value };
      previewDraftFonts();
    });
    sizeInput.addEventListener("input", () => {
      const parsed = Number.parseInt(sizeInput.value, 10);
      draftFonts = {
        ...draftFonts,
        baseFontSize: Number.isFinite(parsed) ? parsed : DEFAULT_BASE_FONT_SIZE,
      };
      previewDraftFonts();
    });
    resetFontsBtn.addEventListener("click", () => {
      draftFonts = { ...DEFAULT_FONT_SETTINGS };
      syncFontInputs();
      previewDraftFonts();
    });

    fontGroup.append(
      fontHeaderRow,
      fontGroupHint,
      interfaceList,
      textList,
      monoList,
      interfaceFontField.wrap,
      textFontField.wrap,
      monoFontField.wrap,
      sizeWrap,
      fontPreview,
    );
    appearancePanel.append(modeGroup, themeGroup, fontGroup);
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
    setActiveTab(activeTab);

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

      if (draftThemeMode !== initialThemeMode || draftColorTheme !== initialColorTheme) return true;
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
    vimToggle.input.addEventListener("change", syncSaveButton);
    lineNumToggle.input.addEventListener("change", syncSaveButton);
    resetHotkeysBtn.addEventListener("click", syncSaveButton);
    loadVaultFields(false);

    const unbindViewport = bindVisualViewport(backdrop);

    const finish = (saved: boolean) => {
      if (!saved) {
        opts.onPreviewTheme?.(initialThemeMode, initialColorTheme);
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
      try {
        await opts.onSave({
          activeVault: vaultSelect.value,
          folder,
          format,
          template: templateInput.value.trim(),
          themeMode: draftThemeMode,
          colorTheme: draftColorTheme,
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
    if (activeTab === "general") {
      vaultSelect.focus();
    } else {
      tabBtns.get(activeTab)?.focus();
    }
  });
}
