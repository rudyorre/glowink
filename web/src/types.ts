export interface AuthTokenScope {
  access: "read" | "read-write";
  allow?: string[];
  deny?: string[];
  respectFrontmatter: boolean;
}

export interface AuthUser {
  email: string;
  name?: string;
  avatarUrl?: string;
  method: "google" | "cloudflare" | "pin" | "token" | "none";
  scope?: AuthTokenScope;
}

export interface AuthStatus {
  authenticated: boolean;
  authRequired: boolean;
  user: AuthUser | null;
  methods: {
    google: boolean;
    cloudflare: boolean;
    pin: boolean;
    token?: boolean;
  };
}

export interface DailyNoteConfig {
  vault: string;
  label: string;
  enabled: boolean;
  folder: string;
  format: string;
  template: string;
  hasCustomConfig: boolean;
}

export interface DailyNoteResponse {
  path: string;
  vault: string;
  created: boolean;
}

export interface SaveDailyNoteConfigResponse {
  config: DailyNoteConfig;
  dailyNotes: DailyNoteConfig[];
}

export type HotkeyModifier = "Mod" | "Ctrl" | "Meta" | "Alt" | "Shift";

export interface HotkeyBinding {
  modifiers: HotkeyModifier[];
  key: string;
}

export type HotkeysMap = Record<string, HotkeyBinding[] | null>;

export interface SaveHotkeysResponse {
  hotkeys: Record<string, HotkeyBinding[]>;
}

export interface VaultFontConfig {
  vault: string;
  interfaceFontFamily: string;
  textFontFamily: string;
  monospaceFontFamily: string;
  baseFontSize: number;
}

export interface SaveFontsResponse {
  config: VaultFontConfig;
  fonts: VaultFontConfig[];
}

export interface GitSyncConfig {
  autoSyncEnabled: boolean;
  autoSyncIntervalMinutes: number;
}

export interface SaveGitConfigResponse {
  gitSync: GitSyncConfig;
}

export interface VaultConfig {
  vaultName: string;
  vimMode: boolean;
  showLineNumber: boolean;
  alwaysUpdateLinks: boolean;
  accentColor: string;
  theme: "light" | "dark";
  interfaceFontFamily?: string;
  textFontFamily?: string;
  monospaceFontFamily?: string;
  baseFontSize?: number;
  fonts?: VaultFontConfig[];
  gitEnabled: boolean;
  gitSync?: GitSyncConfig;
  version?: string;
  repoUrl?: string;
  dailyNotes?: DailyNoteConfig[];
  hotkeys?: Record<string, HotkeyBinding[]>;
}

export interface ChangelogRelease {
  tag: string;
  name: string;
  publishedAt: string;
  url: string;
  highlights: string[];
}

export interface ChangelogResponse {
  repoUrl: string;
  releases: ChangelogRelease[];
}

export interface TreeNode {
  name: string;
  path: string;
  type: "dir" | "file";
  ext?: string;
  size?: number;
  mtime?: string;
  children?: TreeNode[];
}

export interface TreeResponse {
  root: TreeNode[];
  noteCount: number;
  indexedAt: string;
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface BlockRef {
  id: string;
  line: number;
}

export interface UnlinkedMention {
  path: string;
  name: string;
  line: number;
  start: number;
  end: number;
  matched: string;
  context: string;
}

export interface LinkMentionResponse {
  sourcePath: string;
  line: number;
  link: string;
  etag: string;
}

export interface NoteLink {
  raw: string;
  target: string;
  resolvedPath: string;
  heading: string;
  alias: string;
  embed: boolean;
}

export interface Backlink {
  path: string;
  name: string;
  context: string;
  line: number;
}

export interface NoteResponse {
  path: string;
  name: string;
  content: string;
  etag: string;
  mtime: string;
  size: number;
  isExcalidraw: boolean;
  frontmatter: Record<string, unknown>;
  headings: Heading[];
  blocks?: BlockRef[];
  links: NoteLink[];
  backlinks: Backlink[];
  unlinkedMentions?: UnlinkedMention[];
  tags: string[];
}

export interface SaveNoteResponse {
  path: string;
  etag: string;
  mtime: string;
  size: number;
}

export interface RenameResponse {
  from: string;
  to: string;
  updatedFiles: string[];
}

export interface DeleteResponse {
  deleted: string;
  trashedTo: string;
}

export interface FolderResponse {
  path: string;
}

export interface AssetUploadResponse {
  path: string;
  size: number;
}

export interface FileEntry {
  path: string;
  name: string;
  basename: string;
  aliases: string[];
  mtime: string;
}

export interface FilesResponse {
  files: FileEntry[];
}

export interface SearchMatch {
  line: number;
  text: string;
  start: number;
  end: number;
}

export interface SearchResult {
  path: string;
  name: string;
  score: number;
  matches: SearchMatch[];
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface TagsResponse {
  tags: TagCount[];
}

export interface ResolveResponse {
  found: boolean;
  path: string;
  candidates: string[];
}

export interface GraphNode {
  id: string;
  path: string;
  name: string;
  folder: string;
  tags: string[];
  linkCount: number;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GitFileChange {
  path: string;
  oldPath?: string;
  status:
    | "added"
    | "modified"
    | "deleted"
    | "renamed"
    | "copied"
    | "untracked"
    | "unmerged"
    | string;
  code: string;
}

export interface GitAutoSyncStatus {
  enabled: boolean;
  intervalMinutes: number;
  lastSyncAt?: string;
  nextSyncAt?: string;
  lastError?: string;
}

export interface GitStatusResponse {
  enabled: boolean;
  branch: string;
  ahead: number;
  behind: number;
  changed: number;
  dirty: boolean;
  files: string[];
  changes?: GitFileChange[];
  lastCommit: string;
  autoSync?: GitAutoSyncStatus;
}

export interface GitPullResponse {
  ok: boolean;
  output: string;
}

export interface GitSyncResponse {
  ok: boolean;
  committed: boolean;
  pushed: boolean;
  output: string;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
  retryAfterSec?: number;
  currentEtag?: string;
  currentMtime?: string;
}

export type ViewMode = "live" | "source" | "reading";
export type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";
export type SidebarTab = "files" | "search" | "tags";
