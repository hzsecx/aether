# Aether Dependency Audit (Phase 00)

Date: 2026-12-19
Scope: `package.json`, JavaScript imports, frontend assets, external binaries, container image references, and tooling referenced by the master plan.
Method: static inspection plus read-only host checks. No installs were performed. No server or port 8787 activity.

## 1. package.json and Node runtime

`package.json` content verified:

- name `aether-jcode-ui`, version `0.1.0` (target release is v0.2.0; metadata not bumped).
- `"type": "module"`, `"private": true`.
- scripts: only `"start": "node server.mjs"`.
- engines: `"node": ">=20"`.
- No `dependencies`, `devDependencies`, `optionalDependencies`, or `bundleDependencies`.
- No `package-lock.json` and no `node_modules/` directory exist in the checkout.

Host runtime observed: Node `v24.18.0`, npm `10.8.1` installed. Node 24 satisfies the declared `>=20` engine. No other package manager or build toolchain is used by the application.

## 2. JavaScript imports (all Node built-ins)

`server.mjs:1-9`:

- `node:http`, `node:fs`, `node:os`, `node:path`, `node:zlib`, `node:crypto`, `node:child_process` (`spawn`), `node:url` (`fileURLToPath`).
- Local module: `./terminal-runtime.mjs`.

`terminal-runtime.mjs:9-11`:

- `node:crypto`, `node:fs`, `node:child_process` (`execFile`, `spawn`).

Frontend (`public/app.js`, `public/index.html`, `public/styles/*`):

- No bare specifiers, no CDN URLs, no external scripts, fonts, or icon packages found.
- `public/index.html` loads only `/app.js` as a module script and a local favicon data URI.
- CSS is local: `public/style.css` plus `public/styles/{tokens,base,components,layout,views}.css`.
- CSP set in `server.mjs:5033-5036` allows `default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`, `connect-src 'self'`, `font-src 'self' data:`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`. No `unsafe-eval` and no remote origins.

`tests/test-terminal-runtime.mjs:1-5` uses only `node:assert/strict`, `node:fs`, `node:os`, `node:path`, `node:events`, and the local `../terminal-runtime.mjs`. `tests/test-localization-az.mjs` uses Node built-ins and local files. Ad-hoc scripts under `data/` also appear to use Node built-ins and raw Chrome DevTools Protocol over local HTTP rather than Playwright.

## 3. External system dependencies

| Dependency | Required? | Current status | Evidence / notes |
|---|---|---|---|
| `jcode` binary (`JCODE_BIN`, default `jcode`) | Required for the agent runtime and server boot | Not re-verified in this audit | Spawned in `startAcp` (`server.mjs:846-865`); boot fails with exit 1 if `initialize` cannot complete (`server.mjs:5048-5059`). `docs/jcode-notes.md` records verified Jcode v1.10.0 on the earlier host. |
| Node.js >= 20 | Required | Present, v24.18.0 | `package.json` engine and host check. |
| Docker or Podman | Optional, off by default | **Not installed on this host** (`docker --version` and `podman --version` both missing) | Used only by optional one-shot terminal console (`terminal-runtime.mjs`). Default `AETHER_TERMINAL_RUNTIME=disabled` (`terminal-runtime.mjs:39-45`). Terminal container isolation is therefore blocked on this host. |
| Container image `node:22-bookworm-slim` (default) | Optional, only when terminal runtime enabled | Not present/pulled/verified | Mutable tag at `terminal-runtime.mjs:53`. No digest pin or scan evidence. |
| OS file manager opener (`explorer.exe`, `open`, `xdg-open`) | Optional, admin workspace reveal | Host dependent | Spawned detached at `server.mjs:4752-4764`. |
| `/bin/sh` inside terminal container | Only inside container image when enabled | Not verified | Used as container entry command at `terminal-runtime.mjs:122`; no host shell is spawned by Aether. |
| GitHub REST API / codeload endpoints | Remote service, optional depending on features | Not exercised live in this audit | `GITHUB_API_BASE` default `https://api.github.com`, `GITHUB_CODELOAD_BASE` default `https://codeload.github.com` (`server.mjs:18-19`). |

No local `git` binary is required at runtime; GitHub push uses REST API and repository snapshots use codeload zip download (`server.mjs:2115-2136`, `server.mjs:2607-2725`).

## 4. Tooling referenced by master plan vs repository/host

The shared master plan references many tools. Static checks show no installed or configured integration for them in this repository:

