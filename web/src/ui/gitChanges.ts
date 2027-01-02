import { icons } from "../icons";
import { isImagePath, isPdfPath } from "../markdown";
import type { GitFileChange, GitStatusResponse } from "../types";
import { bindVisualViewport } from "./modal";

export const DEFAULT_AUTO_SYNC_INTERVAL_MINUTES = 1440;

export const AUTO_SYNC_INTERVAL_PRESETS: ReadonlyArray<{
  minutes: number;
  label: string;
  shortLabel: string;
}> = [
  { minutes: 15, label: "Every 15 minutes", shortLabel: "Every 15m" },
  { minutes: 60, label: "Every hour", shortLabel: "Hourly" },
  { minutes: 360, label: "Every 6 hours", shortLabel: "Every 6h" },
  { minutes: 720, label: "Every 12 hours", shortLabel: "Every 12h" },
  { minutes: 1440, label: "Daily (every 24 hours)", shortLabel: "Daily" },
];

export function formatAutoSyncInterval(minutes: number, short = false): string {
  const preset = AUTO_SYNC_INTERVAL_PRESETS.find((p) => p.minutes === minutes);
  if (preset) return short ? preset.shortLabel : preset.label;
  if (minutes % 1440 === 0 && minutes >= 1440) {
    const days = minutes / 1440;
    return days === 1 ? "Daily" : `Every ${days} days`;
  }
  if (minutes % 60 === 0 && minutes >= 60) {
    const hours = minutes / 60;
    return hours === 1 ? (short ? "Hourly" : "Every hour") : `Every ${hours}h`;
  }
  return `Every ${minutes} min`;
}

export function formatSyncTimestamp(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function parseFallbackFiles(files: string[]): GitFileChange[] {
  return files
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(" ");
      const code = idx > 0 ? line.slice(0, idx) : "M";
      const rest = idx > 0 ? line.slice(idx + 1).trim() : line;
      const arrow = rest.indexOf(" -> ");
      const path = arrow >= 0 ? rest.slice(arrow + 4).trim() : rest;
      const oldPath = arrow >= 0 ? rest.slice(0, arrow).trim() : undefined;
      let status: GitFileChange["status"] = "modified";
      if (code === "??") status = "untracked";
      else if (code.includes("U") || code === "AA" || code === "DD") status = "unmerged";
      else if (code.includes("R")) status = "renamed";
      else if (code.includes("C")) status = "copied";
      else if (code.includes("D")) status = "deleted";
      else if (code.includes("A")) status = "added";
      return { path, oldPath, status, code };
    });
}

function badgeMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "untracked":
      return { label: "New", cls: "is-untracked" };
    case "added":
      return { label: "Added", cls: "is-added" };
    case "deleted":
      return { label: "Deleted", cls: "is-deleted" };
    case "renamed":
      return { label: "Renamed", cls: "is-renamed" };
    case "copied":
      return { label: "Copied", cls: "is-copied" };
    case "unmerged":
      return { label: "Conflict", cls: "is-unmerged" };
    default:
      return { label: "Modified", cls: "is-modified" };
  }
}

function isHiddenVaultPath(relPath: string): boolean {
  return relPath.split("/").some((seg) => seg.startsWith("."));
}

function openKindForChange(change: GitFileChange): "note" | "asset" | null {
  if (change.status === "deleted" || !change.path || isHiddenVaultPath(change.path)) {
    return null;
  }
  if (change.path.toLowerCase().endsWith(".md")) {
    return "note";
  }
  if (isImagePath(change.path) || isPdfPath(change.path)) {
    return "asset";
  }
  return null;
}

function parseLastCommit(raw: string): { time: string; message: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const sp = trimmed.indexOf(" ");
  if (sp <= 0) return { time: "", message: trimmed };
  const iso = trimmed.slice(0, sp);
  const message = trimmed.slice(sp + 1).trim();
  return {
    time: formatSyncTimestamp(iso),
    message,
  };
}

export interface GitChangesDialogOptions {
  initialStatus: GitStatusResponse;
  refreshStatus: () => Promise<GitStatusResponse>;
  onOpenNote: (path: string) => void;
  onOpenAsset: (path: string) => void;
  onGitSync: () => Promise<void>;
  onOpenSettings: () => void;
}

