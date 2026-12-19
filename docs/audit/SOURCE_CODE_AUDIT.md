# Aether Source Code Audit (Phase 00)

Date: 2026-12-19
Target: Aether v0.2.0 Phase 00 audit documentation
Workspace audited: `C:\Users\user\jcode-alt-ui`
Audit mode: static source inspection only. No server was started or stopped. Port 8787 was not touched. No source, test, data, or config files were modified. Only `docs/audit/*.md` was written by the audit worker.

> **Implementation update (first v0.2 slice, 2026-12-19):** After the static audit, the first implementation slice added `src/security/filesystem-policy.mjs`, `src/runtime/env-policy.mjs`, `src/runtime/runtime-policy.mjs`, `src/security/proxy-trust.mjs`, five new tests under `tests/`, and wired them into `server.mjs`/`public/app.js`. `server.mjs` local ACL helpers were replaced by the central policy engine; permissions now accept optional `denyPaths`; runtime env is allowlisted; production multi-user boot fails closed without container isolation; proxy trust, setup token, body cap and session revocation were hardened. The `src/` directory now exists, so the baseline statement that there is no modular source layout is superseded. Remaining P0: shared Jcode process and container isolation (`S-01`, `S-03`).

## 1. Baseline and repository state

- The task brief names baseline `main` commit `e9c68b3` and development branch `aether-v0.2.0` at the same commit.
- This checkout has no `.git` directory (`git log` reports "not a git repository"). The commit SHA and branch state therefore could not be verified locally. This is an audit limitation, not a claim that the branch is wrong.
- `package.json` declares name `aether-jcode-ui`, version `0.1.0`, `"type": "module"`, Node engine `>=20`, and only `start: node server.mjs`. No dependencies or devDependencies. The target version is v0.2.0, but package metadata has not been bumped.
- Observed host: Windows x86_64, Node `v24.18.0`, npm `10.8.1` present. `docker` and `podman` are not installed. PostgreSQL is not installed or migrated (no database code exists).
- Repository root also contains three stray files: `ids.indexOf(x)!`, `x[1])`, and `{`. They are not referenced by the app. `.gitignore` excludes `node_modules/`, `data/`, logs, `.env`, `.env.*`, `*.pem`, `*.key`, OS junk. `data/` currently contains many test artifacts, screenshots, mock scripts, browser CDP profiles, and JSON runtime state. Because `data/` is ignored, this is workspace hygiene rather than tracked source, but the directory must not be shipped or backed up as production state blindly.

## 2. Measured source sizes

Counts measured on this checkout (not copied from older docs):

| File | Lines | Role |
|---|---:|---|
| `server.mjs` | 5071 | Entire HTTP gateway, auth, ACL, JSON storage, GitHub integration, ACP bridge |
| `terminal-runtime.mjs` | 359 | Optional Docker/Podman one-shot command sandbox |
| `public/app.js` | 7516 | Entire frontend state, ACP reducer, Markdown renderer, API/SSE client |
| `public/index.html` | 924 | Static app shell, views, modals, auth screen |
| `public/style.css` | present | Main stylesheet, with `public/styles/` layered CSS |
| `tests/test-terminal-runtime.mjs` | 359 | Zero-dependency mocked terminal runtime unit tests |
| `tests/test-localization-az.mjs` | present | Azerbaijani localization and syntax checks |
| `package.json` | 15 | Zero-dependency metadata and start script |

Existing docs mention 5072/7517/925 line counts from an earlier state; the current measured counts above differ by one or a few lines.

## 3. Architectural summary

Aether is a modular monolith in a single Node process with zero npm dependencies:

```
Browser (public/)
  -> HTTP JSON API + SSE (/api/events)
  -> server.mjs (http.createServer, handleApi, serveStatic)
  -> one global `jcode acp` child process over stdio JSON-RPC (startAcp/rpc)
  -> JSON files under AETHER_DATA_DIR
  -> optional one-shot Docker/Podman command containers (terminal-runtime.mjs)
  -> GitHub REST API and codeload (push, snapshots, branches, PRs, webhooks)
```

Primary code locations:

- Configuration and startup: `server.mjs:1-27`, `server.mjs:5048-5059`.
- Security headers and server dispatch: `server.mjs:5028-5046`.
- Workspace path policy and GitHub zip extraction: `server.mjs:55-181`, `server.mjs:191-380`.
- ACP process lifecycle and protocol handling: `server.mjs:798-991`.
- Multi-user JSON stores and helpers: `server.mjs:993-1970`.
- GitHub App/PAT helpers and REST push: `server.mjs:1972-2136`, `server.mjs:2601-2725`.
- Path ACL helpers: `server.mjs:2138-2214`.
- Workspace diff and snapshot helpers: `server.mjs:2216-2599`.
- HTTP API router: `server.mjs:2910-5026`.
- Terminal runtime: `terminal-runtime.mjs:15-359`.
- Frontend bootstrap, API wrapper, SSE, rendering: `public/app.js:278-336`, `public/app.js:1588`, `public/app.js:3494-3504`, `public/app.js:4288`.

## 4. Backend module map (server.mjs)

### 4.1 Configuration and storage