| Tool/category | Present in repo? | Evidence |
|---|---|---|
| PostgreSQL, `node-postgres`, Drizzle, Kysely | No | No package dependencies, no SQL/ORM files, no migration directory. PostgreSQL migration not started. |
| Valkey/Redis | No | No client code or dependency. In-memory Maps are used for limits/challenges. |
| Playwright / Playwright MCP | No npm package | Browser tests use raw Chrome DevTools Protocol scripts under `data/` (`cdp-helper.mjs`, `test-optionc-ui.mjs`, etc.) per `docs/ui/TEST_REPORT.md`. |
| axe-core | No | Accessibility checks in reports are custom DOM/token checks; `docs/ui/TEST_REPORT.md` explicitly says no axe-core/WAVE scan. |
| Semgrep, Gitleaks, Trivy, OSV Scanner, CodeQL, OWASP ZAP | No | No configs, workflows, or scripts found. No automated security scanning evidence. |
| Autocannon, k6 | No | No load test scripts/dependencies found. |
| Prometheus, Grafana, OpenTelemetry, Pino | No | Only a built-in `/api/system/metrics` endpoint (`server.mjs:1762-1832`, `server.mjs:3624-3627`). No external metrics/logging SDK. |
| gVisor, Firecracker, microVM | No | Not implemented. Terminal runtime uses plain Docker/Podman CLI flags. |
| Monaco Editor, CodeMirror, xterm.js, DOMPurify, Shiki, TanStack Virtual | No | No imports/assets found; editor is textarea-based, terminal is one-shot console, Markdown escapes locally. |
| Lucide Icons | No | Icons are inline SVG/local data URI. No icon package found. |
| GitHub Actions | No | No `.github/` workflow files observed. |

`data/` contains scripts referencing external browser profiles and mock GitHub, but these are test artifacts, not production dependencies.

## 5. Security and supply-chain assessment

Strengths:

- Zero npm dependency surface means no direct npm supply-chain risk, no transitive packages, no lockfile drift, and no `postinstall` scripts.
- Frontend is fully self-hosted and CSP restricts to same origin; no CDN compromise path.
- Container CLI environment is allowlisted in `buildCliEnv` (`terminal-runtime.mjs:127-149`), dropping GitHub/Aether secrets from the Docker/Podman subprocess.
- Node built-in crypto is used for hashing, HMAC, random tokens, and TOTP without third-party crypto packages.
- Zip handling is in-process with size limits and path checks (`server.mjs:271-380`).

Risks and gaps:

1. **Docker/Podman image tag is mutable** (`node:22-bookworm-slim`, `terminal-runtime.mjs:53`). Without digest pinning and image scanning, a changed upstream tag could alter sandbox behavior. Severity: P2 (only if terminal runtime is enabled). Recommendation: pin by digest, scan with Trivy in CI, document update process.
2. **Jcode binary and its ACP protocol are an external trust dependency.** Version is not checked at startup; `JCODE_BINARY` comes from env/PATH (`server.mjs:25`). If replaced or upgraded, behavior changes. Recommendation: verify minimum version/identity at boot where practical, pin deployment artifact, keep `JCODE_ACP_PROFILE` explicit, and keep `--no-selfdev` / telemetry off defaults. Severity: P2.
3. **Node runtime version drift.** Engine says `>=20` and host runs Node 24; no `.nvmrc` or pinned image for the server process in `deploy/`. Recommendation: pin LTS major in deployment docs/service and test on supported majors. Severity: P3.
4. **No browser automation dependency in repo** means tests depend on local Chrome/CDP setup and are not portable CI-ready. Recommendation: add a minimal dev-only test dependency or CI browser provisioning in FAZ 10, with lockfile, while keeping production zero dependencies. Severity: P3.
5. **Missing security tooling** (secret scanning, SAST, dependency scanning, container scanning) per master plan phases FAZ 10/11. Recommendation: add CI workflows that run language-appropriate scanners even with zero npm dependencies (gitleaks, semgrep, OSV for container/source as applicable, Trivy for images). Severity: P2 process gap.
6. **Node built-in HTTP server** has no reverse-proxy trust configuration and no request timeout tuning in app code; deployment depends on Nginx/systemd (`deploy/`). Recommendation: explicit server timeouts and proxy trust settings as noted in SECURITY_AUDIT S-06/S-09. Severity: P2.
7. **GitHub API and codeload are trusted remote dependencies.** If `GITHUB_API_BASE`/`GITHUB_CODELOAD_BASE` are overridden, all repo data and pushes trust that endpoint. Default is official GitHub; deployments should not override in production without review. Severity: P3 config note.
8. **OS commands spawned** (`explorer`, `open`, `xdg-open`, `docker`/`podman`, `jcode`) use `spawn`/`execFile` with argument arrays, not shell interpolation, which is good. The container receives user command as a single `/bin/sh -lc` argument inside the container, which is intended for command console but means container-side shell behavior is part of the surface (isolated by design). Severity: note.

## 6. Container image and sandbox dependency notes (blocked on host)

- Host lacks Docker and Podman, so `AETHER_TERMINAL_RUNTIME` cannot be exercised here. Status API should honestly report unavailable when configured but CLI missing (`terminal-runtime.mjs:199-253`).
- Defaults observed in `terminal-runtime.mjs`: mode `disabled`, image `node:22-bookworm-slim`, writable `false`, network `none`, timeout 30 s (max 120 s), output cap 256 KiB, memory 256 MB, cpus 0.5, pids 128, tmpfs 64 MB (`terminal-runtime.mjs:47-67`). Clamping is tested in `tests/test-terminal-runtime.mjs` but not re-run in this audit.
- Rootless runtime recommendation: prefer rootless Podman or hardened rootless Docker on Linux; do not mount host Docker socket into anything; keep container runtime disabled on Windows dev host.

