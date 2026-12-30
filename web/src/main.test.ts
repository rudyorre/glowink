import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { VaultApp, releaseHref } from "./main";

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

async function mountTestApp(opts: { note?: string } = { note: "README.md" }): Promise<{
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
    gitEnabled: false,
    version: "v0.1.0",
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

    // Open Quick Switcher with Cmd+K
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".qs-input"));

    // Close via Escape -> focus returns to editor
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Re-open with Cmd+K and close via backdrop mousedown -> focus returns to editor and mousedown is prevented
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    const backdrop = document.querySelector<HTMLElement>(".modal-backdrop")!;
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    backdrop.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Re-open with Cmd+K and close via Cmd+K toggle -> focus returns to editor
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    expect(document.querySelector(".quick-switcher")).toBeNull();
    expect(cmContent.contains(document.activeElement)).toBe(true);
  });

  it("restores focus to the notes editor when closing Settings (Esc, Save, backdrop, or via Cmd+K)", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    const { root, cmContent } = mounted;

    cmContent.focus();
    expect(cmContent.contains(document.activeElement)).toBe(true);

    // Open Settings with Cmd+, and close via Escape
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true }));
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

    document.querySelector<HTMLFormElement>(".settings-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    await vi.waitFor(() => expect(cmContent.contains(document.activeElement)).toBe(true));

    // Open Settings from Quick Switcher action -> close Settings via backdrop -> editor regains focus
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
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
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(cmContent.contains(document.activeElement)).toBe(false);

    // Settings open & close
    sidebarBtn.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".settings-modal")).toBeNull());
    expect(cmContent.contains(document.activeElement)).toBe(false);
  });

  it("uses glowink CSS accent instead of overriding --accent from Obsidian appearance.json", async () => {
    const mounted = await mountTestApp();
    app = mounted.app;
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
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