- `MULTI_USER` is an env switch (`AETHER_MULTI_USER=1/true/on/yes`), default off (`server.mjs:13`). Legacy mode treats every request as local admin (`localUser`, `server.mjs:1156-1158`).
- `DATA_DIR` defaults to `./data` (`server.mjs:14`). `HOST` defaults to `127.0.0.1`, `PORT` to `8787` (`server.mjs:16-17`).
- State is loaded into process memory arrays/objects at boot and rewritten as JSON: users, web sessions, projects, permissions, user workspaces, change requests, audit, settings, tasks, notifications, security events, usage (`server.mjs:998-1117`).
- Atomic writes: `writeJsonAtomic` uses temp file + rename and best-effort `0600` (`server.mjs:1062-1072`). Not all stores use it: `saveMeta` uses plain `fs.writeFileSync` (`server.mjs:38-40`), `saveRecentWorkspaces` uses plain write (`server.mjs:142-148`), and `rememberModelOptions` uses plain write (`server.mjs:404-414`).
- Additional storage: `sessions.json` (session index), `workspaces.json` (recent workspaces), `model-options.json`, `permissions.json` (path ACL write allowlist), `user-workspaces.json`, `change-requests/` immutable snapshot files, `workspaces-meta/` baseline manifests, `repos/` base snapshots (`server.mjs:15`, `server.mjs:56`, `server.mjs:396`, `server.mjs:1000-1012`).

### 4.2 Authentication, MFA, sessions

- Password hashing: `scryptSync` with random 16-byte salt and 64-byte output (`hashPassword`/`verifyPassword`, `server.mjs:1159-1179`). Constant-time compare via `timingSafeEqual`.
- Cookie: `aether_session`, HttpOnly, SameSite=Lax, Path=/, optional Secure via `AETHER_COOKIE_SECURE` or `x-forwarded-proto: https` (`cookieAttrs`, `server.mjs:1863-1869`; `startWebSession`, `server.mjs:1874-1891`).
- Web session storage stores SHA-256 token hash only, idle timeout 30 min, absolute 12 h (`server.mjs:1018-1019`, `authenticate`, `server.mjs:1903-1921`).
- Login rate limit: 10 failed attempts per IP+username per 5 min, in-memory (`server.mjs:1020-1022`, `server.mjs:3003-3024`).
- MFA: RFC 6238 style TOTP, SHA1, 6 digits, 30 s period, replay protection through `mfaLastStep`, 5 min challenge TTL, max 5 challenge attempts (`server.mjs:1464-1541`, `server.mjs:3029-3103`). Secret stored in `users.json` as base32 text.
- First-run setup endpoint creates the first admin when `MULTI_USER` and `users.length === 0` (`server.mjs:2971-3002`). Env bootstrap admin is created at boot only when users are empty and `AETHER_ADMIN_PASSWORD` is set (`initMultiUserState`, `server.mjs:1951-1970`).

### 4.3 ACP runtime

- `startAcp()` spawns exactly one global `jcode` child: `jcode --no-update [--no-selfdev] acp -C <WORKSPACE>` (`server.mjs:846-865`). There is no per-user or per-workspace process.
- Child env inherits `process.env`, forces `JCODE_NO_AUTO_UPDATE=1`, `JCODE_ACP_PROFILE=extended`, disables telemetry unless opted in, and deletes only `GITHUB_TOKEN` and `AETHER_ADMIN_PASSWORD` (`server.mjs:850-860`).
- JSON-RPC over NDJSON stdio: `rpc()` assigns global request ids and pending map entries with no timeout (`server.mjs:837-844`, `server.mjs:964-975`). `handleAcpMessage` handles responses, `session/update`, and `_jcode/server_event`, then broadcasts to SSE clients (`server.mjs:917-957`).
- `boot()` calls `initialize` once; on child exit or spawn error, pending RPCs reject, `childReady=false`, and an `acp_exit` event is broadcast. There is no automatic restart/reconnect (`server.mjs:875-915`, `server.mjs:977-990`).
- ACP methods actually called by Aether: `initialize`, `session/new`, `session/load`, `session/prompt`, `session/set_config_option`, `session/fork`, `session/close`, and `session/cancel` notification (`server.mjs:383`, `server.mjs:781`, `server.mjs:979`, `server.mjs:4843`, `server.mjs:4902`, `server.mjs:4924`, `server.mjs:4949`, `server.mjs:4962`, `server.mjs:4973`, `server.mjs:5017`).

### 4.4 Multi-user authorization model

