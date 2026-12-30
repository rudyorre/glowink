import {
  combineDailyNotePath,
  previewDailyNotePath,
  splitDailyNotePath,
} from "../daily";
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
import type { DailyNoteConfig } from "../types";
import { bindVisualViewport } from "./modal";

export interface SettingsSavePayload {
  activeVault: string;
  folder: string;
  format: string;
  template: string;
  vimMode: boolean;
  showLineNumber: boolean;
  hotkeys: ResolvedHotkeys;
}

export interface SettingsDialogOptions {
  configs: DailyNoteConfig[];
  activeVault: string;
  vimMode: boolean;
  showLineNumber: boolean;
  hideVimOption?: boolean;
  hotkeys?: ResolvedHotkeys;
  onSave: (payload: SettingsSavePayload) => Promise<void>;
}

type SettingsTabId = "general" | "editor" | "shortcuts";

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

    // Tab bar (General / Editor / Shortcuts)
    const tabsBar = document.createElement("div");
    tabsBar.className = "settings-tabs";
    tabsBar.setAttribute("role", "tablist");

    const tabDefs: Array<{ id: SettingsTabId; label: string }> = [
      { id: "general", label: "General" },
      { id: "editor", label: "Editor" },
      ...(opts.hideVimOption ? [] : [{ id: "shortcuts" as const, label: "Shortcuts" }]),
    ];

    let activeTab: SettingsTabId = "general";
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

    body.append(generalPanel, editorPanel, ...(opts.hideVimOption ? [] : [shortcutsPanel]));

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

      if (!opts.hideVimOption && vimToggle.input.checked !== opts.vimMode) return true;
      if (lineNumToggle.input.checked !== opts.showLineNumber) return true;
      if (!opts.hideVimOption && hotkeysChanged(initialHotkeys, draftHotkeys)) return true;

      return false;
    };

    const syncSaveButton = () => {
      saveBtn.disabled = saving || !hasChanges();
    };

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

    const loadVaultFields = () => {
      const cfg = getSelectedConfig();
      dailyHeading.textContent = `Daily Notes (${cfg.label})`;
      pathInput.value = combineDailyNotePath(cfg);
      templateInput.value = cfg.template;
      errorEl.textContent = "";
      errorEl.classList.add("is-hidden");
      updatePreview();
    };

    vaultSelect.addEventListener("change", loadVaultFields);
    pathInput.addEventListener("input", updatePreview);
    templateInput.addEventListener("input", updatePreview);
    vimToggle.input.addEventListener("change", syncSaveButton);
    lineNumToggle.input.addEventListener("change", syncSaveButton);
    resetHotkeysBtn.addEventListener("click", syncSaveButton);
    loadVaultFields();

    const unbindViewport = bindVisualViewport(backdrop);

    const finish = (saved: boolean) => {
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
    vaultSelect.focus();
  });
}
