import { scopeFilesToVault } from "../daily";
import type { HotkeyCommandId } from "../hotkeys";
import { brandLogoSvg, icons } from "../icons";
import type { ChangelogResponse, FileEntry, TreeNode } from "../types";

export function formatShortAge(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function releaseHref(repoUrl: string, version: string): string {
  const base = (repoUrl || "https://github.com/rudyorre/glowink").replace(/\/+$/, "");
  const clean = version.trim().replace(/-dirty$/i, "");
  const describeMatch = /^(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(\d+)-g([0-9a-f]{7,40})$/i.exec(clean);
  if (describeMatch) {
    const [, tag, , sha] = describeMatch;
    return `${base}/compare/${encodeURIComponent(tag)}...${encodeURIComponent(sha)}`;
  }
  const shaMatch = /^([0-9a-f]{7,40})$/i.exec(clean);
  if (shaMatch) {
    return `${base}/commit/${encodeURIComponent(shaMatch[1])}`;
  }
  if (/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    return `${base}/releases/tag/${encodeURIComponent(clean)}`;
  }
  return `${base}/releases`;
}

export function isReleaseVersion(version: string): boolean {
  return /^v\d+\.\d+\.\d+$/.test(version.trim());
}

function hasPathInTree(nodes: TreeNode[], target: string): boolean {
  for (const node of nodes) {
    if (node.path === target) return true;
    if (node.children && hasPathInTree(node.children, target)) return true;
  }
  return false;
}

export interface HomeViewOptions {
  vaultName: string;
  version: string;
  repoUrl: string;
  noteCount: number;
  activeVault: string;
  tree: TreeNode[];
  files: FileEntry[];
  lastNote: string | null;
  changelogCache: ChangelogResponse | null;
  loadChangelog: () => Promise<ChangelogResponse | null>;
  hotkeyHint: (id: HotkeyCommandId) => string;
  withHotkey: (label: string, id: HotkeyCommandId) => string;
  onOpenSwitcher: () => void;
  onOpenDailyNote: () => void;
  onNewNote: () => void;
  onNewFolder: () => void;
  onOpenNote: (path: string) => void;
  onOpenAsset: (path: string) => void;
  extraActions?: Array<{ label: string; icon?: string; onClick: () => void }>;
}

function renderChangelogCard(
  card: HTMLElement,
  defaultRepoUrl: string,
  data: ChangelogResponse | null,
  loading = false,
): void {
  card.innerHTML = "";
  const repoUrl = data?.repoUrl || defaultRepoUrl || "https://github.com/rudyorre/glowink";

  const header = document.createElement("div");
  header.className = "home-section-head";
  const title = document.createElement("h2");
  title.textContent = "What's New";
  const releasesLink = document.createElement("a");
  releasesLink.className = "home-section-link";
  releasesLink.href = `${repoUrl.replace(/\/+$/, "")}/releases`;
  releasesLink.target = "_blank";
  releasesLink.rel = "noopener noreferrer";
  releasesLink.textContent = "Releases ↗";
  header.append(title, releasesLink);
  card.appendChild(header);

  if (loading) {
    const msg = document.createElement("p");
    msg.className = "home-empty";
    msg.textContent = "Loading releases from GitHub…";
    card.appendChild(msg);
    return;
  }

  const latest = data?.releases?.[0];
  if (!latest) {
    const msg = document.createElement("p");
    msg.className = "home-empty";
    msg.textContent =
      "No published GitHub releases yet. Pushing a v* tag publishes release notes automatically.";
    card.appendChild(msg);
    return;
  }

  const meta = document.createElement("div");
  meta.className = "home-release-meta";
  const tagLink = document.createElement("a");
  tagLink.className = "home-release-tag";
  tagLink.href = latest.url || releaseHref(repoUrl, latest.tag);
  tagLink.target = "_blank";
  tagLink.rel = "noopener noreferrer";
  tagLink.textContent =
    latest.name && latest.name !== latest.tag ? `${latest.tag} — ${latest.name}` : latest.tag;
  meta.appendChild(tagLink);

  if (latest.publishedAt) {
    const relTime = formatShortAge(latest.publishedAt);
    if (relTime) {
      const timeEl = document.createElement("span");
      timeEl.className = "home-release-date";
      timeEl.textContent = relTime;
      meta.appendChild(timeEl);
    }
  }
  card.appendChild(meta);

  if (latest.highlights.length > 0) {
    const list = document.createElement("ul");
    list.className = "home-changelog-list";
    for (const item of latest.highlights) {
      const li = document.createElement("li");
      li.textContent = item;
      list.appendChild(li);
    }
    card.appendChild(list);
  }
}

export function renderHomeView(container: HTMLElement, opts: HomeViewOptions): void {
  container.innerHTML = "";
  const box = document.createElement("div");
  box.className = "welcome-box";

  // Header: brand on left + primary Quick Switcher CTA on right
  const hero = document.createElement("div");
  hero.className = "home-hero";

  const heroBrand = document.createElement("div");
  heroBrand.className = "home-hero-brand";

  const logo = document.createElement("div");
  logo.className = "welcome-logo";
  logo.innerHTML = brandLogoSvg(48);

  const heroText = document.createElement("div");
  heroText.className = "home-hero-text";

  const titleRow = document.createElement("div");
  titleRow.className = "home-title-row";

  const h1 = document.createElement("h1");
  h1.textContent = "glowink";

  const version = opts.version || "dev";
  const repoUrl = opts.repoUrl || "https://github.com/rudyorre/glowink";
  const preview = !isReleaseVersion(version);
  const versionLink = document.createElement("a");
  versionLink.className = `home-version-pill${preview ? " is-preview" : ""}`;
  versionLink.href = releaseHref(repoUrl, version);
  versionLink.target = "_blank";
  versionLink.rel = "noopener noreferrer";
  versionLink.title = preview
    ? `${version} (preview/dev build) — View on GitHub`
    : "View release notes on GitHub";
  versionLink.textContent = version;

  titleRow.append(h1, versionLink);

  const sub = document.createElement("p");
  sub.className = "home-subtitle";
  sub.textContent = `${opts.vaultName || "vault"} · ${opts.noteCount} notes indexed`;

  heroText.append(titleRow, sub);
  heroBrand.append(logo, heroText);

  const qsBtn = document.createElement("button");
  qsBtn.type = "button";
  qsBtn.className = "btn btn-primary home-primary-cta";
  qsBtn.innerHTML = `${icons.command}<span>${opts.withHotkey("Quick Switcher", "switcher:open")}</span>`;
  qsBtn.addEventListener("click", () => opts.onOpenSwitcher());

  hero.append(heroBrand, qsBtn);
  box.appendChild(hero);

  // Dedicated full-width Continue card so it never wraps awkwardly onto a second button row
  if (opts.lastNote && hasPathInTree(opts.tree, opts.lastNote)) {
    const lastPath = opts.lastNote;
    const base = lastPath.split("/").pop()?.replace(/\.md$/i, "") || lastPath;
    const slashIdx = lastPath.lastIndexOf("/");
    const folder = slashIdx > 0 ? lastPath.slice(0, slashIdx) : "";

    const resumeBtn = document.createElement("button");
    resumeBtn.type = "button";
    resumeBtn.className = "home-resume-btn";
    resumeBtn.title = lastPath;

    const resumeLeft = document.createElement("span");
    resumeLeft.className = "home-resume-left";
    const badge = document.createElement("span");
    badge.className = "home-resume-badge";
    badge.textContent = "Continue";
    const nameEl = document.createElement("span");
    nameEl.className = "home-resume-name";
    nameEl.textContent = base;
    resumeLeft.append(badge, nameEl);

    if (folder) {
      const dirEl = document.createElement("span");
      dirEl.className = "home-resume-dir";
      dirEl.textContent = folder;
      resumeLeft.appendChild(dirEl);
    }

    const arrowEl = document.createElement("span");
    arrowEl.className = "home-resume-arrow";
    arrowEl.textContent = "→";

    resumeBtn.append(resumeLeft, arrowEl);
    resumeBtn.addEventListener("click", () => {
      if (lastPath.toLowerCase().endsWith(".md")) {
        opts.onOpenNote(lastPath);
      } else {
        opts.onOpenAsset(lastPath);
      }
    });
    box.appendChild(resumeBtn);
  }

  // Evenly balanced action tile grid
  const actions = document.createElement("div");
  actions.className = "welcome-actions home-actions-grid";

  const makeActionTile = (label: string, iconHtml: string, onClick: () => void): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "home-action-tile";
    btn.innerHTML = `<span class="home-action-icon">${iconHtml}</span><span class="home-action-label">${label}</span>`;
    btn.addEventListener("click", onClick);
    return btn;
  };

  actions.append(
    makeActionTile("Today's Daily Note", icons.calendar, () => opts.onOpenDailyNote()),
    makeActionTile("New Note", icons.plus, () => opts.onNewNote()),
    makeActionTile("New Folder", icons.folderPlus, () => opts.onNewFolder()),
  );

  for (const extra of opts.extraActions ?? []) {
    actions.appendChild(makeActionTile(extra.label, extra.icon ?? icons.file, extra.onClick));
  }
  box.appendChild(actions);

  // Two-column Dashboard Grid: Recent Notes + What's New
  const grid = document.createElement("div");
  grid.className = "home-grid";

  // Left: Recent Notes
  const recentCard = document.createElement("section");
  recentCard.className = "home-section";
  const recentHead = document.createElement("div");
  recentHead.className = "home-section-head";
  const recentTitle = document.createElement("h2");
  recentTitle.textContent = "Recent Notes";
  recentHead.appendChild(recentTitle);
  recentCard.appendChild(recentHead);

  const recentNotes = [...scopeFilesToVault(opts.files, opts.activeVault)]
    .filter((f) => f.path.toLowerCase().endsWith(".md"))
    .sort((a, b) => Date.parse(b.mtime || "") - Date.parse(a.mtime || ""))
    .slice(0, 5);

  if (recentNotes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "home-empty";
    empty.textContent = "No notes yet. Create one to get started.";
    recentCard.appendChild(empty);
  } else {
    const list = document.createElement("div");
    list.className = "home-recent-list";
    for (const file of recentNotes) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "home-note-row";
      row.title = file.path;

      const nameWrap = document.createElement("div");
      nameWrap.className = "home-note-main";
      const nameEl = document.createElement("span");
      nameEl.className = "home-note-name";
      nameEl.textContent = file.basename || file.name.replace(/\.md$/i, "");
      nameWrap.appendChild(nameEl);

      const slashIdx = file.path.lastIndexOf("/");
      if (slashIdx > 0) {
        const dirEl = document.createElement("span");
        dirEl.className = "home-note-dir";
        dirEl.textContent = file.path.slice(0, slashIdx);
        nameWrap.appendChild(dirEl);
      }

      const timeEl = document.createElement("span");
      timeEl.className = "home-note-time";
      timeEl.textContent = formatShortAge(file.mtime);

      row.append(nameWrap, timeEl);
      row.addEventListener("click", () => opts.onOpenNote(file.path));
      list.appendChild(row);
    }
    recentCard.appendChild(list);
  }

  // Right: What's New (GitHub Releases)
  const changelogCard = document.createElement("section");
  changelogCard.className = "home-section";
  if (opts.changelogCache) {
    renderChangelogCard(changelogCard, repoUrl, opts.changelogCache, false);
  } else {
    renderChangelogCard(changelogCard, repoUrl, null, true);
    void opts.loadChangelog().then((data) => {
      if (changelogCard.isConnected) {
        renderChangelogCard(changelogCard, repoUrl, data, false);
      }
    });
  }

  grid.append(recentCard, changelogCard);

  // Subtle Keyboard Shortcut Strip
  const shortcuts = document.createElement("div");
  shortcuts.className = "home-shortcuts";
  const stripCmds: Array<[HotkeyCommandId, string]> = [
    ["switcher:open", "Switcher"],
    ["daily-notes", "Daily"],
    ["graph:open", "Graph"],
    ["app:toggle-left-sidebar", "Sidebar"],
    ["markdown:toggle-preview", "View"],
    ["app:open-settings", "Settings"],
  ];
  for (const [cmdId, label] of stripCmds) {
    const key = opts.hotkeyHint(cmdId);
    if (!key) continue;
    const item = document.createElement("span");
    item.className = "home-shortcut-item";
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    item.append(kbd, document.createTextNode(` ${label}`));
    shortcuts.appendChild(item);
  }

  box.append(grid, shortcuts);
  container.appendChild(box);
}