- Roles currently: `admin` and `developer` only (`server.mjs:3209-3210`, `server.mjs:3248-3249`). Admin bypasses project access and ACL (`server.mjs:2189-2203`).
- Project access for developers requires a `permissions.json` entry for that project (`canAccessProject`, `server.mjs:2200-2203`).
- Path ACL uses per-project per-user glob patterns as a write allowlist. Pattern validation rejects absolute paths, `..`, empty segments, NUL (`server.mjs:2142-2153`). Matching supports `*`, `**`, `?` (`server.mjs:2154-2185`). Pattern without glob matches exact path or prefix.
- Write ACL is enforced on workspace file PUT/DELETE/revert (`server.mjs:4000-4002`, `server.mjs:4027-4029`, `server.mjs:4050-4052`), on diff `unauthorized` reporting (`server.mjs:2568-2573`), and on change-request submit (`server.mjs:4194-4200`).
- Workspace file GET does not check `isPathAllowed`; any developer with project access can read any non-ignored, non-`.git`, non-symlink file in their private workspace copy (`server.mjs:3966-3995`). Directory listings also omit per-path read policy (`server.mjs:3903-3960`). This matches the known current fact.
- `denyPaths` or explicit deny precedence does not exist yet.
- File API rejects absolute paths, `..`, `.git`, ignored dirs (`IGNORED_DIRS`: `.git`, `node_modules`, `.next`, `dist`, `build`, `__pycache__`, `.venv`, `venv`), and symlinks by `lstat` plus `realpath` containment (`server.mjs:1024`, `normalizeWorkspaceRelPath`, `server.mjs:2377-2394`; `resolveWorkspaceFsPath`, `server.mjs:2395-2427`).
- `AETHER_TERMINAL_WRITABLE=1` mounts the whole user workspace read-write into the terminal container, bypassing per-path write ACL inside that container (documented in `deploy/aether.env.example` and `deploy/README.md`; implemented at `terminal-runtime.mjs:83`, `terminal-runtime.mjs:122`). Change-request submit still rejects unauthorized paths.

### 4.5 Change requests and GitHub push

- Workspace diff compares current workspace to a baseline manifest (`computeWorkspaceDiff`, `server.mjs:2520-2574`). Change submit stores an immutable snapshot under `data/change-requests/<id>.json` with old/new base64 content and a SHA-256 `diffHash` over path/status/old/new hashes (`server.mjs:4204-4250`).
- Approval/rejection are separate admin actions. State values observed: `pending`, `approved`, `rejected`, `pushed`, `push_failed` (`server.mjs:4314-4418`). There is no fuller state machine or validation-report binding yet.
- Push is done through GitHub REST API, no local `git`: resolve head ref, compare for conflicts, create blobs/tree/commit, create/update branch `aether/<user>/<cr-id>`, create or find pull request (`pushChangeRequest`, `server.mjs:2607-2725`). Push verifies snapshot id and recomputed `diffHash` before sending (`server.mjs:4370-4374`).
- GitHub auth supports PAT via `GITHUB_TOKEN` or GitHub App JWT plus cached installation token (`server.mjs:1972-2104`).
- Public webhook `POST /api/github/webhook` verifies raw body HMAC-SHA256 in constant time, handles `ping` and `pull_request` updates, and records notifications/audit (`server.mjs:2730-2830`). Replay delivery deduplication is not implemented.

### 4.6 Frontend (public/)

- `public/index.html`: static shell with `lang="az"`, auth screen (`#auth-screen`, line 459), admin modal (`#admin-modal`, line 533), and module script `/app.js` (line 18). No external scripts, fonts, or CDN references were found.
- `public/app.js`: single large vanilla ES module. Contains `escapeHtml` (`app.js:278`), local Markdown renderer (`app.js:304`), Azerbaijani server-error map `SERVER_ERROR_AZ` (`app.js:1343`) and `translateServerError` (`app.js:1444`), API wrapper `api()` (`app.js:1588`), EventSource connection `connectEvents()` (`app.js:3494`, `new EventSource("/api/events")` at line 3504), and `boot()` (`app.js:4288`).
- Most dynamic HTML interpolations observed use `escapeHtml` or attribute-safe escaping. No `WebSocket`, `xterm`, `Monaco`, `CodeMirror`, or `DOMPurify` usage was found (the editor is a textarea-based editor).
- SSE client has no `Last-Event-ID`/sequence replay logic. Frontend auth relies on server HttpOnly cookie; localStorage is used only for UI preferences, pinned sessions, titles, drafts, and palette recent entries according to code inspection and existing `docs/ui/SECURITY_REVIEW.md`.

## 5. Tests, deploy, and docs inventory

- `tests/`: `test-terminal-runtime.mjs` (mock Docker/Podman CLI tests), `test-localization-az.mjs` (Azerbaijani labels, IDs, syntax checks).
- `data/`: many ad-hoc test runners and QA artifacts, including `test-multiuser-api.mjs`, `test-optionc-api.mjs`, `test-deploy-modes.mjs`, `test-multiuser-e2e.mjs`, `test-optionc-ui.mjs`, mock GitHub server, CDP helper, reports, screenshots, and browser profile directories. These are not wired into `package.json` scripts and are mixed with runtime state in the default `data/` directory.
- `deploy/`: `aether.env.example`, `aether.service` (systemd hardening, `NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/aether`), `nginx-aether.conf` (TLS proxy, SSE no-buffering), `README.md` (VPS setup, backup, security notes).
- `docs/`: `multiuser-api.md`, `workspace-api.md`, `jcode-notes.md`, `platforms.md`, `enterprise-gap.md`, `backend-optionc-implementation.md`, `ui-ux-plan.md`, `ui-ux-enterprise-contract.md`, and `docs/ui/*` reports.
- Existing `docs/ui/TEST_REPORT.md` records prior QA results (for example terminal runtime 9/9, multi-user API 41/41, Option C API 28/28, browser suites). Those suites were not re-run during this audit because starting/stopping servers was prohibited. They are cited as prior records, not as current audit verification.

