import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { VaultApp, releaseHref } from "./main";
import { isReleaseVersion } from "./ui/home";

function mockBrowserApis(): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}

async function mountTestApp(
  opts: { note?: string; version?: string; gitEnabled?: boolean } = { note: "README.md" },
): Promise<{
  app: VaultApp;
  root: HTMLElement;
  cmContent: HTMLElement;
}> {
  if (opts.note) {
    window.history.replaceState({}, "", `/?note=${encodeURIComponent(opts.note)}`);
  } else {
    window.history.replaceState({}, "", "/");
  }

  vi.spyOn(api, "getAuthStatus").mockResolvedValue({
    authenticated: true,
    authRequired: false,
    user: null,
    methods: { google: false, pin: false, cloudflare: false },
  });
  vi.spyOn(api, "getConfig").mockResolvedValue({
    vaultName: "vault",
    vimMode: false,
    showLineNumber: true,
    alwaysUpdateLinks: true,
    accentColor: "#de38ff",
    theme: "light",
    gitEnabled: opts.gitEnabled ?? false,
    gitSync: { autoSyncEnabled: false, autoSyncIntervalMinutes: 1440 },
    version: opts.version ?? "v0.1.0",
    repoUrl: "https://github.com/rudyorre/glowink",
    dailyNotes: [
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
  });
  vi.spyOn(api, "getChangelog").mockResolvedValue({
    repoUrl: "https://github.com/rudyorre/glowink",
    releases: [
      {
        tag: "v0.1.0",
        name: "v0.1.0",
        publishedAt: "2026-12-30T20:00:00Z",
        url: "https://github.com/rudyorre/glowink/releases/tag/v0.1.0",
        highlights: ["feat: home screen dashboard", "feat: glowink teal theme"],
      },
    ],
  });
  vi.spyOn(api, "getTree").mockResolvedValue({
    root: [{ name: "README.md", path: "README.md", type: "file" }],
    noteCount: 1,
    indexedAt: "2026-01-01T00:00:00Z",
  });
  vi.spyOn(api, "listFiles").mockResolvedValue({
    files: [
      {
        path: "README.md",
        name: "README.md",
        basename: "README",
        aliases: [],
        mtime: "2026-01-01T00:00:00Z",
      },
    ],
  });
  vi.spyOn(api, "getNote").mockResolvedValue({
    path: "README.md",
    name: "README.md",
    content: "# Hello\n",
    etag: "etag-1",
    mtime: "2026-01-01T00:00:00Z",
    size: 8,
    frontmatter: {},
    headings: [],
    links: [],
    backlinks: [],
    tags: [],
    isExcalidraw: false,
  });

  const root = document.createElement("div");
  document.body.appendChild(root);
  const app = new VaultApp(root);
  await app.start();

  const cmContent = root.querySelector<HTMLElement>(".editor-pane .cm-content")!;
  return { app, root, cmContent };
}

describe("Modal focus restoration", () => {
  let app: VaultApp | null = null;

  beforeEach(() => {
    mockBrowserApis();
    window.localStorage.clear();
  });

  afterEach(() => {
    app?.destroy();
    app = null;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("restores focus to the notes editor when closing Quick Switcher if editor was focused", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    const { cmContent } = mounted;

    cmContent.focus();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Open Quick Switcher with Mod+K (Ctrl+K on non-Mac jsdom)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".qs-input"));

    // Close via Escape -> focus returns to editor
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Re-open with Mod+K and close via backdrop mousedown -> focus returns to editor and mousedown is prevented
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    const backdrop = document.querySelector<HTMLElement>(".modal-backdrop")!;
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    backdrop.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Re-open with Mod+K and close via Mod+K toggle -> focus returns to editor
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);
  });

  it("restores focus to the notes editor when closing Settings (Esc, Save, backdrop, or via Mod+K)", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    const { root, cmContent } = mounted;

    cmContent.focus();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Open Settings with Alt+, and close via Escape
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", altKey: true, bubbles: true }));
    expect(document.querySelector(".settings-modal")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(cmContent.contains(document.activeElement)).toBe(true));

    // Open Settings via topbar button click (mousedown prevented) and close via Save
    const settingsBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!;
    const btnMousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    settingsBtn.dispatchEvent(btnMousedown);
    expect(btnMousedown.defaultPrevented).toBe(true);
    settingsBtn.click();
    expect(document.querySelector(".settings-modal")).not.toBeNull();
    const saveBtn = document.querySelector<HTMLButtonElement>('.settings-actions button[type="submit"]')!;
    expect(saveBtn.disabled).toBe(true);
    const lineNumToggle = document.querySelector<HTMLInputElement>('input[name="showLineNumber"]')!;
    lineNumToggle.checked = false;
    lineNumToggle.dispatchEvent(new Event("change"));
    expect(saveBtn.disabled).toBe(false);

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    await vi.waitFor(() => expect(cmContent.contains(document.activeElement)).toBe(true));

    // Open Settings from Quick Switcher action -> close Settings via backdrop -> editor regains focus
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    const qsInput = document.querySelector<HTMLInputElement>(".qs-input")!;
    qsInput.value = "settings";
    qsInput.dispatchEvent(new Event("input"));
    document.querySelector<HTMLButtonElement>(".qs-item.is-action")!.click();
    expect(document.querySelector(".settings-modal")).not.toBeNull();

    const backdrop = document.querySelector<HTMLElement>(".modal-backdrop")!;
    const backdropDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    backdrop.dispatchEvent(backdropDown);
    expect(backdropDown.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(cmContent.contains(document.activeElement)).toBe(true));
  });

  it("does not steal focus into the notes editor if it was not focused before opening modals", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    const { root, cmContent } = mounted;

    const sidebarBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Toggle sidebar"]')!;
    sidebarBtn.focus();
    expect(cmContent.contains(document.activeElement)).toBe(false);

    // Quick Switcher open & close
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(cmContent.contains(document.activeElement)).toBe(false);

    // Settings open & close
    sidebarBtn.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", altKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    expect(cmContent.contains(document.activeElement)).toBe(false);
  });

  it("records and saves custom shortcuts from Settings and applies them immediately", async () => {
    const saveHotkeysSpy = vi.spyOn(api, "saveHotkeys").mockResolvedValue({
      hotkeys: {
        "app:toggle-left-sidebar": [{ modifiers: ["Alt"], key: "B" }],
      },
    });
    const mounted = await mountTestApp();
    app = mounted.app;
    const { root } = mounted;

    // Open Settings via Alt+,
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", altKey: true, bubbles: true }));
    const sidebarPill = document.querySelector<HTMLButtonElement>(
      '.hotkey-pill[data-command="app:toggle-left-sidebar"]',
    )!;
    sidebarPill.click();
    expect(sidebarPill.classList.contains("is-recording")).toBe(true);

    // Record Alt+B
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", altKey: true, bubbles: true }));
    expect(sidebarPill.classList.contains("is-recording")).toBe(false);
    expect(sidebarPill.textContent).toBe("Alt+B");

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    expect(saveHotkeysSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        "app:toggle-left-sidebar": [{ modifiers: ["Alt"], key: "B" }],
      }),
    );

    const sidebarToggle = root.querySelector<HTMLButtonElement>('button[aria-label="Toggle sidebar"]')!;
    expect(sidebarToggle.title).toContain("Alt+B");
  });

  it("uses glowink CSS accent instead of overriding --accent from Obsidian appearance.json", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
  });

  it("applies Obsidian font config from /api/config and saves changes via PUT /api/fonts", async () => {
    window.history.replaceState({}, "", "/?note=README.md");
    vi.spyOn(api, "getAuthStatus").mockResolvedValue({
      authenticated: true,
      authRequired: false,
      user: null,
      methods: { google: false, pin: false, cloudflare: false },
    });
    vi.spyOn(api, "getConfig").mockResolvedValue({
      vaultName: "vault",
      vimMode: false,
      showLineNumber: true,
      alwaysUpdateLinks: true,
      accentColor: "#de38ff",
      theme: "light",
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 18,
      fonts: [
        {
          vault: "",
          interfaceFontFamily: "Source Code Pro",
          textFontFamily: "",
          monospaceFontFamily: "",
          baseFontSize: 18,
        },
      ],
      gitEnabled: false,
      dailyNotes: [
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
    });
    vi.spyOn(api, "getTree").mockResolvedValue({
      root: [{ name: "README.md", path: "README.md", type: "file" }],
      noteCount: 1,
      indexedAt: "2026-01-01T00:00:00Z",
    });
    vi.spyOn(api, "listFiles").mockResolvedValue({
      files: [{ path: "README.md", name: "README.md", basename: "README", aliases: [], mtime: "" }],
    });
    vi.spyOn(api, "getNote").mockResolvedValue({
      path: "README.md",
      name: "README.md",
      content: "# Hello\n",
      etag: "etag-1",
      mtime: "2026-01-01T00:00:00Z",
      size: 8,
      frontmatter: {},
      headings: [],
      links: [],
      backlinks: [],
      tags: [],
      isExcalidraw: false,
    });
    const saveFontsSpy = vi.spyOn(api, "saveFonts").mockResolvedValue({
      config: {
        vault: "",
        interfaceFontFamily: "Source Code Pro",
        textFontFamily: "Inter",
        monospaceFontFamily: "JetBrains Mono",
        baseFontSize: 17,
      },
      fonts: [
        {
          vault: "",
          interfaceFontFamily: "Source Code Pro",
          textFontFamily: "Inter",
          monospaceFontFamily: "JetBrains Mono",
          baseFontSize: 17,
        },
      ],
    });

    const root = document.createElement("div");
    document.body.appendChild(root);
    app = new VaultApp(root);
    await app.start();

    expect(document.documentElement.style.getPropertyValue("--font-interface")).toBe(
      `"Source Code Pro", var(--font-default)`,
    );
    expect(document.documentElement.style.getPropertyValue("--font-text")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--font-text-size")).toBe("18px");

    // Open Settings, update fonts, and Save
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", altKey: true, bubbles: true }));
    const textInput = document.querySelector<HTMLInputElement>('input[name="textFontFamily"]')!;
    const monoInput = document.querySelector<HTMLInputElement>('input[name="monospaceFontFamily"]')!;
    const sizeInput = document.querySelector<HTMLInputElement>('input[name="baseFontSize"]')!;
    textInput.value = "Inter";
    textInput.dispatchEvent(new Event("input"));
    monoInput.value = "JetBrains Mono";
    monoInput.dispatchEvent(new Event("input"));
    sizeInput.value = "17";
    sizeInput.dispatchEvent(new Event("input"));

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());

    expect(saveFontsSpy).toHaveBeenCalledWith({
      vault: "",
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "Inter",
      monospaceFontFamily: "JetBrains Mono",
      baseFontSize: 17,
    });
    expect(document.documentElement.style.getPropertyValue("--font-text")).toBe(
      `"Inter", var(--font-interface)`,
    );
    expect(document.documentElement.style.getPropertyValue("--font-monospace")).toBe(
      `"JetBrains Mono", var(--font-monospace-default)`,
    );
    expect(document.documentElement.style.getPropertyValue("--font-text-size")).toBe("17px");

    // Clean up inline styles so subsequent tests start fresh
    document.documentElement.removeAttribute("style");
    document.getElementById("glowink-webfonts")?.remove();
  });

  it("adjusts and resets font size via Quick Switcher commands and persists via PUT /api/fonts", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;

    const saveFontsSpy = vi.spyOn(api, "saveFonts").mockImplementation(async (payload) => ({
      config: payload,
      fonts: [payload],
    }));

    // Increase font size (16 -> 17)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    const qsInput = document.querySelector<HTMLInputElement>(".qs-input")!;
    qsInput.value = "increase font size";
    qsInput.dispatchEvent(new Event("input"));
    document.querySelector<HTMLButtonElement>(".qs-item.is-action")!.click();

    await vi.waitFor(() =>
      expect(saveFontsSpy).toHaveBeenCalledWith(expect.objectContaining({ vault: "", baseFontSize: 17 })),
    );
    expect(document.documentElement.style.getPropertyValue("--font-text-size")).toBe("17px");

    // Reset font size (17 -> 16)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }));
    const qsInput2 = document.querySelector<HTMLInputElement>(".qs-input")!;
    qsInput2.value = "reset font size";
    qsInput2.dispatchEvent(new Event("input"));
    document.querySelector<HTMLButtonElement>(".qs-item.is-action")!.click();

    await vi.waitFor(() =>
      expect(saveFontsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ vault: "", baseFontSize: 16 })),
    );
    expect(document.documentElement.style.getPropertyValue("--font-text-size")).toBe("");
  });

  it("shows the home screen with version, recent notes, and changelog when opened without ?note=", async () => {
    window.localStorage.setItem("glowink.lastNote", "README.md");
    const mounted = await mountTestApp({ note: undefined });
    app = mounted.app;
    const { root } = mounted;

    expect(root.querySelector(".welcome-box")).not.toBeNull();
    expect(root.querySelector(".welcome-box h1")?.textContent).toBe("glowink");
    const versionPill = root.querySelector<HTMLAnchorElement>(".home-version-pill")!;
    expect(versionPill.textContent).toBe("v0.1.0");
    expect(versionPill.href).toBe("https://github.com/rudyorre/glowink/releases/tag/v0.1.0");
    expect(root.querySelector(".home-resume-btn")?.textContent).toContain("README");
    expect(root.querySelectorAll(".home-note-row").length).toBe(1);

    await vi.waitFor(() => {
      const items = Array.from(root.querySelectorAll(".home-changelog-list li")).map((el) => el.textContent);
      expect(items).toEqual(["feat: home screen dashboard", "feat: glowink teal theme"]);
    });

    // Clicking a recent note opens it, updates document.title, and sidebar brand Home button returns home
    expect(document.title).toBe("Home — glowink");
    expect(root.querySelector(".topbar-title")?.textContent).toBe("Home");

    root.querySelector<HTMLButtonElement>(".home-note-row")!.click();
    await vi.waitFor(() => expect(window.location.search).toBe("?note=README.md"));
    expect(document.title).toBe("README — glowink");

    root.querySelector<HTMLButtonElement>('.sidebar-brand[aria-label="Home"]')!.click();
    await vi.waitFor(() => expect(window.location.search).toBe(""));
    expect(root.querySelector(".welcome-box")).not.toBeNull();
    expect(document.title).toBe("Home — glowink");
    expect(root.querySelector(".topbar-title")?.textContent).toBe("Home");
  });

  it("shows the sidebar header version badge on note views with preview styling for dev builds", async () => {
    const mounted = await mountTestApp({ note: "README.md", version: "v0.4.0-1-g51bed5f" });
    app = mounted.app;
    const { root } = mounted;

    const badge = root.querySelector<HTMLAnchorElement>(".sidebar-header .sidebar-version")!;
    expect(badge).not.toBeNull();
    expect(badge.classList.contains("is-hidden")).toBe(false);
    expect(badge.classList.contains("is-preview")).toBe(true);
    expect(badge.textContent).toBe("v0.4.0-1-g51bed5f");
    expect(badge.href).toBe("https://github.com/rudyorre/glowink/compare/v0.4.0...51bed5f");
  });

  it("auto-refreshes a clean note and surfaces conflict banner immediately for dirty notes on SSE vault events", async () => {
    const listeners: Record<string, Array<(ev: MessageEvent) => void>> = {};
    const closeSpy = vi.fn();
    class FakeEventSource {
      constructor(public url: string) {}
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        (listeners[type] ??= []).push(fn);
      }
      close() {
        closeSpy();
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);

    try {
      const mounted = await mountTestApp({ note: "README.md" });
      app = mounted.app;
      const { root } = mounted;

      const emitVaultEvent = (payload: Record<string, unknown>) => {
        for (const fn of listeners.vault ?? []) {
          fn(new MessageEvent("vault", { data: JSON.stringify(payload) }));
        }
      };

      const getNoteSpy = vi.spyOn(api, "getNote");

      // 1. Clean buffer + external update with new ETag -> auto-refreshes editor cleanly
      getNoteSpy.mockResolvedValueOnce({
        path: "README.md",
        name: "README.md",
        content: "# Hello\n\nAppended by external agent.\n",
        etag: "sha256-v2",
        mtime: "2026-12-31T23:01:00Z",
        size: 38,
        isExcalidraw: false,
        frontmatter: {},
        headings: [{ level: 1, text: "Hello", line: 1 }],
        links: [],
        backlinks: [],
        tags: [],
      });
      emitVaultEvent({ type: "note_updated", path: "README.md", etag: "sha256-v2" });

      await vi.waitFor(() => {
        expect(root.querySelector(".cm-content")?.textContent).toContain("Appended by external agent.");
      });
      expect(root.querySelector(".banner-conflict")?.classList.contains("is-hidden")).toBe(true);

      // 2. Dirty buffer + external update -> shows conflict banner immediately without waiting for save
      const view = (app as unknown as { editor: { view: { dispatch: (tr: unknown) => void } } }).editor.view;
      view.dispatch({ changes: { from: 0, to: 0, insert: "Local unsaved edit\n" } });

      getNoteSpy.mockResolvedValueOnce({
        path: "README.md",
        name: "README.md",
        content: "# Hello\n\nAnother external edit.\n",
        etag: "sha256-v3",
        mtime: "2026-12-31T23:02:00Z",
        size: 33,
        isExcalidraw: false,
        frontmatter: {},
        headings: [{ level: 1, text: "Hello", line: 1 }],
        links: [],
        backlinks: [],
        tags: [],
      });
      emitVaultEvent({ type: "note_updated", path: "README.md", etag: "sha256-v3" });

      await vi.waitFor(() => {
        expect(root.querySelector(".banner-conflict")?.classList.contains("is-hidden")).toBe(false);
      });

      app.destroy();
      app = null;
      expect(closeSpy).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("jumps to heading and block-ID anchors and links unlinked mentions from the Info drawer", async () => {
    const mounted = await mountTestApp({ note: "README.md" });
    app = mounted.app;
    const { root } = mounted;

    const noteWithAnchors = {
      path: "README.md",
      name: "README.md",
      content: "# Intro\n\nImportant paragraph ^key-point\n\n## Details\n\nMore text.\n",
      etag: "sha256-anchor",
      mtime: "2026-12-31T23:10:00Z",
      size: 64,
      isExcalidraw: false,
      frontmatter: {},
      headings: [
        { level: 1, text: "Intro", line: 1 },
        { level: 2, text: "Details", line: 5 },
      ],
      blocks: [{ id: "key-point", line: 3 }],
      links: [],
      backlinks: [],
      unlinkedMentions: [
        {
          path: "Notes.md",
          name: "Notes.md",
          line: 4,
          start: 10,
          end: 16,
          matched: "README",
          context: "Check the README for setup",
        },
      ],
      tags: [],
    };

    const getNoteSpy = vi.spyOn(api, "getNote").mockResolvedValue(noteWithAnchors);
    const linkMentionSpy = vi.spyOn(api, "linkMention").mockResolvedValue({
      sourcePath: "Notes.md",
      line: 4,
      link: "[[README]]",
      etag: "sha256-notes-v2",
    });

    // Reload note with blocks & unlinked mentions and jump to ^key-point
    await (
      app as unknown as { openNote: (p: string, opts?: Record<string, unknown>) => Promise<void> }
    ).openNote("README.md", { pushHistory: false });

    (app as unknown as { jumpToAnchor: (a: string) => void }).jumpToAnchor("^key-point");
    const editorView = (
      app as unknown as { editor: { view: { state: { doc: { lineAt: (p: number) => { number: number } }; selection: { main: { head: number } } } } } }
    ).editor.view;
    expect(editorView.state.doc.lineAt(editorView.state.selection.main.head).number).toBe(3);

    // Jump to heading anchor
    (app as unknown as { jumpToAnchor: (a: string) => void }).jumpToAnchor("Details");
    expect(editorView.state.doc.lineAt(editorView.state.selection.main.head).number).toBe(5);

    // Unlinked Mentions section renders with one-click Link button
    const linkBtn = root.querySelector<HTMLButtonElement>(".mention-link-btn")!;
    expect(linkBtn).not.toBeNull();
    expect(root.querySelector(".mention-context mark")?.textContent).toBe("README");

    getNoteSpy.mockResolvedValueOnce({
      ...noteWithAnchors,
      backlinks: [{ path: "Notes.md", name: "Notes.md", line: 4, context: "Check the [[README]] for setup" }],
      unlinkedMentions: [],
    });

    linkBtn.click();
    await vi.waitFor(() => {
      expect(linkMentionSpy).toHaveBeenCalledWith({
        sourcePath: "Notes.md",
        targetPath: "README.md",
        line: 4,
        matched: "README",
        start: 10,
      });
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".mention-link-btn")).toBeNull();
      expect(root.querySelector(".backlink-item")).not.toBeNull();
    });
  });

  it("mounts the interactive homepage ASCII background from localStorage and persists changes via Settings", async () => {
    window.localStorage.setItem("glowink.homeAscii", "squids");
    const mounted = await mountTestApp({ note: undefined });
    app = mounted.app;
    const { root } = mounted;

    const welcomeView = root.querySelector<HTMLElement>(".welcome-view")!;
    expect(welcomeView.classList.contains("has-ascii-bg")).toBe(true);
    expect(welcomeView.dataset.asciiStyle).toBe("squids");
    expect(welcomeView.querySelector(".home-ascii-canvas")).not.toBeNull();

    // Open Settings -> Appearance, toggle ASCII background off, Save -> canvas removed & persisted
    root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).not.toBeNull());
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".settings-tab"));
    tabs.find((t) => t.textContent === "Appearance")!.click();

    const toggle = document.querySelector<HTMLInputElement>('input[name="homeAsciiEnabled"]')!;
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    expect(welcomeView.classList.contains("has-ascii-bg")).toBe(false);

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    expect(window.localStorage.getItem("glowink.homeAscii")).toBe("off");
    expect(welcomeView.querySelector(".home-ascii-canvas")).toBeNull();

    // Reopening Settings in the same session returns to the last tab (Appearance) without writing tab state to localStorage
    root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).not.toBeNull());
    expect(document.querySelector<HTMLButtonElement>(".settings-tab.is-active")?.textContent).toBe("Appearance");
    document.querySelector<HTMLButtonElement>(".settings-close-btn")!.click();
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
  });

  it("opens Git Changes modal from sidebar chip and saves Git Auto-Sync config from Settings", async () => {
    const gitStatus = {
      enabled: true,
      branch: "master",
      ahead: 0,
      behind: 0,
      changed: 2,
      dirty: true,
      files: ["M README.md", "?? Daily/2027-01-02.md"],
      changes: [
        { path: "README.md", status: "modified", code: "M" },
        { path: "Daily/2027-01-02.md", status: "untracked", code: "??" },
      ],
      lastCommit: "2027-01-01T12:00:00Z initial",
      autoSync: { enabled: false, intervalMinutes: 1440 },
    };
    vi.spyOn(api, "getGitStatus").mockResolvedValue(gitStatus);
    const saveGitConfigSpy = vi.spyOn(api, "saveGitConfig").mockResolvedValue({
      gitSync: { autoSyncEnabled: true, autoSyncIntervalMinutes: 1440 },
    });

    const { root } = await mountTestApp({ note: "README.md", gitEnabled: true });

    const gitPill = await vi.waitFor(() => {
      const btn = root.querySelector<HTMLButtonElement>(".git-pill");
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(gitPill.textContent).toBe("2 changed");

    gitPill.click();
    await vi.waitFor(() => expect(document.querySelector(".git-changes-modal")).not.toBeNull());
    expect(document.querySelectorAll(".git-change-row")).toHaveLength(2);

    // Jump directly to Settings via Configure button
    document.querySelector<HTMLButtonElement>(".git-autosync-bar button")!.click();
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).not.toBeNull());

    const autoSyncToggle = document.querySelector<HTMLInputElement>('input[name="autoSyncEnabled"]')!;
    autoSyncToggle.checked = true;
    autoSyncToggle.dispatchEvent(new Event("change"));

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    expect(saveGitConfigSpy).toHaveBeenCalledWith({
      autoSyncEnabled: true,
      autoSyncIntervalMinutes: 1440,
    });
  });

  it("hydrates Cloudflare Access avatarUrl and name from /cdn-cgi/access/get-identity", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          email: "rudyorre@gmail.com",
          name: "Rudy Orre",
          oidc_fields: {
            picture: "https://lh3.googleusercontent.com/a/cf-pfp",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.spyOn(api, "getAuthStatus").mockResolvedValue({
      authenticated: true,
      authRequired: true,
      user: { email: "rudyorre@gmail.com", method: "cloudflare" },
      methods: { google: false, cloudflare: true, pin: false },
    });
    vi.spyOn(api, "getConfig").mockResolvedValue({
      vaultName: "vault",
      vimMode: false,
      showLineNumber: true,
      alwaysUpdateLinks: true,
      accentColor: "#de38ff",
      theme: "light",
      gitEnabled: false,
      version: "v0.5.1",
      repoUrl: "https://github.com/rudyorre/glowink",
      dailyNotes: [],
    });
    vi.spyOn(api, "getChangelog").mockResolvedValue({ repoUrl: "", releases: [] });
    vi.spyOn(api, "getTree").mockResolvedValue({ root: [], noteCount: 0, indexedAt: "2027-01-01T00:00:00Z" });
    vi.spyOn(api, "listFiles").mockResolvedValue({ files: [] });

    window.history.replaceState({}, "", "/");
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = new VaultApp(root);
    await app.start();

    await vi.waitFor(() => {
      const img = root.querySelector<HTMLImageElement>(".account-avatar-img");
      expect(img).not.toBeNull();
      expect(img!.src).toBe("https://lh3.googleusercontent.com/a/cf-pfp");
    });
    expect(root.querySelector(".account-label")?.textContent).toBe("Rudy Orre");
    expect(fetchMock).toHaveBeenCalledWith("/cdn-cgi/access/get-identity", {
      credentials: "same-origin",
    });
  });
});

