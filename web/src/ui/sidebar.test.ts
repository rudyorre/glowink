import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../types";
import {
  Sidebar,
  computeMoveDestination,
  deduplicateSelection,
  planBulkMove,
  type SidebarCallbacks,
} from "./sidebar";

function makeCallbacks(overrides: Partial<SidebarCallbacks> = {}): SidebarCallbacks {
  return {
    onOpenHome: vi.fn(),
    onOpenNote: vi.fn(),
    onOpenAsset: vi.fn(),
    onOpenDailyNote: vi.fn(),
    onNewNote: vi.fn(),
    onNewFolder: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
    onDeleteMany: vi.fn(),
    onRefresh: vi.fn(),
    onGitPull: vi.fn().mockResolvedValue(undefined),
    onGitSync: vi.fn().mockResolvedValue(undefined),
    onLogout: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeDragEvent(type: string, store: Record<string, string>): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    dataTransfer: {
      effectAllowed: string;
      dropEffect: string;
      setData: (k: string, v: string) => void;
      getData: (k: string) => string;
    };
  };
  ev.dataTransfer = {
    effectAllowed: "none",
    dropEffect: "none",
    setData: (k: string, v: string) => {
      store[k] = v;
    },
    getData: (k: string) => store[k] ?? "",
  };
  return ev;
}

describe("computeMoveDestination", () => {
  it("computes valid file and folder moves across directories", () => {
    expect(computeMoveDestination("README.md", false, "Projects")).toBe("Projects/README.md");
    expect(computeMoveDestination("Projects/plan.md", false, "")).toBe("plan.md");
    expect(computeMoveDestination("Projects/plan.md", false, "Work/2026")).toBe("Work/2026/plan.md");
    expect(computeMoveDestination("Notes", true, "Archive")).toBe("Archive/Notes");
  });

  it("rejects no-op moves and moving a folder into itself or a descendant", () => {
    expect(computeMoveDestination("README.md", false, "")).toBeNull();
    expect(computeMoveDestination("Projects/plan.md", false, "Projects")).toBeNull();
    expect(computeMoveDestination("Projects", true, "Projects")).toBeNull();
    expect(computeMoveDestination("Projects", true, "Projects/Sub")).toBeNull();
  });
});

describe("deduplicateSelection & planBulkMove", () => {
  it("drops children whose parent folder is also selected", () => {
    expect(
      deduplicateSelection([
        { path: "Projects", isDir: true },
        { path: "Projects/plan.md", isDir: false },
        { path: "README.md", isDir: false },
      ]),
    ).toEqual([
      { path: "Projects", isDir: true },
      { path: "README.md", isDir: false },
    ]);
  });

  it("plans bulk moves and rejects colliding basenames or folder cycles", () => {
    expect(
      planBulkMove(
        [
          { path: "a.md", isDir: false },
          { path: "b.md", isDir: false },
        ],
        "Archive",
      ),
    ).toEqual([
      { fromPath: "a.md", toPath: "Archive/a.md", isDir: false },
      { fromPath: "b.md", toPath: "Archive/b.md", isDir: false },
    ]);

    // Same basename from two folders collides in target
    expect(
      planBulkMove(
        [
          { path: "One/note.md", isDir: false },
          { path: "Two/note.md", isDir: false },
        ],
        "Dest",
      ),
    ).toEqual([]);

    // Any folder moving into its own descendant cancels the batch
    expect(
      planBulkMove(
        [
          { path: "Projects", isDir: true },
          { path: "README.md", isDir: false },
        ],
        "Projects/Sub",
      ),
    ).toEqual([]);
  });
});