## 6. Verified facts vs limitations

Verified by reading the source on this machine:

- Zero npm dependencies in `package.json`; Node >=20 engine; host Node v24.18.0.
- Single global Jcode ACP child spawned by `startAcp()` in `server.mjs`.
- JSON-file storage under `AETHER_DATA_DIR` (default `data/`), atomic writer for most stores, plain writes for a few files.
- Path ACL currently acts as a write allowlist from per-project `permissions.json`; developer file reads are not path-restricted beyond ignored dirs, `.git`, and symlink checks; no `denyPaths`.
- Terminal runtime is optional and defaults to disabled; Docker/Podman are absent on this host, so real container execution could not be verified here.
- Azerbaijani interface strings and localization tests are present and preserved in the source.
- PostgreSQL migration has not started; no SQL, ORM, or database driver code exists.

Not verified or not claimed:

- Git baseline commit and branch identity (no `.git` directory).
- Live ACP prompt/provider streaming, real GitHub API/App flows, real TOTP device or authenticator app, real Docker/Podman execution, automated security scanning tools, Playwright/axe/load tests.
- Any fix or test result not directly supported by source reading or prior documented reports.

## v0.2 multi-ACP runtime update (2026-12-19)

- Added `src/runtime/acp-manager.mjs` (zero dependencies): manages one Jcode ACP child per workspace/owner key in multi-user mode plus one shared default runtime for legacy mode. Owns runtime map, per-runtime pending request maps, stdout line framing with 8 MiB cap, stdin backpressure with 4 MiB cap, request/prompt timeouts, kill/reject cleanup, runtime status counts, `notifySession`, and `stopAll`.
- Removed the global `child`, `pending`, `stdoutBuf`, `startAcp()`, `handleAcpMessage()` and `sendRaw()` path from `server.mjs`. `server.mjs` now creates the manager with `createAcpManager`, supplies `handleAcpNotification` and `handleAcpExit`, and calls `bootDefault()` during `boot()` and `stopAll()` during `shutdown()`.
- `createSessionForCwd` requests an isolated runtime when `MULTI_USER` and session metadata has an owner id; isolated runtime homes live under `DATA_DIR/runtime-homes/<hash>/jcode-home` and are seeded only with Jcode auth/config files. Session metadata stores `jcodeHome`; `readJcodeSession` reads from that home; `session/load`, `session/config`, `session/fork` and `session/cancel` route to the session runtime. Fork preserves owner/project/workspace metadata and records the fork session `jcodeHome`.
- Added `tests/fixtures/mock-acp.mjs` (NDJSON ACP fixture) and `tests/test-v02-acp-manager.mjs` (9 checks). Extended `tests/test-v02-filesystem-api.mjs` with real Jcode isolated runtime creation through the HTTP API (9 checks total).
- Limits: same OS user, no container/namespace/cgroup isolation; no per-workspace OS ACL; legacy sessions without metadata still resolve transcripts from the default Jcode home; no live provider streaming assertion in tests.

## v0.2 MFA secret vault update (2026-12-19)

- Added `src/auth/secret-vault.mjs` (zero dependencies): AES-256-GCM encrypt/decrypt/migrate, envelope `aeg1:<kid>:<iv>:<tag>:<ciphertext>`, key parsing (base64/base64url/64 hex), key-id validation, optional `AETHER_ENCRYPTION_KEYS` rotation map, `AETHER_ENCRYPTION_KEY_FILE`, rejection of key files inside `AETHER_DATA_DIR`, production fail-closed configuration and development auto-key at `~/.aether/encryption.key` (mode 600, outside data dir).
- `server.mjs` creates `secretVault` at boot, migrates plaintext `users.json` `mfaSecret` values to encrypted envelopes, stores encrypted values on `mfa/enable`, decrypts for challenge login and disable, refuses MFA setup/enable with 503 when unconfigured, and calls `assertSecretVaultPolicy()` in `boot()` (invalid env key or existing MFA users without key fail boot; production never auto-generates a key).
- `decryptUserMfaSecret` migrates legacy/rotated secrets without logging them; undecryptable secrets return null and fail MFA closed. User serializers never expose `mfaSecret`.
- Added tests: `tests/test-v02-secret-vault.mjs` (6), `tests/test-v02-mfa-vault-api.mjs` (5). `deploy/aether.env.example` documents key configuration and rotation. `public/app.js` maps the new error string.
- Limits: same-UID agent isolation depends on deployment/container separation; no KMS, backup encryption procedure, Argon2id, recovery codes or step-up authentication.

## v0.2 webhook dedup and auth throttle update (2026-12-19)