export function openGitChangesDialog(opts: GitChangesDialogOptions): Promise<void> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "modal git-changes-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Pending Git Changes");

    const head = document.createElement("div");
    head.className = "choice-header git-changes-header";

    const headText = document.createElement("div");
    headText.className = "choice-header-text";

    const titleRow = document.createElement("div");
    titleRow.className = "git-changes-title-row";

    const title = document.createElement("h3");
    title.className = "choice-title";
    title.textContent = "Git Changes";

    const branchChip = document.createElement("span");
    branchChip.className = "git-changes-branch-chip";

    titleRow.append(title, branchChip);

    const subtitle = document.createElement("p");
    subtitle.className = "choice-subtitle";

    headText.append(titleRow, subtitle);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.innerHTML = icons.close;

    head.append(headText, closeBtn);

    const autoSyncBar = document.createElement("div");
    autoSyncBar.className = "git-autosync-bar";

    const autoSyncInfo = document.createElement("div");
    autoSyncInfo.className = "git-autosync-info";

    const configBtn = document.createElement("button");
    configBtn.type = "button";
    configBtn.className = "btn btn-xs btn-secondary";
    configBtn.innerHTML = `${icons.settings}<span>Configure</span>`;

    autoSyncBar.append(autoSyncInfo, configBtn);

    const errorBanner = document.createElement("div");
    errorBanner.className = "git-autosync-error is-hidden";
    errorBanner.setAttribute("role", "alert");

    const list = document.createElement("div");
    list.className = "git-changes-list";

    const noteLine = document.createElement("div");
    noteLine.className = "git-changes-note";
    noteLine.textContent =
      "Files shown here will be staged and committed on Sync (excludes .trash/ and workspace*.json).";

    const footer = document.createElement("div");
    footer.className = "git-changes-footer";

    const lastCommitEl = document.createElement("span");
    lastCommitEl.className = "git-changes-last-commit";

    const footerActions = document.createElement("div");
    footerActions.className = "git-changes-actions";

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "btn btn-secondary";
    doneBtn.textContent = "Close";

    const syncBtn = document.createElement("button");
    syncBtn.type = "button";
    syncBtn.className = "btn btn-primary";
    syncBtn.innerHTML = `${icons.upload}<span>Sync now</span>`;

    footerActions.append(doneBtn, syncBtn);
    footer.append(lastCommitEl, footerActions);

    dialog.append(head, autoSyncBar, errorBanner, list, noteLine, footer);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const unbindViewport = bindVisualViewport(backdrop);
    let closed = false;
    let syncing = false;
    let currentStatus = opts.initialStatus;

    const finish = (afterClose?: () => void) => {
      if (closed) return;
      closed = true;
      unbindViewport();
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      afterClose?.();
      resolve();
    };

    const render = (st: GitStatusResponse) => {
      currentStatus = st;
      const changes =
        st.changes && st.changes.length > 0
          ? st.changes
          : parseFallbackFiles(st.files ?? []);

      branchChip.innerHTML = `${icons.gitBranch}<span></span>`;
      const branchLabel = branchChip.querySelector("span")!;
      const branchParts = [st.branch || "HEAD"];
      if (st.ahead > 0) branchParts.push(`↑${st.ahead}`);
      if (st.behind > 0) branchParts.push(`↓${st.behind}`);
      branchLabel.textContent = branchParts.join(" · ");

      if (changes.length > 0) {
        subtitle.textContent = `${changes.length} ${changes.length === 1 ? "file" : "files"} pending next sync`;
      } else if (st.ahead > 0) {
        subtitle.textContent = `Working tree clean · ${st.ahead} local ${st.ahead === 1 ? "commit" : "commits"} ready to push`;
      } else {
        subtitle.textContent = "Working tree clean";
      }

      // Auto-sync summary
      const auto = st.autoSync;
      autoSyncInfo.innerHTML = "";
      const autoTitle = document.createElement("span");
      autoTitle.className = "git-autosync-title";
      if (auto?.enabled) {
        autoTitle.textContent = `Auto-sync: ${formatAutoSyncInterval(auto.intervalMinutes, true)}`;
      } else {
        autoTitle.textContent = "Auto-sync: Off";
      }
      autoSyncInfo.appendChild(autoTitle);

      const metaParts: string[] = [];
      if (auto?.enabled && auto.nextSyncAt) {
        metaParts.push(`Next ${formatSyncTimestamp(auto.nextSyncAt)}`);
      }
      if (auto?.lastSyncAt) {
        metaParts.push(`Last ${formatSyncTimestamp(auto.lastSyncAt)}`);
      }
      if (metaParts.length > 0) {
        const autoMeta = document.createElement("span");
        autoMeta.className = "git-autosync-meta";
        autoMeta.textContent = metaParts.join(" · ");
        autoSyncInfo.appendChild(autoMeta);
      }

      if (auto?.lastError) {
        errorBanner.textContent = `Last auto-sync failed: ${auto.lastError}`;
        errorBanner.classList.remove("is-hidden");
      } else {
        errorBanner.textContent = "";
        errorBanner.classList.add("is-hidden");
      }

      // File list
      list.innerHTML = "";
      if (changes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "git-changes-empty";
        empty.textContent =
          st.ahead > 0
            ? `No uncommitted files. ${st.ahead} local ${st.ahead === 1 ? "commit is" : "commits are"} waiting to push.`
            : "All saved vault files are committed.";
        list.appendChild(empty);
      } else {
        for (const ch of changes) {
          const kind = openKindForChange(ch);
          const meta = badgeMeta(ch.status);

          const row = document.createElement(kind ? "button" : "div");
          if (row instanceof HTMLButtonElement) {
            row.type = "button";
            row.title = `Open ${ch.path}`;
            row.addEventListener("click", () => {
              finish(() => {
                if (kind === "note") opts.onOpenNote(ch.path);
                else opts.onOpenAsset(ch.path);
              });
            });
          }
          row.className = `git-change-row${kind ? " is-clickable" : ""}`;

          const badge = document.createElement("span");
          badge.className = `git-change-badge ${meta.cls}`;
          badge.textContent = meta.label;
          badge.title = `git status: ${ch.code}`;

          const pathWrap = document.createElement("span");
          pathWrap.className = "git-change-path-wrap";

          const slashIdx = ch.path.lastIndexOf("/");
          const fileName = slashIdx >= 0 ? ch.path.slice(slashIdx + 1) : ch.path;
          const folder = slashIdx >= 0 ? ch.path.slice(0, slashIdx) : "";

          const nameEl = document.createElement("span");
          nameEl.className = "git-change-name";
          nameEl.textContent = fileName;
          pathWrap.appendChild(nameEl);

          if (ch.oldPath) {
            const subEl = document.createElement("span");
            subEl.className = "git-change-dir";
            subEl.textContent = `${ch.oldPath} → ${ch.path}`;
            pathWrap.appendChild(subEl);
          } else if (folder) {
            const dirEl = document.createElement("span");
            dirEl.className = "git-change-dir";
            dirEl.textContent = folder;
            pathWrap.appendChild(dirEl);
          }

          row.append(badge, pathWrap);
          list.appendChild(row);
        }
      }

      const lastCommit = parseLastCommit(st.lastCommit || "");
      if (lastCommit) {
        lastCommitEl.textContent = lastCommit.time
          ? `Last commit: ${lastCommit.message} (${lastCommit.time})`
          : `Last commit: ${lastCommit.message}`;
        lastCommitEl.title = st.lastCommit;
      } else {
        lastCommitEl.textContent = "";
        lastCommitEl.title = "";
      }

      const hasWorkToSync = changes.length > 0 || st.ahead > 0;
      syncBtn.className = `btn ${hasWorkToSync ? "btn-primary" : "btn-secondary"}`;
      syncBtn.disabled = syncing;
      syncBtn.innerHTML = syncing
        ? `${icons.upload}<span>Syncing…</span>`
        : `${icons.upload}<span>Sync now</span>`;
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !syncing) {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
    };

    closeBtn.addEventListener("click", () => {
      if (!syncing) finish();
    });
    doneBtn.addEventListener("click", () => {
      if (!syncing) finish();
    });
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop && !syncing) {
        e.preventDefault();
        finish();
      }
    });
    configBtn.addEventListener("click", () => {
      if (!syncing) finish(opts.onOpenSettings);
    });
    syncBtn.addEventListener("click", async () => {
      if (syncing) return;
      syncing = true;
      render(currentStatus);
      try {
        await opts.onGitSync();
        if (!closed) {
          const fresh = await opts.refreshStatus().catch(() => currentStatus);
          if (!closed) {
            syncing = false;
            render(fresh);
          }
        }
      } catch {
        if (!closed) {
          syncing = false;
          render(currentStatus);
        }
      }
    });

    render(opts.initialStatus);
    window.addEventListener("keydown", onKey, true);
    closeBtn.focus({ preventScroll: true });

    // Quietly refresh status so the file list is always up to date.
    void opts
      .refreshStatus()
      .then((fresh) => {
        if (!closed && !syncing) {
          render(fresh);
        }
      })
      .catch(() => {});
  });
}