describe("Sidebar drag-and-drop & multi-select", () => {
  const tree: TreeNode[] = [
    {
      name: "Archive",
      path: "Archive",
      type: "dir",
      children: [],
    },
    {
      name: "Projects",
      path: "Projects",
      type: "dir",
      children: [
        { name: "Sub", path: "Projects/Sub", type: "dir", children: [] },
        { name: "plan.md", path: "Projects/plan.md", type: "file" },
      ],
    },
    { name: "alpha.md", path: "alpha.md", type: "file" },
    { name: "beta.md", path: "beta.md", type: "file" },
    { name: "gamma.md", path: "gamma.md", type: "file" },
  ];

  let root: HTMLElement;

  beforeEach(() => {
    window.localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("moves a single root file into a collapsed folder without leaving it open", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.setTree(tree);

    const fileRow = root.querySelector<HTMLElement>('.tree-row[data-path="alpha.md"]')!;
    const dirRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
    const dt: Record<string, string> = {};

    fileRow.dispatchEvent(makeDragEvent("dragstart", dt));
    expect(fileRow.classList.contains("is-dragging")).toBe(true);

    const over = makeDragEvent("dragover", dt);
    dirRow.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(dirRow.classList.contains("is-drop-target")).toBe(true);

    dirRow.dispatchEvent(makeDragEvent("drop", dt));
    expect(onMove).toHaveBeenCalledWith([
      { fromPath: "alpha.md", toPath: "Projects/alpha.md", isDir: false },
    ]);
    // Even if the moved file is the active note, setActivePath(..., false) keeps target folder collapsed
    sidebar.setActivePath("Projects/alpha.md", false);
    expect(root.querySelector('.tree-row[data-path="Projects/plan.md"]')).toBeNull();
  });

  it("collapses hover-expanded folders after drop or drag cancel while keeping pre-opened folders open", () => {
    vi.useFakeTimers();
    try {
      const onMove = vi.fn();
      const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
      sidebar.setTree(tree);

      const fileRow = root.querySelector<HTMLElement>('.tree-row[data-path="alpha.md"]')!;
      const dirRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
      const dt: Record<string, string> = {};

      // Hover over collapsed Projects -> opens temporarily
      fileRow.dispatchEvent(makeDragEvent("dragstart", dt));
      dirRow.dispatchEvent(makeDragEvent("dragover", dt));
      vi.advanceTimersByTime(600);
      expect(root.querySelector('.tree-row[data-path="Projects/Sub"]')).not.toBeNull();

      // Cancel drag (dragend) -> Projects snaps back closed
      fileRow.dispatchEvent(makeDragEvent("dragend", dt));
      expect(root.querySelector('.tree-row[data-path="Projects/Sub"]')).toBeNull();

      // Hover again, then drop into Projects/Sub -> Projects snaps back closed after drop too
      const fileRow2 = root.querySelector<HTMLElement>('.tree-row[data-path="alpha.md"]')!;
      const dirRow2 = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
      const dt2: Record<string, string> = {};
      fileRow2.dispatchEvent(makeDragEvent("dragstart", dt2));
      dirRow2.dispatchEvent(makeDragEvent("dragover", dt2));
      vi.advanceTimersByTime(600);
      const subRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects/Sub"]')!;
      subRow.dispatchEvent(makeDragEvent("dragover", dt2));
      subRow.dispatchEvent(makeDragEvent("drop", dt2));

      expect(onMove).toHaveBeenCalledWith([
        { fromPath: "alpha.md", toPath: "Projects/Sub/alpha.md", isDir: false },
      ]);
      expect(root.querySelector('.tree-row[data-path="Projects/Sub"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a nested file to vault root when dropped onto the file-tree background", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.expandDir("Projects");
    sidebar.setTree(tree);

    const nestedRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects/plan.md"]')!;
    const fileTree = root.querySelector<HTMLElement>(".file-tree")!;
    const dt: Record<string, string> = {};

    nestedRow.dispatchEvent(makeDragEvent("dragstart", dt));
    const over = makeDragEvent("dragover", dt);
    fileTree.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(fileTree.classList.contains("is-root-drop-target")).toBe(true);

    fileTree.dispatchEvent(makeDragEvent("drop", dt));
    expect(onMove).toHaveBeenCalledWith([
      { fromPath: "Projects/plan.md", toPath: "plan.md", isDir: false },
    ]);
  });

  it("drops into a file's parent folder and blocks dropping a folder into its descendant", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.expandDir("Projects");
    sidebar.setTree(tree);

    const alphaRow = root.querySelector<HTMLElement>('.tree-row[data-path="alpha.md"]')!;
    const planRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects/plan.md"]')!;
    const projectsRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
    const dt1: Record<string, string> = {};

    alphaRow.dispatchEvent(makeDragEvent("dragstart", dt1));
    planRow.dispatchEvent(makeDragEvent("dragover", dt1));
    expect(projectsRow.classList.contains("is-drop-target")).toBe(true);
    planRow.dispatchEvent(makeDragEvent("drop", dt1));
    expect(onMove).toHaveBeenCalledWith([
      { fromPath: "alpha.md", toPath: "Projects/alpha.md", isDir: false },
    ]);

    onMove.mockClear();
    const subRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects/Sub"]')!;
    const dt2: Record<string, string> = {};
    projectsRow.dispatchEvent(makeDragEvent("dragstart", dt2));
    const badOver = makeDragEvent("dragover", dt2);
    subRow.dispatchEvent(badOver);
    expect(badOver.defaultPrevented).toBe(false);
    subRow.dispatchEvent(makeDragEvent("drop", dt2));
    expect(onMove).not.toHaveBeenCalled();
  });

  it("respects sub-vault rootDir when dropping onto the file-tree background", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.expandDir("Work/Sub");
    sidebar.setTree(
      [
        {
          name: "Sub",
          path: "Work/Sub",
          type: "dir",
          children: [{ name: "note.md", path: "Work/Sub/note.md", type: "file" }],
        },
      ],
      "Work",
    );

    const noteRow = root.querySelector<HTMLElement>('.tree-row[data-path="Work/Sub/note.md"]')!;
    const fileTree = root.querySelector<HTMLElement>(".file-tree")!;
    const dt: Record<string, string> = {};

    noteRow.dispatchEvent(makeDragEvent("dragstart", dt));
    fileTree.dispatchEvent(makeDragEvent("dragover", dt));
    fileTree.dispatchEvent(makeDragEvent("drop", dt));
    expect(onMove).toHaveBeenCalledWith([
      { fromPath: "Work/Sub/note.md", toPath: "Work/note.md", isDir: false },
    ]);
  });

  it("supports Shift+click range select and bulk drag-and-drop move", () => {
    const onMove = vi.fn();
    const onOpenNote = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove, onOpenNote }));
    sidebar.setTree(tree);

    // Click alpha.md (sets anchor), then Shift+click gamma.md -> selects alpha, beta, gamma
    root.querySelector<HTMLButtonElement>('.tree-row[data-path="alpha.md"] .tree-row-main')!.click();
    expect(onOpenNote).toHaveBeenCalledWith("alpha.md");

    root
      .querySelector<HTMLButtonElement>('.tree-row[data-path="gamma.md"] .tree-row-main')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));

    expect(root.querySelector(".selection-count")?.textContent).toBe("3 selected");
    expect(root.querySelectorAll(".tree-row.is-selected").length).toBe(3);

    // Drag beta.md onto Archive -> moves all 3 selected notes together
    const betaRow = root.querySelector<HTMLElement>('.tree-row[data-path="beta.md"]')!;
    const archiveRow = root.querySelector<HTMLElement>('.tree-row[data-path="Archive"]')!;
    const dt: Record<string, string> = {};

    betaRow.dispatchEvent(makeDragEvent("dragstart", dt));
    expect(root.querySelectorAll(".tree-row.is-dragging").length).toBe(3);

    archiveRow.dispatchEvent(makeDragEvent("dragover", dt));
    archiveRow.dispatchEvent(makeDragEvent("drop", dt));

    expect(onMove).toHaveBeenCalledWith([
      { fromPath: "alpha.md", toPath: "Archive/alpha.md", isDir: false },
      { fromPath: "beta.md", toPath: "Archive/beta.md", isDir: false },
      { fromPath: "gamma.md", toPath: "Archive/gamma.md", isDir: false },
    ]);
    expect(sidebar.hasSelection()).toBe(false);
  });

  it("supports Cmd/Ctrl+click toggle select and bulk delete via selection bar", () => {
    const onDeleteMany = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onDeleteMany }));
    sidebar.setTree(tree);

    root
      .querySelector<HTMLButtonElement>('.tree-row[data-path="alpha.md"] .tree-row-main')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    root
      .querySelector<HTMLButtonElement>('.tree-row[data-path="gamma.md"] .tree-row-main')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));

    expect(root.querySelector(".selection-count")?.textContent).toBe("2 selected");

    root.querySelector<HTMLButtonElement>(".selection-bar .btn-danger")!.click();
    expect(onDeleteMany).toHaveBeenCalledWith([
      { path: "alpha.md", isDir: false },
      { path: "gamma.md", isDir: false },
    ]);
  });

  it("exposes a New subfolder button on folder rows", () => {
    const onNewFolder = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onNewFolder }));
    sidebar.setTree(tree);

    const dirRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
    const subfolderBtn = dirRow.querySelector<HTMLButtonElement>('button[aria-label="New subfolder"]')!;
    expect(subfolderBtn).not.toBeNull();
    subfolderBtn.click();
    expect(onNewFolder).toHaveBeenCalledWith("Projects");
  });

  it("renders a version pill in the sidebar header and distinguishes preview builds", () => {
    const sidebar = new Sidebar(root, makeCallbacks());
    const versionEl = root.querySelector<HTMLAnchorElement>(".sidebar-header .sidebar-version")!;
    expect(versionEl.classList.contains("is-hidden")).toBe(true);

    sidebar.setVersion("v0.4.0", "https://github.com/rudyorre/glowink");
    expect(versionEl.classList.contains("is-hidden")).toBe(false);
    expect(versionEl.classList.contains("is-preview")).toBe(false);
    expect(versionEl.textContent).toBe("v0.4.0");
    expect(versionEl.href).toBe("https://github.com/rudyorre/glowink/releases/tag/v0.4.0");

    sidebar.setVersion("v0.4.0-2-g51bed5f", "https://github.com/rudyorre/glowink");
    expect(versionEl.classList.contains("is-preview")).toBe(true);
    expect(versionEl.textContent).toBe("v0.4.0-2-g51bed5f");
    expect(versionEl.href).toBe("https://github.com/rudyorre/glowink/compare/v0.4.0...51bed5f");

    sidebar.setVersion("dev");
    expect(versionEl.classList.contains("is-preview")).toBe(true);
    expect(versionEl.textContent).toBe("dev");
    expect(versionEl.href).toBe("https://github.com/rudyorre/glowink/releases");
  });

  it("renders a clickable git status pill that opens the changes inspector", () => {
    const onOpenGitChanges = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onOpenGitChanges }));

    sidebar.setGitStatus({
      enabled: true,
      branch: "master",
      ahead: 1,
      behind: 0,
      changed: 2,
      dirty: true,
      files: ["M README.md", "?? Daily/2027-01-02.md"],
      changes: [
        { path: "README.md", status: "modified", code: "M" },
        { path: "Daily/2027-01-02.md", status: "untracked", code: "??" },
      ],
      lastCommit: "2027-01-01T12:00:00Z init",
    });

    const pill = root.querySelector<HTMLButtonElement>(".git-pill");
    expect(pill).not.toBeNull();
    expect(pill!.tagName).toBe("BUTTON");
    expect(pill!.classList.contains("is-dirty")).toBe(true);
    expect(pill!.textContent).toBe("2 changed · ↑1");

    pill!.click();
    expect(onOpenGitChanges).toHaveBeenCalledTimes(1);
  });

  it("renders a clean clickable account menu with human-readable session info", () => {
    const onOpenSettings = vi.fn();
    const onLogout = vi.fn().mockResolvedValue(undefined);
    const sidebar = new Sidebar(
      root,
      makeCallbacks({ onOpenSettings, onLogout }),
    );

    sidebar.setAuthStatus({
      authenticated: true,
      authRequired: true,
      user: { email: "rudyorre@gmail.com", method: "cloudflare" },
      methods: { google: false, cloudflare: true, pin: false },
    });

    const trigger = root.querySelector<HTMLButtonElement>(".account-trigger")!;
    const menu = root.querySelector<HTMLElement>(".account-menu")!;
    expect(trigger).not.toBeNull();
    expect(trigger.querySelector(".account-avatar")?.textContent).toBe("R");
    expect(trigger.querySelector(".account-label")?.textContent).toBe("rudyorre@gmail.com");
    // Sidebar button itself should not display raw "cloudflare" jargon
    expect(trigger.textContent?.toLowerCase()).not.toContain("cloudflare");
    expect(menu.classList.contains("is-hidden")).toBe(true);

    // Open menu
    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menu.classList.contains("is-hidden")).toBe(false);
    expect(menu.querySelector(".account-menu-status")?.textContent).toBe(
      "Protected by Cloudflare Access",
    );

    // Settings item closes menu and invokes callback
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".account-menu-item"));
    expect(items.map((el) => el.textContent)).toEqual(["Settings", "Sign out"]);
    items[0].click();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(menu.classList.contains("is-hidden")).toBe(true);

    // Reopen and dismiss with Escape
    trigger.click();
    expect(menu.classList.contains("is-hidden")).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.classList.contains("is-hidden")).toBe(true);

    // Reopen and click Sign out
    trigger.click();
    items[1].click();
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(menu.classList.contains("is-hidden")).toBe(true);

    // Local no-auth mode omits Sign out and keeps quiet status copy
    sidebar.setAuthStatus({
      authenticated: true,
      authRequired: false,
      user: null,
      methods: { google: false, cloudflare: false, pin: false },
    });
    const localTrigger = root.querySelector<HTMLButtonElement>(".account-trigger")!;
    const localMenu = root.querySelector<HTMLElement>(".account-menu")!;
    expect(localTrigger.querySelector(".account-label")?.textContent).toBe("Local session");
    localTrigger.click();
    expect(localMenu.querySelector(".account-menu-status")?.textContent).toBe(
      "Local session · Auth off",
    );
    expect(localMenu.textContent).not.toContain("Sign out");
  });

  it("renders HTTPS profile picture with no-referrer and falls back to first letter on error", () => {
    const sidebar = new Sidebar(root, makeCallbacks());

    sidebar.setAuthStatus({
      authenticated: true,
      authRequired: true,
      user: {
        email: "rudyorre@gmail.com",
        name: "Rudy Orre",
        avatarUrl: "https://lh3.googleusercontent.com/a/photo-123",
        method: "google",
      },
      methods: { google: true, cloudflare: false, pin: false },
    });

    const avatar = root.querySelector<HTMLElement>(".account-avatar")!;
    const img = avatar.querySelector<HTMLImageElement>(".account-avatar-img")!;
    expect(avatar.classList.contains("has-image")).toBe(true);
    expect(img).not.toBeNull();
    expect(img.src).toBe("https://lh3.googleusercontent.com/a/photo-123");
    expect(img.referrerPolicy).toBe("no-referrer");

    // Broken image falls back cleanly to first-letter monogram
    img.dispatchEvent(new Event("error"));
    expect(avatar.classList.contains("has-image")).toBe(false);
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar.textContent).toBe("R");

    // Non-HTTPS URLs are ignored in favor of the monogram fallback
    sidebar.setAuthStatus({
      authenticated: true,
      authRequired: true,
      user: {
        email: "rudyorre@gmail.com",
        avatarUrl: "javascript:alert(1)",
        method: "cloudflare",
      },
      methods: { google: false, cloudflare: true, pin: false },
    });
    const safeAvatar = root.querySelector<HTMLElement>(".account-avatar")!;
    expect(safeAvatar.querySelector("img")).toBeNull();
    expect(safeAvatar.textContent).toBe("R");
  });
});
