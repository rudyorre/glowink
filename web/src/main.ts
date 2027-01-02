import "./styles.css";
import { ApiError, api, assetUrl, noteQueryUrl, setUnauthorizedHandler } from "./api";
import {
  formatLocalDate,
  formatLocalTime,
  previewDailyNotePath,
  resolveActiveVault,
  scopeFilesToVault,
  scopeTreeToVault,
} from "./daily";
import { NoteEditor, resolveInitialVimMode, resolveViewMode } from "./editor";
import {
  DEFAULT_BASE_FONT_SIZE,
  DEFAULT_FONT_SETTINGS,
  MAX_SLIDER_FONT_SIZE,
  MIN_SLIDER_FONT_SIZE,
  applyFontSettings,
  fontsEqual,
  resolveVaultFonts,
  type FontSettings,
} from "./fonts";
import {
  buildHotkeysPayload,
  defaultHotkeys,
  detectMacPlatform,
  formatCommandHotkey,
  hotkeysChanged,
  matchHotkeyCommand,
  resolveHotkeys,
  type HotkeyCommandId,
  type ResolvedHotkeys,
} from "./hotkeys";
import { brandLogoSvg, icons } from "./icons";
import { SaveStatusController, type SaveStatusView } from "./saveStatus";
import {
  DEFAULT_COLOR_THEME,
  STORAGE_COLOR_THEME,
  applyThemeAttributes,
  resolveColorTheme,
  type ColorThemeId,
  type ThemeMode,
} from "./themes";
import {
  escapeHtml,
  extractExcalidrawTextPreview,
  findAnchorLineInMarkdown,
  isImagePath,
  isPdfPath,
  normalizeHeadingAnchor,
  toggleTaskCheckbox,
  type ParsedWikilink,
} from "./markdown";
import type {
  AuthStatus,
  ChangelogResponse,
  DailyNoteConfig,
  FileEntry,
  GitStatusResponse,
  NoteResponse,
  SaveState,
  TreeNode,
  UnlinkedMention,
  VaultConfig,
  ViewMode,
} from "./types";
import { renderAuthView } from "./ui/auth";
import { GraphView } from "./ui/graph";
import { renderHomeView, releaseHref } from "./ui/home";
import {
  DEFAULT_HOME_ASCII,
  HomeAsciiBackground,
  STORAGE_HOME_ASCII,
  resolveHomeAsciiStyle,
  type HomeAsciiStyleId,
} from "./ui/homeAscii";
import { InfoDrawer } from "./ui/info";

export { releaseHref };
import {
  openConfirmDialog,
  openGitChangesDialog,
  openPromptDialog,
  openQuickSwitcher,
  openSettingsDialog,
  type QuickSwitcherAction,
  type SettingsTabId,
} from "./ui/modal";
import { PreviewPane } from "./ui/preview";
import { Sidebar, type PlannedMove, type TreeSelectionItem } from "./ui/sidebar";
import { showToast } from "./ui/toast";

const STORAGE_THEME = "glowink.theme";
const STORAGE_VIM = "glowink.vimMode";
const STORAGE_LINENUM = "glowink.showLineNumber";
const STORAGE_VIEW = "glowink.viewMode";
const STORAGE_LAST_NOTE = "glowink.lastNote";
const STORAGE_ACTIVE_VAULT = "glowink.activeVault";
const AUTOSAVE_DEBOUNCE_MS = 800;
const PREVIEW_DEBOUNCE_MS = 120;

const DEFAULT_CONFIG: VaultConfig = {
  vaultName: "vault",
  vimMode: true,
  showLineNumber: true,
  alwaysUpdateLinks: true,
  accentColor: "#0d8a80",
  theme: "light",
  gitEnabled: false,
};

function isMobileViewport(): boolean {
  return window.matchMedia("(max-width: 900px)").matches;
}

function isMobileDevice(): boolean {
  return (
    isMobileViewport() ||
    (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches)
  );
}

function isExcalidrawNote(note: NoteResponse): boolean {
  return (
    note.isExcalidraw ||
    note.path.toLowerCase().endsWith(".excalidraw.md") ||
    Boolean(note.frontmatter && "excalidraw-plugin" in note.frontmatter)
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function firstMarkdownPath(nodes: TreeNode[]): string | null {
  for (const node of nodes) {
    if (node.type === "file" && node.name.toLowerCase().endsWith(".md")) {
      return node.path;
    }
  }
  for (const node of nodes) {
    if (node.type === "dir" && node.children) {
      const found = firstMarkdownPath(node.children);
      if (found) return found;
    }
  }
  return null;
}

function hasPathInTree(nodes: TreeNode[], target: string): boolean {
  for (const node of nodes) {
    if (node.path === target) return true;
    if (node.children && hasPathInTree(node.children, target)) return true;
  }
  return false;
}

function collectAssetPaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === "file" && !node.name.toLowerCase().endsWith(".md")) {
      out.push(node.path);
    } else if (node.type === "dir" && node.children) {
      collectAssetPaths(node.children, out);
    }
  }
  return out;
}

function remapMovedPath(
  path: string,
  moves: Array<{ fromPath: string; toPath: string; isDir: boolean }>,
): string | null {
  for (const m of moves) {
    if (path === m.fromPath) return m.toPath;
    if (m.isDir && path.startsWith(`${m.fromPath}/`)) {
      return `${m.toPath}${path.slice(m.fromPath.length)}`;
    }
  }
  return null;
}

export class VaultApp {
  private config: VaultConfig = { ...DEFAULT_CONFIG };
  private authStatus: AuthStatus | null = null;
  private files: FileEntry[] = [];
  private tree: TreeNode[] = [];
  private assetPaths: string[] = [];
  private noteCount = 0;

  private currentNote: NoteResponse | null = null;
  private currentAssetPath: string | null = null;
  private graphOpen = false;
  private currentContent = "";
  private savedContent = "";
  private currentEtag = "";
  private saveState: SaveState = "saved";
  private excalidrawRawMode = false;

  private theme: ThemeMode = "light";
  private colorTheme: ColorThemeId = DEFAULT_COLOR_THEME;
  private homeAsciiStyle: HomeAsciiStyleId = DEFAULT_HOME_ASCII;
  private fonts: FontSettings = { ...DEFAULT_FONT_SETTINGS };
  private vimMode = true;
  private showLineNumber = true;
  private viewMode: ViewMode = "live";
  private activeVault = "";
  private sidebarOpen = !isMobileViewport();
  private infoOpen = false;

  private autosaveTimer: number | null = null;
  private previewTimer: number | null = null;
  private vaultRefreshTimer: number | null = null;
  private eventSource: EventSource | null = null;
  private saveInFlight: Promise<boolean> | null = null;
  private closeQuickSwitcher: (() => void) | null = null;
  private settingsOpen = false;
  private gitChangesOpen = false;
  private lastGitStatus: GitStatusResponse | null = null;
  private lastSettingsTab: SettingsTabId = "general";
  private lastSettingsScrollTops: Partial<Record<SettingsTabId, number>> = {};

  // DOM & Components
  private appEl!: HTMLElement;
  private sidebarEl!: HTMLElement;
  private infoEl!: HTMLElement;
  private scrimEl!: HTMLElement;
  private titleEl!: HTMLButtonElement;
  private sidebarToggleBtn!: HTMLButtonElement;
  private qsBtn!: HTMLButtonElement;
  private statusPillEl!: HTMLButtonElement;
  private conflictBannerEl!: HTMLElement;
  private excalidrawBannerEl!: HTMLElement;
  private workspaceEl!: HTMLElement;
  private editorHostEl!: HTMLElement;
  private previewHostEl!: HTMLElement;
  private excalidrawCardEl!: HTMLElement;
  private assetViewEl!: HTMLElement;
  private welcomeViewEl!: HTMLElement;
  private welcomeScrollEl!: HTMLElement;
  private graphViewEl!: HTMLElement;
  private dailyBtn!: HTMLButtonElement;
  private graphBtn!: HTMLButtonElement;
  private themeBtn!: HTMLButtonElement;
  private settingsBtn!: HTMLButtonElement;
  private infoBtn!: HTMLButtonElement;
  private viewModeBtns = new Map<ViewMode, HTMLButtonElement>();
  private mobileMediaQuery: MediaQueryList | null = null;
  private mobileMediaBound = (e: MediaQueryListEvent) => this.handleViewportChange(e.matches);

  private hotkeys: ResolvedHotkeys = defaultHotkeys();
  private isMac = detectMacPlatform();
  private sidebar!: Sidebar;
  private infoDrawer!: InfoDrawer;
  private homeAscii!: HomeAsciiBackground;
  private graphView!: GraphView;
  private editor!: NoteEditor;
  private preview!: PreviewPane;
  private changelogCache: ChangelogResponse | null = null;
  private changelogPromise: Promise<ChangelogResponse | null> | null = null;
  private saveStatus = new SaveStatusController((view) => this.renderSaveStatus(view));
  private keydownBound = (e: KeyboardEvent) => this.handleGlobalKeydown(e);
  private popstateBound = () => void this.handlePopState();
  private beforeUnloadBound = (e: BeforeUnloadEvent) => {
    if (this.saveState === "unsaved" || this.saveState === "conflict") {
      e.preventDefault();
    }
  };

  constructor(private root: HTMLElement) {
    setUnauthorizedHandler(() => {
      this.teardown();
      void this.start("Session expired. Please sign in again.");
    });
  }

  async start(authNotice?: string): Promise<void> {
    // Apply saved theme immediately so login screen respects user preference
    const storedTheme = window.localStorage.getItem(STORAGE_THEME);
    const storedColorTheme = resolveColorTheme(window.localStorage.getItem(STORAGE_COLOR_THEME));
    if (storedTheme === "dark" || storedTheme === "light") {
      this.applyTheme(storedTheme, storedColorTheme);
    } else {
      this.applyTheme("light", storedColorTheme);
    }

    try {
      const auth = await api.getAuthStatus();
      this.authStatus = auth;
      if (auth.authRequired && !auth.authenticated) {
        renderAuthView(this.root, {
          status: auth,
          notice: authNotice,
          onAuthenticated: () => void this.start(),
        });
        return;
      }
    } catch (err) {
      this.renderFatalError(
        "Unable to reach glowink server",
        err instanceof Error ? err.message : "Network error",
      );
      return;
    }

    await this.mountApp();
  }

  private renderFatalError(title: string, detail: string): void {
    this.root.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "auth-screen";
    const card = document.createElement("div");
    card.className = "auth-card";
    const h1 = document.createElement("h1");
    h1.textContent = title;
    const p = document.createElement("p");
    p.className = "auth-subtitle";
    p.textContent = detail;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-primary";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => void this.start());
    card.append(h1, p, retry);
    wrap.appendChild(card);
    this.root.appendChild(wrap);
  }

  destroy(): void {
    this.teardown();
  }

