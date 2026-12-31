# glowink Agent Guide

Repository-specific rules for working on `glowink`.

## Verification & Build Gotchas

- Start new branches from `origin/main` (`git fetch origin && git checkout -b <branch> origin/main`) so work doesn't accidentally build on stale or already-merged local branches.
- Run both backend and frontend checks before pushing:
  ```bash
  go test -count=1 ./... && go vet ./...
  npm --prefix web run typecheck && npm --prefix web test && npm --prefix web run build
  ```
  Use `go test -race -count=1 ./...` when CGO/gcc is available (CI runs `-race`).
- `internal/ui/dist/index.html` is a checked-in stub. Always run `git checkout -- internal/ui/dist/index.html` after `npm --prefix web run build` so generated Vite asset hashes are not committed.
- Keep `docs/API_CONTRACT.md` in sync whenever HTTP API routes, request fields, or response schemas change.

## Obsidian Compatibility

- Preserve Obsidian compatibility across `.md` notes and `.obsidian/*.json` configs (see `docs/OBSIDIAN_SPEC.md` and `docs/API_CONTRACT.md`).
- When writing `.obsidian/*.json` files (e.g. `appearance.json`, `daily-notes.json`), write atomically, preserve all unknown keys, preserve existing CRLF line endings, and handle discovered nested sub-vaults alongside the root vault.

## Live Local Deploy (Dogfooding)

- After opening or updating a PR with code changes — and after cutting a release tag — if `systemctl --user is-active --quiet glowink` succeeds on this host, rebuild and restart the local service so changes can be tested live right away:
  ```bash
  VERSION=$(git describe --tags --always)
  npm --prefix web run build
  CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o bin/glowink ./cmd/glowink
  install -Dm755 bin/glowink ~/.local/bin/glowink
  git checkout -- internal/ui/dist/index.html
  systemctl --user restart glowink
  ```
- Verify `systemctl --user is-active glowink`, `~/.local/bin/glowink version`, and `curl -sf --retry 5 --retry-delay 1 --retry-connrefused http://127.0.0.1:8087/api/health`.

## Releases / Version Bumps

- Versions are driven by annotated SemVer git tags (`vX.Y.Z`) on `main`; no version-bump commit is needed.
- Use patch bumps (`vX.Y.(Z+1)`) for bug fixes, docs, and small UI polish; use minor bumps (`vX.(Y+1).0`) for larger new features.
- Fast-forward `main` to `origin/main`, create an annotated tag (`git tag -a vX.Y.Z -m "..."`), and push the tag (`git push origin vX.Y.Z`) to trigger `.github/workflows/release.yml`, then redeploy locally with `VERSION=vX.Y.Z` if `glowink.service` is active.
