import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../types";
import { Sidebar, computeMoveDestination, type SidebarCallbacks } from "./sidebar";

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
    onRefresh: vi.fn(),
    onToggleTheme: vi.fn(),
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

describe("Sidebar drag-and-drop moves", () => {
  const tree: TreeNode[] = [
    {
      name: "Projects",
      path: "Projects",
      type: "dir",
      children: [
        { name: "Sub", path: "Projects/Sub", type: "dir", children: [] },
        { name: "plan.md", path: "Projects/plan.md", type: "file" },
      ],
    },
    { name: "README.md", path: "README.md", type: "file" },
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

  it("moves a root file into a folder and auto-expands the target folder", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.setTree(tree);

    const fileRow = root.querySelector<HTMLElement>('.tree-row[data-path="README.md"]')!;
    const dirRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
    const dt: Record<string, string> = {};

    fileRow.dispatchEvent(makeDragEvent("dragstart", dt));
    expect(fileRow.classList.contains("is-dragging")).toBe(true);

    const over = makeDragEvent("dragover", dt);
    dirRow.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(dirRow.classList.contains("is-drop-target")).toBe(true);

    dirRow.dispatchEvent(makeDragEvent("drop", dt));
    expect(onMove).toHaveBeenCalledWith("README.md", "Projects/README.md", false);
    // Target folder auto-expanded so children are rendered
    expect(root.querySelector('.tree-row[data-path="Projects/plan.md"]')).not.toBeNull();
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
    expect(onMove).toHaveBeenCalledWith("Projects/plan.md", "plan.md", false);
  });

  it("drops into a file's parent folder and blocks dropping a folder into its descendant", () => {
    const onMove = vi.fn();
    const sidebar = new Sidebar(root, makeCallbacks({ onMove }));
    sidebar.expandDir("Projects");
    sidebar.setTree(tree);

    // Drag README.md onto Projects/plan.md -> targets Projects
    const readmeRow = root.querySelector<HTMLElement>('.tree-row[data-path="README.md"]')!;
    const planRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects/plan.md"]')!;
    const projectsRow = root.querySelector<HTMLElement>('.tree-row[data-path="Projects"]')!;
    const dt1: Record<string, string> = {};

    readmeRow.dispatchEvent(makeDragEvent("dragstart", dt1));
    planRow.dispatchEvent(makeDragEvent("dragover", dt1));
    expect(projectsRow.classList.contains("is-drop-target")).toBe(true);
    planRow.dispatchEvent(makeDragEvent("drop", dt1));
    expect(onMove).toHaveBeenCalledWith("README.md", "Projects/README.md", false);

    // Drag Projects onto Projects/Sub -> blocked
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
    expect(onMove).toHaveBeenCalledWith("Work/Sub/note.md", "Work/note.md", false);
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
});