- Added `src/gateway/webhook-dedup.mjs`: persistent delivery tracker with `deriveDeliveryId`, TTL/entry trimming, atomic `600` writes, duplicate detection, `forget` and `sweep`.
- `server.mjs` creates `webhookDeliveries` from `DATA_DIR/webhook-deliveries.json`; `handleGithubWebhook` verifies HMAC, returns early on duplicate delivery id, and returns `unchanged:true` without duplicate notifications when PR state does not change. Webhook responses keep status 200 and add `duplicate`/`unchanged` flags.
- Added `dummyPasswordCheck` to equalize unknown-user login cost, plus `pruneLoginAttempts`/`pruneMfaChallenges` helpers, a 60 second unref sweep timer, insertion-time caps (5000 entries) and expired-entry cleanup for both auth maps.
- Added `tests/test-v02-webhook-dedup.mjs` (7 checks).
- Limits: dedup store is local to one data dir; replay after TTL or across instances is possible; no timestamped signature scheme; auth throttle still resets on restart; no timing distribution test.

## v0.2 strict CSRF update (2026-12-19)

- Added `src/security/csrf.mjs`: `createCsrfPolicy({multiUser, strict, production})` evaluates safe methods, `Origin`, `Referer`, `Sec-Fetch-Site`, `x-forwarded-host`/`host` and strict missing-evidence rejection; `isCsrfStrictConfigured` parses `AETHER_CSRF_STRICT`.
- `server.mjs` creates `csrfPolicy` at startup and replaces the inline Origin check in `handleApi` with `csrfPolicy.evaluate({method, headers})`; denied requests return 403 `{error: "invalid origin"}`. The GitHub webhook remains before the CSRF check.
- Added `tests/test-v02-csrf.mjs` (3 checks). `deploy/aether.env.example` documents `AETHER_CSRF_STRICT=1`.
- Limits: no CSRF token/double-submit; strict mode requires browser same-origin evidence; production legacy and non-strict dev behavior unchanged.

## v0.2 SSE scoping and replay update (2026-12-19)

- Added `src/gateway/sse-events.mjs`: `createEventHistory` (sequence ids, count/byte caps, replay/reset modes), `isSseEventAllowed` (adminOnly, userId/userIds, includeAdmins, session owner rules), `sanitizeSseOptions`, `formatSseFrame`.
- `server.mjs` `broadcast(payload, options)` records every event in `sseHistory`, emits `id:` frames, applies centralized allowed checks for live clients, and returns the sequence id. SSE frames for notifications/system events now carry ids; `/api/events` handles `Last-Event-ID`/`lastEventId` and writes `events_reset` or replayed frames.
- Scoped call sites: `change_request_updated` (`userIds:[owner], includeAdmins`), isolated `acp_exit` (`userIds:[owner], includeAdmins`), `agent_request` (session-scoped or adminOnly), `ready` workspace hidden in multi-user mode. `acp-manager` `onExit` now includes `ownerId` and `isolated`.
- `public/app.js` handles `events_reset` by calling `refreshState`, `loadChangeRequestSummary`, `loadNotifications` and `refreshChangesIfOpen`.
- Added `tests/test-v02-sse-replay.mjs` (3 checks).
- Limits: history is in-memory only, reset does not replay transcripts, no shared multi-instance bus, no typed visibility enum.

## v0.2 prompt budget reservation update (2026-12-19)

- Added `src/gateway/budget-reservations.mjs`: `createBudgetReservations({ttlMs, maxTotal, now})` with `reserve`, `release`, `reservedFor`, `countFor`, `sweep`, `size`, `entries`.
- `server.mjs` defines `PROMPT_RESERVATION_TOKENS` (default 1000), `PROMPT_RESERVATION_TTL_MS` (default 30 minutes) and `budgetReservations`; the prompt route rejects with 402 when `totalTokens + reservedTokens >= aiMonthlyTokenLimit`, reserves tokens for users with active token/cost limits, and releases on `.then`, `.catch` and synchronous `rpc()` failure.
- Added `tests/test-v02-budget-reservations.mjs` (3 checks).
- Limits: fixed estimate, no cost reservation, no concurrency limit/queue, in-memory state resets on restart.

## v0.2 container isolation driver update (2026-12-19)

- Added `src/runtime/container-driver.mjs`: `getContainerDriverConfig`, `buildContainerArgs`, `buildContainerCliEnv`, `containerEnvKeys`, `createContainerDriver` (spawnSpec/spawnAcp/probe/cleanup/containerNames). Uses `buildCliEnv` from `terminal-runtime.mjs`; no new npm dependencies.
- `src/runtime/runtime-policy.mjs` imports `getContainerDriverConfig`, reports `containerImplemented: true` and `containerConfigured`, requires `AETHER_ACP_CONTAINER_IMAGE` when `AETHER_RUNTIME_ISOLATION=container`, and keeps `requiresContainer` fail-closed in production multi-user.
- `src/runtime/acp-manager.mjs` accepts `containerDriver`, uses `driver.spawnSpec` + `spawn` in container mode (instead of direct `jcode` spawn), tracks `runtime.containerName`, and calls `driver.cleanup(name)` from `cleanupRuntime` and `stopAll`.
- `server.mjs` creates the driver when runtime policy isolation is `container` and passes it to `createAcpManager`.
- Added `tests/test-v02-container-driver.mjs` (5 checks). `tests/test-v02-runtime-policy.mjs` updated (4 checks).
- Limits: live Docker/Podman execution and image contents unverified on Windows; default seccomp profile; no egress proxy; `bridge` weakens network isolation.

