import { api } from "../api";
import { brandLogoSvg, icons } from "../icons";
import { isImagePath, isPdfPath } from "../markdown";
import type {
  AuthStatus,
  GitStatusResponse,
  SearchResult,
  SidebarTab,
  TagCount,
  TreeNode,
} from "../types";

const EXPANDED_STORAGE_KEY = "glowink.expandedDirs";
const DRAG_MIME = "application/x-glowink-path";
const AUTO_EXPAND_DELAY_MS = 550;

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

/**
 * Computes the destination vault path when moving `fromPath` into `targetDir`.
 * Returns null if the move is a no-op (already in `targetDir`) or invalid (moving a folder into itself/descendant).
 */
export function computeMoveDestination(
  fromPath: string,
  isDir: boolean,
  targetDir: string,
): string | null {
  const cleanFrom = fromPath.replace(/^\/+|\/+$/g, "");
  if (!cleanFrom) return null;
  const baseName = cleanFrom.split("/").pop();
  if (!baseName) return null;
  const cleanTarget = targetDir.replace(/^\/+|\/+$/g, "");
  const toPath = cleanTarget ? `${cleanTarget}/${baseName}` : baseName;
  if (toPath === cleanFrom) return null;
  if (isDir && (cleanTarget === cleanFrom || cleanTarget.startsWith(`${cleanFrom}/`))) {
    return null;
  }
  return toPath;
}

