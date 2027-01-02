import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { resetLocalFontsCacheForTests } from "../fonts";
import { openChoiceDialog, openGitChangesDialog, openQuickSwitcher, openSettingsDialog } from "./modal";

describe("Quick Switcher modal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
    delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
    resetLocalFontsCacheForTests();
  });

  it("preserves server-side fuzzy matches returned by /api/files?q=...", async () => {
    vi.useFakeTimers();
    const listSpy = vi.spyOn(api, "listFiles").mockImplementation(async (q = "") => {
      if (q === "wpt") {
        return {
          files: [
            {
              path: "Why Plain Text.md",
              name: "Why Plain Text.md",
              basename: "Why Plain Text",
              aliases: [],
              mtime: "2026-01-01T00:00:00Z",
            },
          ],
        };
      }
      return {
        files: [
          {
            path: "README.md",
            name: "README.md",
            basename: "README",
            aliases: [],
            mtime: "2026-01-01T00:00:00Z",
          },
          {
            path: "Why Plain Text.md",
            name: "Why Plain Text.md",
            basename: "Why Plain Text",
            aliases: [],
            mtime: "2026-01-01T00:00:00Z",
          },
        ],
      };
    });

    const onSelect = vi.fn();
    const close = openQuickSwitcher({
      initialFiles: [],
      onSelect,
      onCreate: vi.fn(),
    });

    const input = document.querySelector<HTMLInputElement>(".qs-input")!;
    input.value = "wpt";
    input.dispatchEvent(new Event("input"));

    await vi.advanceTimersByTimeAsync(150);
    expect(listSpy).toHaveBeenCalledWith("wpt");

    const titles = Array.from(document.querySelectorAll(".qs-item-title")).map((el) => el.textContent);
    expect(titles[0]).toBe("Why Plain Text");

    // Selecting first fuzzy match invokes onSelect with the resolved path
    document.querySelector<HTMLButtonElement>(".qs-item")?.click();
    expect(onSelect).toHaveBeenCalledWith("Why Plain Text.md");
    close();
  });

  it("surfaces matching actions and invokes onClose when close button is clicked", () => {
    vi.spyOn(api, "listFiles").mockResolvedValue({ files: [] });
    const onAction = vi.fn();
    const onClose = vi.fn();

    openQuickSwitcher({
      initialFiles: [],
      actions: [
        {
          title: "Today's Daily Note (Projects)",
          subtitle: "Projects/Daily/2026/12/2026-12-30-Wednesday.md",
          keywords: "daily today Projects",
          onSelect: onAction,
        },
      ],
      onSelect: vi.fn(),
      onCreate: vi.fn(),
      onClose,
    });

    const input = document.querySelector<HTMLInputElement>(".qs-input")!;
    input.value = "daily";
    input.dispatchEvent(new Event("input"));

    const first = document.querySelector<HTMLButtonElement>(".qs-item.is-action");
    expect(first?.querySelector(".qs-item-title")?.textContent).toBe("Today's Daily Note (Projects)");

    document.querySelector<HTMLButtonElement>(".qs-close-btn")?.click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("resolves selected sub-vault id from openChoiceDialog", async () => {
    const promise = openChoiceDialog({
      title: "Today's Daily Note",
      items: [
        { id: "Projects", title: "Projects", subtitle: "Projects/Daily/2026/12/2026-12-30-Wednesday.md" },
        { id: "", title: "vault", subtitle: "2026-12-30.md" },
      ],
    });

    const rows = document.querySelectorAll<HTMLButtonElement>(".choice-modal .qs-item");
    expect(rows.length).toBe(2);
    rows[0].click();

    await expect(promise).resolves.toBe("Projects");
  });

  it("loads vault daily-notes fields, updates live preview, and submits editor toggles from openSettingsDialog", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const promise = openSettingsDialog({
      activeVault: "",
      vimMode: true,
      showLineNumber: true,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
        {
          vault: "GoogleX",
          label: "GoogleX",
          enabled: true,
          folder: "Daily",
          format: "YYYY/MM/YYYY-MM-DD-dddd",
          template: "",
          hasCustomConfig: true,
        },
      ],
      onSave,
    });

    const select = document.querySelector<HTMLSelectElement>('select[name="activeVault"]')!;
    const pathInput = document.querySelector<HTMLInputElement>('input[name="dailyPath"]')!;
    const preview = document.querySelector<HTMLElement>(".settings-preview-path")!;
    const vimInput = document.querySelector<HTMLInputElement>('input[name="vimMode"]')!;
    const lineNumInput = document.querySelector<HTMLInputElement>('input[name="showLineNumber"]')!;
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;

    // Defaults to root vault and initial editor settings; Save is disabled with no changes
    // Focus lands on the active tab (not vault <select>, which auto-opens iOS Safari's native picker)
    expect(document.activeElement).not.toBe(select);
    expect(document.activeElement).toBe(document.querySelector(".settings-tab.is-active"));
    expect(select.value).toBe("");
    expect(pathInput.value).toBe("YYYY-MM-DD");
    expect(vimInput.checked).toBe(true);
    expect(lineNumInput.checked).toBe(true);
    expect(saveBtn.disabled).toBe(true);

    // Switching vault loads that sub-vault's combined path format and enables Save
    select.value = "GoogleX";
    select.dispatchEvent(new Event("change"));
    expect(pathInput.value).toBe("Daily/YYYY/MM/YYYY-MM-DD-dddd");
    expect(preview.textContent).toMatch(/^GoogleX\/Daily\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-\w+\.md$/);
    expect(saveBtn.disabled).toBe(false);

    // Switch back to root -> no changes again, so Save disables until edited
    select.value = "";
    select.dispatchEvent(new Event("change"));
    expect(saveBtn.disabled).toBe(true);
    pathInput.value = "Daily/YYYY/MM/YYYY-MM-DD-dddd";
    pathInput.dispatchEvent(new Event("input"));
    expect(preview.textContent).toMatch(/^Daily\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-\w+\.md$/);
    expect(saveBtn.disabled).toBe(false);

    // Toggle editor switches
    vimInput.checked = false;
    vimInput.dispatchEvent(new Event("change"));
    lineNumInput.checked = false;
    lineNumInput.dispatchEvent(new Event("change"));

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );

    await expect(promise).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        activeVault: "",
        folder: "Daily",
        format: "YYYY/MM/YYYY-MM-DD-dddd",
        template: "",
        vimMode: false,
        showLineNumber: false,
      }),
    );
  });

  it("hides Vim keybindings toggle on mobile while preserving vimMode and showing line numbers", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const promise = openSettingsDialog({
      activeVault: "",
      vimMode: false,
      showLineNumber: true,
      hideVimOption: true,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onSave,
    });

    expect(document.querySelector('input[name="vimMode"]')).toBeNull();
    const lineNumInput = document.querySelector<HTMLInputElement>('input[name="showLineNumber"]')!;
    expect(lineNumInput.checked).toBe(true);
    lineNumInput.checked = false;

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );

    await expect(promise).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        activeVault: "",
        folder: "",
        format: "YYYY-MM-DD",
        template: "",
        vimMode: false,
        showLineNumber: false,
      }),
    );
  });

  it("live-previews theme changes in Settings, reverts on Cancel, and persists on Save", async () => {
    const onPreviewTheme = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const baseOpts = {
      activeVault: "",
      themeMode: "light" as const,
      colorTheme: "glowink" as const,
      vimMode: true,
      showLineNumber: true,
      initialTab: "appearance" as const,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onPreviewTheme,
      onSave,
    };

    // Click Nord + Dark, then Cancel -> should revert to light + glowink
    const cancelPromise = openSettingsDialog(baseOpts);
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;
    expect(saveBtn.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('.theme-card[data-color-theme="nord"]')!.click();
    expect(onPreviewTheme).toHaveBeenLastCalledWith("light", "nord");
    expect(saveBtn.disabled).toBe(false);
    // Picking original theme again re-disables Save
    document.querySelector<HTMLButtonElement>('.theme-card[data-color-theme="glowink"]')!.click();
    expect(saveBtn.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('.theme-card[data-color-theme="nord"]')!.click();
    document.querySelector<HTMLButtonElement>('.theme-mode-btn[data-theme-mode="dark"]')!.click();
    expect(onPreviewTheme).toHaveBeenLastCalledWith("dark", "nord");
    expect(saveBtn.disabled).toBe(false);

    document.querySelector<HTMLButtonElement>(".settings-actions .btn-secondary")!.click();
    await expect(cancelPromise).resolves.toBe(false);
    expect(onPreviewTheme).toHaveBeenLastCalledWith("light", "glowink");

    // Re-open, select Catppuccin + Dark, and Save
    onPreviewTheme.mockClear();
    const savePromise = openSettingsDialog(baseOpts);
    document.querySelector<HTMLButtonElement>('.theme-card[data-color-theme="catppuccin"]')!.click();
    document.querySelector<HTMLButtonElement>('.theme-mode-btn[data-theme-mode="dark"]')!.click();
    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );

    await expect(savePromise).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        themeMode: "dark",
        colorTheme: "catppuccin",
      }),
    );
  });

  it("live-previews font settings, supports Reset defaults & per-vault switching, reverts on Cancel, and persists on Save", async () => {
    const onPreviewFonts = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const baseOpts = {
      activeVault: "",
      vimMode: true,
      showLineNumber: true,
      initialTab: "appearance" as const,
      fonts: {
        interfaceFontFamily: "Source Code Pro",
        textFontFamily: "",
        monospaceFontFamily: "",
        baseFontSize: 16,
      },
      vaultFonts: [
        {
          vault: "",
          interfaceFontFamily: "Source Code Pro",
          textFontFamily: "",
          monospaceFontFamily: "",
          baseFontSize: 16,
        },
        {
          vault: "Work",
          interfaceFontFamily: "",
          textFontFamily: "Lora",
          monospaceFontFamily: "JetBrains Mono",
          baseFontSize: 18,
        },
      ],
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
        {
          vault: "Work",
          label: "Work",
          enabled: true,
          folder: "Daily",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: true,
        },
      ],
      onPreviewFonts,
      onSave,
    };

    // Edit fonts, preview live, then Cancel -> reverts to initial fonts
    const cancelPromise = openSettingsDialog(baseOpts);
    const ifaceInput = document.querySelector<HTMLInputElement>('input[name="interfaceFontFamily"]')!;
    const textInput = document.querySelector<HTMLInputElement>('input[name="textFontFamily"]')!;
    const monoInput = document.querySelector<HTMLInputElement>('input[name="monospaceFontFamily"]')!;
    const sizeInput = document.querySelector<HTMLInputElement>('input[name="baseFontSize"]')!;
    const sizeBadge = document.querySelector<HTMLElement>(".settings-size-badge")!;
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;

    expect(ifaceInput.value).toBe("Source Code Pro");
    expect(textInput.value).toBe("");
    expect(sizeInput.value).toBe("16");
    expect(sizeBadge.textContent).toBe("16px");
    expect(saveBtn.disabled).toBe(true);

    textInput.value = "Inter";
    textInput.dispatchEvent(new Event("input"));
    sizeInput.value = "20";
    sizeInput.dispatchEvent(new Event("input"));

    expect(sizeBadge.textContent).toBe("20px");
    expect(saveBtn.disabled).toBe(false);
    expect(onPreviewFonts).toHaveBeenLastCalledWith({
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "Inter",
      monospaceFontFamily: "",
      baseFontSize: 20,
    });

    // Switching active vault loads Work's fonts and previews them
    const vaultSelect = document.querySelector<HTMLSelectElement>('select[name="activeVault"]')!;
    vaultSelect.value = "Work";
    vaultSelect.dispatchEvent(new Event("change"));
    expect(ifaceInput.value).toBe("");
    expect(textInput.value).toBe("Lora");
    expect(monoInput.value).toBe("JetBrains Mono");
    expect(sizeInput.value).toBe("18");

    // Cancel reverts to initial root fonts
    document.querySelector<HTMLButtonElement>(".settings-actions .btn-secondary")!.click();
    await expect(cancelPromise).resolves.toBe(false);
    expect(onPreviewFonts).toHaveBeenLastCalledWith({
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
    });

    // Re-open, edit fonts, Reset defaults, then Save
    onPreviewFonts.mockClear();
    const savePromise = openSettingsDialog(baseOpts);
    const resetBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".settings-link-btn")).find(
      (btn) => btn.closest(".settings-panel")?.querySelector('input[name="interfaceFontFamily"]'),
    )!;
    resetBtn.click();
    expect(onPreviewFonts).toHaveBeenLastCalledWith({
      interfaceFontFamily: "",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
    });

    const monoInput2 = document.querySelector<HTMLInputElement>('input[name="monospaceFontFamily"]')!;
    monoInput2.value = "Fira Code";
    monoInput2.dispatchEvent(new Event("input"));
    const sizeInput2 = document.querySelector<HTMLInputElement>('input[name="baseFontSize"]')!;
    sizeInput2.value = "17";
    sizeInput2.dispatchEvent(new Event("input"));

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await expect(savePromise).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        fonts: {
          interfaceFontFamily: "",
          textFontFamily: "",
          monospaceFontFamily: "Fira Code",
          baseFontSize: 17,
        },
      }),
    );
  });

  it("opens full font combobox list on focus/click, filters as you type, supports comma fallbacks, and handles keyboard navigation", async () => {
    const onPreviewFonts = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const promise = openSettingsDialog({
      activeVault: "",
      vimMode: true,
      showLineNumber: true,
      initialTab: "appearance",
      fonts: {
        interfaceFontFamily: "Source Code Pro",
        textFontFamily: "",
        monospaceFontFamily: "",
        baseFontSize: 16,
      },
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onPreviewFonts,
      onSave,
    });

    const ifaceInput = document.querySelector<HTMLInputElement>('input[name="interfaceFontFamily"]')!;
    const ifaceMenu = document.querySelector<HTMLElement>("#settings-font-interface-listbox")!;

    // Focusing an already-populated input opens the dropdown showing ALL options (not filtered to 1 item)
    expect(ifaceInput.getAttribute("aria-haspopup")).toBe("listbox");
    expect(ifaceInput.getAttribute("aria-describedby")).toBe("settings-font-interface-hint");
    ifaceInput.dispatchEvent(new FocusEvent("focus"));
    expect(ifaceMenu.classList.contains("is-hidden")).toBe(false);
    const allOptions = ifaceMenu.querySelectorAll(".font-combobox-option");
    expect(allOptions.length).toBeGreaterThan(25);
    // Options are non-tabbable <div role="option"> elements per WAI-ARIA APG
    expect(allOptions[0].tagName).toBe("DIV");
    expect(allOptions[0].getAttribute("tabindex")).toBeNull();
    const liveStatus = ifaceInput.closest(".font-combobox")!.querySelector<HTMLElement>('[role="status"]')!;
    expect(liveStatus.textContent).toMatch(/\d+ font options available\./);
    const scpOption = ifaceMenu.querySelector<HTMLElement>('.font-combobox-option.is-selected[data-font-value="Source Code Pro"]')!;
    expect(scpOption).not.toBeNull();
    // Catalog options render their name in their own typeface; Default row keeps UI font
    expect(scpOption.querySelector<HTMLElement>(".font-combobox-name")!.style.fontFamily).toContain("Source Code Pro");
    const defaultOption = ifaceMenu.querySelector<HTMLElement>('.font-combobox-option[data-font-value=""]')!;
    expect(defaultOption.querySelector<HTMLElement>(".font-combobox-name")!.style.fontFamily).toBe("");
    expect(document.getElementById("glowink-webfonts-preview")).not.toBeNull();

    // Pressing Escape closes the dropdown without closing the Settings modal
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ifaceMenu.classList.contains("is-hidden")).toBe(true);
    expect(document.querySelector(".settings-modal")).not.toBeNull();

    // Clicking the input re-opens all options
    ifaceInput.click();
    expect(ifaceMenu.classList.contains("is-hidden")).toBe(false);

    // Typing a comma-separated fallback filters on the trailing segment and Enter selects without submitting Settings
    ifaceInput.value = "Source Code Pro, jet";
    ifaceInput.dispatchEvent(new Event("input"));
    const filtered = Array.from(ifaceMenu.querySelectorAll<HTMLElement>(".font-combobox-option"));
    expect(filtered.map((el) => el.dataset.fontValue)).toContain("JetBrains Mono");

    ifaceInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(ifaceInput.value).toBe("Source Code Pro, JetBrains Mono");
    expect(ifaceMenu.classList.contains("is-hidden")).toBe(true);
    expect(onSave).not.toHaveBeenCalled();

    // Inline clear button resets just that field to default ("")
    const clearBtn = ifaceInput.parentElement!.querySelector<HTMLButtonElement>(".font-combobox-clear")!;
    expect(clearBtn.classList.contains("is-hidden")).toBe(false);
    clearBtn.click();
    expect(ifaceInput.value).toBe("");
    expect(onPreviewFonts).toHaveBeenLastCalledWith({
      interfaceFontFamily: "",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
    });

    // Typing an unlisted local font offers "Use ..." custom option
    ifaceInput.value = "Maple Mono";
    ifaceInput.dispatchEvent(new Event("input"));
    expect(ifaceMenu.textContent).toContain('Use "Maple Mono"');

    // Close modal cleanly via Escape (first closes dropdown, second closes modal)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ifaceMenu.classList.contains("is-hidden")).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(promise).resolves.toBe(false);
    expect(document.getElementById("glowink-webfonts-preview")).toBeNull();
  });

  it("supports per-field Font size Reset with aria-valuetext and opt-in Detect local fonts", async () => {
    (window as { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "Maple Mono" }, { family: "Iosevka" }]);

    const onPreviewFonts = vi.fn();
    const promise = openSettingsDialog({
      activeVault: "",
      vimMode: true,
      showLineNumber: true,
      initialTab: "appearance",
      fonts: {
        interfaceFontFamily: "",
        textFontFamily: "",
        monospaceFontFamily: "",
        baseFontSize: 20,
      },
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onPreviewFonts,
      onSave: vi.fn().mockResolvedValue(undefined),
    });

    const sizeInput = document.querySelector<HTMLInputElement>('input[name="baseFontSize"]')!;
    const sizeResetBtn = document.querySelector<HTMLButtonElement>(".settings-size-reset")!;
    expect(sizeInput.getAttribute("aria-valuetext")).toBe("20 pixels");
    expect(sizeInput.getAttribute("aria-describedby")).toBe("settings-font-size-hint");
    expect(sizeResetBtn.classList.contains("is-hidden")).toBe(false);

    // Clicking per-field Reset returns font size to 16px and hides the Reset button
    sizeResetBtn.click();
    expect(sizeInput.value).toBe("16");
    expect(sizeInput.getAttribute("aria-valuetext")).toBe("16 pixels");
    expect(sizeResetBtn.classList.contains("is-hidden")).toBe(true);
    expect(onPreviewFonts).toHaveBeenLastCalledWith(expect.objectContaining({ baseFontSize: 16 }));

    // Clicking Detect local fonts appends installed OS fonts to combobox lists
    const detectBtn = document.querySelector<HTMLButtonElement>(".settings-detect-fonts-btn")!;
    expect(detectBtn).not.toBeNull();
    detectBtn.click();
    await vi.waitFor(() => expect(detectBtn.textContent).toBe("Local fonts (2)"));

    const monoInput = document.querySelector<HTMLInputElement>('input[name="monospaceFontFamily"]')!;
    monoInput.dispatchEvent(new FocusEvent("focus"));
    const monoMenu = document.querySelector<HTMLElement>("#settings-font-monospace-listbox")!;
    expect(monoMenu.querySelector('[data-font-value="Iosevka"]')).not.toBeNull();
    expect(monoMenu.querySelector('[data-font-value="Maple Mono"]')).not.toBeNull();

    document.querySelector<HTMLButtonElement>(".settings-actions .btn-secondary")!.click();
    await expect(promise).resolves.toBe(false);
  });

  it("live-previews homepage ASCII background toggle and 4 style cards, reverts on Cancel, and persists on Save", async () => {
    const onPreviewHomeAscii = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const baseOpts = {
      activeVault: "",
      homeAscii: "drip" as const,
      vimMode: true,
      showLineNumber: true,
      initialTab: "appearance" as const,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onPreviewHomeAscii,
      onSave,
    };

    // Switch style -> toggle off -> toggle back on (restores last style) -> Cancel reverts to "drip"
    const cancelPromise = openSettingsDialog(baseOpts);
    const toggle = document.querySelector<HTMLInputElement>('input[name="homeAsciiEnabled"]')!;
    const grid = document.querySelector<HTMLElement>(".ascii-style-grid")!;
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;

    expect(toggle.checked).toBe(true);
    expect(document.querySelectorAll(".ascii-style-card").length).toBe(4);
    expect(saveBtn.disabled).toBe(true);

    document.querySelector<HTMLButtonElement>('.ascii-style-card[data-home-ascii-style="squids"]')!.click();
    expect(onPreviewHomeAscii).toHaveBeenLastCalledWith("squids");
    expect(saveBtn.disabled).toBe(false);

    // Toggle off -> previews "off" and marks style grid muted
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    expect(onPreviewHomeAscii).toHaveBeenLastCalledWith("off");
    expect(grid.classList.contains("is-disabled")).toBe(true);

    // Toggle back on -> restores "squids"
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    expect(onPreviewHomeAscii).toHaveBeenLastCalledWith("squids");
    expect(grid.classList.contains("is-disabled")).toBe(false);

    // Cancel reverts preview back to initial "drip"
    document.querySelector<HTMLButtonElement>(".settings-actions .btn-secondary")!.click();
    await expect(cancelPromise).resolves.toBe(false);
    expect(onPreviewHomeAscii).toHaveBeenLastCalledWith("drip");

    // Re-open with "off", click a style card directly (auto-enables toggle), and Save
    onPreviewHomeAscii.mockClear();
    const savePromise = openSettingsDialog({ ...baseOpts, homeAscii: "off" });
    const toggle2 = document.querySelector<HTMLInputElement>('input[name="homeAsciiEnabled"]')!;
    expect(toggle2.checked).toBe(false);

    document.querySelector<HTMLButtonElement>('.ascii-style-card[data-home-ascii-style="pool"]')!.click();
    expect(toggle2.checked).toBe(true);
    expect(onPreviewHomeAscii).toHaveBeenLastCalledWith("pool");

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await expect(savePromise).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ homeAscii: "pool" }));
  });

  it("remembers active settings tab and per-tab scroll position via onStateSnapshot / initialScrollTops", async () => {
    const snapshots: Array<{ tab: string; scrollTops: Record<string, number | undefined> }> = [];
    const baseOpts = {
      activeVault: "",
      vimMode: true,
      showLineNumber: true,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onStateSnapshot: (tab: string, scrollTops: Record<string, number | undefined>) => {
        snapshots.push({ tab, scrollTops });
      },
      onSave: vi.fn().mockResolvedValue(undefined),
    };

    const p1 = openSettingsDialog(baseOpts);
    const tabs1 = Array.from(document.querySelectorAll<HTMLButtonElement>(".settings-tab"));
    tabs1.find((t) => t.textContent === "Appearance")!.click();
    const body1 = document.querySelector<HTMLElement>(".settings-body")!;
    body1.scrollTop = 185;
    document.querySelector<HTMLButtonElement>(".settings-close-btn")!.click();
    await expect(p1).resolves.toBe(false);

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].tab).toBe("appearance");
    expect(snapshots[0].scrollTops.appearance).toBe(185);

    // Reopening with the captured snapshot restores both tab and scrollTop
    const p2 = openSettingsDialog({
      ...baseOpts,
      initialTab: snapshots[0].tab as "appearance",
      initialScrollTops: snapshots[0].scrollTops,
    });
    const activeTabBtn = document.querySelector<HTMLButtonElement>(".settings-tab.is-active")!;
    expect(activeTabBtn.textContent).toBe("Appearance");
    expect(document.querySelector<HTMLElement>(".settings-body")!.scrollTop).toBe(185);

    // Switching to Editor resets body scrollTop to 0, switching back restores 185
    const tabs2 = Array.from(document.querySelectorAll<HTMLButtonElement>(".settings-tab"));
    tabs2.find((t) => t.textContent === "Editor")!.click();
    expect(document.querySelector<HTMLElement>(".settings-body")!.scrollTop).toBe(0);
    tabs2.find((t) => t.textContent === "Appearance")!.click();
    expect(document.querySelector<HTMLElement>(".settings-body")!.scrollTop).toBe(185);

    document.querySelector<HTMLButtonElement>(".settings-close-btn")!.click();
    await expect(p2).resolves.toBe(false);
  });

  it("configures Git Auto-Sync in General settings when git is enabled", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const p = openSettingsDialog({
      activeVault: "",
      gitEnabled: true,
      gitSync: { autoSyncEnabled: false, autoSyncIntervalMinutes: 1440 },
      vimMode: false,
      showLineNumber: true,
      configs: [
        {
          vault: "",
          label: "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ],
      onSave,
    });

    const toggle = document.querySelector<HTMLInputElement>('input[name="autoSyncEnabled"]')!;
    const select = document.querySelector<HTMLSelectElement>('select[name="autoSyncIntervalMinutes"]')!;
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;

    expect(toggle.checked).toBe(false);
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("1440");
    expect(saveBtn.disabled).toBe(true);

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    expect(select.disabled).toBe(false);
    expect(saveBtn.disabled).toBe(false);

    select.value = "360";
    select.dispatchEvent(new Event("change"));

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await expect(p).resolves.toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        gitSync: { autoSyncEnabled: true, autoSyncIntervalMinutes: 360 },
      }),
    );
  });
});