## v0.2 PostgreSQL schema and exporter update (2026-12-19)

- Added `deploy/postgres/schema.sql`: tables for users, web_sessions, projects, permissions, user_workspaces, change_requests, tasks, notifications, audit_log, security_events, usage_records, session_meta, webhook_deliveries, user_settings, system_settings, recent_workspaces, plus schema_migrations; indexes and check constraints included.
- Added `tools/postgres-export.mjs`: zero-dependency exporter with `sqlString/sqlBool/sqlNumber/sqlInt/sqlJson/sqlArray/sqlTimestamp`, `exportPostgresMigration({dataDir, includeSchema})`, CLI `--data --out --with-schema`; emits transaction-wrapped `INSERT ... ON CONFLICT DO NOTHING` statements, count/warning summary to stderr, mode `600` output file.
- Added `deploy/postgres/README.md` runbook and `docs/audit/POSTGRESQL_DESIGN.md`. Server code and JSON stores were not changed.
- Added `tests/test-v02-postgres-export.mjs` (5 checks). `data/gh-push.mjs` now includes the `tools` directory.
- Limits: exporter/SQL not executed on PostgreSQL; no storage adapter, query layer or runtime cutover; `raw jsonb` columns retain source documents for fidelity.

## v0.2 MFA recovery codes update (2026-12-19)

- Added `src/auth/recovery-codes.mjs`: `generateRecoveryCodes`, `normalizeRecoveryCode`, `hashRecoveryCodes`, `consumeRecoveryCode`, `countUnusedRecoveryCodes`; salted scrypt hashes, constant-time comparison, single-use `usedAt` marking.
- `server.mjs`: user defaults/migration add `mfaRecoveryCodes`; `authUserSummary` exposes `mfaRecoveryCodesRemaining`; MFA enable generates and stores hashes and returns plaintext codes once; challenge login falls back to recovery code and records `recoveryCode: true`; disable and admin MFA reset clear records; new users initialize an empty list.
- Frontend: `public/index.html` MFA login accepts recovery code input and adds `#mfa-recovery-box`; `public/app.js` validates both formats, displays codes once after activation, shows remaining count, and clears the panel on disable/setup/logout; `public/styles/views.css` styles `.mfa-recovery-codes`.
- Added `tests/test-v02-recovery-codes.mjs` (4 checks).
- Limits: no code regeneration endpoint/UI; existing MFA users must re-enroll; recovery codes are not accepted for MFA disable or step-up; no Argon2id.

## v0.2 admin MFA enforcement update (2026-12-19)

- Added `src/auth/admin-mfa.mjs` with `isAdminMfaRequired`, `isAdminMfaBlocked` and `isAdminMfaGuardedRequest` (privileged path matrix).
- `server.mjs`: imports the policy; after authentication gates guarded requests for admins without MFA with `403 ADMIN_MFA_REQUIRED`; `GET /api/auth/status` adds `adminMfaRequired`; `public/app.js` adds Azerbaijani translation for the error; `deploy/aether.env.example` documents `AETHER_REQUIRE_ADMIN_MFA`.
- Added `tests/test-v02-admin-mfa.mjs` (3 checks).
- Limits: route-path policy rather than centralized authorization engine; no step-up; no enrollment wizard/grace period.

## v0.2 recovery code regeneration update (2026-12-19)

- `server.mjs`: added `POST /api/auth/mfa/recovery-codes/regenerate` before the MFA setup/enable/disable handler, requiring password and replay-protected TOTP, replacing hashes, returning new codes once, updating `mfaLastStep`, and writing audit/security events.
- `public/index.html` adds `#mfa-regenerate-btn`; `public/app.js` adds `regenerateMfaRecoveryCodes()`, audit action label, button binding, and clears password/code inputs after success.
- `tests/test-v02-recovery-codes.mjs` expanded to 5 checks.

## v0.2 validation preflight update (2026-12-19)

- Added `src/validation/preflight.mjs`: `computeSnapshotHash` and `runValidationPreflight` with checks and SHA-256 report hash; deterministic with fixed timestamp.
- `server.mjs` imports the preflight and runs it in `POST /api/projects/:id/submit` after snapshot hash verification; returns `422 VALIDATION_FAILED` with report on failure, stores `validation` on created change requests and audit details on success. `public/app.js` maps the error and adds audit label `change.validation_failed`.
- Added `docs/audit/VALIDATION_PIPELINE.md` and `tests/test-v02-validation-pipeline.mjs` (4 checks).
- Limits: static/dependency/test/build checks are `skipped`; no isolated validation container; no report detail route or UI; report hash not chained to approvals.

## v0.2 password change update (2026-12-19)

- `server.mjs`: added `POST /api/auth/password` in the public auth block with authenticated context; verifies current password, length and difference, throttles failed attempts in the bounded `loginAttempts` map, revokes all user sessions, closes SSE, clears MFA challenges, rotates the session cookie, and writes audit/security events.
- Frontend: `public/index.html` adds settings password form (`#password-current`, `#password-new`, `#password-confirm`, `#password-change-btn`, success/error areas); `public/app.js` adds `changePassword`, message helpers, error mappings, audit/security labels, legacy hide logic, and SSE reconnect after rotation; `public/styles/views.css` reuses panel styling.
- Added `tests/test-v02-password-change.mjs` (3 checks).
- Limits: scrypt remains (no Argon2id), no self-service reset flow, no breach/complexity policy, in-memory throttle only.