export interface SidebarCallbacks {
  onOpenHome: () => void;
  onOpenNote: (path: string, line?: number) => void;
  onOpenAsset: (path: string) => void;
  onOpenDailyNote: () => void;
  onNewNote: (folderPrefix?: string) => void;
  onNewFolder: (folderPrefix?: string) => void;
  onRename: (path: string, isDir: boolean) => void;
  onMove: (fromPath: string, toPath: string, isDir: boolean) => Promise<void> | void;
  onDelete: (path: string, isDir: boolean) => void;
  onRefresh: () => void;
  onToggleTheme: () => void;
  onGitPull: () => Promise<void>;
  onGitSync: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export class Sidebar {
  private activeTab: SidebarTab = "files";
  private tree: TreeNode[] = [];
  private rootDir = "";
  private activePath = "";
  private expandedDirs: Set<string>;
  private tags: TagCount[] = [];
  private activeTagFilter = "";
  private searchQuery = "";
  private searchSeq = 0;

  private draggedItem: { path: string; isDir: boolean } | null = null;
  private dirRowEls = new Map<string, HTMLElement>();
  private activeDropDir: string | null = null;
  private hoverExpandTimer: number | null = null;
  private hoverExpandPath = "";

  private tabButtons = new Map<SidebarTab, HTMLButtonElement>();
  private filesPanel: HTMLElement;
  private searchPanel: HTMLElement;
  private tagsPanel: HTMLElement;
  private treeContainer: HTMLElement;
  private searchInput: HTMLInputElement;
  private searchTagChip: HTMLElement;
  private searchResultsEl: HTMLElement;
  private tagsFilterInput: HTMLInputElement;
  private tagsListEl: HTMLElement;
  private gitFooterEl: HTMLElement;
  private accountFooterEl: HTMLElement;
  private mobileThemeBtn: HTMLButtonElement | null = null;
  private currentTheme: "light" | "dark" = "light";

  constructor(
    private root: HTMLElement,
    private cb: SidebarCallbacks,
  ) {
    this.expandedDirs = this.loadExpandedDirs();
    this.root.innerHTML = "";

    // Brand header (click to return Home)
    const brandBar = document.createElement("div");
    brandBar.className = "sidebar-header";

    const brandBtn = document.createElement("button");
    brandBtn.type = "button";
    brandBtn.className = "sidebar-brand";
    brandBtn.title = "Home";
    brandBtn.setAttribute("aria-label", "Home");
    brandBtn.innerHTML = `${brandLogoSvg(20)}<span>glowink</span>`;
    brandBtn.addEventListener("click", () => this.cb.onOpenHome());
    brandBar.appendChild(brandBtn);

    // Tabs bar
    const tabsBar = document.createElement("div");
    tabsBar.className = "sidebar-tabs";
    tabsBar.setAttribute("role", "tablist");

    const tabDefs: Array<{ id: SidebarTab; label: string; icon: string }> = [
      { id: "files", label: "Files", icon: icons.folder },
      { id: "search", label: "Search", icon: icons.search },
      { id: "tags", label: "Tags", icon: icons.tag },
    ];
    for (const def of tabDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sidebar-tab${def.id === this.activeTab ? " is-active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(def.id === this.activeTab));
      btn.innerHTML = `${def.icon}<span>${def.label}</span>`;
      btn.addEventListener("click", () => this.setTab(def.id));
      tabsBar.appendChild(btn);
      this.tabButtons.set(def.id, btn);
    }

    // Body container
    const body = document.createElement("div");
    body.className = "sidebar-body";

    // --- Files panel ---
    this.filesPanel = document.createElement("div");
    this.filesPanel.className = "sidebar-panel is-active";

    const fileActions = document.createElement("div");
    fileActions.className = "files-toolbar";
    fileActions.append(
      this.makeIconBtn(icons.plus, "New Note", () => this.cb.onNewNote()),
      this.makeIconBtn(icons.folderPlus, "New Folder", () => this.cb.onNewFolder()),
      this.makeIconBtn(icons.calendar, "Today's Daily Note", () => this.cb.onOpenDailyNote()),
      this.makeIconBtn(icons.refresh, "Refresh Vault", () => this.cb.onRefresh()),
    );

    this.treeContainer = document.createElement("div");
    this.treeContainer.className = "file-tree";
    this.bindRootDropEvents();
    this.filesPanel.append(fileActions, this.treeContainer);

    // --- Search panel ---
    this.searchPanel = document.createElement("div");
    this.searchPanel.className = "sidebar-panel";

    const searchControls = document.createElement("div");
    searchControls.className = "search-controls";

    this.searchInput = document.createElement("input");
    this.searchInput.type = "search";
    this.searchInput.className = "input search-input";
    this.searchInput.placeholder = "Search vault…";
    this.searchInput.autocomplete = "off";

    this.searchTagChip = document.createElement("div");
    this.searchTagChip.className = "search-tag-chip is-hidden";

    searchControls.append(this.searchInput, this.searchTagChip);

    this.searchResultsEl = document.createElement("div");
    this.searchResultsEl.className = "search-results";
    this.searchPanel.append(searchControls, this.searchResultsEl);

    let searchTimer: number | null = null;
    this.searchInput.addEventListener("input", () => {
      this.searchQuery = this.searchInput.value;
      if (searchTimer !== null) window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => void this.runSearch(), 180);
    });

    // --- Tags panel ---
    this.tagsPanel = document.createElement("div");
    this.tagsPanel.className = "sidebar-panel";

    const tagsControls = document.createElement("div");
    tagsControls.className = "search-controls";
    this.tagsFilterInput = document.createElement("input");
    this.tagsFilterInput.type = "search";
    this.tagsFilterInput.className = "input search-input";
    this.tagsFilterInput.placeholder = "Filter tags…";
    this.tagsFilterInput.addEventListener("input", () => this.renderTags());
    tagsControls.appendChild(this.tagsFilterInput);

    this.tagsListEl = document.createElement("div");
    this.tagsListEl.className = "tags-list";
    this.tagsPanel.append(tagsControls, this.tagsListEl);

    body.append(this.filesPanel, this.searchPanel, this.tagsPanel);

    // Footer (Git + Account)
    const footer = document.createElement("div");
    footer.className = "sidebar-footer";

    this.gitFooterEl = document.createElement("div");
    this.gitFooterEl.className = "git-footer is-hidden";

    this.accountFooterEl = document.createElement("div");
    this.accountFooterEl.className = "account-footer";

    footer.append(this.gitFooterEl, this.accountFooterEl);
    this.root.append(brandBar, tabsBar, body, footer);
  }

  setTab(tab: SidebarTab): void {
    this.activeTab = tab;
    for (const [id, btn] of this.tabButtons.entries()) {
      const active = id === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    this.filesPanel.classList.toggle("is-active", tab === "files");
    this.searchPanel.classList.toggle("is-active", tab === "search");
    this.tagsPanel.classList.toggle("is-active", tab === "tags");

    if (tab === "search") {
      this.searchInput.focus();
      this.searchInput.select();
    } else if (tab === "tags") {
      void this.refreshTags();
    }
  }

  focusSearch(tagFilter?: string): void {
    if (tagFilter !== undefined) {
      this.activeTagFilter = tagFilter.replace(/^#/, "");
      this.renderTagChip();
    }
    this.setTab("search");
    if (this.searchQuery.trim() || this.activeTagFilter) {
      void this.runSearch();
    }
  }

  setTree(nodes: TreeNode[], rootDir = ""): void {
    this.tree = nodes ?? [];
    this.rootDir = rootDir.replace(/^\/+|\/+$/g, "");
    this.renderTree();
  }

  expandDir(dirPath: string): void {
    const clean = dirPath.replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const parts = clean.split("/");
    let acc = "";
    let changed = false;
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      if (!this.expandedDirs.has(acc)) {
        this.expandedDirs.add(acc);
        changed = true;
      }
    }
    if (changed) {
      this.saveExpandedDirs();
      this.renderTree();
    }
  }

  setActivePath(path: string): void {
    this.activePath = path;
    // Auto-expand ancestor folders so active note is always visible in tree
    if (path.includes("/")) {
      const parts = path.split("/");
      let acc = "";
      let changed = false;
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        if (!this.expandedDirs.has(acc)) {
          this.expandedDirs.add(acc);
          changed = true;
        }
      }
      if (changed) this.saveExpandedDirs();
    }
    this.renderTree();
  }

  async refreshTags(): Promise<void> {
    try {
      const res = await api.getTags();
      this.tags = res.tags ?? [];
      this.renderTags();
    } catch {
      // Keep previous tags on transient error
    }
  }

  setGitStatus(status: GitStatusResponse | null): void {
    if (!status || !status.enabled) {
      this.gitFooterEl.classList.add("is-hidden");
      return;
    }
    this.gitFooterEl.classList.remove("is-hidden");
    this.gitFooterEl.innerHTML = "";

    const infoRow = document.createElement("div");
    infoRow.className = "git-info-row";

    const branchBadge = document.createElement("span");
    branchBadge.className = "git-branch";
    branchBadge.innerHTML = `${icons.gitBranch}<span>${this.escapeText(status.branch || "HEAD")}</span>`;
    if (status.lastCommit) {
      branchBadge.title = `Last commit: ${status.lastCommit}`;
    }

    const statusPill = document.createElement("span");
    statusPill.className = `git-pill${status.dirty ? " is-dirty" : ""}`;
    const parts: string[] = [];
    if (status.dirty) {
      parts.push(`${status.changed} changed`);
    } else {
      parts.push("Clean");
    }
    if (status.ahead > 0) parts.push(`↑${status.ahead}`);
    if (status.behind > 0) parts.push(`↓${status.behind}`);
    statusPill.textContent = parts.join(" · ");
    if ((status.files ?? []).length > 0) {
      statusPill.title = (status.files ?? []).join("\n");
    }

    infoRow.append(branchBadge, statusPill);

    const actionsRow = document.createElement("div");
    actionsRow.className = "git-actions-row";

    const pullBtn = document.createElement("button");
    pullBtn.type = "button";
    pullBtn.className = "btn btn-xs btn-secondary";
    pullBtn.innerHTML = `${icons.arrowDown}<span>Pull</span>`;
    pullBtn.addEventListener("click", async () => {
      pullBtn.disabled = true;
      syncBtn.disabled = true;
      try {
        await this.cb.onGitPull();
      } finally {
        pullBtn.disabled = false;
        syncBtn.disabled = false;
      }
    });

    const syncBtn = document.createElement("button");
    syncBtn.type = "button";
    syncBtn.className = `btn btn-xs ${status.dirty || status.ahead > 0 ? "btn-primary" : "btn-secondary"}`;
    syncBtn.innerHTML = `${icons.upload}<span>Sync</span>`;
    syncBtn.title = "Commit & Push changes";
    syncBtn.addEventListener("click", async () => {
      pullBtn.disabled = true;
      syncBtn.disabled = true;
      try {
        await this.cb.onGitSync();
      } finally {
        pullBtn.disabled = false;
        syncBtn.disabled = false;
      }
    });

    actionsRow.append(pullBtn, syncBtn);
    this.gitFooterEl.append(infoRow, actionsRow);
  }

  setTheme(theme: "light" | "dark"): void {
    this.currentTheme = theme;
    if (this.mobileThemeBtn) {
      this.mobileThemeBtn.innerHTML = theme === "dark" ? icons.sun : icons.moon;
      this.mobileThemeBtn.title =
        theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    }
  }

  setAuthStatus(auth: AuthStatus): void {
    this.accountFooterEl.innerHTML = "";
    const meta = document.createElement("div");
    meta.className = "account-meta";

    const actions = document.createElement("div");
    actions.className = "account-actions";

    this.mobileThemeBtn = document.createElement("button");
    this.mobileThemeBtn.type = "button";
    this.mobileThemeBtn.className = "icon-btn mobile-theme-btn";
    this.mobileThemeBtn.setAttribute("aria-label", "Toggle theme");
    this.mobileThemeBtn.addEventListener("click", () => this.cb.onToggleTheme());
    this.setTheme(this.currentTheme);
    actions.appendChild(this.mobileThemeBtn);

    if (!auth.authRequired) {
      meta.innerHTML = '<span class="account-email">Local session</span><span class="account-method">no auth</span>';
      this.accountFooterEl.append(meta, actions);
      return;
    }

    const emailEl = document.createElement("span");
    emailEl.className = "account-email";
    emailEl.textContent = auth.user?.email || "Authenticated";
    emailEl.title = auth.user?.email || "";

    const methodEl = document.createElement("span");
    methodEl.className = "account-method";
    methodEl.textContent = auth.user?.method || "session";

    meta.append(emailEl, methodEl);

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.className = "icon-btn";
    logoutBtn.title = "Sign out";
    logoutBtn.setAttribute("aria-label", "Sign out");
    logoutBtn.innerHTML = icons.logout;
    logoutBtn.addEventListener("click", () => void this.cb.onLogout());

    actions.appendChild(logoutBtn);
    this.accountFooterEl.append(meta, actions);
  }

  private renderTree(): void {
    this.treeContainer.innerHTML = "";
    this.dirRowEls.clear();
    if (this.tree.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sidebar-empty";
      empty.textContent = "No notes in vault yet.";
      this.treeContainer.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    this.renderTreeNodes(this.tree, 0, frag);
    this.treeContainer.appendChild(frag);
    if (this.activeDropDir !== null) {
      this.applyDropIndicator(this.activeDropDir);
    }
  }

  private renderTreeNodes(nodes: TreeNode[], depth: number, target: DocumentFragment): void {
    for (const node of nodes) {
      const row = document.createElement("div");
      const isDir = node.type === "dir";
      const isExpanded = isDir && this.expandedDirs.has(node.path);
      const isActive = !isDir && node.path === this.activePath;

      row.className = `tree-row${isDir ? " is-dir" : " is-file"}${isActive ? " is-active" : ""}`;
      if (this.draggedItem?.path === node.path) {
        row.classList.add("is-dragging");
      }
      row.dataset.path = node.path;
      row.draggable = true;
      row.style.paddingLeft = `${10 + depth * 14}px`;
      if (isDir) {
        this.dirRowEls.set(node.path, row);
      }
      this.bindRowDragEvents(row, node, isDir);

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "tree-row-main";
      mainBtn.title = node.path;

      if (isDir) {
        const chev = document.createElement("span");
        chev.className = "tree-chevron";
        chev.innerHTML = isExpanded ? icons.chevronDown : icons.chevronRight;

        const folderIcon = document.createElement("span");
        folderIcon.className = "tree-icon";
        folderIcon.innerHTML = isExpanded ? icons.folderOpen : icons.folder;

        const label = document.createElement("span");
        label.className = "tree-label";
        label.textContent = node.name;

        mainBtn.append(chev, folderIcon, label);
        mainBtn.addEventListener("click", () => {
          if (this.expandedDirs.has(node.path)) {
            this.expandedDirs.delete(node.path);
          } else {
            this.expandedDirs.add(node.path);
          }
          this.saveExpandedDirs();
          this.renderTree();
        });
      } else {
        const iconSpan = document.createElement("span");
        iconSpan.className = "tree-icon";
        const isExcalidraw = node.name.toLowerCase().endsWith(".excalidraw.md");
        const isAsset = isImagePath(node.name) || isPdfPath(node.name);
        iconSpan.innerHTML = isExcalidraw ? icons.drawing : isAsset ? icons.image : icons.file;

        const label = document.createElement("span");
        label.className = "tree-label";
        label.textContent = node.name.toLowerCase().endsWith(".md")
          ? node.name.slice(0, -3)
          : node.name;

        mainBtn.append(iconSpan, label);
        mainBtn.addEventListener("click", () => {
          if (node.name.toLowerCase().endsWith(".md")) {
            this.cb.onOpenNote(node.path);
          } else {
            this.cb.onOpenAsset(node.path);
          }
        });
      }

      const rowActions = document.createElement("div");
      rowActions.className = "tree-row-actions";
      if (isDir) {
        rowActions.append(
          this.makeMiniBtn(icons.plus, "New note in folder", () => this.cb.onNewNote(node.path)),
          this.makeMiniBtn(icons.folderPlus, "New subfolder", () => this.cb.onNewFolder(node.path)),
        );
      }
      rowActions.append(
        this.makeMiniBtn(icons.edit, "Rename", () => this.cb.onRename(node.path, isDir)),
        this.makeMiniBtn(icons.trash, "Move to .trash", () => this.cb.onDelete(node.path, isDir)),
      );

      row.append(mainBtn, rowActions);
      target.appendChild(row);

      if (isDir && isExpanded && node.children && node.children.length > 0) {
        this.renderTreeNodes(node.children, depth + 1, target);
      }
    }
  }

  private bindRootDropEvents(): void {
    this.treeContainer.addEventListener("dragover", (e) => {
      const dragged = this.readDraggedItem(e);
      if (!dragged) return;
      const dest = computeMoveDestination(dragged.path, dragged.isDir, this.rootDir);
      if (!dest) {
        this.clearDropIndicator();
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      this.setDropIndicator(this.rootDir);
      this.clearHoverExpandTimer();
    });

    this.treeContainer.addEventListener("dragleave", (e) => {
      const related = e.relatedTarget as Node | null;
      if (!related || !this.treeContainer.contains(related)) {
        this.clearDropIndicator();
        this.clearHoverExpandTimer();
      }
    });

    this.treeContainer.addEventListener("drop", (e) => {
      const dragged = this.readDraggedItem(e);
      if (!dragged) return;
      const dest = computeMoveDestination(dragged.path, dragged.isDir, this.rootDir);
      e.preventDefault();
      this.clearDragState();
      if (dest) {
        void this.cb.onMove(dragged.path, dest, dragged.isDir);
      }
    });
  }

  private bindRowDragEvents(row: HTMLElement, node: TreeNode, isDir: boolean): void {
    row.addEventListener("dragstart", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".tree-row-actions")) {
        e.preventDefault();
        return;
      }
      this.draggedItem = { path: node.path, isDir };
      row.classList.add("is-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(this.draggedItem));
        e.dataTransfer.setData("text/plain", node.path);
      }
    });

    row.addEventListener("dragend", () => {
      row.classList.remove("is-dragging");
      this.clearDragState();
    });

    row.addEventListener("dragover", (e) => {
      const dragged = this.readDraggedItem(e);
      if (!dragged) return;
      const targetDir = isDir ? node.path : parentDir(node.path);
      const dest = computeMoveDestination(dragged.path, dragged.isDir, targetDir);
      if (!dest) {
        this.clearDropIndicator();
        this.clearHoverExpandTimer();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      this.setDropIndicator(targetDir);

      if (isDir && !this.expandedDirs.has(node.path)) {
        this.scheduleHoverExpand(node.path);
      } else {
        this.clearHoverExpandTimer();
      }
    });

    row.addEventListener("drop", (e) => {
      const dragged = this.readDraggedItem(e);
      if (!dragged) return;
      const targetDir = isDir ? node.path : parentDir(node.path);
      const dest = computeMoveDestination(dragged.path, dragged.isDir, targetDir);
      e.preventDefault();
      e.stopPropagation();
      this.clearDragState();
      if (dest) {
        if (targetDir && targetDir !== this.rootDir) {
          this.expandDir(targetDir);
        }
        void this.cb.onMove(dragged.path, dest, dragged.isDir);
      }
    });
  }

  private readDraggedItem(e: DragEvent): { path: string; isDir: boolean } | null {
    if (this.draggedItem) return this.draggedItem;
    const raw = e.dataTransfer?.getData(DRAG_MIME);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { path?: unknown; isDir?: unknown };
      if (typeof parsed.path === "string" && typeof parsed.isDir === "boolean") {
        return { path: parsed.path, isDir: parsed.isDir };
      }
    } catch {
      // Ignore malformed payload
    }
    return null;
  }