describe("Git Changes modal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("lists pending files with status badges, opens clickable notes, and opens auto-sync settings", async () => {
    const onOpenNote = vi.fn();
    const onOpenAsset = vi.fn();
    const onGitSync = vi.fn().mockResolvedValue(undefined);
    const onOpenSettings = vi.fn();
    const status = {
      enabled: true,
      branch: "master",
      ahead: 0,
      behind: 0,
      changed: 3,
      dirty: true,
      files: ["M Projects/Plan.md", "?? Daily/New.md", "D Old.md"],
      changes: [
        { path: "Projects/Plan.md", status: "modified", code: "M" },
        { path: "Daily/New.md", status: "untracked", code: "??" },
        { path: "Old.md", status: "deleted", code: "D" },
      ],
      lastCommit: "2027-01-01T12:00:00Z glowink: web edit",
      autoSync: { enabled: true, intervalMinutes: 1440 },
    };

    const p1 = openGitChangesDialog({
      initialStatus: status,
      refreshStatus: vi.fn().mockResolvedValue(status),
      onOpenNote,
      onOpenAsset,
      onGitSync,
      onOpenSettings,
    });

    const rows = Array.from(document.querySelectorAll<HTMLElement>(".git-change-row"));
    expect(rows).toHaveLength(3);
    expect(rows[0].tagName).toBe("BUTTON");
    expect(rows[0].querySelector(".git-change-badge")?.textContent).toBe("Modified");
    expect(rows[0].querySelector(".git-change-name")?.textContent).toBe("Plan.md");
    expect(rows[0].querySelector(".git-change-dir")?.textContent).toBe("Projects");
    expect(rows[1].querySelector(".git-change-badge")?.textContent).toBe("New");
    // Deleted files are visible but not clickable to open
    expect(rows[2].tagName).toBe("DIV");
    expect(rows[2].querySelector(".git-change-badge")?.textContent).toBe("Deleted");

    expect(document.querySelector(".git-autosync-title")?.textContent).toBe("Auto-sync: Daily");

    rows[0].click();
    await p1;
    expect(onOpenNote).toHaveBeenCalledWith("Projects/Plan.md");

    // Reopen and verify Configure button invokes onOpenSettings
    const p2 = openGitChangesDialog({
      initialStatus: status,
      refreshStatus: vi.fn().mockResolvedValue(status),
      onOpenNote,
      onOpenAsset,
      onGitSync,
      onOpenSettings,
    });
    document.querySelector<HTMLButtonElement>(".git-autosync-bar button")!.click();
    await p2;
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