## v0.2 validation approval binding update (2026-12-19)

- `src/validation/preflight.mjs`: added `computeValidationReportHash` and `verifyValidationReportHash`; report generation uses the same helper.
- `server.mjs`: approve route verifies snapshot and validation report hashes, stores `cr.approval` binding and audit hashes; push route verifies report hash and approval binding before uploading. `public/app.js` maps the two new errors.
- `tests/test-v02-validation-pipeline.mjs`: expanded assertions for report hash verification, approval fields/audit and push success.
- Limits: approvals remain mutable in `change-requests.json`; no separate report file or UI.

## v0.2 validation summary UI update (2026-12-19)

- `public/app.js`: added `validationStatusLabel`, `validationStatusBadge`, `validationCheckLabel`, `validationSecretRuleLabel`, `renderValidationSummary`; wired into `renderChangeDetail` and the Changes view detail; findings show path/line/localized rule only.
- `public/styles/views.css`: added `.validation-summary`, `.validation-details`, `.validation-list`, `.validation-check`, `.validation-check-label`, `.validation-hash`.
- No API or server changes.

## v0.2 Argon2id password hashing update (2026-12-19)

- Added `src/auth/passwords.mjs`: `argon2idAvailable`, `resolvePasswordHashing`, `hashPassword`, `verifyPassword`, `passwordHashNeedsUpgrade`, `dummyPasswordCheck`; supports `argon2id$m=...,t=...,p=...$salt$tag` and legacy `scrypt$salt$hash`.
- `server.mjs`: imports module, validates `AETHER_PASSWORD_HASHING` at boot, logs production fallback warning, removes local scrypt helpers, upgrades legacy hashes on successful login with audit/security events. `public/app.js` adds audit label; `deploy/aether.env.example` documents the variable.
- Added `tests/test-v02-password-hashing.mjs` (3 checks); `tests/test-v02-password-change.mjs` hash assertion updated for Argon2id/fallback.
- Limits: depends on Node built-in `crypto.argon2Sync` (verified Node 24.18); earlier Node uses scrypt unless explicitly configured to fail closed; cost parameters fixed.

## v0.2 TOTP module extraction (2026-12-19)

- Extracted TOTP/base32 helpers from `server.mjs` into `src/auth/totp.mjs`: `base32Encode`, `base32Decode`, `totpAtStep`, `verifyTotp`, `otpauthUri`, `TOTP_PERIOD_SECONDS`, `TOTP_DIGITS`. Behavior unchanged (SHA1, 6 digits, 30s, +/-1 step window, replay protection).
- `server.mjs` imports the module and removes the inline copies.
- Added `tests/test-v02-totp.mjs` (4 checks): base32 roundtrip/invalid input, RFC 6238 SHA1 vectors, replay/malformed verification, otpauth URI.

## v0.2 audit hash chain update (2026-12-19)

- Added `src/audit/audit-chain.mjs`: `stableStringify`, `auditEntryPayload`, `computeAuditHash`, `appendAuditEntry`, `verifyAuditChain`, `migrateAuditChain`, `AUDIT_GENESIS_HASH`.
- `server.mjs`: boot migration/verification warning after loading `audit.json`, `auditAction` appends through `appendAuditEntry`, admin `GET /api/audit/verify` route added before `/api/audit`.
- Added `docs/audit/AUDIT_CHAIN.md` and `tests/test-v02-audit-chain.mjs` (3 checks).
- Limits: local mutable JSON file, retention-window verification, no external anchor/signatures/UI.

## v0.2 audit chain verification UI update (2026-12-19)

- `public/index.html`: audit toolbar adds `#admin-audit-verify-btn` and status span.
- `public/app.js`: adds `auditChainReasonLabel` and `verifyAdminAuditChain`, binds the button; localized valid/error states.
- Limits: on-demand verification only; no auto-check on tab open or boot-failure notification.

## v0.2 step-up authentication (2026-12-19)

- `server.mjs`: `STEP_UP_TTL_MS` (5 minutes), `authenticate` attaches `req.aetherSession`, `hasFreshStepUp`, `POST /api/auth/step-up` (password + replay-protected TOTP or single-use recovery code, per-user throttle), and sensitive-route gate for `PATCH/DELETE /api/users/:id`, `PUT /api/admin/settings`, `POST /api/change-requests/:id/{approve,reject,push}` when admin MFA is enabled.
- `public/index.html`: `#stepup-modal` dialog with password and authenticator/recovery code inputs.
- `public/app.js`: `promptStepUp()`, `api()` retry-once on `STEP_UP_REQUIRED`, modal Escape/cancel/focus handling, localized labels and `Step-up authentication required` error.
- Added `docs/audit/STEP_UP_AUTH.md`, `tests/test-v02-step-up.mjs`, `tests/test-v02-step-up-ui.mjs`.
- Limits: shared 300 s TTL, no WebAuthn, `POST /api/users` not gated, no UI countdown.