  private setDropIndicator(targetDir: string): void {
    if (this.activeDropDir === targetDir) return;
    this.clearDropIndicator();
    this.activeDropDir = targetDir;
    this.applyDropIndicator(targetDir);
  }

  private applyDropIndicator(targetDir: string): void {
    if (targetDir === this.rootDir) {
      this.treeContainer.classList.add("is-root-drop-target");
      return;
    }
    const dirRow = this.dirRowEls.get(targetDir);
    if (dirRow) {
      dirRow.classList.add("is-drop-target");
    } else {
      this.treeContainer.classList.add("is-root-drop-target");
    }
  }

  private clearDropIndicator(): void {
    this.activeDropDir = null;
    this.treeContainer.classList.remove("is-root-drop-target");
    for (const el of this.dirRowEls.values()) {
      el.classList.remove("is-drop-target");
    }
  }

  private scheduleHoverExpand(dirPath: string): void {
    if (this.hoverExpandPath === dirPath && this.hoverExpandTimer !== null) return;
    this.clearHoverExpandTimer();
    this.hoverExpandPath = dirPath;
    this.hoverExpandTimer = window.setTimeout(() => {
      this.hoverExpandTimer = null;
      this.hoverExpandPath = "";
      if (this.draggedItem) {
        this.expandDir(dirPath);
      }
    }, AUTO_EXPAND_DELAY_MS);
  }

