# glowink HTTP API Contract

All JSON responses use `Content-Type: application/json; charset=utf-8`.
Error responses return `{ "error": "<message>", "code"?: "<machine_code>", "retryAfterSec"?: <number> }`.
All vault paths are relative POSIX paths without a leading slash (e.g. `README.md`, `Projects/Architecture Design.md`).

Mutating endpoints (`PUT`, `POST`, `DELETE`) verify `Origin` / `Sec-Fetch-Site` when cookie-authenticated (CSRF protection).
All endpoints under `/api/*` EXCEPT `/api/health` and `/api/auth/*` require authentication whenever auth is enabled.
Callers may also authenticate with a scoped Bearer API token via `Authorization: Bearer <token>` (configured via `--tokens-file` / `GLOWINK_TOKENS_FILE`, generated with `glowink create-token`).

---

## Health & Auth

### `GET /api/health`
Unauthenticated liveness probe.
- `200`: `{ "ok": true }`

### `GET /api/auth/status`
Returns active session and enabled auth methods.
- `200`:
```json
{
  "authenticated": true,
  "authRequired": true,
  "user": { "email": "rudyorre@gmail.com", "method": "google" },
  "methods": { "google": true, "cloudflare": false, "pin": true, "token": false }
}
```
(`user` is `null` when unauthenticated; `method` is `"google" | "cloudflare" | "pin" | "token" | "none"`. `user` may include optional `name` and HTTPS `avatarUrl` when provided by Google OIDC or Cloudflare Access OIDC claims. For Bearer API tokens, `user` includes `name` and `scope: { access, allow?, deny?, respectFrontmatter }`.)

### Scoped Bearer API Tokens (`Authorization: Bearer <token>`)
Tokens are stored as `sha256$<hex>` hashes in a JSON file outside the vault (`{"tokens": [...]}` or `[...]`) and loaded with `--tokens-file` / `GLOWINK_TOKENS_FILE`:
- `access`: `"read"` (default; rejects `PUT`/`POST`/`DELETE` with `403` `insufficient_scope`) or `"read-write"`.
- `allow` / `deny`: POSIX path globs supporting `*`, `?`, and `**` (`deny` takes precedence over `allow`; empty `allow` permits all non-denied paths).
- `respectFrontmatter`: defaults to `true`, excluding notes whose YAML frontmatter sets `private: true` or `agent: false`.
- `expiresAt`: optional RFC3339 expiration timestamp.
- Scope enforcement applies uniformly across `/api/tree`, `/api/files`, `/api/search`, `/api/tags`, `/api/graph`, `/api/resolve`, `/api/note` (filtering `backlinks` and outgoing `links[].resolvedPath`), `/api/asset`, `/api/config`, and mutating note/folder/daily-note endpoints.
- Denied paths return `403` (`code: "forbidden"`); reading or deleting a frontmatter-opted-out note returns `404` (`code: "not_found"`) so opted-out notes cannot be enumerated.
- Bearer API tokens cannot mutate vault settings (`PUT /api/fonts`, `PUT /api/hotkeys`, `PUT /api/daily-note/config`, `PUT /api/git/config`) or run git operations (`POST /api/git/pull`, `POST /api/git/sync`; restricted tokens also receive `403` on `GET /api/git/status`).

### `GET /api/auth/google/login`
Redirects (`302`) to Google OIDC authorization URL using PKCE + state cookie. Optional `?next=/...` (relative path only).

### `GET /api/auth/google/callback`
Handles OAuth callback, verifies `state`, PKCE `code_verifier`, `id_token` / userinfo `email_verified === true`, and `email` in allowlist. Sets signed `HttpOnly; SameSite=Lax; Path=/` session cookie (`Secure` on HTTPS / forwarded HTTPS) and redirects to `/`.

### `POST /api/auth/pin`
- Request: `{ "pin": "..." }`
- `200`: `{ "ok": true }` (sets signed HttpOnly session cookie)
- `401`: `{ "error": "invalid passcode", "code": "invalid_pin" }`
- `429`: `{ "error": "too many attempts", "code": "rate_limited", "retryAfterSec": 60 }`

### `POST /api/auth/logout`
Clears session cookie.
- `200`: `{ "ok": true }`

---

## Vault Config & Tree