  private teardown(): void {
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer);
    if (this.vaultRefreshTimer !== null) window.clearTimeout(this.vaultRefreshTimer);
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.saveStatus.destroy();
    if (this.closeQuickSwitcher) {
      this.closeQuickSwitcher();
      this.closeQuickSwitcher = null;
    }
    window.removeEventListener("keydown", this.keydownBound, true);
    window.removeEventListener("popstate", this.popstateBound);
    window.removeEventListener("beforeunload", this.beforeUnloadBound);
    if (this.mobileMediaQuery) {
      this.mobileMediaQuery.removeEventListener("change", this.mobileMediaBound);
      this.mobileMediaQuery = null;
    }
    if (this.editor) {
      this.editor.destroy();
    }
    if (this.graphView) {
      this.graphView.destroy();
    }
    if (this.homeAscii) {
      this.homeAscii.destroy();
    }
  }

  private async mountApp(): Promise<void> {
    try {
      this.config = await api.getConfig();
    } catch {
      this.config = { ...DEFAULT_CONFIG };
    }

    this.hotkeys = resolveHotkeys(this.config.hotkeys);
    document.title = this.config.vaultName ? `${this.config.vaultName} — glowink` : "glowink";

    this.activeVault = resolveActiveVault(
      this.config.dailyNotes ?? [],
      window.localStorage.getItem(STORAGE_ACTIVE_VAULT),
    );

    const storedTheme = window.localStorage.getItem(STORAGE_THEME);
    this.theme =
      storedTheme === "dark" || storedTheme === "light"
        ? storedTheme
        : this.config.theme === "dark"
          ? "dark"
          : "light";
    this.colorTheme = resolveColorTheme(window.localStorage.getItem(STORAGE_COLOR_THEME));
    this.homeAsciiStyle = resolveHomeAsciiStyle(window.localStorage.getItem(STORAGE_HOME_ASCII));
    this.applyTheme(this.theme, this.colorTheme);
    this.applyFonts(this.getActiveFontSettings());

    const storedVim = window.localStorage.getItem(STORAGE_VIM);
    this.vimMode = resolveInitialVimMode(this.config.vimMode, storedVim, isMobileDevice());

    const storedLineNum = window.localStorage.getItem(STORAGE_LINENUM);
    this.showLineNumber =
      storedLineNum !== null ? storedLineNum === "true" : this.config.showLineNumber;

    const storedView = window.localStorage.getItem(STORAGE_VIEW);
    this.viewMode = resolveViewMode(storedView);

    this.buildShell();
    window.addEventListener("keydown", this.keydownBound, true);
    window.addEventListener("popstate", this.popstateBound);
    window.addEventListener("beforeunload", this.beforeUnloadBound);
    if (typeof window.matchMedia === "function") {
      this.mobileMediaQuery = window.matchMedia("(max-width: 900px)");
      this.mobileMediaQuery.addEventListener("change", this.mobileMediaBound);
    }

    this.sidebar.setVersion(this.config.version || "dev", this.config.repoUrl);
    if (this.authStatus) {
      this.sidebar.setAuthStatus(this.authStatus);
      void this.hydrateCloudflareIdentity();
    }

    await Promise.all([this.refreshVaultData(), this.refreshGitStatus()]);
    this.connectEventStream();

    // Open requested note from ?note=... or graph from ?view=graph or show home screen
    const urlParams = new URLSearchParams(window.location.search);
    const urlNote = urlParams.get("note");
    const urlView = urlParams.get("view");
    const urlHash = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : "";
    if (urlNote) {
      if (urlNote.toLowerCase().endsWith(".md")) {
        await this.openNote(urlNote, { heading: urlHash || undefined, pushHistory: false });
      } else {
        this.openAsset(urlNote);
      }
    } else if (urlView === "graph") {
      await this.openGraph({ pushHistory: false });
    } else {
      this.renderWelcome();
    }
  }

  private buildShell(): void {
    this.root.innerHTML = "";

    this.appEl = document.createElement("div");
    this.appEl.className = "app-shell";

    // Mobile drawer backdrop scrim
    this.scrimEl = document.createElement("div");
    this.scrimEl.className = "drawer-scrim";
    this.scrimEl.addEventListener("click", () => {
      this.sidebarOpen = false;
      this.infoOpen = false;
      this.syncLayoutClasses();
    });

    // Left Sidebar
    this.sidebarEl = document.createElement("aside");
    this.sidebarEl.className = "sidebar";
    this.sidebarEl.setAttribute("aria-label", "Vault navigation");
    this.sidebar = new Sidebar(this.sidebarEl, {
      onOpenHome: () => {
        if (isMobileViewport()) {
          this.sidebarOpen = false;
          this.syncLayoutClasses();
        }
        void this.openHome();
      },
      onOpenNote: (path, line) => void this.openNote(path, { line }),
      onOpenAsset: (path) => this.openAsset(path),
      onOpenDailyNote: () => void this.handleOpenDailyNote(),
      onNewNote: (folder) => void this.promptNewNote(folder ?? (this.activeVault || undefined)),
      onNewFolder: (folder) => void this.promptNewFolder(folder ?? (this.activeVault || undefined)),
      onRename: (path, isDir) => void this.promptRename(path, isDir),
      onMove: (moves) => this.moveItems(moves, this.config.alwaysUpdateLinks, "Moved"),
      onDelete: (path, isDir) => void this.promptDelete(path, isDir),
      onDeleteMany: (items) => void this.promptDeleteMany(items),
      onRefresh: () => void this.refreshAll(),
      onOpenSettings: () => void this.openSettings(),
      onGitPull: () => this.handleGitPull(),
      onGitSync: () => this.handleGitSync(),
      onOpenGitChanges: () => void this.openGitChanges(),
      onLogout: () => this.handleLogout(),
    });

    // Main Area
    const main = document.createElement("main");
    main.className = "main-column";

    // Header / Topbar
    const header = document.createElement("header");
    header.className = "topbar";

    const leftGroup = document.createElement("div");
    leftGroup.className = "topbar-left";

    this.sidebarToggleBtn = document.createElement("button");
    this.sidebarToggleBtn.type = "button";
    this.sidebarToggleBtn.className = "icon-btn";
    this.sidebarToggleBtn.setAttribute("aria-label", "Toggle sidebar");
    this.sidebarToggleBtn.innerHTML = icons.sidebar;
    this.sidebarToggleBtn.addEventListener("click", () => this.toggleSidebar());

    this.titleEl = document.createElement("button");
    this.titleEl.type = "button";
    this.titleEl.className = "topbar-title is-static";
    this.titleEl.textContent = "Home";
    this.titleEl.addEventListener("click", () => {
      if (this.currentNote) {
        void this.promptRename(this.currentNote.path, false);
      }
    });

    leftGroup.append(this.sidebarToggleBtn, this.titleEl);

    const rightGroup = document.createElement("div");
    rightGroup.className = "topbar-right";

    // Save status pill
    this.statusPillEl = document.createElement("button");
    this.statusPillEl.type = "button";
    this.statusPillEl.className = "status-pill is-saved is-hidden";
    this.statusPillEl.addEventListener("click", () => {
      if (this.currentNote && this.saveState !== "conflict") {
        void this.saveCurrentNote();
      }
    });

    // Today's Daily Note button
    this.dailyBtn = document.createElement("button");
    this.dailyBtn.type = "button";
    this.dailyBtn.className = "icon-btn";
    this.dailyBtn.setAttribute("aria-label", "Today's daily note");
    this.dailyBtn.innerHTML = icons.calendar;
    this.dailyBtn.addEventListener("click", () => void this.handleOpenDailyNote());

    // Quick Switcher button
    this.qsBtn = document.createElement("button");
    this.qsBtn.type = "button";
    this.qsBtn.className = "icon-btn";
    this.qsBtn.setAttribute("aria-label", "Quick Switcher");
    this.qsBtn.innerHTML = icons.command;
    this.qsBtn.addEventListener("mousedown", (e) => e.preventDefault());
    this.qsBtn.addEventListener("click", () => this.openSwitcher());

    // Graph View button
    this.graphBtn = document.createElement("button");
    this.graphBtn.type = "button";
    this.graphBtn.className = "icon-btn";
    this.graphBtn.setAttribute("aria-label", "Graph View");
    this.graphBtn.innerHTML = icons.graph;
    this.graphBtn.addEventListener("click", () => {
      if (this.graphOpen) {
        void this.openHome();
      } else {
        void this.openGraph();
      }
    });

    // View mode segmented control
    const modeGroup = document.createElement("div");
    modeGroup.className = "view-mode-group";
    modeGroup.setAttribute("role", "group");
    modeGroup.setAttribute("aria-label", "View mode");

    const modeDefs: Array<{ mode: ViewMode; label: string; icon: string }> = [
      { mode: "live", label: "Live", icon: icons.edit },
      { mode: "source", label: "Source", icon: icons.code },
      { mode: "reading", label: "Reading", icon: icons.eye },
    ];
    for (const def of modeDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mode-btn mode-${def.mode}`;
      btn.setAttribute("aria-label", `${def.label} view`);
      btn.innerHTML = `${def.icon}<span class="mode-label">${def.label}</span>`;
      btn.addEventListener("click", () => this.setViewMode(def.mode));
      modeGroup.appendChild(btn);
      this.viewModeBtns.set(def.mode, btn);
    }

    // Theme toggle
    this.themeBtn = document.createElement("button");
    this.themeBtn.type = "button";
    this.themeBtn.className = "icon-btn topbar-theme-btn";
    this.themeBtn.title = "Toggle light/dark theme";
    this.themeBtn.setAttribute("aria-label", "Toggle theme");
    this.themeBtn.addEventListener("click", () => this.toggleTheme());

    // Settings button
    this.settingsBtn = document.createElement("button");
    this.settingsBtn.type = "button";
    this.settingsBtn.className = "icon-btn";
    this.settingsBtn.setAttribute("aria-label", "Settings");
    this.settingsBtn.innerHTML = icons.settings;
    this.settingsBtn.addEventListener("mousedown", (e) => e.preventDefault());
    this.settingsBtn.addEventListener("click", () => void this.openSettings());

    // Info drawer toggle
    this.infoBtn = document.createElement("button");
    this.infoBtn.type = "button";
    this.infoBtn.className = "icon-btn";
    this.infoBtn.title = "Note properties, outline & backlinks";
    this.infoBtn.setAttribute("aria-label", "Toggle note info");
    this.infoBtn.innerHTML = icons.info;
    this.infoBtn.addEventListener("click", () => this.toggleInfoDrawer());

    rightGroup.append(
      this.statusPillEl,
      this.dailyBtn,
      this.graphBtn,
      this.qsBtn,
      modeGroup,
      this.themeBtn,
      this.settingsBtn,
      this.infoBtn,
    );
    header.append(leftGroup, rightGroup);

    // Conflict Banner
    this.conflictBannerEl = document.createElement("div");
    this.conflictBannerEl.className = "banner banner-conflict is-hidden";
    this.conflictBannerEl.setAttribute("role", "alert");

    const conflictMsg = document.createElement("div");
    conflictMsg.className = "banner-text";
    conflictMsg.innerHTML =
      "<strong>Conflict detected:</strong> This note was modified externally since you loaded it. Your edits are preserved locally.";

    const conflictActions = document.createElement("div");
    conflictActions.className = "banner-actions";

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "btn btn-xs btn-secondary";
    reloadBtn.textContent = "Reload Latest";
    reloadBtn.addEventListener("click", () => void this.reloadCurrentNote());

    const overwriteBtn = document.createElement("button");
    overwriteBtn.type = "button";
    overwriteBtn.className = "btn btn-xs btn-danger";
    overwriteBtn.textContent = "Overwrite Anyway";
    overwriteBtn.addEventListener("click", () => void this.saveCurrentNote({ force: true }));

    conflictActions.append(reloadBtn, overwriteBtn);
    this.conflictBannerEl.append(conflictMsg, conflictActions);

    // Excalidraw raw-edit warning strip
    this.excalidrawBannerEl = document.createElement("div");
    this.excalidrawBannerEl.className = "banner banner-info is-hidden";

    const excText = document.createElement("div");
    excText.className = "banner-text";
    excText.textContent =
      "Editing raw Excalidraw markdown. Modifying the compressed JSON section may corrupt the drawing.";

    const backExcBtn = document.createElement("button");
    backExcBtn.type = "button";
    backExcBtn.className = "btn btn-xs btn-secondary";
    backExcBtn.textContent = "Return to Safe View";
    backExcBtn.addEventListener("click", () => {
      this.excalidrawRawMode = false;
      this.syncSurfaceVisibility();
    });
    this.excalidrawBannerEl.append(excText, backExcBtn);

    // Workspace (Editor + Preview)
    this.workspaceEl = document.createElement("div");
    this.workspaceEl.className = "workspace";

    this.editorHostEl = document.createElement("div");
    this.editorHostEl.className = "pane editor-pane";

    this.previewHostEl = document.createElement("div");
    this.previewHostEl.className = "pane preview-pane";

    this.workspaceEl.append(this.editorHostEl, this.previewHostEl);

    // Excalidraw safe view card
    this.excalidrawCardEl = document.createElement("div");
    this.excalidrawCardEl.className = "surface-card is-hidden";

    // Asset preview view
    this.assetViewEl = document.createElement("div");
    this.assetViewEl.className = "surface-card asset-viewer is-hidden";

    // Welcome / Empty state
    this.welcomeViewEl = document.createElement("div");
    this.welcomeViewEl.className = "surface-card welcome-view is-hidden";
    this.welcomeScrollEl = document.createElement("div");
    this.welcomeScrollEl.className = "welcome-scroll";
    this.welcomeViewEl.appendChild(this.welcomeScrollEl);
    this.homeAscii = new HomeAsciiBackground(this.welcomeViewEl, this.homeAsciiStyle);

    // Global Graph View surface
    this.graphViewEl = document.createElement("div");
    this.graphViewEl.className = "graph-surface is-hidden";
    this.graphView = new GraphView(this.graphViewEl, {
      onOpenNote: (path) => void this.openNote(path),
    });

    main.append(
      header,
      this.conflictBannerEl,
      this.excalidrawBannerEl,
      this.workspaceEl,
      this.excalidrawCardEl,
      this.assetViewEl,
      this.welcomeViewEl,
      this.graphViewEl,
    );

    // Right Info Drawer
    this.infoEl = document.createElement("aside");
    this.infoEl.className = "info-drawer";
    this.infoEl.setAttribute("aria-label", "Note details");
    this.infoDrawer = new InfoDrawer(this.infoEl, {
      onJumpToHeading: (line, text) => {
        this.editor.scrollToLine(line);
        this.preview.scrollToHeading(text);
        if (isMobileViewport()) {
          this.infoOpen = false;
          this.syncLayoutClasses();
        }
      },
      onOpenNote: (path, line) => void this.openNote(path, { line }),
      onNavigateWikilink: (target, heading, resolvedPath) =>
        void this.navigateWikilink(target, heading, resolvedPath),
      onLinkMention: (mention) => this.handleLinkMention(mention),
      onSelectTag: (tag) => this.openTagSearch(tag),
      onOpenGraph: () => void this.openGraph(),
      onClose: () => {
        this.infoOpen = false;
        this.syncLayoutClasses();
      },
    });

    this.appEl.append(this.sidebarEl, main, this.infoEl, this.scrimEl);
    this.root.appendChild(this.appEl);

    // Mount CodeMirror & Preview
    this.editor = new NoteEditor({
      parent: this.editorHostEl,
      vimMode: this.vimMode,
      showLineNumber: this.showLineNumber,
      livePreview: this.viewMode === "live",
      getFiles: () => this.files,
      getCurrentLinks: () => this.currentNote?.links ?? [],
      getCurrentNotePath: () => this.currentNote?.path ?? "",
      getAssetPaths: () => this.assetPaths,
      onChange: (content) => this.handleEditorChange(content),
      onSaveShortcut: () => void this.saveCurrentNote(),
      onWikilinkClick: (link: ParsedWikilink) =>
        void this.navigateWikilink(link.target, link.heading, ""),
      onTagClick: (tag) => this.openTagSearch(tag),
      onImagePaste: (file, insert) => void this.handleImagePaste(file, insert),
    });

    this.preview = new PreviewPane({
      container: this.previewHostEl,
      onToggleTask: (idx) => void this.handleToggleTask(idx),
      onNavigateWikilink: (target, heading, resolvedPath) =>
        void this.navigateWikilink(target, heading, resolvedPath),
      onSelectTag: (tag) => this.openTagSearch(tag),
    });

    this.syncToolbarControls();
    this.syncLayoutClasses();
    this.syncViewModeClasses();
  }

  private applyTheme(theme: ThemeMode, colorTheme: ColorThemeId = this.colorTheme): void {
    this.theme = theme;
    this.colorTheme = colorTheme;
    applyThemeAttributes(theme, colorTheme);
    this.graphView?.refreshTheme();
    this.homeAscii?.refreshTheme();
  }

  private getActiveFontSettings(vaultName: string = this.activeVault): FontSettings {
    return resolveVaultFonts(this.config, vaultName);
  }

  private applyFonts(fonts: FontSettings): void {
    this.fonts = fonts;
    applyFontSettings(fonts);
    this.graphView?.refreshTheme();
    this.homeAscii?.refreshTheme();
  }

  private async adjustFontSize(targetSize: number): Promise<void> {
    const clamped = Math.max(MIN_SLIDER_FONT_SIZE, Math.min(MAX_SLIDER_FONT_SIZE, Math.round(targetSize)));
    if (clamped === this.fonts.baseFontSize) {
      showToast(`Font size is already ${clamped}px`, "info", 1600);
      return;
    }
    const prev = { ...this.fonts };
    const next: FontSettings = { ...this.fonts, baseFontSize: clamped };
    this.applyFonts(next);
    try {
      const res = await api.saveFonts({
        vault: this.activeVault,
        interfaceFontFamily: next.interfaceFontFamily,
        textFontFamily: next.textFontFamily,
        monospaceFontFamily: next.monospaceFontFamily,
        baseFontSize: next.baseFontSize,
      });
      this.config.fonts = res.fonts;
      if (this.activeVault === "") {
        this.config.baseFontSize = res.config.baseFontSize;
      }
      void this.refreshGitStatus();
      showToast(
        clamped === DEFAULT_BASE_FONT_SIZE
          ? `Font size reset to ${clamped}px`
          : `Font size: ${clamped}px`,
        "info",
        1800,
      );
    } catch (err) {
      this.applyFonts(prev);
      showToast(err instanceof Error ? err.message : "Failed to update font size", "error");
    }
  }

  private syncToolbarControls(): void {
    this.themeBtn.innerHTML = this.theme === "dark" ? icons.sun : icons.moon;
    this.themeBtn.title = this.theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

    this.syncHotkeyLabels();
    this.infoBtn.classList.toggle("is-active", this.infoOpen);
  }

  private hotkeyHint(id: HotkeyCommandId): string {
    return formatCommandHotkey(this.hotkeys, id, this.isMac);
  }

  private withHotkey(label: string, id: HotkeyCommandId): string {
    const key = this.hotkeyHint(id);
    return key ? `${label} (${key})` : label;
  }

  private syncHotkeyLabels(): void {
    if (this.sidebarToggleBtn) {
      this.sidebarToggleBtn.title = this.withHotkey("Toggle sidebar", "app:toggle-left-sidebar");
    }
    if (this.qsBtn) {
      this.qsBtn.title = this.withHotkey("Quick Switcher", "switcher:open");
    }
    if (this.graphBtn) {
      this.graphBtn.title = this.withHotkey("Graph View", "graph:open");
    }
    if (this.statusPillEl) {
      this.statusPillEl.title = this.withHotkey("Save note", "editor:save-file");
    }
    if (this.settingsBtn) {
      this.settingsBtn.title = this.withHotkey("Settings", "app:open-settings");
    }
    const modeLabels: Record<ViewMode, string> = {
      live: "Live Preview (editable)",
      source: "Markdown Source",
      reading: "Reading View",
    };
    for (const [mode, btn] of this.viewModeBtns.entries()) {
      btn.title = this.withHotkey(modeLabels[mode], "markdown:toggle-preview");
    }
    this.updateDailyButtonTooltip();
  }

  private syncLayoutClasses(): void {
    this.appEl.classList.toggle("sidebar-open", this.sidebarOpen);
    this.appEl.classList.toggle("info-open", this.infoOpen);
    this.infoBtn.classList.toggle("is-active", this.infoOpen);
  }

  private syncViewModeClasses(): void {
    this.workspaceEl.dataset.viewMode = this.viewMode;
    for (const [mode, btn] of this.viewModeBtns.entries()) {
      btn.classList.toggle("is-active", mode === this.viewMode);
      btn.setAttribute("aria-pressed", String(mode === this.viewMode));
    }
  }

  private syncSurfaceVisibility(): void {
    const isNote = this.currentNote !== null;
    const isAsset = this.currentAssetPath !== null;
    const isGraph = this.graphOpen;
    const isExcSafe = isNote && this.currentNote !== null && isExcalidrawNote(this.currentNote) && !this.excalidrawRawMode;
    const isExcRaw = isNote && this.currentNote !== null && isExcalidrawNote(this.currentNote) && this.excalidrawRawMode;

    this.workspaceEl.classList.toggle("is-hidden", !isNote || isExcSafe);
    this.excalidrawCardEl.classList.toggle("is-hidden", !isExcSafe);
    this.excalidrawBannerEl.classList.toggle("is-hidden", !isExcRaw);
    this.assetViewEl.classList.toggle("is-hidden", !isAsset);
    this.graphViewEl.classList.toggle("is-hidden", !isGraph);
    const isHome = !isNote && !isAsset && !isGraph;
    this.welcomeViewEl.classList.toggle("is-hidden", !isHome);
    this.graphBtn?.classList.toggle("is-active", isGraph);
    this.graphView?.setActive(isGraph);
    this.homeAscii?.setActive(isHome);
    this.statusPillEl.classList.toggle(
      "is-hidden",
      !isNote || isExcSafe || !this.saveStatus.isVisible(),
    );
    this.conflictBannerEl.classList.toggle("is-hidden", this.saveState !== "conflict");
  }

  private setSaveState(state: SaveState): void {
    this.saveState = state;
    this.saveStatus.setState(state);
  }

  private renderSaveStatus(view: SaveStatusView): void {
    if (!this.statusPillEl) return;
    const isNoteSurface =
      this.currentNote !== null &&
      !(isExcalidrawNote(this.currentNote) && !this.excalidrawRawMode);
    this.statusPillEl.className = `status-pill is-${view.state}`;
    this.statusPillEl.classList.toggle("is-hidden", !isNoteSurface || !view.visible);
    this.statusPillEl.textContent = view.label;
    this.statusPillEl.title = view.title;
    this.conflictBannerEl.classList.toggle("is-hidden", view.state !== "conflict");
  }

  private async refreshVaultData(): Promise<void> {
    const [treeRes, filesRes] = await Promise.all([
      api.getTree().catch(() => null),
      api.listFiles().catch(() => null),
    ]);
    if (treeRes) {
      this.tree = treeRes.root ?? [];
      this.assetPaths = collectAssetPaths(this.tree);
      this.noteCount = treeRes.noteCount ?? 0;
      this.applyVaultScope();
    }
    if (filesRes) {
      this.files = filesRes.files ?? [];
    }
    if (treeRes || filesRes) {
      this.editor?.refreshLinks();
      if (
        this.currentNote &&
        this.viewMode === "reading" &&
        (!isExcalidrawNote(this.currentNote) || this.excalidrawRawMode)
      ) {
        this.preview.render(
          this.currentContent,
          this.currentNote.path,
          this.files,
          this.currentNote.links ?? [],
          this.assetPaths,
        );
      }
    }
  }

  private async refreshGitStatus(): Promise<GitStatusResponse | null> {
    if (!this.config.gitEnabled) {
      this.lastGitStatus = null;
      this.sidebar.setGitStatus(null);
      return null;
    }
    try {
      const status = await api.getGitStatus();
      this.lastGitStatus = status;
      this.sidebar.setGitStatus(status);
      return status;
    } catch {
      this.lastGitStatus = null;
      this.sidebar.setGitStatus(null);
      return null;
    }
  }

  private async refreshAll(): Promise<void> {
    this.preview.invalidateEmbedCache();
    await Promise.all([this.refreshVaultData(), this.refreshGitStatus(), this.sidebar.refreshTags()]);
    if (this.graphOpen) {
      await this.loadGraphData();
    } else if (!this.currentNote && !this.currentAssetPath) {
      this.renderWelcome();
    }
    showToast("Vault refreshed", "info", 1800);
  }

  private async openGraph(opts: { pushHistory?: boolean } = {}): Promise<void> {
    if (this.currentNote) {
      if (this.saveState === "conflict") {
        const discard = await openConfirmDialog({
          title: "Unresolved conflict",
          message: `Discard your conflicted edits in "${this.currentNote.path}" and open Graph View?`,
          confirmText: "Discard & Leave",
          danger: true,
        });
        if (!discard) return;
      } else if (this.saveState === "unsaved") {
        const ok = await this.saveCurrentNote();
        if (!ok) return;
      }
    }
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    const lastNotePath =
      this.currentNote?.path ??
      (() => {
        try {
          return window.localStorage.getItem(STORAGE_LAST_NOTE);
        } catch {
          return null;
        }
      })();

    this.currentNote = null;
    this.currentAssetPath = null;
    this.graphOpen = true;
    this.sidebar.setActivePath("");
    this.titleEl.textContent = "Graph View";
    this.titleEl.title = "";
    this.titleEl.classList.add("is-static");
    this.updateDocumentTitle();
    this.infoDrawer.render(null);
    this.setSaveState("saved");
    this.syncSurfaceVisibility();

    if (isMobileViewport()) {
      this.sidebarOpen = false;
      this.syncLayoutClasses();
    }

    if (opts.pushHistory !== false) {
      const nextUrl = "?view=graph";
      if (window.location.search !== nextUrl) {
        try {
          window.history.pushState({ view: "graph" }, "", nextUrl);
        } catch {
          // Ignore history errors
        }
      }
    }

    await this.loadGraphData(lastNotePath);
  }

  private async loadGraphData(activeNotePath?: string | null): Promise<void> {
    try {
      const data = await api.getGraph();
      this.graphView.setData(data, {
        vaultPrefix: this.activeVault,
        activeNotePath: activeNotePath ?? null,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load graph", "error");
    }
  }

  private async openHome(): Promise<void> {
    if (this.currentNote) {
      if (this.saveState === "conflict") {
        const discard = await openConfirmDialog({
          title: "Unresolved conflict",
          message: `Discard your conflicted edits in "${this.currentNote.path}" and return home?`,
          confirmText: "Discard & Leave",
          danger: true,
        });
        if (!discard) return;
      } else if (this.saveState === "unsaved") {
        const ok = await this.saveCurrentNote();
        if (!ok) return;
      }
    }
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.renderWelcome({ pushHistory: true });
  }

  private async openNote(
    path: string,
    opts: { line?: number; heading?: string; pushHistory?: boolean; revealInSidebar?: boolean } = {},
  ): Promise<void> {
    // Fast-path: navigating to a line/heading/block anchor inside the already-open note
    if (this.currentNote && this.currentNote.path === path && !this.graphOpen && (opts.line || opts.heading)) {
      if (!isExcalidrawNote(this.currentNote)) {
        if (opts.line && opts.line > 0) {
          this.editor.scrollToLine(opts.line);
        } else if (opts.heading) {
          this.jumpToAnchor(opts.heading);
        }
      }
      return;
    }

    // Flush unsaved edits on current note before switching
    if (this.currentNote && this.currentNote.path !== path) {
      if (this.saveState === "conflict") {
        const discard = await openConfirmDialog({
          title: "Unresolved conflict",
          message: `Discard your conflicted edits in "${this.currentNote.path}" and open "${path}"?`,
          confirmText: "Discard & Switch",
          danger: true,
        });
        if (!discard) return;
      } else if (this.saveState === "unsaved") {
        const ok = await this.saveCurrentNote();
        if (!ok) return;
      }
    }

    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    try {
      const note = await api.getNote(path);
      // CodeMirror normalizes line breaks to LF internally; normalize here so undo matches savedContent
      // (the backend preserves CRLF on disk during PUT /api/note).
      const normalizedContent = note.content.replace(/\r\n/g, "\n");
      this.currentNote = note;
      this.currentAssetPath = null;
      this.graphOpen = false;
      this.currentContent = normalizedContent;
      this.savedContent = normalizedContent;
      this.currentEtag = note.etag;
      this.excalidrawRawMode = false;

      this.sidebar.setActivePath(note.path, opts.revealInSidebar !== false);
      this.infoDrawer.render(note);
      this.renderTitle(note.path, true);
      this.updateDocumentTitle();
      this.updateDailyButtonTooltip();
      this.setSaveState("saved");

      if (isExcalidrawNote(note)) {
        this.renderExcalidrawCard(note);
      } else {
        this.editor.setContent(normalizedContent);
        this.preview.render(
          normalizedContent,
          note.path,
          this.files,
          note.links ?? [],
          this.assetPaths,
        );
      }

      this.syncSurfaceVisibility();

      if (isMobileViewport()) {
        this.sidebarOpen = false;
        this.syncLayoutClasses();
      }

      try {
        window.localStorage.setItem(STORAGE_LAST_NOTE, note.path);
      } catch {
        // Ignore storage errors
      }
      if (opts.pushHistory !== false) {
        const nextUrl = noteQueryUrl(note.path);
        if (window.location.search !== nextUrl) {
          window.history.pushState({ note: note.path }, "", nextUrl);
        }
      }

      if (!isExcalidrawNote(note)) {
        if (opts.line && opts.line > 0) {
          requestAnimationFrame(() => this.editor.scrollToLine(opts.line!));
        } else if (opts.heading) {
          const anchor = opts.heading;
          requestAnimationFrame(() => this.jumpToAnchor(anchor));
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        showToast(`Note not found: ${path}`, "warning");
      } else {
        showToast(err instanceof Error ? err.message : "Failed to load note", "error");
      }
    }
  }

  private openAsset(path: string, opts: { revealInSidebar?: boolean } = {}): void {
    this.currentNote = null;
    this.currentAssetPath = path;
    this.graphOpen = false;
    this.sidebar.setActivePath(path, opts.revealInSidebar !== false);
    this.infoDrawer.render(null);
    this.renderTitle(path, false);
    this.updateDocumentTitle();
    this.setSaveState("saved");

    this.assetViewEl.innerHTML = "";
    const header = document.createElement("div");
    header.className = "asset-header";

    const name = document.createElement("h2");
    name.textContent = path;

    const openLink = document.createElement("a");
    openLink.className = "btn btn-xs btn-secondary";
    openLink.href = assetUrl(path);
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.textContent = "Open Raw";

    header.append(name, openLink);
    this.assetViewEl.appendChild(header);

    if (isImagePath(path)) {
      const img = document.createElement("img");
      img.className = "asset-preview-img";
      img.src = assetUrl(path);
      img.alt = path;
      this.assetViewEl.appendChild(img);
    } else if (isPdfPath(path)) {
      const p = document.createElement("p");
      p.className = "surface-muted";
      p.textContent = "PDF attachment — open in a new browser tab to read.";
      this.assetViewEl.appendChild(p);
    } else {
      const p = document.createElement("p");
      p.className = "surface-muted";
      p.textContent = "Binary vault attachment.";
      this.assetViewEl.appendChild(p);
    }

    this.syncSurfaceVisibility();
    if (isMobileViewport()) {
      this.sidebarOpen = false;
      this.syncLayoutClasses();
    }
  }

  private renderExcalidrawCard(note: NoteResponse): void {
    this.excalidrawCardEl.innerHTML = "";

    const card = document.createElement("div");
    card.className = "excalidraw-panel";

    const badge = document.createElement("div");
    badge.className = "excalidraw-badge";
    badge.innerHTML = `${icons.drawing}<span>Excalidraw Drawing</span>`;

    const title = document.createElement("h2");
    title.textContent = note.name.replace(/\.excalidraw\.md$/i, "").replace(/\.md$/i, "");

    const desc = document.createElement("p");
    desc.className = "surface-muted";
    desc.textContent =
      "This note is managed by the Obsidian Excalidraw plugin and stores compressed drawing vectors. Raw editing is locked by default so the drawing is not accidentally corrupted.";

    const meta = document.createElement("div");
    meta.className = "excalidraw-meta";
    meta.innerHTML = `
      <span><strong>Path:</strong> ${escapeHtml(note.path)}</span>
      <span><strong>Size:</strong> ${escapeHtml(formatBytes(note.size))}</span>
      <span><strong>Modified:</strong> ${escapeHtml(formatRelativeTime(note.mtime))}</span>
    `;

    card.append(badge, title, desc, meta);

    // Check if an exported .png companion exists in vault tree
    const pngCandidate = note.path.replace(/\.md$/i, ".png");
    if (hasPathInTree(this.tree, pngCandidate)) {
      const previewWrap = document.createElement("div");
      previewWrap.className = "excalidraw-img-wrap";
      const img = document.createElement("img");
      img.src = assetUrl(pngCandidate);
      img.alt = title.textContent ?? "Excalidraw preview";
      previewWrap.appendChild(img);
      card.appendChild(previewWrap);
    }

    const textLines = extractExcalidrawTextPreview(note.content);
    if (textLines.length > 0) {
      const textBox = document.createElement("div");
      textBox.className = "excalidraw-text-elements";
      const h3 = document.createElement("h3");
      h3.textContent = "Text Elements";
      const ul = document.createElement("ul");
      for (const line of textLines) {
        const li = document.createElement("li");
        li.textContent = line;
        ul.appendChild(li);
      }
      textBox.append(h3, ul);
      card.appendChild(textBox);
    }

    const actions = document.createElement("div");
    actions.className = "excalidraw-actions";

    const editRawBtn = document.createElement("button");
    editRawBtn.type = "button";
    editRawBtn.className = "btn btn-secondary";
    editRawBtn.textContent = "Edit Raw Markdown";
    editRawBtn.addEventListener("click", () => {
      this.excalidrawRawMode = true;
      this.editor.setContent(this.currentContent);
      this.preview.render(
        this.currentContent,
        note.path,
        this.files,
        note.links ?? [],
        this.assetPaths,
      );
      this.syncSurfaceVisibility();
      this.editor.focus();
    });

    actions.appendChild(editRawBtn);
    card.appendChild(actions);
    this.excalidrawCardEl.appendChild(card);
  }

  private loadChangelog(): Promise<ChangelogResponse | null> {
    if (this.changelogCache) {
      return Promise.resolve(this.changelogCache);
    }
    if (!this.changelogPromise) {
      this.changelogPromise = api
        .getChangelog()
        .then((res) => {
          this.changelogCache = res;
          return res;
        })
        .catch(() => null)
        .finally(() => {
          this.changelogPromise = null;
        });
    }
    return this.changelogPromise;
  }

  private renderWelcome(opts: { pushHistory?: boolean } = {}): void {
    this.currentNote = null;
    this.currentAssetPath = null;
    this.graphOpen = false;
    this.sidebar.setActivePath("");
    this.titleEl.textContent = "Home";
    this.titleEl.title = "";
    this.titleEl.classList.add("is-static");
    this.updateDocumentTitle();
    this.infoDrawer.render(null);
    this.setSaveState("saved");

    if (opts.pushHistory && window.location.search) {
      try {
        window.history.pushState({ home: true }, "", window.location.pathname);
      } catch {
        // Ignore history errors in restricted frames
      }
    }

    let lastNote: string | null = null;
    try {
      lastNote = window.localStorage.getItem(STORAGE_LAST_NOTE);
    } catch {
      // Ignore storage errors
    }

    renderHomeView(this.welcomeScrollEl, {
      vaultName: this.config.vaultName || "vault",
      version: this.config.version || "dev",
      repoUrl: this.config.repoUrl || "https://github.com/rudyorre/glowink",
      noteCount: this.noteCount,
      activeVault: this.activeVault,
      tree: this.tree,
      files: this.files,
      lastNote,
      changelogCache: this.changelogCache,
      loadChangelog: () => this.loadChangelog(),
      hotkeyHint: (id) => this.hotkeyHint(id),
      withHotkey: (label, id) => this.withHotkey(label, id),
      onOpenSwitcher: () => this.openSwitcher(),
      onOpenDailyNote: () => void this.handleOpenDailyNote(),
      onNewNote: () => void this.promptNewNote(),
      onNewFolder: () => void this.promptNewFolder(this.activeVault || undefined),
      onOpenNote: (path) => void this.openNote(path),
      onOpenAsset: (path) => this.openAsset(path),
      extraActions: [
        {
          label: "Graph View",
          icon: icons.graph,
          onClick: () => void this.openGraph(),
        },
      ],
    });
    this.syncSurfaceVisibility();
    this.homeAscii?.refreshLayout();
  }

  private renderTitle(path: string, renameable = true): void {
    const clean = path.replace(/\.md$/i, "");
    const parts = clean.split("/");
    this.titleEl.innerHTML = "";
    this.titleEl.title = renameable ? "Click to rename note" : path;
    this.titleEl.classList.toggle("is-static", !renameable);
    if (parts.length > 1) {
      const folder = document.createElement("span");
      folder.className = "title-folder";
      folder.textContent = `${parts.slice(0, -1).join(" / ")} / `;
      const name = document.createElement("span");
      name.className = "title-name";
      name.textContent = parts[parts.length - 1];
      this.titleEl.append(folder, name);
    } else {
      const name = document.createElement("span");
      name.className = "title-name";
      name.textContent = clean;
      this.titleEl.appendChild(name);
    }
  }

  private updateDocumentTitle(): void {
    const activePath = this.currentNote?.path ?? this.currentAssetPath;
    if (activePath) {
      const base = activePath.split("/").pop()?.replace(/\.md$/i, "") || activePath;
      document.title = `${base} — glowink`;
    } else if (this.graphOpen) {
      document.title = "Graph View — glowink";
    } else {
      document.title = "Home — glowink";
    }
  }

  private handleEditorChange(content: string): void {
    this.currentContent = content;

    if (this.currentNote && this.viewMode === "reading") {
      if (this.previewTimer !== null) window.clearTimeout(this.previewTimer);
      this.previewTimer = window.setTimeout(() => {
        if (this.currentNote) {
          this.preview.render(
            this.currentContent,
            this.currentNote.path,
            this.files,
            this.currentNote.links ?? [],
            this.assetPaths,
          );
        }
      }, PREVIEW_DEBOUNCE_MS);
    }

    if (this.saveState === "conflict") {
      return;
    }

    if (content === this.savedContent) {
      this.setSaveState("saved");
      if (this.autosaveTimer !== null) {
        window.clearTimeout(this.autosaveTimer);
        this.autosaveTimer = null;
      }
      return;
    }

    this.setSaveState("unsaved");
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      void this.saveCurrentNote();
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  private async saveCurrentNote(opts: { force?: boolean } = {}): Promise<boolean> {
    if (!this.currentNote) return true;
    this.editor?.flushTableEdits();
    if (this.saveInFlight) return this.saveInFlight;
    if (!opts.force && this.saveState === "conflict") return false;
    if (!opts.force && this.currentContent === this.savedContent) {
      this.setSaveState("saved");
      return true;
    }

    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    const targetPath = this.currentNote.path;
    const contentToSave = this.currentContent;
    const etagToSend = opts.force ? undefined : this.currentEtag;
    this.setSaveState("saving");

    const promise = (async (): Promise<boolean> => {
      try {
        const res = await api.saveNote(targetPath, contentToSave, {
          etag: etagToSend,
          force: opts.force,
        });
        if (!this.currentNote || this.currentNote.path !== targetPath) return true;

        this.currentEtag = res.etag;
        this.savedContent = contentToSave;
        this.currentNote.etag = res.etag;
        this.currentNote.mtime = res.mtime;
        this.currentNote.size = res.size;
        this.preview.invalidateEmbedCache();

        if (this.currentContent === this.savedContent) {
          this.setSaveState("saved");
        } else {
          // User kept typing while save was in flight; schedule another debounced save
          this.setSaveState("unsaved");
          this.autosaveTimer = window.setTimeout(() => void this.saveCurrentNote(), AUTOSAVE_DEBOUNCE_MS);
        }

        if (opts.force) {
          showToast("Overwrote remote changes and saved.", "success");
        }

        // Refresh metadata (headings/links/backlinks/tags) and git status quietly
        void this.refreshCurrentNoteMeta(targetPath);
        void this.refreshGitStatus();
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          this.setSaveState("conflict");
          showToast("Conflict: note was modified externally.", "warning", 5000);
          return false;
        }
        this.setSaveState("error");
        showToast(err instanceof Error ? err.message : "Failed to save note", "error");
        return false;
      } finally {
        this.saveInFlight = null;
      }
    })();

    this.saveInFlight = promise;
    return promise;
  }

  private async refreshCurrentNoteMeta(path: string): Promise<void> {
    try {
      const updated = await api.getNote(path);
      if (!this.currentNote || this.currentNote.path !== path) return;
      this.currentNote.headings = updated.headings;
      this.currentNote.blocks = updated.blocks;
      this.currentNote.links = updated.links;
      this.currentNote.backlinks = updated.backlinks;
      this.currentNote.unlinkedMentions = updated.unlinkedMentions;
      this.currentNote.tags = updated.tags;
      this.currentNote.frontmatter = updated.frontmatter;
      this.infoDrawer.render(this.currentNote);
      this.editor?.refreshLinks();
    } catch {
      // Ignore transient meta refresh error
    }
  }

  private async reloadCurrentNote(): Promise<void> {
    if (!this.currentNote) return;
    const path = this.currentNote.path;
    this.saveState = "saved";
    await this.openNote(path, { pushHistory: false });
    showToast("Reloaded latest version from vault.", "info");
  }

  private connectEventStream(): void {
    if (typeof EventSource === "undefined") return;
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    const es = new EventSource("/api/events");
    es.addEventListener("vault", (ev) => {
      if (!(ev instanceof MessageEvent) || typeof ev.data !== "string") return;
      try {
        const parsed = JSON.parse(ev.data) as {
          type?: string;
          path?: string;
          etag?: string;
          from?: string;
          to?: string;
          updated?: string[];
          deleted?: string[];
        };
        void this.handleVaultEvent(parsed);
      } catch {
        // Ignore malformed event payloads
      }
    });
    this.eventSource = es;
  }

  private scheduleVaultRefresh(): void {
    if (this.vaultRefreshTimer !== null) window.clearTimeout(this.vaultRefreshTimer);
    this.vaultRefreshTimer = window.setTimeout(() => {
      this.vaultRefreshTimer = null;
      void Promise.all([this.refreshVaultData(), this.refreshGitStatus()]);
    }, 300);
  }

  private async handleVaultEvent(ev: {
    type?: string;
    path?: string;
    etag?: string;
    from?: string;
    to?: string;
    updated?: string[];
    deleted?: string[];
  }): Promise<void> {
    if (!ev.type || ev.type === "connected") return;
    const curPath = this.currentNote?.path;

    switch (ev.type) {
      case "note_updated": {
        if (curPath && ev.path === curPath) {
          if ((ev.etag && ev.etag === this.currentEtag) || this.saveInFlight) {
            return;
          }
          await this.handleCurrentNoteExternalChange(curPath);
        }
        this.scheduleVaultRefresh();
        return;
      }
      case "note_deleted": {
        if (curPath && ev.path === curPath) {
          showToast("Current note was deleted externally.", "warning", 5000);
        }
        this.scheduleVaultRefresh();
        return;
      }
      case "note_renamed": {
        if (curPath && ev.from === curPath && ev.to) {
          if (this.saveState === "saved" && this.currentContent === this.savedContent && !this.saveInFlight) {
            await this.openNote(ev.to, { pushHistory: false });
            showToast(`Note moved externally to ${ev.to}.`, "info", 3000);
          } else {
            showToast(`Current note was moved externally to ${ev.to}.`, "warning", 5000);
          }
        }
        this.scheduleVaultRefresh();
        return;
      }
      case "vault_changed": {
        if (curPath && ev.deleted?.includes(curPath)) {
          showToast("Current note was deleted externally.", "warning", 5000);
        } else if (curPath && ev.updated?.includes(curPath) && !this.saveInFlight) {
          await this.handleCurrentNoteExternalChange(curPath);
        }
        this.scheduleVaultRefresh();
        return;
      }
      case "git_status": {
        void this.refreshGitStatus();
        return;
      }
    }
  }

  private async handleCurrentNoteExternalChange(path: string): Promise<void> {
    try {
      const latest = await api.getNote(path);
      if (!this.currentNote || this.currentNote.path !== path) return;
      if (latest.etag === this.currentEtag) return;

      const isDirty =
        this.currentContent !== this.savedContent ||
        this.saveState === "unsaved" ||
        this.saveState === "conflict";
      if (isDirty) {
        if (this.autosaveTimer !== null) {
          window.clearTimeout(this.autosaveTimer);
          this.autosaveTimer = null;
        }
        if (this.saveState !== "conflict") {
          this.setSaveState("conflict");
          showToast("Note was modified externally. Reload or overwrite above.", "warning", 5000);
        }
        return;
      }

      const normalized = latest.content.replace(/\r\n/g, "\n");
      this.currentNote = latest;
      this.currentContent = normalized;
      this.savedContent = normalized;
      this.currentEtag = latest.etag;
      this.infoDrawer.render(latest);
      this.preview.invalidateEmbedCache();

      if (isExcalidrawNote(latest) && !this.excalidrawRawMode) {
        this.renderExcalidrawCard(latest);
      } else {
        this.editor.replaceContentPreservingCursor(normalized);
        this.preview.render(
          normalized,
          latest.path,
          this.files,
          latest.links ?? [],
          this.assetPaths,
        );
      }
      showToast("Updated externally — refreshed.", "info", 2500);
    } catch {
      // Ignore transient refresh failure
    }
  }

  private async handleToggleTask(taskIndex: number): Promise<void> {
    if (!this.currentNote) return;
    const updated = toggleTaskCheckbox(this.currentContent, taskIndex);
    if (updated === this.currentContent) return;

    this.currentContent = updated;
    this.editor.replaceContentPreservingCursor(updated);
    this.preview.render(
      updated,
      this.currentNote.path,
      this.files,
      this.currentNote.links ?? [],
      this.assetPaths,
    );
    if (this.saveState !== "conflict") {
      await this.saveCurrentNote();
    }
  }

  private async handleImagePaste(
    file: File,
    insertAtCursor: (snippet: string) => void,
  ): Promise<void> {
    const extMap: Record<string, string> = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/svg+xml": "svg",
    };
    const ext = extMap[file.type] || "png";
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const rand = Math.random().toString(36).slice(2, 6);
    const assetPath = `attachments/paste-${stamp}-${rand}.${ext}`;

    showToast("Uploading pasted image…", "info", 1500);
    try {
      const res = await api.uploadAsset(assetPath, file);
      insertAtCursor(`![[${res.path}]]`);
      showToast(`Uploaded ${res.path}`, "success");
      await this.refreshVaultData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to upload image", "error");
    }
  }

  private jumpToAnchor(anchor: string): void {
    const trimmed = anchor.trim();
    if (!trimmed || !this.currentNote) return;

    let targetLine: number | null = null;
    if (trimmed.startsWith("^")) {
      const wantedId = trimmed.slice(1).trim().toLowerCase();
      const matchedBlock = (this.currentNote.blocks ?? []).find(
        (b) => b.id.trim().toLowerCase() === wantedId,
      );
      targetLine = matchedBlock?.line ?? findAnchorLineInMarkdown(this.currentContent, trimmed);
    } else {
      const wantedHeading = normalizeHeadingAnchor(trimmed);
      const matchedHeading = (this.currentNote.headings ?? []).find(
        (h) => normalizeHeadingAnchor(h.text) === wantedHeading,
      );
      targetLine = matchedHeading?.line ?? findAnchorLineInMarkdown(this.currentContent, trimmed);
    }

    if (targetLine !== null && targetLine > 0) {
      this.editor.scrollToLine(targetLine, { highlight: true });
    }
    this.preview.scrollToAnchor(trimmed);
  }

  private async handleLinkMention(mention: UnlinkedMention): Promise<void> {
    if (!this.currentNote) return;
    const targetPath = this.currentNote.path;
    try {
      await api.linkMention({
        sourcePath: mention.path,
        targetPath,
        line: mention.line,
        matched: mention.matched,
        start: mention.start,
      });
      await this.refreshCurrentNoteMeta(targetPath);
      void this.refreshGitStatus();
      const sourceTitle = mention.name.replace(/\.md$/i, "");
      showToast(`Linked "${mention.matched}" in ${sourceTitle}.`, "success", 2500);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to link mention", "error");
    }
  }

  private async navigateWikilink(
    target: string,
    heading: string,
    resolvedPath: string,
  ): Promise<void> {
    const cleanTarget = target.trim();

    // Same-note heading or block-ID link ([[#Heading]] or [[#^block-id]])
    if (!cleanTarget && heading) {
      if (this.currentNote) {
        this.jumpToAnchor(heading);
      }
      return;
    }

    let path = resolvedPath;
    if (!path && cleanTarget) {
      try {
        const res = await api.resolve(cleanTarget, this.currentNote?.path ?? "");
        if (res.found && res.path) {
          path = res.path;
        }
      } catch {
        // Fall through to create prompt
      }
    }

    if (path) {
      if (path.toLowerCase().endsWith(".md")) {
        await this.openNote(path, { heading });
      } else {
        this.openAsset(path);
      }
      return;
    }

    if (!cleanTarget) return;

    const createPath = cleanTarget.toLowerCase().endsWith(".md")
      ? cleanTarget
      : `${cleanTarget}.md`;
    const ok = await openConfirmDialog({
      title: "Create note?",
      message: `Note "${createPath}" does not exist yet. Create it now?`,
      confirmText: "Create Note",
    });
    if (!ok) return;

    await this.createAndOpenNote(createPath);
  }

  private async createAndOpenNote(rawPath: string): Promise<void> {
    const clean = rawPath.trim().replace(/^\/+/, "");
    if (!clean) return;
    const notePath = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    try {
      await api.saveNote(notePath, "");
      await this.refreshVaultData();
      await this.openNote(notePath);
      this.setViewMode(this.viewMode === "reading" ? "live" : this.viewMode);
      this.editor.focus();
      showToast(`Created ${notePath}`, "success");
      void this.refreshGitStatus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create note", "error");
    }
  }

  private async promptNewNote(folderPrefix?: string): Promise<void> {
    const initial = folderPrefix ? `${folderPrefix}/` : "";
    const res = await openPromptDialog({
      title: "New Note",
      label: "Note path (relative to vault root)",
      initialValue: initial,
      placeholder: "e.g. Ideas/2026 Plan.md",
      confirmText: "Create",
    });
    if (!res) return;
    await this.createAndOpenNote(res.value);
  }

  private async promptNewFolder(folderPrefix?: string): Promise<void> {
    const initial = folderPrefix ? `${folderPrefix}/` : "";
    const res = await openPromptDialog({
      title: "New Folder",
      label: "Folder path",
      initialValue: initial,
      placeholder: "e.g. Projects/2026",
      confirmText: "Create Folder",
    });
    if (!res) return;
    const path = res.value.replace(/^\/+|\/+$/g, "");
    if (!path) return;
    try {
      await api.createFolder(path);
      await this.refreshVaultData();
      this.sidebar.expandDir(path);
      showToast(`Created folder "${path}"`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create folder", "error");
    }
  }

  private async promptRename(fromPath: string, isDir: boolean): Promise<void> {
    const res = await openPromptDialog({
      title: isDir ? "Rename / Move Folder" : "Rename / Move Note",
      label: "New path",
      initialValue: fromPath,
      confirmText: "Rename",
      checkboxLabel: "Update [[wikilinks]] across vault",
      checkboxDefault: this.config.alwaysUpdateLinks,
    });
    if (!res) return;
    const toPath = res.value.replace(/^\/+/, "");
    if (!toPath || toPath === fromPath) return;

    await this.moveItems([{ fromPath, toPath, isDir }], res.checked, "Renamed");
  }

  private async moveItems(
    moves: PlannedMove[],
    updateLinks: boolean,
    verb: "Renamed" | "Moved",
  ): Promise<void> {
    if (moves.length === 0) return;

    const affectsOpenNote =
      this.currentNote !== null &&
      moves.some(
        (m) =>
          this.currentNote!.path === m.fromPath ||
          (m.isDir && this.currentNote!.path.startsWith(`${m.fromPath}/`)),
      );

    if (affectsOpenNote) {
      if (this.saveState === "conflict") {
        showToast("Resolve the current note conflict before moving it", "error");
        return;
      }
      if (this.saveState === "unsaved") {
        const saved = await this.saveCurrentNote();
        if (!saved) return;
      }
    }

    const succeeded: Array<{ fromPath: string; toPath: string; isDir: boolean }> = [];
    const updatedFiles = new Set<string>();
    const errors: string[] = [];

    for (const m of moves) {
      try {
        const result = await api.renameNote(m.fromPath, m.toPath, updateLinks);
        succeeded.push({ fromPath: m.fromPath, toPath: result.to, isDir: m.isDir });
        for (const f of result.updatedFiles ?? []) {
          updatedFiles.add(f);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : `${verb} failed`;
        errors.push(`${m.fromPath}: ${msg}`);
      }
    }

    if (succeeded.length === 0) {
      showToast(errors[0] || `${verb} failed`, "error");
      return;
    }

    const linkMsg =
      updatedFiles.size > 0
        ? ` (updated links in ${updatedFiles.size} ${updatedFiles.size === 1 ? "note" : "notes"})`
        : "";
    if (succeeded.length === 1 && errors.length === 0) {
      showToast(`${verb} to ${succeeded[0].toPath}${linkMsg}`, "success", 4500);
    } else if (errors.length === 0) {
      const destDir = succeeded[0].toPath.includes("/")
        ? succeeded[0].toPath.slice(0, succeeded[0].toPath.lastIndexOf("/"))
        : "vault root";
      showToast(`${verb} ${succeeded.length} items to ${destDir}${linkMsg}`, "success", 4500);
    } else {
      showToast(
        `${verb} ${succeeded.length} of ${moves.length} items (${errors.length} failed: ${errors[0]})`,
        "error",
        5500,
      );
    }

    // Keep stored lastNote aligned with any moved file/folder
    try {
      const lastNote = window.localStorage.getItem(STORAGE_LAST_NOTE);
      if (lastNote) {
        const mapped = remapMovedPath(lastNote, succeeded);
        if (mapped && mapped !== lastNote) {
          window.localStorage.setItem(STORAGE_LAST_NOTE, mapped);
        }
      }
    } catch {
      // Ignore storage errors
    }

    this.preview.invalidateEmbedCache();
    await this.refreshVaultData();

    const revealInSidebar = verb !== "Moved";
    if (this.currentNote) {
      const mapped = remapMovedPath(this.currentNote.path, succeeded);
      if (mapped && mapped !== this.currentNote.path) {
        await this.openNote(mapped, { revealInSidebar });
      } else if (updatedFiles.has(this.currentNote.path)) {
        await this.openNote(this.currentNote.path, { pushHistory: false, revealInSidebar });
      }
    } else if (this.currentAssetPath) {
      const mapped = remapMovedPath(this.currentAssetPath, succeeded);
      if (mapped && mapped !== this.currentAssetPath) {
        this.openAsset(mapped, { revealInSidebar });
      }
    } else {
      this.renderWelcome();
    }
    void this.refreshGitStatus();
  }

  private async promptDeleteMany(items: TreeSelectionItem[]): Promise<void> {
    if (items.length === 0) return;
    if (items.length === 1) {
      await this.promptDelete(items[0].path, items[0].isDir);
      return;
    }

    const preview = items.slice(0, 5).map((i) => `"${i.path}"`).join(", ");
    const more = items.length > 5 ? `, and ${items.length - 5} more` : "";
    const ok = await openConfirmDialog({
      title: `Move ${items.length} items to .trash?`,
      message: `${preview}${more} will be moved safely to .trash/ inside your vault (nothing is permanently destroyed).`,
      confirmText: `Move ${items.length} to .trash`,
      danger: true,
    });
    if (!ok) return;

    const deleted: TreeSelectionItem[] = [];
    const errors: string[] = [];
    for (const item of items) {
      try {
        await api.deleteNote(item.path);
        deleted.push(item);
      } catch (err) {
        errors.push(`${item.path}: ${err instanceof Error ? err.message : "Delete failed"}`);
      }
    }

    this.sidebar.clearSelection();
    if (deleted.length === 0) {
      showToast(errors[0] || "Delete failed", "error");
      return;
    }

    if (errors.length === 0) {
      showToast(`Moved ${deleted.length} items to .trash`, "info", 4000);
    } else {
      showToast(
        `Moved ${deleted.length} of ${items.length} items to .trash (${errors.length} failed)`,
        "error",
        5000,
      );
    }

    this.preview.invalidateEmbedCache();
    await this.refreshVaultData();

    const matchesDeleted = (target: string): boolean =>
      deleted.some((d) => target === d.path || (d.isDir && target.startsWith(`${d.path}/`)));

    if (this.currentNote && matchesDeleted(this.currentNote.path)) {
      const fallback = firstMarkdownPath(this.tree);
      if (fallback) {
        await this.openNote(fallback);
      } else {
        this.renderWelcome();
      }
    } else if (this.currentAssetPath && matchesDeleted(this.currentAssetPath)) {
      this.renderWelcome();
    } else if (!this.currentNote && !this.currentAssetPath) {
      this.renderWelcome();
    }
    void this.refreshGitStatus();
  }

  private async promptDelete(path: string, isDir: boolean): Promise<void> {
    const ok = await openConfirmDialog({
      title: isDir ? "Move folder to .trash?" : "Move note to .trash?",
      message: `"${path}" will be moved safely to .trash/ inside your vault (nothing is permanently destroyed).`,
      confirmText: "Move to .trash",
      danger: true,
    });
    if (!ok) return;

    try {
      const res = await api.deleteNote(path);
      showToast(`Moved to ${res.trashedTo}`, "info", 4000);
      this.preview.invalidateEmbedCache();
      await this.refreshVaultData();

      if (
        this.currentNote &&
        (this.currentNote.path === path || (isDir && this.currentNote.path.startsWith(`${path}/`)))
      ) {
        const fallback = firstMarkdownPath(this.tree);
        if (fallback) {
          await this.openNote(fallback);
        } else {
          this.renderWelcome();
        }
      } else if (this.currentAssetPath === path) {
        this.renderWelcome();
      }
      void this.refreshGitStatus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed", "error");
    }
  }

  private async handleGitPull(): Promise<void> {
    try {
      const res = await api.gitPull();
      showToast(res.output?.trim() ? `Pull: ${res.output.trim().split("\n")[0]}` : "Git pull complete", "success");
      this.preview.invalidateEmbedCache();
      await Promise.all([
        this.refreshVaultData(),
        this.refreshGitStatus(),
        api
          .getConfig()
          .then((cfg) => {
            this.config = cfg;
            this.applyFonts(this.getActiveFontSettings());
          })
          .catch(() => {}),
      ]);

      // If active note has no local unsaved changes, reload it so pulled changes appear cleanly
      if (this.currentNote && this.saveState === "saved") {
        await this.openNote(this.currentNote.path, { pushHistory: false });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Git pull failed", "error", 5000);
    }
  }

  private async handleGitSync(): Promise<void> {
    if (this.currentNote && this.saveState === "unsaved") {
      const saved = await this.saveCurrentNote();
      if (!saved) return;
    }

    try {
      const res = await api.gitSync();
      const summary =
        res.committed && res.pushed
          ? "Committed & pushed to remote"
          : res.pushed
            ? "Pushed to remote"
            : res.committed
              ? "Committed locally"
              : "Already up to date";
      showToast(`Git Sync: ${summary}`, "success");
      await Promise.all([this.refreshVaultData(), this.refreshGitStatus()]);
    this.connectEventStream();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Git sync failed", "error", 5000);
    }
  }

  private async hydrateCloudflareIdentity(): Promise<void> {
    const user = this.authStatus?.user;
    if (!this.authStatus?.authenticated || !user || user.method !== "cloudflare") {
      return;
    }
    if (user.avatarUrl && user.name) {
      return;
    }
    try {
      const res = await fetch("/cdn-cgi/access/get-identity", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        name?: unknown;
        picture?: unknown;
        avatar_url?: unknown;
        oidc_fields?: {
          name?: unknown;
          picture?: unknown;
          avatar_url?: unknown;
        };
      };
      if (!data || typeof data !== "object") return;

      const pickString = (...vals: unknown[]): string => {
        for (const v of vals) {
          if (typeof v === "string" && v.trim()) return v.trim();
        }
        return "";
      };

      const rawPic = pickString(
        data.oidc_fields?.picture,
        data.picture,
        data.oidc_fields?.avatar_url,
        data.avatar_url,
      );
      let nextAvatar = "";
      if (rawPic) {
        try {
          const parsed = new URL(rawPic);
          if (parsed.protocol === "https:") nextAvatar = parsed.toString();
        } catch {
          // Ignore malformed avatar URL
        }
      }
      const nextName = pickString(data.name, data.oidc_fields?.name);

      if (this.authStatus?.user !== user) return;
      let changed = false;
      if (!user.avatarUrl && nextAvatar) {
        user.avatarUrl = nextAvatar;
        changed = true;
      }
      if (!user.name && nextName) {
        user.name = nextName;
        changed = true;
      }
      if (changed) {
        this.sidebar.setAuthStatus(this.authStatus);
      }
    } catch {
      // Best-effort only: Cloudflare Access may not expose OIDC picture claims
    }
  }

  private async handleLogout(): Promise<void> {
    if (this.currentNote && this.saveState === "unsaved") {
      await this.saveCurrentNote();
    }
    const isCloudflare = this.authStatus?.user?.method === "cloudflare";
    try {
      await api.logout();
    } catch {
      // Proceed to login view regardless
    }
    if (isCloudflare) {
      window.location.assign("/cdn-cgi/access/logout");
      return;
    }
    this.teardown();
    await this.start("Signed out.");
  }

  private getAllVaultConfigs(): DailyNoteConfig[] {
    const configs = this.config.dailyNotes ?? [];
    if (configs.length === 0) {
      return [
        {
          vault: "",
          label: this.config.vaultName || "vault",
          enabled: true,
          folder: "",
          format: "YYYY-MM-DD",
          template: "",
          hasCustomConfig: false,
        },
      ];
    }
    return configs;
  }

  private getActiveVaultConfig(): DailyNoteConfig {
    const configs = this.getAllVaultConfigs();
    return configs.find((c) => c.vault === this.activeVault) ?? configs[0];
  }

  private applyVaultScope(): void {
    this.sidebar.setTree(scopeTreeToVault(this.tree, this.activeVault), this.activeVault);
    this.applyFonts(this.getActiveFontSettings());
    this.updateDocumentTitle();
    this.updateDailyButtonTooltip();
    if (this.graphOpen) {
      void this.loadGraphData();
    }
  }

  private updateDailyButtonTooltip(): void {
    if (!this.dailyBtn) return;
    const activeCfg = this.getActiveVaultConfig();
    this.dailyBtn.title = this.withHotkey(`Today's daily note (${activeCfg.label})`, "daily-notes");
  }

  private isEditorVisible(): boolean {
    return (
      this.currentNote !== null &&
      this.viewMode !== "reading" &&
      !(isExcalidrawNote(this.currentNote) && !this.excalidrawRawMode)
    );
  }

  private restoreEditorFocus(): void {
    if (this.isEditorVisible()) {
      this.editor.focus();
    }
  }

  private async openGitChanges(): Promise<void> {
    if (!this.config.gitEnabled || this.gitChangesOpen) return;
    if (this.closeQuickSwitcher) {
      this.closeQuickSwitcher();
    }
    this.gitChangesOpen = true;
    const initialStatus: GitStatusResponse = this.lastGitStatus ?? {
      enabled: true,
      branch: "",
      ahead: 0,
      behind: 0,
      changed: 0,
      dirty: false,
      files: [],
      changes: [],
      lastCommit: "",
    };
    try {
      await openGitChangesDialog({
        initialStatus,
        refreshStatus: async () => {
          const fresh = await this.refreshGitStatus();
          return fresh ?? initialStatus;
        },
        onOpenNote: (path) => void this.openNote(path),
        onOpenAsset: (path) => this.openAsset(path),
        onGitSync: () => this.handleGitSync(),
        onOpenSettings: () => void this.openSettings("general"),
      });
    } finally {
      this.gitChangesOpen = false;
    }
  }

  private async openSettings(initialTab?: SettingsTabId): Promise<void> {
    if (this.settingsOpen) return;
    if (this.closeQuickSwitcher) {
      this.closeQuickSwitcher();
    }
    const restoreFocus = this.editor.hasFocus();
    this.settingsOpen = true;
    const configs = this.getAllVaultConfigs();
    try {
      await openSettingsDialog({
        configs,
        activeVault: this.activeVault,
        gitEnabled: this.config.gitEnabled,
        gitSync: this.config.gitSync,
        gitAutoSyncStatus: this.lastGitStatus?.autoSync,
        themeMode: this.theme,
        colorTheme: this.colorTheme,
        homeAscii: this.homeAsciiStyle,
        fonts: this.fonts,
        vaultFonts: this.config.fonts,
        vimMode: this.vimMode,
        showLineNumber: this.showLineNumber,
        hideVimOption: isMobileDevice(),
        hotkeys: this.hotkeys,
        initialTab: initialTab ?? this.lastSettingsTab,
        initialScrollTops: this.lastSettingsScrollTops,
        onStateSnapshot: (tab, scrollTops) => {
          this.lastSettingsTab = tab;
          this.lastSettingsScrollTops = scrollTops;
        },
        onPreviewTheme: (mode, color) => {
          applyThemeAttributes(mode, color);
          this.graphView?.refreshTheme();
          this.homeAscii?.refreshTheme();
        },
        onPreviewHomeAscii: (style) => {
          this.homeAscii?.setStyle(style);
        },
        onPreviewFonts: (fonts) => {
          applyFontSettings(fonts);
          this.graphView?.refreshTheme();
          this.homeAscii?.refreshTheme();
        },
        onSave: async (payload) => {
          const prevVault = this.activeVault;
          const existing = configs.find((c) => c.vault === payload.activeVault);
          const normFolder = payload.folder.trim().replace(/^\/+|\/+$/g, "");
          const normFormat = payload.format.trim() || "YYYY-MM-DD";
          const normTemplate = payload.template.trim().replace(/^\/+/, "");
          const dailyChanged =
            !existing ||
            existing.folder !== normFolder ||
            existing.format !== normFormat ||
            existing.template !== normTemplate;

          if (dailyChanged) {
            const res = await api.saveDailyNoteConfig({
              vault: payload.activeVault,
              folder: normFolder,
              format: normFormat,
              template: normTemplate,
            });
            this.config.dailyNotes = res.dailyNotes;
            void this.refreshGitStatus();
          }

          const existingFonts = this.getActiveFontSettings(payload.activeVault);
          const fontsChanged = !fontsEqual(existingFonts, payload.fonts);
          if (fontsChanged) {
            const res = await api.saveFonts({
              vault: payload.activeVault,
              interfaceFontFamily: payload.fonts.interfaceFontFamily,
              textFontFamily: payload.fonts.textFontFamily,
              monospaceFontFamily: payload.fonts.monospaceFontFamily,
              baseFontSize: payload.fonts.baseFontSize,
            });
            this.config.fonts = res.fonts;
            if (payload.activeVault === "") {
              this.config.interfaceFontFamily = res.config.interfaceFontFamily;
              this.config.textFontFamily = res.config.textFontFamily;
              this.config.monospaceFontFamily = res.config.monospaceFontFamily;
              this.config.baseFontSize = res.config.baseFontSize;
            }
            void this.refreshGitStatus();
          }

          const shortcutsChanged = hotkeysChanged(this.hotkeys, payload.hotkeys);
          if (shortcutsChanged) {
            const res = await api.saveHotkeys(buildHotkeysPayload(payload.hotkeys));
            this.config.hotkeys = res.hotkeys;
            this.hotkeys = resolveHotkeys(res.hotkeys);
            this.syncHotkeyLabels();
            if (!this.currentNote && !this.currentAssetPath) {
              this.renderWelcome();
            }
            void this.refreshGitStatus();
          }

          const existingGitSync = {
            autoSyncEnabled: Boolean(this.config.gitSync?.autoSyncEnabled),
            autoSyncIntervalMinutes: this.config.gitSync?.autoSyncIntervalMinutes || 1440,
          };
          const gitSyncChanged =
            this.config.gitEnabled &&
            (payload.gitSync.autoSyncEnabled !== existingGitSync.autoSyncEnabled ||
              payload.gitSync.autoSyncIntervalMinutes !== existingGitSync.autoSyncIntervalMinutes);
          if (gitSyncChanged) {
            const res = await api.saveGitConfig(payload.gitSync);
            this.config.gitSync = res.gitSync;
            void this.refreshGitStatus();
          }

          const themeChanged =
            payload.themeMode !== this.theme || payload.colorTheme !== this.colorTheme;
          if (themeChanged) {
            this.applyTheme(payload.themeMode, payload.colorTheme);
            try {
              window.localStorage.setItem(STORAGE_THEME, this.theme);
              window.localStorage.setItem(STORAGE_COLOR_THEME, this.colorTheme);
            } catch {
              // Ignore storage errors
            }
            this.syncToolbarControls();
          }

          const homeAsciiChanged = payload.homeAscii !== this.homeAsciiStyle;
          if (homeAsciiChanged) {
            this.homeAsciiStyle = payload.homeAscii;
            this.homeAscii?.setStyle(this.homeAsciiStyle);
            try {
              window.localStorage.setItem(STORAGE_HOME_ASCII, this.homeAsciiStyle);
            } catch {
              // Ignore storage errors
            }
          }

          const vimChanged = payload.vimMode !== this.vimMode;
          if (vimChanged) {
            this.vimMode = payload.vimMode;
            this.editor.setVimMode(this.vimMode);
            try {
              window.localStorage.setItem(STORAGE_VIM, String(this.vimMode));
            } catch {
              // Ignore storage errors
            }
          }

          const lineNumChanged = payload.showLineNumber !== this.showLineNumber;
          if (lineNumChanged) {
            this.showLineNumber = payload.showLineNumber;
            this.editor.setLineNumbers(this.showLineNumber);
            try {
              window.localStorage.setItem(STORAGE_LINENUM, String(this.showLineNumber));
            } catch {
              // Ignore storage errors
            }
          }

          this.activeVault = payload.activeVault;
          try {
            window.localStorage.setItem(STORAGE_ACTIVE_VAULT, this.activeVault);
          } catch {
            // Ignore storage errors
          }
          this.applyVaultScope();
          this.homeAscii?.refreshLayout();

          if (dailyChanged || fontsChanged || themeChanged || homeAsciiChanged || vimChanged || lineNumChanged || shortcutsChanged || gitSyncChanged) {
            showToast("Settings saved", "success");
          } else if (prevVault !== this.activeVault) {
            const label = this.getActiveVaultConfig().label;
            showToast(`Switched vault to ${label}`, "info", 2000);
          }
        },
      });
    } finally {
      this.settingsOpen = false;
    }
    if (restoreFocus) {
      this.restoreEditorFocus();
    }
  }

  private async handleOpenDailyNote(explicitVault?: string): Promise<void> {
    const targetVault = explicitVault !== undefined ? explicitVault : this.activeVault;
    await this.openDailyNoteForVault(targetVault);
  }

  private async openDailyNoteForVault(vaultName: string): Promise<void> {
    const now = new Date();
    try {
      const res = await api.openDailyNote({
        vault: vaultName,
        date: formatLocalDate(now),
        time: formatLocalTime(now),
      });
      if (res.created) {
        await this.refreshVaultData();
        showToast(`Created ${res.path}`, "success");
        void this.refreshGitStatus();
      }
      await this.openNote(res.path);
      if (res.created && this.viewMode === "reading") {
        this.setViewMode("live");
      }
      if (res.created) {
        this.editor.focus();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to open daily note", "error");
    }
  }

  private buildQuickSwitcherActions(): QuickSwitcherAction[] {
    const activeCfg = this.getActiveVaultConfig();
    const now = new Date();
    return [
      {
        title: "Home",
        subtitle: "Return to the glowink home screen",
        keywords: "home dashboard welcome start",
        icon: brandLogoSvg(15),
        onSelect: () => void this.openHome(),
      },
      {
        title: `Today's Daily Note (${activeCfg.label})`,
        subtitle: previewDailyNotePath(activeCfg, now),
        keywords: `daily today day journal ${activeCfg.label} ${activeCfg.vault}`,
        icon: icons.calendar,
        onSelect: () => void this.openDailyNoteForVault(activeCfg.vault),
      },
      {
        title: "Graph View",
        subtitle: "Visualize note links across your vault",
        keywords: "graph view network links map connections nodes",
        icon: icons.graph,
        onSelect: () => void this.openGraph(),
      },
      {
        title: "New Folder",
        subtitle: "Create a new directory in your vault",
        keywords: "new folder directory mkdir create",
        icon: icons.folderPlus,
        onSelect: () => void this.promptNewFolder(this.activeVault || undefined),
      },
      {
        title: "Change Theme",
        subtitle: "Pick a color theme & light/dark mode",
        keywords: "theme color appearance dark light nord catppuccin obsidian solarized forest glowink",
        icon: this.theme === "dark" ? icons.sun : icons.moon,
        onSelect: () => void this.openSettings("appearance"),
      },
      {
        title: "Homepage ASCII Background",
        subtitle: "Toggle or switch interactive ASCII art on the home screen",
        keywords: "ascii art background home drip curtain glow squids pool fun appearance",
        icon: brandLogoSvg(15),
        onSelect: () => void this.openSettings("appearance"),
      },
      {
        title: "Change Fonts",
        subtitle: "Configure interface, text, monospace fonts & size",
        keywords: "font fonts typography text size monospace interface appearance source code pro inter",
        icon: icons.edit,
        onSelect: () => void this.openSettings("appearance"),
      },
      {
        title: "Increase Font Size",
        subtitle: `${this.fonts.baseFontSize}px → ${Math.min(MAX_SLIDER_FONT_SIZE, this.fonts.baseFontSize + 1)}px`,
        keywords: "increase font size bigger larger text zoom +",
        icon: icons.plus,
        onSelect: () => void this.adjustFontSize(this.fonts.baseFontSize + 1),
      },
      {
        title: "Decrease Font Size",
        subtitle: `${this.fonts.baseFontSize}px → ${Math.max(MIN_SLIDER_FONT_SIZE, this.fonts.baseFontSize - 1)}px`,
        keywords: "decrease font size smaller text zoom -",
        icon: icons.edit,
        onSelect: () => void this.adjustFontSize(this.fonts.baseFontSize - 1),
      },
      {
        title: "Reset Font Size",
        subtitle: `Reset editor & reading font size to ${DEFAULT_BASE_FONT_SIZE}px`,
        keywords: "reset font size default 16px normal text zoom",
        icon: icons.refresh,
        onSelect: () => void this.adjustFontSize(DEFAULT_BASE_FONT_SIZE),
      },
      {
        title: "Settings",
        subtitle: "Vault, Appearance, Daily Notes & Editor preferences",
        keywords: "settings preferences config vault subvault daily notes vim line numbers editor",
        icon: icons.settings,
        onSelect: () => void this.openSettings(),
      },
    ];
  }

  private openSwitcher(): void {
    if (this.settingsOpen) return;
    if (this.closeQuickSwitcher) {
      this.closeQuickSwitcher();
      this.closeQuickSwitcher = null;
      return;
    }
    const restoreFocus = this.editor.hasFocus();
    this.closeQuickSwitcher = openQuickSwitcher({
      initialFiles: scopeFilesToVault(this.files, this.activeVault),
      vaultPrefix: this.activeVault || undefined,
      actions: this.buildQuickSwitcherActions(),
      onSelect: (path) => {
        void this.openNote(path);
      },
      onCreate: (notePath) => {
        void this.createAndOpenNote(notePath);
      },
      onClose: () => {
        this.closeQuickSwitcher = null;
        if (restoreFocus) {
          this.restoreEditorFocus();
        }
      },
    });
  }

  private handleViewportChange(isMobile: boolean): void {
    if (isMobile) {
      if (this.sidebarOpen && this.infoOpen) {
        this.infoOpen = false;
        this.syncLayoutClasses();
      }
    }
  }

  private openTagSearch(tag: string): void {
    this.sidebarOpen = true;
    this.syncLayoutClasses();
    this.sidebar.focusSearch(tag);
  }

  private toggleSidebar(): void {
    this.sidebarOpen = !this.sidebarOpen;
    if (isMobileViewport() && this.sidebarOpen) {
      this.infoOpen = false;
    }
    this.syncLayoutClasses();
  }

  private toggleInfoDrawer(): void {
    this.infoOpen = !this.infoOpen;
    if (isMobileViewport() && this.infoOpen) {
      this.sidebarOpen = false;
    }
    this.syncLayoutClasses();
  }

  private setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    try {
      window.localStorage.setItem(STORAGE_VIEW, mode);
    } catch {
      // Ignore
    }
    this.editor.setLivePreview(mode === "live");
    this.syncViewModeClasses();
    if (
      this.currentNote &&
      mode === "reading" &&
      (!isExcalidrawNote(this.currentNote) || this.excalidrawRawMode)
    ) {
      this.preview.render(
        this.currentContent,
        this.currentNote.path,
        this.files,
        this.currentNote.links ?? [],
        this.assetPaths,
      );
    }
    if (mode !== "reading") {
      this.editor.focus();
    }
  }

  private cycleViewMode(): void {
    const order: ViewMode[] = ["live", "source", "reading"];
    const next = order[(order.indexOf(this.viewMode) + 1) % order.length];
    this.setViewMode(next);
  }

  private toggleTheme(): void {
    const next = this.theme === "dark" ? "light" : "dark";
    this.applyTheme(next);
    try {
      window.localStorage.setItem(STORAGE_THEME, next);
    } catch {
      // Ignore
    }
    this.syncToolbarControls();
  }

  private handleGlobalKeydown(e: KeyboardEvent): void {
    if (this.settingsOpen) return;

    if (
      e.key === "Escape" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !this.editor.hasFocus() &&
      !this.closeQuickSwitcher &&
      this.sidebar.hasSelection()
    ) {
      e.preventDefault();
      this.sidebar.clearSelection();
      return;
    }

    const cmd = matchHotkeyCommand(e, this.hotkeys, this.isMac);
    if (!cmd) return;

    e.preventDefault();
    e.stopPropagation();

    switch (cmd) {
      case "switcher:open":
        this.openSwitcher();
        break;
      case "global-search:open":
        this.sidebarOpen = true;
        this.syncLayoutClasses();
        this.sidebar.focusSearch();
        break;
      case "app:toggle-left-sidebar":
        this.toggleSidebar();
        break;
      case "daily-notes":
        void this.handleOpenDailyNote();
        break;
      case "graph:open":
        void this.openGraph();
        break;
      case "editor:save-file":
        void this.saveCurrentNote();
        break;
      case "markdown:toggle-preview":
        this.cycleViewMode();
        break;
      case "app:open-settings":
        void this.openSettings();
        break;
    }
  }

  private async handlePopState(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const notePath = params.get("note");
    const view = params.get("view");
    if (notePath) {
      if (notePath !== this.currentNote?.path) {
        await this.openNote(notePath, { pushHistory: false });
      }
    } else if (view === "graph") {
      if (!this.graphOpen) {
        await this.openGraph({ pushHistory: false });
      }
    } else if (this.currentNote || this.currentAssetPath || this.graphOpen) {
      this.renderWelcome();
    }
  }
}

const rootEl = document.getElementById("app");
if (rootEl) {
  const app = new VaultApp(rootEl);
  void app.start();
}