  private clearHoverExpandTimer(): void {
    if (this.hoverExpandTimer !== null) {
      window.clearTimeout(this.hoverExpandTimer);
      this.hoverExpandTimer = null;
    }
    this.hoverExpandPath = "";
  }

  private clearDragState(): void {
    this.draggedItem = null;
    this.clearDropIndicator();
    this.clearHoverExpandTimer();
    this.treeContainer.querySelectorAll(".tree-row.is-dragging").forEach((el) => {
      el.classList.remove("is-dragging");
    });
  }

  private renderTagChip(): void {
    if (!this.activeTagFilter) {
      this.searchTagChip.classList.add("is-hidden");
      this.searchTagChip.innerHTML = "";
      return;
    }
    this.searchTagChip.classList.remove("is-hidden");
    this.searchTagChip.innerHTML = "";

    const label = document.createElement("span");
    label.textContent = `#${this.activeTagFilter}`;

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "chip-clear";
    clearBtn.setAttribute("aria-label", "Clear tag filter");
    clearBtn.innerHTML = icons.close;
    clearBtn.addEventListener("click", () => {
      this.activeTagFilter = "";
      this.renderTagChip();
      void this.runSearch();
    });

    this.searchTagChip.append(label, clearBtn);
  }

  private async runSearch(): Promise<void> {
    const q = this.searchQuery.trim();
    const tag = this.activeTagFilter;
    if (!q && !tag) {
      this.searchResultsEl.innerHTML =
        '<div class="sidebar-empty">Type to search notes or pick a tag.</div>';
      return;
    }

    const seq = ++this.searchSeq;
    this.searchResultsEl.innerHTML = '<div class="sidebar-empty">Searching…</div>';

    try {
      const res = await api.search(q, tag, 60);
      if (seq !== this.searchSeq) return;
      this.renderSearchResults(res.results ?? []);
    } catch (err) {
      if (seq !== this.searchSeq) return;
      this.searchResultsEl.innerHTML = "";
      const msg = document.createElement("div");
      msg.className = "sidebar-empty";
      msg.textContent = err instanceof Error ? err.message : "Search failed";
      this.searchResultsEl.appendChild(msg);
    }
  }

