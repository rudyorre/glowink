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
import { isReleaseVersion, releaseHref } from "./home";

const EXPANDED_STORAGE_KEY = "glowink.expandedDirs";
const DRAG_MIME = "application/x-glowink-items";
const AUTO_EXPAND_DELAY_MS = 550;

export interface TreeSelectionItem {
  path: string;
  isDir: boolean;
}

export interface PlannedMove {
  fromPath: string;
  toPath: string;
  isDir: boolean;
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

function safeHttpsUrl(raw?: string): string {
  const trimmed = raw?.trim() || "";
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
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

/**
 * Deduplicates selected tree items and drops any item whose ancestor directory is also selected
 * so bulk move/delete only acts on top-level roots.
 */
export function deduplicateSelection(items: TreeSelectionItem[]): TreeSelectionItem[] {
  const byPath = new Map<string, TreeSelectionItem>();
  for (const item of items) {
    const clean = item.path.replace(/^\/+|\/+$/g, "");
    if (!clean) continue;
    if (!byPath.has(clean)) {
      byPath.set(clean, { path: clean, isDir: item.isDir });
    }
  }
  const unique = Array.from(byPath.values());
  const dirPaths = unique.filter((i) => i.isDir).map((i) => i.path);
  return unique.filter(
    (item) => !dirPaths.some((dir) => item.path !== dir && item.path.startsWith(`${dir}/`)),
  );
}

/**
 * Plans a bulk move of one or more items into `targetDir`.
 * Returns an empty array if any folder would move into itself/descendant, if two items
 * collide at the same destination basename, or if nothing would actually move.
 */
export function planBulkMove(items: TreeSelectionItem[], targetDir: string): PlannedMove[] {
  const roots = deduplicateSelection(items);
  if (roots.length === 0) return [];
  const cleanTarget = targetDir.replace(/^\/+|\/+$/g, "");
  const planned: PlannedMove[] = [];
  const seenTargets = new Set<string>();

  for (const item of roots) {
    if (item.isDir && (cleanTarget === item.path || cleanTarget.startsWith(`${item.path}/`))) {
      return [];
    }
    const dest = computeMoveDestination(item.path, item.isDir, cleanTarget);
    if (!dest) continue;
    const key = dest.toLowerCase();
    if (seenTargets.has(key)) return [];
    seenTargets.add(key);
    planned.push({ fromPath: item.path, toPath: dest, isDir: item.isDir });
  }
  return planned;
}

export interface SidebarCallbacks {
  onOpenHome: () => void;
  onOpenNote: (path: string, line?: number) => void;
  onOpenAsset: (path: string) => void;
  onOpenDailyNote: () => void;
  onNewNote: (folderPrefix?: string) => void;
  onNewFolder: (folderPrefix?: string) => void;
  onRename: (path: string, isDir: boolean) => void;
  onMove: (moves: PlannedMove[]) => Promise<void> | void;
  onDelete: (path: string, isDir: boolean) => void;
  onDeleteMany: (items: TreeSelectionItem[]) => void;
  onRefresh: () => void;
  onOpenSettings?: () => void;
  onGitPull: () => Promise<void>;
  onGitSync: () => Promise<void>;
  onOpenGitChanges?: () => void;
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

  private draggedItems: TreeSelectionItem[] = [];
  private dragAutoExpanded = new Set<string>();
  private dirRowEls = new Map<string, HTMLElement>();
  private activeDropDir: string | null = null;
  private hoverExpandTimer: number | null = null;
  private hoverExpandPath = "";

  private selectedPaths = new Set<string>();
  private selectionAnchorPath = "";
  private visibleItems: TreeSelectionItem[] = [];
  private nodeTypeByPath = new Map<string, boolean>();
  private selectionBarEl: HTMLElement;
  private selectionCountEl: HTMLElement;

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
  private versionLinkEl: HTMLAnchorElement;
  private accountTriggerEl: HTMLButtonElement | null = null;
  private accountMenuEl: HTMLElement | null = null;
  private accountMenuOpen = false;
  private accountMenuCleanup: (() => void) | null = null;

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

    this.versionLinkEl = document.createElement("a");
    this.versionLinkEl.className = "sidebar-version is-hidden";
    this.versionLinkEl.target = "_blank";
    this.versionLinkEl.rel = "noopener noreferrer";

    brandBar.append(brandBtn, this.versionLinkEl);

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

    this.selectionBarEl = document.createElement("div");
    this.selectionBarEl.className = "selection-bar is-hidden";

    this.selectionCountEl = document.createElement("span");
    this.selectionCountEl.className = "selection-count";

    const selActions = document.createElement("div");
    selActions.className = "selection-actions";

    const bulkTrashBtn = document.createElement("button");
    bulkTrashBtn.type = "button";
    bulkTrashBtn.className = "btn btn-xs btn-danger";
    bulkTrashBtn.innerHTML = `${icons.trash}<span>Trash</span>`;
    bulkTrashBtn.title = "Move selected items to .trash";
    bulkTrashBtn.addEventListener("click", () => {
      const items = deduplicateSelection(this.getSelectedItems());
      if (items.length > 0) {
        this.cb.onDeleteMany(items);
      }
    });

    const clearSelBtn = this.makeIconBtn(icons.close, "Clear selection (Esc)", () =>
      this.clearSelection(),
    );
    clearSelBtn.classList.add("selection-clear-btn");

    selActions.append(bulkTrashBtn, clearSelBtn);
    this.selectionBarEl.append(this.selectionCountEl, selActions);

    this.treeContainer = document.createElement("div");
    this.treeContainer.className = "file-tree";
    this.bindRootDropEvents();
    this.filesPanel.append(fileActions, this.selectionBarEl, this.treeContainer);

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
    this.nodeTypeByPath.clear();
    this.indexNodeTypes(this.tree);
    for (const p of Array.from(this.selectedPaths)) {
      if (!this.nodeTypeByPath.has(p)) {
        this.selectedPaths.delete(p);
      }
    }
    this.renderTree();
  }

  hasSelection(): boolean {
    return this.selectedPaths.size > 0;
  }

  clearSelection(rerender = true): void {
    if (this.selectedPaths.size === 0) return;
    this.selectedPaths.clear();
    if (rerender) {
      this.renderTree();
    } else {
      this.renderSelectionBar();
    }
  }

  private indexNodeTypes(nodes: TreeNode[]): void {
    for (const n of nodes) {
      this.nodeTypeByPath.set(n.path, n.type === "dir");
      if (n.children && n.children.length > 0) {
        this.indexNodeTypes(n.children);
      }
    }
  }

  private getSelectedItems(): TreeSelectionItem[] {
    const out: TreeSelectionItem[] = [];
    for (const path of this.selectedPaths) {
      const isDir = this.nodeTypeByPath.get(path);
      if (isDir !== undefined) {
        out.push({ path, isDir });
      }
    }
    return out;
  }

  private renderSelectionBar(): void {
    const count = this.selectedPaths.size;
    if (count === 0) {
      this.selectionBarEl.classList.add("is-hidden");
      return;
    }
    this.selectionBarEl.classList.remove("is-hidden");
    this.selectionCountEl.textContent = `${count} selected`;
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

  setActivePath(path: string, expandAncestors = true): void {
    this.activePath = path;
    // Auto-expand ancestor folders when opening a note so it is visible in the tree
    if (expandAncestors && path.includes("/")) {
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

    const statusPill = document.createElement("button");
    statusPill.type = "button";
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
    statusPill.title = status.dirty
      ? `${status.changed} ${status.changed === 1 ? "file" : "files"} pending sync — click to inspect`
      : "Working tree clean — click to inspect Git status";
    statusPill.setAttribute(
      "aria-label",
      status.dirty
        ? `Inspect ${status.changed} pending Git ${status.changed === 1 ? "change" : "changes"}`
        : "Inspect Git status",
    );
    statusPill.addEventListener("click", () => {
      this.cb.onOpenGitChanges?.();
    });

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

  setVersion(version: string, repoUrl?: string): void {
    const label = version.trim() || "dev";
    const preview = !isReleaseVersion(label);
    this.versionLinkEl.textContent = label;
    this.versionLinkEl.href = releaseHref(repoUrl || "", label);
    this.versionLinkEl.classList.toggle("is-preview", preview);
    this.versionLinkEl.classList.remove("is-hidden");
    this.versionLinkEl.title = preview
      ? `${label} (preview/dev build) — View on GitHub`
      : `${label} — View release notes on GitHub`;
    this.versionLinkEl.setAttribute(
      "aria-label",
      preview ? `Version ${label} (preview build)` : `Version ${label}`,
    );
  }

  private closeAccountMenu(restoreFocus = false): void {
    if (this.accountMenuCleanup) {
      this.accountMenuCleanup();
      this.accountMenuCleanup = null;
    }
    this.accountMenuOpen = false;
    this.accountMenuEl?.classList.add("is-hidden");
    this.accountTriggerEl?.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      this.accountTriggerEl?.focus();
    }
  }

  private toggleAccountMenu(): void {
    if (this.accountMenuOpen) {
      this.closeAccountMenu();
      return;
    }
    if (!this.accountMenuEl || !this.accountTriggerEl) return;
    this.accountMenuOpen = true;
    this.accountMenuEl.classList.remove("is-hidden");
    this.accountTriggerEl.setAttribute("aria-expanded", "true");

    const onPointerDown = (e: Event) => {
      if (!this.accountFooterEl.isConnected) {
        this.closeAccountMenu();
        return;
      }
      const target = e.target as Node | null;
      if (target && !this.accountFooterEl.contains(target)) {
        this.closeAccountMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeAccountMenu(true);
      }
    };

    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    this.accountMenuCleanup = () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  setAuthStatus(auth: AuthStatus): void {
    this.closeAccountMenu();
    this.accountFooterEl.innerHTML = "";
    this.accountTriggerEl = null;
    this.accountMenuEl = null;

    const isLocal = !auth.authRequired;
    const userName = auth.user?.name?.trim() || "";
    const userEmail = auth.user?.email?.trim() || "";
    const primaryLabel = isLocal ? "Local session" : userName || userEmail || "Account";
    const initialSource = userName || userEmail;
    const initialMatch = !isLocal ? initialSource.match(/[A-Za-z0-9]/) : null;

    let statusLabel = "Local session · Auth off";
    if (!isLocal) {
      switch (auth.user?.method) {
        case "cloudflare":
          statusLabel = "Protected by Cloudflare Access";
          break;
        case "google":
          statusLabel = "Signed in with Google";
          break;
        case "pin":
          statusLabel = "Unlocked with passcode";
          break;
        case "token":
          statusLabel = "API token session";
          break;
        default:
          statusLabel = "Signed in";
          break;
      }
    }

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "account-trigger";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", `Account menu (${primaryLabel})`);
    trigger.title = userEmail || primaryLabel;

    const avatar = document.createElement("span");
    avatar.className = `account-avatar${isLocal ? " is-local" : ""}`;
    avatar.setAttribute("aria-hidden", "true");
    const renderFallbackAvatar = () => {
      avatar.classList.remove("has-image");
      avatar.innerHTML = "";
      if (initialMatch) {
        avatar.textContent = initialMatch[0].toUpperCase();
      } else {
        avatar.innerHTML = icons.user;
      }
    };

    const avatarUrl = !isLocal ? safeHttpsUrl(auth.user?.avatarUrl) : "";
    if (avatarUrl) {
      avatar.classList.add("has-image");
      const img = document.createElement("img");
      img.className = "account-avatar-img";
      img.src = avatarUrl;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", renderFallbackAvatar, { once: true });
      avatar.appendChild(img);
    } else {
      renderFallbackAvatar();
    }

    const labelEl = document.createElement("span");
    labelEl.className = "account-label";
    labelEl.textContent = primaryLabel;

    const chevronEl = document.createElement("span");
    chevronEl.className = "account-chevron";
    chevronEl.setAttribute("aria-hidden", "true");
    chevronEl.innerHTML = icons.chevronsUpDown;

    trigger.append(avatar, labelEl, chevronEl);
    trigger.addEventListener("click", () => this.toggleAccountMenu());

    const menu = document.createElement("div");
    menu.className = "account-menu is-hidden";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Account");

    const header = document.createElement("div");
    header.className = "account-menu-header";

    const identityEl = document.createElement("div");
    identityEl.className = "account-menu-identity";
    identityEl.textContent = primaryLabel;
    identityEl.title = primaryLabel;
    header.appendChild(identityEl);

    if (!isLocal && userName && userEmail && userName !== userEmail) {
      const emailSub = document.createElement("div");
      emailSub.className = "account-menu-email-sub";
      emailSub.textContent = userEmail;
      emailSub.title = userEmail;
      header.appendChild(emailSub);
    }

    const statusEl = document.createElement("div");
    statusEl.className = "account-menu-status";
    const statusDot = document.createElement("span");
    statusDot.className = `account-status-dot${!isLocal ? " is-active" : ""}`;
    statusDot.setAttribute("aria-hidden", "true");
    const statusText = document.createElement("span");
    statusText.textContent = statusLabel;
    statusEl.append(statusDot, statusText);
    header.appendChild(statusEl);

    menu.appendChild(header);

    const hasSettings = Boolean(this.cb.onOpenSettings);
    const hasLogout = !isLocal;

    if (hasSettings || hasLogout) {
      const sep1 = document.createElement("div");
      sep1.className = "account-menu-sep";
      sep1.setAttribute("role", "separator");
      menu.appendChild(sep1);
    }

    if (hasSettings) {
      const settingsItem = document.createElement("button");
      settingsItem.type = "button";
      settingsItem.className = "account-menu-item";
      settingsItem.setAttribute("role", "menuitem");
      settingsItem.innerHTML = `${icons.settings}<span>Settings</span>`;
      settingsItem.addEventListener("click", () => {
        this.closeAccountMenu();
        this.cb.onOpenSettings?.();
      });
      menu.appendChild(settingsItem);
    }

    if (hasLogout) {
      if (hasSettings) {
        const sep2 = document.createElement("div");
        sep2.className = "account-menu-sep";
        sep2.setAttribute("role", "separator");
        menu.appendChild(sep2);
      }

      const logoutItem = document.createElement("button");
      logoutItem.type = "button";
      logoutItem.className = "account-menu-item is-danger";
      logoutItem.setAttribute("role", "menuitem");
      logoutItem.innerHTML = `${icons.logout}<span>Sign out</span>`;
      logoutItem.addEventListener("click", () => {
        this.closeAccountMenu();
        void this.cb.onLogout();
      });
      menu.appendChild(logoutItem);
    }

    this.accountTriggerEl = trigger;
    this.accountMenuEl = menu;
    this.accountFooterEl.append(menu, trigger);
  }

  private renderTree(): void {
    this.treeContainer.innerHTML = "";
    this.dirRowEls.clear();
    this.visibleItems = [];
    this.renderSelectionBar();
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
      const isSelected = this.selectedPaths.has(node.path);

      this.visibleItems.push({ path: node.path, isDir });

      row.className = `tree-row${isDir ? " is-dir" : " is-file"}${isActive ? " is-active" : ""}${isSelected ? " is-selected" : ""}`;
      if (this.draggedItems.some((d) => d.path === node.path)) {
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
        mainBtn.addEventListener("click", (e) => {
          if (this.handleSelectionClick(e, node.path)) return;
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
        mainBtn.addEventListener("click", (e) => {
          if (this.handleSelectionClick(e, node.path)) return;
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
        this.makeMiniBtn(icons.trash, "Move to .trash", () => {
          if (this.selectedPaths.has(node.path) && this.selectedPaths.size > 1) {
            this.cb.onDeleteMany(deduplicateSelection(this.getSelectedItems()));
          } else {
            this.cb.onDelete(node.path, isDir);
          }
        }),
      );

      row.append(mainBtn, rowActions);
      target.appendChild(row);

      if (isDir && isExpanded && node.children && node.children.length > 0) {
        this.renderTreeNodes(node.children, depth + 1, target);
      }
    }
  }

  private handleSelectionClick(e: MouseEvent, path: string): boolean {
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      if (
        this.selectedPaths.size === 0 &&
        this.activePath &&
        this.activePath !== path &&
        this.nodeTypeByPath.has(this.activePath)
      ) {
        this.selectedPaths.add(this.activePath);
      }
      if (this.selectedPaths.has(path)) {
        this.selectedPaths.delete(path);
      } else {
        this.selectedPaths.add(path);
      }
      this.selectionAnchorPath = path;
      this.renderTree();
      return true;
    }

    if (e.shiftKey) {
      e.preventDefault();
      const anchor = this.selectionAnchorPath || this.activePath;
      const anchorIdx = anchor ? this.visibleItems.findIndex((item) => item.path === anchor) : -1;
      const targetIdx = this.visibleItems.findIndex((item) => item.path === path);
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        this.selectedPaths.clear();
        for (let i = start; i <= end; i++) {
          this.selectedPaths.add(this.visibleItems[i].path);
        }
      } else {
        this.selectedPaths.add(path);
        this.selectionAnchorPath = path;
      }
      this.renderTree();
      return true;
    }

    // Plain click clears any multi-selection and updates range anchor
    if (this.selectedPaths.size > 0) {
      this.clearSelection(false);
    }
    this.selectionAnchorPath = path;
    return false;
  }

  private bindRootDropEvents(): void {
    this.treeContainer.addEventListener("dragover", (e) => {
      const dragged = this.readDraggedItems(e);
      if (dragged.length === 0) return;
      const plan = planBulkMove(dragged, this.rootDir);
      if (plan.length === 0) {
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
      const dragged = this.readDraggedItems(e);
      if (dragged.length === 0) return;
      const plan = planBulkMove(dragged, this.rootDir);
      e.preventDefault();
      this.clearDragState();
      if (plan.length > 0) {
        this.clearSelection();
        void this.cb.onMove(plan);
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
      if (this.selectedPaths.has(node.path) && this.selectedPaths.size > 1) {
        this.draggedItems = this.getSelectedItems();
        const draggedSet = new Set(this.draggedItems.map((i) => i.path));
        this.treeContainer.querySelectorAll<HTMLElement>(".tree-row").forEach((el) => {
          if (el.dataset.path && draggedSet.has(el.dataset.path)) {
            el.classList.add("is-dragging");
          }
        });
      } else {
        this.draggedItems = [{ path: node.path, isDir }];
        row.classList.add("is-dragging");
      }
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(this.draggedItems));
        e.dataTransfer.setData("text/plain", this.draggedItems.map((i) => i.path).join("\n"));
      }
    });

    row.addEventListener("dragend", () => {
      this.clearDragState();
    });

    row.addEventListener("dragover", (e) => {
      const dragged = this.readDraggedItems(e);
      if (dragged.length === 0) return;
      const targetDir = isDir ? node.path : parentDir(node.path);
      const plan = planBulkMove(dragged, targetDir);
      if (plan.length === 0) {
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
      const dragged = this.readDraggedItems(e);
      if (dragged.length === 0) return;
      const targetDir = isDir ? node.path : parentDir(node.path);
      const plan = planBulkMove(dragged, targetDir);
      e.preventDefault();
      e.stopPropagation();
      this.clearDragState();
      if (plan.length > 0) {
        this.clearSelection();
        void this.cb.onMove(plan);
      }
    });
  }

  private readDraggedItems(e: DragEvent): TreeSelectionItem[] {
    if (this.draggedItems.length > 0) return this.draggedItems;
    const raw = e.dataTransfer?.getData(DRAG_MIME);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is TreeSelectionItem =>
            typeof item === "object" &&
            item !== null &&
            typeof (item as TreeSelectionItem).path === "string" &&
            typeof (item as TreeSelectionItem).isDir === "boolean",
        );
      }
    } catch {
      // Ignore malformed payload
    }
    return [];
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
      if (this.draggedItems.length > 0 && !this.expandedDirs.has(dirPath)) {
        this.expandedDirs.add(dirPath);
        this.dragAutoExpanded.add(dirPath);
        this.renderTree();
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
    this.draggedItems = [];
    this.clearDropIndicator();
    this.clearHoverExpandTimer();
    if (this.dragAutoExpanded.size > 0) {
      for (const dir of this.dragAutoExpanded) {
        this.expandedDirs.delete(dir);
      }
      this.dragAutoExpanded.clear();
      this.renderTree();
    }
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