## 7. Dependency audit status

- Production npm dependencies: **none**, verified.
- Lockfile: **none**, not needed while zero dependencies; would be required if any dependency is added.
- Direct known vulnerable packages: **not applicable** (no packages). No CVE scan was run against the Node runtime, Jcode binary, container image, or OS packages in this audit.
- License exposure: application code is self-contained; Node built-ins have Node license; Jcode is referenced as external MIT software (`README.md:139`), not vendored. Container image license/source not reviewed.
- Overall supply-chain rating for the current zero-dependency scope: low npm risk, moderate external-binary risk (Jcode, Docker/Podman image, Node runtime), with process gaps in CI scanning and digest pinning. Container isolation is blocked on this host and unverified.

## v0.2 first-slice update (2026-12-19)

- `package.json` version bumped to `0.2.0` for the development branch; still zero dependencies and no lockfile.
- New `src/security` and `src/runtime` modules use Node built-ins only (`node:fs`, `node:path`, `node:net`, `node:crypto` where applicable).
- New tests use `node:assert/strict`, `node:child_process`, `node:fs`, `node:os`, `node:path`, `node:url`, and built-in `fetch`/`WebSocket`; no new npm packages, container images, or external services were added.

## v0.2 multi-ACP dependency update (2026-12-19)

- `src/runtime/acp-manager.mjs` uses only Node built-ins (`node:child_process`, `node:crypto`, `node:fs`, `node:os`, `node:path`) and existing `src/runtime/env-policy.mjs`.
- `tests/fixtures/mock-acp.mjs` is a local Node script used as a fake ACP binary; no npm package or network service is required.
- Each isolated runtime seeds its own `JCODE_HOME` by copying only Jcode auth/config files from the host Jcode home. No container image or Docker/Podman dependency is added; the Jcode binary remains an external trusted dependency as noted in section 5.

## v0.2 MFA secret vault dependency update (2026-12-19)

- `src/auth/secret-vault.mjs` uses only Node built-ins (`node:crypto`, `node:fs`, `node:os`, `node:path`). Design borrows only cryptographic primitives available in Node >=20 (AES-256-GCM, scrypt-free random key material); no npm packages or lockfile were added.
- Key storage configuration supports environment variables and a key file outside `AETHER_DATA_DIR`; production deployments should treat `AETHER_ENCRYPTION_KEY` and `AETHER_ENCRYPTION_KEY_FILE` as secrets deliverable via systemd `EnvironmentFile` or root-only file.

## v0.2 webhook dedup dependency update (2026-12-19)

- `src/gateway/webhook-dedup.mjs` uses only Node built-ins (`node:crypto`, `node:fs`, `node:path`); persistence is a local JSON file with mode `600` atomic writes. No new npm packages or external services were added.
- Webhook dedup state is single-instance only; a multi-instance deployment will require a shared store such as PostgreSQL in a later phase.

## v0.2 CSRF module dependency update (2026-12-19)

- `src/security/csrf.mjs` uses only global `URL` and string parsing; no Node modules, npm packages or external services were added. `deploy/aether.env.example` documents one new optional variable, `AETHER_CSRF_STRICT`.

## v0.2 SSE replay dependency update (2026-12-19)

- `src/gateway/sse-events.mjs` uses only `JSON.stringify` and array operations; no Node modules, npm packages or external services were added. Replay history is bounded in memory (500 entries, 4 MiB) and is not persisted.

## v0.2 budget reservation dependency update (2026-12-19)

- `src/gateway/budget-reservations.mjs` uses only `node:crypto.randomUUID` and `Map`; no npm packages or external services were added. Reservation state is in memory and resets on restart.

## v0.2 container driver dependency update (2026-12-19)

- `src/runtime/container-driver.mjs` uses Node built-ins (`node:crypto`, `node:fs`, `node:path`, `node:child_process`) plus the existing `buildCliEnv` helper from `terminal-runtime.mjs`; no npm packages were added.
- Container isolation introduces an operator-provided image dependency that must include the `jcode` binary. The repository does not build or pin that image yet; use `--pull=never` (default) and digest pinning/scanning in deployment. Live Docker/Podman execution is blocked on this Windows host.

## v0.2 PostgreSQL tooling dependency update (2026-12-19)

- PostgreSQL is a new optional infrastructure dependency for FAZ 03; the schema avoids extensions (`pgcrypto`, `uuid-ossp`, `citext`) and requires only PostgreSQL plus `psql` for applying SQL. No npm PostgreSQL driver was added; zero-dependency runtime policy remains intact, and the driver decision for a future storage adapter is explicitly open.
- `tools/postgres-export.mjs` uses only Node built-ins (`node:fs`, `node:path`, `node:url`). Exported SQL files contain password hashes and encrypted MFA envelopes and must be treated as secrets (mode `600`, delete after migration).