### `GET /api/config`
Reads `.obsidian/app.json`, `.obsidian/appearance.json`, `.obsidian/daily-notes.json`, `.obsidian/glowink-hotkeys.json`, and `.obsidian/glowink-git.json` plus server metadata.
- `200`:
```json
{
  "vaultName": "vault",
  "vimMode": true,
  "showLineNumber": true,
  "alwaysUpdateLinks": true,
  "accentColor": "#de38ff",
  "theme": "light",
  "interfaceFontFamily": "Source Code Pro",
  "textFontFamily": "",
  "monospaceFontFamily": "",
  "baseFontSize": 16,
  "fonts": [
    {
      "vault": "",
      "interfaceFontFamily": "Source Code Pro",
      "textFontFamily": "",
      "monospaceFontFamily": "",
      "baseFontSize": 16
    }
  ],
  "gitEnabled": true,
  "gitSync": {
    "autoSyncEnabled": false,
    "autoSyncIntervalMinutes": 1440
  },
  "version": "v0.2.0",
  "repoUrl": "https://github.com/rudyorre/glowink",
  "hotkeys": {
    "app:toggle-left-sidebar": [{ "modifiers": ["Mod"], "key": "\\" }]
  },
  "dailyNotes": [
    {
      "vault": "",
      "label": "vault",
      "enabled": true,
      "folder": "",
      "format": "YYYY-MM-DD",
      "template": "",
      "hasCustomConfig": false
    }
  ]
}
```

### `PUT /api/fonts`
Validates and atomically updates Obsidian's font keys (`interfaceFontFamily`, `textFontFamily`, `monospaceFontFamily`, `baseFontSize`) in `<vault>/.obsidian/appearance.json` (root vault `""` or any discovered nested sub-vault), preserving all unknown keys and CRLF line endings. Empty font strings and default `baseFontSize` (`16`) omit their keys cleanly.
- Body: `{ "vault": "", "interfaceFontFamily": "Source Code Pro", "textFontFamily": "", "monospaceFontFamily": "JetBrains Mono", "baseFontSize": 16 }`
- `200`: `{ "config": { ... }, "fonts": [ ... ] }`

### `PUT /api/hotkeys`
Validates and atomically updates `.obsidian/glowink-hotkeys.json` using Obsidian's `hotkeys.json` schema (`null` removes an override key; `[]` explicitly unbinds a command).
- Body: `{ "hotkeys": { "daily-notes": [{ "modifiers": ["Alt"], "key": "D" }] } }`
- `200`: `{ "hotkeys": { ... } }`

### `GET /api/changelog`
Fetches recent GitHub Releases for `rudyorre/glowink` (cached 1h in memory, graceful empty fallback if offline).
- `200`: `{ "repoUrl": "https://github.com/rudyorre/glowink", "releases": [{ "tag": "v0.2.0", "name": "v0.2.0", "publishedAt": "...", "url": "...", "highlights": ["..."] }] }`

### `GET /api/events`
Authenticated Server-Sent Events (`text/event-stream`) stream delivering real-time vault change notifications (`event: vault`).
- Emits an immediate `{"type":"connected"}` event on open, periodic `: ping` keepalives, and change events for both API mutations and external on-disk modifications:
  - `{"type":"note_updated","path":"Projects/Spec.md","etag":"sha256-..."}`
  - `{"type":"note_deleted","path":"Projects/Old.md"}`
  - `{"type":"note_renamed","from":"Old.md","to":"New.md"}`
  - `{"type":"vault_changed","updated":["..."],"deleted":["..."]}`
  - `{"type":"git_status"}` (not delivered to restricted scoped tokens)
- Events for scoped Bearer API tokens are filtered to paths and frontmatter permitted by the token's scope.

### `GET /api/tree`
Returns the directory tree of vault notes and viewable assets (excluding `.git`, `.obsidian`, `.trash`, `.DS_Store`, `node_modules`). Folders sorted first, then files case-insensitively.
- `200`:
```json
{
  "root": [
    {
      "name": "Projects",
      "path": "Projects",
      "type": "dir",
      "children": [
        { "name": "Architecture Design.md", "path": "Projects/Architecture Design.md", "type": "file", "ext": ".md", "size": 2607, "mtime": "2025-01-01T00:00:00Z" }
      ]
    }
  ],
  "noteCount": 127,
  "indexedAt": "2026-12-26T09:40:00Z"
}
```

---

## Notes & Folders

### `GET /api/note?path=<relpath>`
Reads a markdown note plus parsed metadata and backlinks.
- `200`:
```json
{
  "path": "README.md",
  "name": "README.md",
  "content": "# Overview\n...",
  "etag": "sha256-...",
  "mtime": "2026-12-26T09:40:00Z",
  "size": 520,
  "isExcalidraw": false,
  "frontmatter": {},
  "headings": [{ "level": 1, "text": "Overview", "line": 1 }],
  "blocks": [{ "id": "intro-block", "line": 4 }],
  "links": [
    { "raw": "[[Why Plain Text]]", "target": "Why Plain Text", "resolvedPath": "Why Plain Text.md", "heading": "", "alias": "", "embed": false }
  ],
  "backlinks": [
    { "path": "Other.md", "name": "Other.md", "context": "See [[README]] for details", "line": 12 }
  ],
  "unlinkedMentions": [
    { "path": "Notes.md", "name": "Notes.md", "line": 8, "start": 10, "end": 16, "matched": "README", "context": "Check the README for setup" }
  ],
  "tags": ["obsidian", "notes/workflow"]
}
```
- `404`: note not found; `400`: invalid/disallowed path.

