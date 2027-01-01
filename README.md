<div align="center">

<img src="docs/logo-dark.svg#gh-dark-mode-only" height="44" alt="glowink" />
<img src="docs/logo-light.svg#gh-light-mode-only" height="44" alt="glowink" />

<p>
  Self-hosted, Obsidian-compatible web editor for your Markdown vault.<br />
  Zero lock-in, Git sync, Live Preview, and scoped agent access.
</p>

<p>
  <a href="https://github.com/rudyorre/glowink/releases/latest"><b>Download</b></a>
  &nbsp;·&nbsp;
  <a href="#quick-start">Quick Start</a>
  &nbsp;·&nbsp;
  <a href="#auth--hosting">Auth &amp; Hosting</a>
  &nbsp;·&nbsp;
  <a href="#agent--api-access">Agent API</a>
  &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

<img src="docs/preview-dark.svg#gh-dark-mode-only" width="820" alt="glowink web editor showing sidebar file tree, interactive frontmatter Properties card, Live Preview note with editable table, and Note Info drawer with Local Graph, Backlinks, and Unlinked Mentions" />
<img src="docs/preview-light.svg#gh-light-mode-only" width="820" alt="glowink web editor showing sidebar file tree, interactive frontmatter Properties card, Live Preview note with editable table, and Note Info drawer with Local Graph, Backlinks, and Unlinked Mentions" />

</div>

<br />

**glowink** opens your existing Obsidian vault folder in any browser—no proprietary database, no sync subscription, and full round-trip compatibility with desktop Obsidian and Git:

- **Obsidian-style Live Preview:** interactive frontmatter Properties card, inline-editable Markdown tables, `[[wikilinks]]` with resolved/unresolved styling and `alwaysUpdateLinks` renames, `#tags`, callouts, Excalidraw safe-view, Vim mode, and Source / Reading modes
- **Graph & discovery:** Quick Switcher, full-text & tag search, Global and Local Graph views, `#heading` and `#^block-id` anchor jumps, backlinks, and one-click **Unlinked Mentions** linking
- **Vault & Git compatibility:** reads and atomically updates `.obsidian/` configs (daily notes, fonts, hotkeys, nested sub-vaults), preserves CRLF line endings, soft-deletes to `.trash/`, and syncs cleanly with `obsidian-git`
- **Live sync & scoped agent API:** real-time updates when notes change on disk or over HTTP, section-safe `POST /api/note/append`, and scoped Bearer API tokens with path globs and `private: true` / `agent: false` frontmatter boundaries
- **Auth & themes:** Google Sign-In (direct OIDC or Cloudflare Access), rate-limited PIN, and 6 curated Light/Dark themes (`Glowink`, `Obsidian`, `Nord`, `Catppuccin`, `Solarized`, `Forest`)

> glowink is an independent open-source project and is not affiliated with or endorsed by Obsidian.

## Quick Start

Grab a prebuilt Linux binary (`glowink-linux-amd64` or `glowink-linux-arm64`) from [**Releases**](https://github.com/rudyorre/glowink/releases/latest), or [build from source](#development).

Point it at your vault on loopback:

```sh
glowink serve --vault ~/vault --addr 127.0.0.1:8087
```

Or require a rate-limited passcode/PIN:

```sh
PIN_HASH=$(glowink hash-pin <<< "your-passcode")
GLOWINK_PIN_HASH="$PIN_HASH" glowink serve --vault ~/vault --addr 127.0.0.1:8087
```

## Auth & Hosting

`glowink` fails closed whenever bound outside loopback or behind `--trust-proxy` without an auth method configured. Supported sign-in methods:

- **Cloudflare Access (recommended for remote access):** Google Sign-In at the edge with RS256 JWKS verification against your email allowlist
- **Google OIDC:** direct Authorization Code + PKCE login
- **Passcode / PIN:** `scrypt`-hashed PIN (`glowink hash-pin`) with per-IP and global exponential backoff

See the [**Auth & Hosting Guide**](docs/AUTH_AND_HOSTING.md) for systemd user service templates, Cloudflare Tunnel setup, and all `GLOWINK_*` environment variables.

## Agent & API Access

Grant AI agents, scripts, or shortcuts access to specific slices of your vault without exposing interactive cookies or private folders:

```sh
# Mint a read-write token scoped to Projects/ (excluding Projects/Secret/ and private: true notes)
glowink create-token \
  --name coding-agent \
  --access read-write \
  --allow "Projects/**" \
  --deny "Projects/Secret/**"
```

Add the emitted JSON entry to a JSON array (or `{"tokens": [...]}`) in `~/.config/glowink/tokens.json` (kept outside your vault) and pass `--tokens-file ~/.config/glowink/tokens.json` to `glowink serve`. Agents can then search, read, subscribe to live SSE events (`GET /api/events`), or append cleanly to a section or daily note:

```sh
curl -X POST http://127.0.0.1:8087/api/note/append \
  -H "Authorization: Bearer glk_..." \
  -H "Content-Type: application/json" \
  -d '{"daily":true,"heading":"Log","createHeading":true,"content":"- Shipped v0.5.0"}'
```

See [**API Contract**](docs/API_CONTRACT.md) for all endpoints and token scope rules.

## Documentation

- [**API Contract**](docs/API_CONTRACT.md) — HTTP endpoints, SSE stream, and scoped Bearer token rules
- [**Obsidian Format & Compatibility Spec**](docs/OBSIDIAN_SPEC.md) — OFM grammar, link resolution, ETag concurrency, and `.obsidian/` parity
- [**Auth & Hosting Guide**](docs/AUTH_AND_HOSTING.md) — systemd, Cloudflare Access, Google OIDC, and PIN setup
- [**Self-Hosted Alternatives Comparison**](docs/ALTERNATIVES.md) — tradeoffs vs. other self-hosted Markdown tools

## Development

`glowink` compiles to a single static Go binary (`CGO_ENABLED=0`) with the embedded TypeScript + CodeMirror 6 frontend and zero external database dependencies.

| Path | Description |
|---|---|
| `cmd/glowink/` | CLI entrypoint (`serve`, `hash-pin`, `create-token`, `version`) |
| `internal/vault/` | Atomic filesystem reads/writes, CRLF preservation, `.obsidian/` configs, link-updating renames, section append |
| `internal/index/` | In-memory full-text search, OFM parser, wikilink/block-ID resolver, graph, backlinks, and unlinked mentions |
| `internal/auth/` | Google OIDC, Cloudflare Access JWKS, scrypt PIN + rate limiter, scoped Bearer tokens, CSRF |
| `internal/api/` | HTTP API handlers, SSE event hub, and embedded SPA serving |
| `internal/git/` | Mutex-serialized `obsidian-git`-compatible status, pull, and sync |
| `web/` | TypeScript + Vite + CodeMirror 6 web editor |

Prerequisites: Go (see `go.mod`) and Node.js 22+.

```sh
make test                     # Go tests (-race) + frontend typecheck & Vitest
make build                    # Build web bundle and static bin/glowink binary
```

When running `npm --prefix web run build` directly, restore the checked-in stub with `git checkout -- internal/ui/dist/index.html` before committing.