  private renderSearchResults(results: SearchResult[]): void {
    this.searchResultsEl.innerHTML = "";
    if (results.length === 0) {
      this.searchResultsEl.innerHTML = '<div class="sidebar-empty">No matches found.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const res of results) {
      const group = document.createElement("div");
      group.className = "search-group";

      const header = document.createElement("button");
      header.type = "button";
      header.className = "search-group-title";
      header.textContent = res.path.replace(/\.md$/i, "");
      header.title = res.path;
      header.addEventListener("click", () => this.cb.onOpenNote(res.path));
      group.appendChild(header);

      for (const m of (res.matches ?? []).slice(0, 6)) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "search-match";
        item.addEventListener("click", () => this.cb.onOpenNote(res.path, m.line));

        const lineEl = document.createElement("span");
        lineEl.className = "search-match-line";
        lineEl.textContent = `L${m.line}`;

        const textEl = document.createElement("span");
        textEl.className = "search-match-text";
        const text = m.text ?? "";
        const start = Math.max(0, Math.min(m.start ?? 0, text.length));
        const end = Math.max(start, Math.min(m.end ?? start, text.length));
        if (end > start) {
          textEl.append(
            document.createTextNode(text.slice(0, start)),
            this.makeMark(text.slice(start, end)),
            document.createTextNode(text.slice(end)),
          );
        } else {
          textEl.textContent = text;
        }

        item.append(lineEl, textEl);
        group.appendChild(item);
      }

      frag.appendChild(group);
    }
    this.searchResultsEl.appendChild(frag);
  }

  private renderTags(): void {
    this.tagsListEl.innerHTML = "";
    const filter = this.tagsFilterInput.value.trim().toLowerCase();
    const visible = this.tags.filter((t) => !filter || t.tag.toLowerCase().includes(filter));

    if (visible.length === 0) {
      this.tagsListEl.innerHTML = '<div class="sidebar-empty">No tags found.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of visible) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tag-row";

      const nameEl = document.createElement("span");
      nameEl.className = "tag-row-name";
      nameEl.textContent = `#${item.tag}`;

      const countEl = document.createElement("span");
      countEl.className = "tag-row-count";
      countEl.textContent = String(item.count);

      btn.append(nameEl, countEl);
      btn.addEventListener("click", () => this.focusSearch(item.tag));
      frag.appendChild(btn);
    }
    this.tagsListEl.appendChild(frag);
  }

  private makeMark(text: string): HTMLElement {
    const mark = document.createElement("mark");
    mark.textContent = text;
    return mark;
  }

  private makeIconBtn(iconHtml: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "icon-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.innerHTML = iconHtml;
    btn.addEventListener("click", onClick);
    return btn;
  }

  private makeMiniBtn(iconHtml: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tree-mini-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.innerHTML = iconHtml;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private escapeText(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  private loadExpandedDirs(): Set<string> {
    try {
      const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return new Set(parsed.filter((x): x is string => typeof x === "string"));
        }
      }
    } catch {
      // Ignore storage errors
    }
    return new Set();
  }

  private saveExpandedDirs(): void {
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(Array.from(this.expandedDirs)));
    } catch {
      // Ignore storage errors
    }
  }
}