### `PUT /api/note?path=<relpath>`
Creates or updates a markdown note atomically (preserving CRLF if the existing file used CRLF).
- Request: `{ "content": "...", "etag"?: "sha256-...", "force"?: false }`
- `200` (updated) / `201` (created):
```json
{ "path": "README.md", "etag": "sha256-...", "mtime": "2026-12-26T09:41:00Z", "size": 540 }
```
- `409` (when `etag` mismatches current file and `force` is false):
```json
{ "error": "note modified externally", "code": "conflict", "currentEtag": "sha256-...", "currentMtime": "2026-12-26T09:40:30Z" }
```

### `POST /api/note/append`
Atomically appends Markdown content to the end of a note or under a target ATX heading (preserving CRLF line endings and optionally verifying `etag`), or directly to today's daily note when `daily: true`.
- Query or body: `?path=<relpath>` or `path` in JSON body (mutually optional when `daily: true`).
- Request: `{ "path"?: "Projects/Log.md", "content": "- [ ] Item", "heading"?: "Tasks", "createIfMissing"?: false, "createHeading"?: false, "headingLevel"?: 2, "etag"?: "sha256-...", "daily"?: false, "vault"?: "Projects", "from"?: "...", "date"?: "2026-12-31", "time"?: "09:15" }`
- `200` (existing) / `201` (created):
```json
{ "path": "Projects/Log.md", "etag": "sha256-...", "mtime": "2026-12-31T23:00:00Z", "size": 580, "created": false, "headingCreated": false }
```
- `404`: note not found (`code: "not_found"`) or target heading not found when `createHeading` is false (`code: "heading_not_found"`).
- `409`: ETag mismatch (`code: "conflict"`, `currentEtag`, `currentMtime`).

### `POST /api/note/link-mention`
Converts a single unlinked plain-text mention of `targetPath` (or one of its aliases) on `line` of `sourcePath` into a shortest-path Obsidian `[[wikilink]]`, preserving CRLF line endings and skipping frontmatter, code blocks, inline code, comments, existing links, and tags.
- Request: `{ "sourcePath": "Notes.md", "targetPath": "README.md", "line": 8, "matched": "README", "start"?: 10 }`
- `200`: `{ "sourcePath": "Notes.md", "line": 8, "link": "[[README]]", "etag": "sha256-..." }`
- `409`: mention no longer exists on that line (`code: "mention_not_found"`) or concurrent edit (`code: "conflict"`).

### `POST /api/note/rename`
Renames or moves a note (or folder) within the vault. If `updateLinks` is omitted or `true`, updates `[[wikilinks]]` and `![[embeds]]` across vault markdown files referencing the moved note(s).
- Request: `{ "from": "Old.md", "to": "Folder/New.md", "updateLinks": true }`
- `200`: `{ "from": "Old.md", "to": "Folder/New.md", "updatedFiles": ["README.md"] }`

### `DELETE /api/note?path=<relpath>`
Moves the note or empty folder to `.trash/<timestamp>-<relpath>` inside the vault (preventing accidental data loss).
- `200`: `{ "deleted": "Old.md", "trashedTo": ".trash/20261226T094100Z/Old.md" }`

### `POST /api/folder`
Creates a folder (and parent folders).
- Request: `{ "path": "Projects/2026" }`
- `201`: `{ "path": "Projects/2026" }`

### `POST /api/daily-note`
Opens or creates today's daily note using the root vault or nested sub-vault's `.obsidian/daily-notes.json` (and optional `.obsidian/templates.json`). Existing notes are never overwritten.
- Request: `{ "vault"?: "Projects", "from"?: "Projects/Tickets/Foo.md", "date"?: "2026-12-30", "time"?: "09:15" }`
  - If `vault` is provided (including `""` for root), uses that vault/sub-vault; otherwise infers the deepest sub-vault ancestor from `from`.
- `200` (existing) / `201` (created): `{ "path": "Projects/Daily/2026/12/2026-12-30-Wednesday.md", "vault": "Projects", "created": true }`

### `PUT /api/daily-note/config`
Validates and atomically updates Obsidian's Daily Notes keys (`folder`, `format`, `template`) in `<vault>/.obsidian/daily-notes.json` (root vault `""` or any discovered nested sub-vault), preserving all unknown keys and CRLF line endings.
- Request: `{ "vault": "", "folder": "Daily", "format": "YYYY-MM-DD", "template": "Templates/Daily" }`
- `200`: `{ "config": { ... }, "dailyNotes": [ ... ] }`

---