describe("isReleaseVersion", () => {
  it("matches only clean SemVer release tags", () => {
    expect(isReleaseVersion("v0.1.0")).toBe(true);
    expect(isReleaseVersion("v1.12.3")).toBe(true);
    expect(isReleaseVersion("v0.4.0-1-g51bed5f")).toBe(false);
    expect(isReleaseVersion("v0.4.0-dirty")).toBe(false);
    expect(isReleaseVersion("v0.4.0-rc.1")).toBe(false);
    expect(isReleaseVersion("a194814")).toBe(false);
    expect(isReleaseVersion("dev")).toBe(false);
  });
});

describe("releaseHref", () => {
  const repo = "https://github.com/rudyorre/glowink";

  it("links exact SemVer tags to the GitHub release page", () => {
    expect(releaseHref(repo, "v0.1.0")).toBe(`${repo}/releases/tag/v0.1.0`);
    expect(releaseHref(repo, "v0.1.0-dirty")).toBe(`${repo}/releases/tag/v0.1.0`);
    expect(releaseHref(repo, "v1.2.3-rc.1")).toBe(`${repo}/releases/tag/v1.2.3-rc.1`);
  });

  it("links git-describe dev builds to a compare view against the last tag", () => {
    expect(releaseHref(repo, "v0.1.0-1-ga194814")).toBe(`${repo}/compare/v0.1.0...a194814`);
    expect(releaseHref(repo, "v0.1.0-3-ga194814-dirty")).toBe(`${repo}/compare/v0.1.0...a194814`);
  });

  it("links bare commit SHAs to the commit page and dev builds to releases", () => {
    expect(releaseHref(repo, "a194814")).toBe(`${repo}/commit/a194814`);
    expect(releaseHref(repo, "dev")).toBe(`${repo}/releases`);
  });
});