## v0.2 signed audit checkpoints (2026-12-19)

- Added `src/audit/audit-checkpoints.mjs` (`resolveAuditAnchorKey`, `createAuditCheckpoint`, `computeCheckpointMac`, `verifyCheckpointMac`, `readAuditCheckpoints`, `verifyAuditCheckpoints`, `appendAuditCheckpoint`).
- `server.mjs`: checkpoint file/key setup near `AUDIT_FILE`, boot verification and first-checkpoint creation, `GET /api/audit/verify` adds `checkpoint` status, `POST /api/audit/checkpoint` admin endpoint with `audit.checkpoint` action.
- `public/index.html`/`public/app.js`: `#admin-audit-checkpoint-btn`, anchor status in verify output, localized anchor reasons and server errors.
- `deploy/aether.env.example`: documented `AETHER_AUDIT_ANCHOR_KEY` and `AETHER_AUDIT_ANCHOR_FILE`.
- Added `docs/audit/AUDIT_ANCHOR_CHECKPOINTS.md` and `tests/test-v02-audit-checkpoints.mjs`.
- Limits: HMAC shared key, local anchor file deletion not detectable, no off-host sink, no automatic checkpointing after every audit entry.

## v0.2 signed and expiring approvals (2026-12-19)

- Added `src/validation/approval-signature.mjs` (`resolveApprovalTtlMs`, `resolveApprovalSigningKey`, `approvalSignaturePayload`, `computeApprovalSignature`, `verifyApprovalSignature`, `isApprovalExpired`).
- `server.mjs`: approval constants near audit anchor config; approve builds signed/expiring approval record and audit detail; push checks expiry and signature.
- `tests/test-v02-validation-pipeline.mjs` configures `AETHER_APPROVAL_SIGNING_KEY` and asserts signature/expiry; added `tests/test-v02-approval-signature.mjs`.
- Limits: mutable approval storage, symmetric HMAC, no re-approval API, legacy approvals accepted, no UI display.

## v0.2 health endpoints (2026-12-19)

- Added `src/runtime/health.mjs` (`buildLiveness`, `buildReadiness`, `summarizeReadiness`, `checkWritableDir`).
- `server.mjs`: `HEALTH_TOKEN` config, `healthTokenState`, `buildServerReadiness`, `handleHealth`; main request router dispatches `/health/live` and `/health/ready` before `/api` and static handling.
- `deploy/aether.env.example`: documented `AETHER_HEALTH_TOKEN`.
- Added `docs/audit/HEALTH_ENDPOINTS.md` and `tests/test-v02-health.mjs`.
- Limits: no external dependency probes, minimal summary public by default, no caching.

## v0.2 emergency controls (2026-12-19)

- `src/runtime/acp-manager.mjs`: `stopAll({ permanent = true })` returns `{ stopped }`; emergency calls use `{ permanent: false }` so runtimes can start again.
- `server.mjs`: `EMERGENCY_FILE` path and persisted `emergencyState` helpers (`defaultEmergencyState`, `normalizeEmergencyState`, `saveEmergencyState`, `emergencySnapshot`, `emergencyRequestBlock`); `revokeSessionsWhere` helper; emergency endpoints and flag gates; step-up/admin-MFA coverage; severity map and audit/security events.
- `src/auth/admin-mfa.mjs`: `/api/emergency` added to guarded prefixes.
- `public/index.html`/`public/app.js`: "Fövqəladə" admin tab (`#admin-panel-emergency`), status renderer, action buttons, RECOVER confirmation, localized labels/errors, palette entry.
- Added `docs/audit/EMERGENCY_CONTROLS.md`, `tests/test-v02-emergency.mjs`.
- Limits: no break-glass recovery token/quorum, no per-project freeze, in-flight streams not cancelled, no UI confirm for every action.

## v0.2 CI workflow (2026-12-19)

- Added `.github/workflows/ci.yml`: `permissions: contents: read`, SHA-pinned `actions/checkout` (`v4.2.2`) and `actions/setup-node` (`v4.4.0`), Node 24, syntax checks across `public/`, `src/`, `tests/`, `tools/`, `scripts/`, then `node scripts/run-ci-tests.mjs`.
- Added `scripts/run-ci-tests.mjs`: discovers `tests/test-*.mjs`, excludes `*-ui.mjs` by default (`--include-ui` opt-in), per-file timeout, detects `jcode`, sets `AETHER_SKIP_ACP_BOOT=1` and skips `test-v02-filesystem-api.mjs` when unavailable.
- `server.mjs`: `boot()` handles `AETHER_SKIP_ACP_BOOT=1` (test/CI only, broadcasts `ready` with no agent, keeps `childReady=false`).
- Added `docs/audit/CI.md`; env example documents `AETHER_SKIP_ACP_BOOT`. Runner verified locally both ways: 27/27 with 1 skipped (no-jcode simulation) and 28/28 with jcode present.
- Limits: no lint/secret/dependency/container scanning or build step; browser tests not in CI; data/ tests not moved; workflow not executed on GitHub-hosted runner yet.