## Assets (Images / Attachments)

### `GET /api/asset?path=<relpath>`
Serves non-markdown vault attachments (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.pdf`). SVG responses include `Content-Security-Policy: sandbox` to prevent script execution.

### `POST /api/asset?path=<relpath>`
Uploads raw binary body (max 15 MiB) for pasted images/attachments. Rejects dangerous paths and overwrites only if `?overwrite=1`.
- `201`: `{ "path": "attachments/paste-123.png", "size": 12345 }`

---

## Search, Quick Switcher, Tags & Resolution

### `GET /api/files?q=<query>`
Fast note list for Quick Switcher (`Cmd+K`) and `[[wikilink]]` autocomplete, ranked by filename/path/alias match.
- `200`:
```json
{
  "files": [
    { "path": "Why Plain Text.md", "name": "Why Plain Text.md", "basename": "Why Plain Text", "aliases": [], "mtime": "2025-01-01T00:00:00Z" }
  ]
}
```

### `GET /api/search?q=<query>&tag=<tag>&limit=<n>`
Full-text + filename + tag search across indexed markdown files (case-insensitive; supports multi-word AND queries and optional `tag` filter). Default `limit=50`.
- `200`:
```json
{
  "query": "obsidian",
  "results": [
    {
      "path": "README.md",
      "name": "README.md",
      "score": 100,
      "matches": [{ "line": 2, "text": "Why use Obsidian and Git?", "start": 8, "end": 16 }]
    }
  ]
}
```

### `GET /api/tags`
Lists all tags across the vault sorted by descending count.
- `200`: `{ "tags": [{ "tag": "work", "count": 5 }] }`

### `GET /api/graph`
Returns the vault's note-to-note link graph for Global Graph View (only resolved note-to-note wikilinks are emitted as edges; self-links and asset embeds are excluded, deduplicated per directed pair).
- `200`:
```json
{
  "nodes": [
    { "id": "README.md", "path": "README.md", "name": "README", "folder": "", "tags": ["obsidian"], "linkCount": 2 }
  ],
  "edges": [
    { "source": "README.md", "target": "Why Plain Text.md" }
  ]
}
```

### `GET /api/resolve?target=<target>&from=<currentNotePath>`
Resolves an Obsidian wikilink/embed target (`Why Plain Text`, `Projects/Architecture Design`, `image.png`) using Obsidian shortest-path + relative resolution rules.
- `200`: `{ "found": true, "path": "Why Plain Text.md", "candidates": ["Why Plain Text.md"] }`

---

## Git Sync

### `GET /api/git/status`
Lists branch state, pending files that `POST /api/git/sync` will stage (individual untracked files via `-uall`, excluding `.trash/` and `workspace*.json`), and server-side auto-sync runtime status.
- `200`:
```json
{
  "enabled": true,
  "branch": "master",
  "ahead": 0,
  "behind": 0,
  "changed": 2,
  "dirty": true,
  "files": ["M README.md", "?? New Note.md"],
  "changes": [
    { "path": "README.md", "status": "modified", "code": "M" },
    { "path": "New Note.md", "status": "untracked", "code": "??" }
  ],
  "lastCommit": "2026-12-20T12:00:00Z vault backup",
  "autoSync": {
    "enabled": true,
    "intervalMinutes": 1440,
    "lastSyncAt": "2027-01-01T00:00:00Z",
    "nextSyncAt": "2027-01-02T00:00:00Z"
  }
}
```

### `PUT /api/git/config`
Validates and atomically updates `.obsidian/glowink-git.json` (preserving unknown keys and CRLF line endings) and immediately reconfigures the server-side background auto-sync scheduler. When enabled, auto-sync periodically commits (`"glowink: auto-sync"`), pulls `--rebase --autostash`, and pushes whenever local changes or unpushed commits exist.
- Body: `{ "autoSyncEnabled": true, "autoSyncIntervalMinutes": 1440 }` (`autoSyncIntervalMinutes`: `5`–`10080`, `0` defaults to `1440` / daily)
- `200`: `{ "gitSync": { "autoSyncEnabled": true, "autoSyncIntervalMinutes": 1440 } }`
- `400`: invalid interval or git disabled for this vault (`code: "git_disabled"`).
- `403`: rejected for Bearer API tokens.

### `POST /api/git/pull`
Runs `git pull --rebase --autostash` in the vault and refreshes the in-memory index.
- `200`: `{ "ok": true, "output": "..." }`

### `POST /api/git/sync`
Stages changes (respecting `.gitignore`), commits if dirty (default message `"glowink: web edit"`), pulls `--rebase`, and pushes to remote. Serialized with a server-side mutex.
- Request: `{ "message"?: "edit notes" }`
- `200`: `{ "ok": true, "committed": true, "pushed": true, "output": "..." }`
