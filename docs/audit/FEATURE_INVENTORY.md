# Aether Feature Inventory (Phase 00)

Date: 2026-12-19
Basis: static source inspection of `server.mjs`, `terminal-runtime.mjs`, `public/*`, `deploy/*`, `tests/*`, and existing docs. Existing QA results in `docs/ui/TEST_REPORT.md` are prior records and were not re-run during this audit.

Legend: **Implemented** = code path exists and is reachable; **Partial** = exists with known limits; **Disabled by default** = exists behind env/config; **Not implemented** = no code found; **Unverified** = code exists but this audit did not execute it live.

## 1. Interface and UX

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Azerbaijani interface (`lang="az"`) | Implemented (source) | `public/index.html:1-18`; `public/app.js:1343-1470`; `tests/test-localization-az.mjs` | Server error translation map; dates use `az-AZ`; not re-run in this audit |
| Dark-first 7-theme design system | Implemented (source) | `public/style.css`, `public/styles/{tokens,base,components,layout,views}.css`; docs `docs/ui/DESIGN_SYSTEM.md` | Themes persisted via localStorage and `/api/settings` |
| App shell views (Overview, Chat, Files/Editor, Changes, Tasks, Usage, Terminal, Notifications, Settings, Admin) | Implemented (source) | `public/index.html`, `public/app.js` | Prior UI QA report claims 50/50; not re-run here |
| Responsive drawers / mobile layout | Implemented (source) | `public/styles/*`, prior QA report | Cross-browser/real device not verified in this audit |
| Accessibility foundations (landmarks, skip link, focus trap, labels) | Partial | `public/index.html`, `public/app.js`; `docs/ui/ACCESSIBILITY_REPORT.md` | No axe-core/WAVE/screen-reader run in this audit |
| Command palette (`Ctrl/Cmd+K`) | Implemented (source) | `public/app.js:5156-5262` | Local UI actions/search; no server execution |
| Global search over authorized data | Implemented (source) | `public/app.js:5053-5124` | Fetches projects/sessions/CRs/tasks/users (admin); client-filtered |
| Settings UI + server persistence | Implemented (source) | `/api/settings` (`server.mjs:3348-3357`), `/api/auth/mfa/*`, `public/app.js:4362-4602` | System announcement/defaultTheme admin endpoint |

## 2. Authentication, users, sessions, security

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Legacy single-user mode | Implemented, default | `server.mjs:13`, `server.mjs:1156-1158` | No auth; local admin pseudo-user; loopback default |
| Multi-user accounts (admin/developer) | Implemented | `server.mjs:3197-3316`, auth `server.mjs:2948-3181` | Two roles only; plan's six roles not implemented |
| First-run setup | Implemented | `POST /api/auth/setup` (`server.mjs:2971-3002`) | Open while user count zero; takeover risk S-05 |
| Password hashing | Implemented | scrypt `server.mjs:1162-1179` | Min length 10; Argon2id not implemented |
| Web sessions, idle/absolute expiry | Implemented | `server.mjs:1018-1019`, `1903-1921` | Cookie HttpOnly/SameSite/Lax/Secure opt-in; token hash stored |
| Login rate limit | Partial | `server.mjs:3008-3024` | IP+username key; XFF spoofable per S-06 |
| TOTP MFA (setup/enable/disable/login) | Implemented | `server.mjs:1464-1541`, `3029-3103`, `3112-3180` | Replay protected; secret plaintext in users.json; UI in Settings; real authenticator device unverified |
| Admin MFA reset | Implemented | `PATCH /api/users/:id` `resetMfa` (`server.mjs:3270-3289`) | Audit + security event recorded |
| Active web-session list and revoke | Implemented | `/api/security/sessions` (`server.mjs:3524-3578`) | Revocation closes matching SSE clients |
| Security events log | Implemented | `recordSecurityEvent` (`server.mjs:1243-1287`) | Capped 2000; no external sink |
| Audit log with filters | Implemented | `auditAction` (`server.mjs:1923-1937`), `/api/audit` (`3319-3344`) | Capped 5000; mutable JSON |
| Self-service password change/reset | Not implemented | No route found | Admin PATCH only; no email/recovery |
| WebAuthn/passkey, recovery codes, invites | Not implemented | No code found | Plan future items |
| Step-up reauthentication for sensitive ops | Partial | Disable MFA requires password+code; role changes do not require step-up | No general step-up engine |
| AI monthly token/cost limits | Implemented | `computeUserUsage` (`server.mjs:1638-1685`), prompt check (`4880-4894`) | Enforced per user before prompt; pre-check race S-14; cost null when prices unset |

## 3. Sessions, chat, ACP, workspaces

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Single global Jcode ACP runtime | Implemented (current limitation) | `startAcp` (`server.mjs:846-915`), `boot` (`977-990`) | Shared by all users; P0 gaps |
| Session create/load/history/fork/close/cancel | Implemented | `server.mjs:382-390`, `4790-5023`, ACP calls | Owned sessions filtered in multi-user |
| Streaming chat, reasoning, tool cards, plan, subagents | Implemented (source/prior QA) | `public/app.js:278-336`, `304`, event reducer around `3494` | Live provider streaming not verified in this audit |
| Session history normalization from Jcode transcript | Implemented | `normalizeJcodeHistory` (`server.mjs:601-765`) | Reads `JCODE_HOME/sessions/<id>.json` |
| Session image attachment endpoint | Implemented | `server.mjs:4801-4818` | Session access checked |
| Message markdown and escaping | Implemented | `escapeHtml` (`public/app.js:278`), `renderMarkdown` (`304`) | Local allowlist renderer; no DOMPurify |
| Transcript virtualization / large history perf | Partial / Not implemented | No virtualization library found | Incremental render exists; 10k-message test not found |
| Session SSE reconnect/replay | Partial | `EventSource` client `app.js:3504`; heartbeat server | No sequence IDs/Last-Event-ID replay |
| Fork session | Implemented | `/api/sessions/:id/fork` (`server.mjs:4984-5013`) | Inherits ownership/project/workspace |
| Export transcript as Markdown | Implemented (frontend) | Existing docs/UI code; not line-verified in this audit | Client-side action |
| Project workspace copies | Implemented | `ensureUserWorkspace` (`server.mjs:2486-2519`), baseline manifest | Private copy from base snapshot |
| Workspace file listing/read | Implemented | `server.mjs:3903-3995` | Read not path-ACL restricted; symlink/traversal checks |
| Workspace file write/delete/revert | Implemented | `server.mjs:3997-4086` | Write ACL enforced; 1 MiB limit; `.git`/ignored/symlink rejected |
| Workspace diff vs baseline | Implemented | `computeWorkspaceDiff` (`server.mjs:2520-2574`) | Includes unauthorized path list; simple LCS diff |
| Workspace snapshots/version history/restore | Not implemented | No snapshot engine found | Only immutable change-request snapshots exist |
| Local folder browser / recent workspaces / clone / reveal | Implemented (legacy/admin) | `/api/workspaces*`, `/api/fs/list` (`server.mjs:4538-4769`) | Admin-only in multi-user; no auth in legacy |
| GitHub repo snapshot download without local git | Implemented | `parseGitHubRepo` (`191-217`), `downloadProjectSnapshot` (`2115-2136`), zip extract (`271-380`) | Pure Node; size/path protections |

## 4. Multi-user projects, ACL, change review, GitHub

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Projects list/create/sync/delete | Implemented | `server.mjs:3656-3798` | Admin create/sync/delete; snapshot from codeload |
| Path permissions editor/API | Implemented | `server.mjs:3799-3864`, `docs/multiuser-api.md` | Glob allowlist write-only; no denyPaths; read gap S-04 |
| Project-scoped session creation | Implemented | `server.mjs:4172-4184`, `4490-4535` | Developer requires projectId; no arbitrary cwd |
| Change request submit | Implemented | `server.mjs:4185-4291` | Immutable snapshot + diffHash; unauthorized paths 403 for non-admin |
| Change review list/detail | Implemented | `server.mjs:4296-4313`; `public/app.js:5929-5951` | Admin sees all; developer own only |
| Approve/reject | Implemented | `server.mjs:4314-4361` | Statuses limited; no validation report binding |
| Push to GitHub branch + pull request | Implemented | `pushChangeRequest` (`server.mjs:2607-2725`), `/push` (`4362-4419`) | Requires PAT/App config; mock-tested per existing reports; real GitHub unverified here |
| Conflict detection vs remote | Implemented | compare call and 409 conflicts (`server.mjs:2626-2640`, `4395-4400`) | No concurrent push lock |
| GitHub App auth + token cache | Implemented | `server.mjs:1972-2076` | Env configured; no install UI |
| GitHub PAT auth | Implemented | `GITHUB_TOKEN` usage (`server.mjs:1999-2001`, `2077-2104`) | Never sent to browser; partially leaked to Jcode env only for other App secrets (S-02) |
| Branch/PR listing endpoints | Implemented | `server.mjs:4087-4143` | Requires project access |
| Signed PR webhook updates | Implemented | `server.mjs:2730-2830` | HMAC verified; no delivery dedup; no timestamp |
| Validation pipeline (secret scan, SAST, tests, build) | Not implemented | No code/config found | Change review has no automated evidence |
| Immutable approval engine per master plan | Partial | Snapshot hash check | Missing full state machine, multi-reviewer, validation binding |

## 5. Task management

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Task CRUD and board/list views | Implemented | `server.mjs:3381-3484`, `public/app.js:6059-6311` | Admin creates/edits/deletes; developer assignee status-only |
| Assignment notifications | Implemented | `server.mjs:3419-3428`, `3463-3472` | Azerbaijani notification strings; SSE live |
| Task priorities/status/due date/labels/project | Implemented | `validateTaskField`/`cleanTaskFields` (`server.mjs:1370-1462`) | Statuses backlog/todo/in_progress/review/done/cancelled; priorities low/medium/high/urgent |
| Task AI token budget field | Implemented metadata | `aiTokenBudget` in task fields (`server.mjs:1451-1460`) | Not enforced anywhere found; global user limit enforced |
| Subtasks, dependencies, comments, attachments, acceptance criteria, per-task ACL narrowing | Not implemented | No code found | Plan future items |
| Task-linked workspace creation flow | Not implemented | No code found | Plan future item |

## 6. Terminal and sandbox

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Optional one-shot Docker/Podman command console | Implemented, disabled by default | `terminal-runtime.mjs`, `POST /api/projects/:id/terminal/exec` (`server.mjs:4144-4171`) | Config `AETHER_TERMINAL_RUNTIME=disabled|auto|docker|podman`; host lacks Docker/Podman |
| Container hardening flags (read-only, caps drop, no-new-privs, limits, no network default) | Implemented in args | `buildContainerArgs` (`terminal-runtime.mjs:73-124`) | Mutable image tag; timeout only kills CLI; not verified live |
| Writable workspace mount option | Implemented opt-in | `AETHER_TERMINAL_WRITABLE=1` (`terminal-runtime.mjs:83`, `122`) | Bypasses per-path ACL inside container |
| Interactive PTY terminal / xterm.js / WebSocket | Not implemented | No WebSocket/xterm usage found | Plan P2 after P0 isolation |
| Terminal lifecycle manager (orphan cleanup, reconciliation) | Not implemented | No container state tracking | Only one-shot spawn with timeout |

## 7. Notifications, settings, usage, observability, operations

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| Notifications API + unread count + mark read | Implemented | `server.mjs:1207-1240`, `3486-3520`; `public/app.js:4841-4939` | Per-user; capped 500; SSE targeted |
| In-app notification center | Implemented (source) | `public/app.js:4841-4913` | Prior QA tested mark read/all |
| Server-persisted per-user settings | Implemented | `server.mjs:1307-1356`, `3348-3357` | Theme, accent, density, sizes, toggles |
| System admin settings (announcement, defaultTheme) | Implemented | `server.mjs:3358-3378` | Audit recorded |
| Usage accounting from transcripts | Implemented | `recordUsageFromSession` (`server.mjs:1687-1760`) | Dedup by ref; monthly views; cost only with configured prices |
| Cost pricing configuration | Implemented env-only | `loadModelPrices` (`server.mjs:1545-1570`) | No UI for prices; never invents prices |
| System metrics endpoint | Implemented | `computeSystemMetrics` (`server.mjs:1762-1832`), `3624-3627` | Real os metrics + disk statfs; admin-only |
| External metrics/logging/tracing (Prometheus/OTel/Pino) | Not implemented | No integration found | Built-in endpoint only |
| Resource quotas / cgroups for agent/workspaces | Not implemented | No quota code found | Plan FAZ 09 |
| Emergency lockdown / kill switch | Not implemented | No code found | Plan section 20 |
| Backup/restore automation/recovery drills | Not implemented (manual docs only) | `deploy/README.md` tar example | No scheduled/offsite/testing |

## 8. Deployment, i18n, tests, docs

| Feature | Status | Location / evidence | Notes |
|---|---|---|---|
| systemd unit with hardening | Implemented (file) | `deploy/aether.service` | `NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/aether`; not installed/verified on Linux here |
| Nginx TLS + SSE config | Implemented (file) | `deploy/nginx-aether.conf` | XFF append issue per S-06; not verified live |
| Env example | Implemented (file) | `deploy/aether.env.example` | Documents multi-user, secrets, terminal runtime |
| Azerbaijani localization tests | Implemented (test file) | `tests/test-localization-az.mjs` | Not re-run in this audit |
| Terminal runtime unit tests | Implemented (test file) | `tests/test-terminal-runtime.mjs` | Mocked CLI, 9 checks per prior report; not re-run |
| Other API/UI test suites under `data/` | Present as test artifacts | `data/test-*.mjs`, mock GitHub, CDP helpers | Not wired to package scripts; mixed with runtime data; not re-run |
| CI (GitHub Actions) | Not implemented | No `.github/` found | No automated pipeline |
| Security scanning (semgrep/gitleaks/trivy/osv/ZAP) | Not implemented | No configs found | Plan FAZ 10 |
| PostgreSQL database | Not implemented | JSON storage only | Migration not started |
| Modular backend `src/` and modular frontend | Not implemented | Monolithic `server.mjs` and `public/app.js` | Plan FAZ 02/06 |
| Monaco/CodeMirror editor | Not implemented | Textarea editor found | Plan FAZ 07 |
| Live application preview | Not implemented | No code found | Plan FAZ 08 |
| Master plan roles (6 roles) and policy versions | Not implemented | Only admin/developer; no policy version field | Plan FAZ 04/15 |
| Interactive terminal, LSP, advanced code review UI | Not implemented | No WebSocket/LSP; diff viewer partial | Plan FAZ 07 |

## 9. Known unverified or intentionally not claimed

- Live Jcode model/provider streaming, prompt injection resistance, automatic usage recording after a real prompt.
- Real GitHub API/App pushes, branch protection behavior, real webhook delivery, duplicate delivery handling.
- Real Docker/Podman container execution, escape tests, network isolation, lifecycle cleanup. Host lacks Docker/Podman.
- Real authenticator app/device TOTP; prior QA used independent RFC 6238 calculation.
- PostgreSQL migration, load tests, penetration tests, axe-core/WAVE accessibility, cross-browser/device testing.
- Git baseline commit `e9c68b3` and branch `aether-v0.2.0` local state (no `.git` in this checkout).
- Any fix or PASS status where the source still shows the gap listed in `docs/audit/SECURITY_AUDIT.md`.

## v0.2 first-slice implementation (2026-12-19)

- Added central filesystem policy (`READ_ONLY` outside writable allowlist, `READ_WRITE` allowlist, protected/denied paths, optional per-permission `denyPaths` with deny precedence) and wired it into workspace materialization, listing, read/write/delete/revert and diff/submit paths.
- Added per-runtime environment allowlist for Jcode (`src/runtime/env-policy.mjs`), fail-closed runtime policy guard (`src/runtime/runtime-policy.mjs`), and trusted proxy IP/proto handling (`src/security/proxy-trust.mjs`).
- Added setup bootstrap token gate (`AETHER_SETUP_TOKEN`), body size cap, and session/SSE revocation on password change, MFA reset and deactivation.
- Added repository tests under `tests/`: `test-v02-filesystem-policy.mjs` (7), `test-v02-runtime-policy.mjs` (4), `test-v02-filesystem-api.mjs` (8), `test-v02-proxy-trust.mjs` (4), `test-v02-auth-hardening.mjs` (4).
- Still not implemented: per-workspace multi-ACP manager, container isolation, OS-level path ACL, PostgreSQL migration, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal.

## v0.2 multi-ACP runtime implementation (2026-12-19)

- Per-workspace/per-owner multi-ACP manager is now implemented in `src/runtime/acp-manager.mjs` and wired into `server.mjs`: separate Jcode processes and isolated `JCODE_HOME` per user workspace in multi-user mode, shared default runtime in legacy mode, request/prompt timeouts, stdin/stdout caps, session mismatch guard, fork/cancel/load routing, `/api/runtime/status` ACP counts. Tests: `tests/test-v02-acp-manager.mjs` 9/9, `tests/test-v02-filesystem-api.mjs` 9/9, `data/test-multiuser-e2e.mjs` 24/24.
- Still not implemented after this update: container isolation (Docker/Podman unavailable on this host), OS-level path ACL, PostgreSQL migration, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, TOTP encryption, strict CSRF, webhook dedup, SSE replay, budget reservation, CI workflows.

## v0.2 MFA secret encryption update (2026-12-19)

- MFA TOTP secrets are now encrypted at rest with AES-256-GCM via `src/auth/secret-vault.mjs`, with key-id envelopes, rotation support, boot-time legacy plaintext migration, production fail-closed setup when no key is configured, and documented deployment key settings in `deploy/aether.env.example`.
- Tests: `tests/test-v02-secret-vault.mjs` 6/6, `tests/test-v02-mfa-vault-api.mjs` 5/5.
- Remaining gaps after this update: container isolation, OS-level key/agent separation, Argon2id, recovery codes, step-up authentication, strict CSRF, webhook dedup, SSE replay, budget reservation, PostgreSQL migration, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI workflows.

## v0.2 webhook dedup and auth throttle update (2026-12-19)

- GitHub webhook deliveries are deduplicated persistently (`webhook-deliveries.json`, 24h TTL, 5000 cap, payload-hash fallback) and PR state updates are idempotent (`duplicate`/`unchanged` responses skip duplicate notifications/audit/broadcast). Tests: `tests/test-v02-webhook-dedup.mjs` 7/7.
- Auth throttling maps are pruned periodically and on insertion with a 5000 entry cap; unknown-username logins perform a dummy scrypt check.
- Remaining gaps: strict CSRF, SSE replay, budget reservation, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI.

## v0.2 strict CSRF update (2026-12-19)

- Centralized CSRF policy (`src/security/csrf.mjs`): Origin/Referer/Sec-Fetch-Site validation in multi-user mode, 403 `invalid origin` on mismatch, strict mode in production or via `AETHER_CSRF_STRICT=1` requiring same-origin evidence for mutating requests; webhook and safe methods exempt. Tests: `tests/test-v02-csrf.mjs` 3/3, `data/test-multiuser-api.mjs` 41/41.
- Remaining gaps: SSE replay, budget reservation, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI.

## v0.2 SSE scoping and replay update (2026-12-19)

- SSE events now carry monotonic `id` sequence numbers, a bounded in-memory replay history (500 entries / 4 MiB) supports `Last-Event-ID` replay, gaps produce an explicit `events_reset` (client refreshes state), and broadcasts are scoped (change-request owner + admins, isolated runtime owner + admins, session owner/admin, admin-only unscoped agent requests, no host workspace path in multi-user `ready`).
- Tests: `tests/test-v02-sse-replay.mjs` 3/3 plus API regressions. Browser suites rerun after this slice.
- Remaining gaps: budget reservation, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI; replay is process-local memory.

## v0.2 prompt budget reservation update (2026-12-19)

- In-flight token reservations for users with monthly AI token/cost limits (`src/gateway/budget-reservations.mjs`), 402 when actual plus reserved tokens cover the token limit, release on prompt completion/error, TTL and entry caps, configurable via `AETHER_PROMPT_RESERVATION_TOKENS` / `AETHER_PROMPT_RESERVATION_TTL_MS`.
- Tests: `tests/test-v02-budget-reservations.mjs` 3/3, API regressions `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41.
- Remaining gaps: fixed estimate, no cost reservation, no concurrency queue, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI.

## v0.2 container isolation driver update (2026-12-19)

- Jcode ACP runtimes can now be launched through a rootless Docker/Podman driver (`src/runtime/container-driver.mjs`) with read-only rootfs, dropped capabilities, no-new-privileges, non-root user, resource limits, workspace and isolated JCODE_HOME mounts, env-by-name secret passing and container cleanup on exit/stop. Runtime policy requires `AETHER_ACP_CONTAINER_IMAGE` and reports `containerConfigured`.
- Tests: `tests/test-v02-container-driver.mjs` 5/5 (mock CLI and mock ACP), `tests/test-v02-runtime-policy.mjs` 4/4, `tests/test-v02-acp-manager.mjs` 9/9.
- Not verified: live Linux Docker/Podman execution, image contents/digest, egress proxy for `--network none`, custom seccomp/AppArmor. Remaining gaps: PostgreSQL migration, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI.

## v0.2 PostgreSQL migration design update (2026-12-19)

- Added target PostgreSQL schema (`deploy/postgres/schema.sql`), migration design (`docs/audit/POSTGRESQL_DESIGN.md`), operator runbook (`deploy/postgres/README.md`) and zero-dependency JSON-to-SQL exporter (`tools/postgres-export.mjs`, CLI supports `--data`, `--out`, `--with-schema`). Tests: `tests/test-v02-postgres-export.mjs` 5/5.
- Runtime storage is still JSON; no PostgreSQL driver/storage adapter or cutover. Schema execution/psql verification blocked on this host.
- Remaining gaps: Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live PostgreSQL migration dry run.

## v0.2 MFA recovery codes update (2026-12-19)

- Added single-use MFA recovery codes (`src/auth/recovery-codes.mjs`): 10 codes generated and shown once on MFA enable, stored as salted scrypt hashes, accepted at the login challenge step, replay-protected, remaining count exposed in user summaries, cleared on MFA disable/admin reset. UI displays codes once and supports recovery-code entry at login.
- Tests: `tests/test-v02-recovery-codes.mjs` 4/4, `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, browser `data/test-optionc-ui.mjs` 50/50.
- Remaining gaps: no regenerate endpoint/UI, existing MFA users must re-enroll, recovery codes cannot disable MFA or perform step-up, Argon2id, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live PostgreSQL migration dry run.

## v0.2 admin MFA enforcement update (2026-12-19)

- Added admin MFA enforcement (`src/auth/admin-mfa.mjs`) for privileged admin endpoints. Enabled by default in production multi-user mode or via `AETHER_REQUIRE_ADMIN_MFA=1`; override with `0`. Legacy mode unaffected; admins can still access MFA setup/enable and ordinary workspace routes while blocked.
- `GET /api/auth/status` exposes `adminMfaRequired`; new backend error is localized. Tests: `tests/test-v02-admin-mfa.mjs` 3/3, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `data/test-deploy-modes.mjs` 11/11, `tests/test-v02-auth-hardening.mjs` 4/4.
- Remaining gaps: path-based enforcement instead of central RBAC; no forced first-run enrollment wizard/grace; admins may disable own MFA; step-up authentication, Argon2id, WebAuthn, password reset, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 recovery code regeneration update (2026-12-19)

- Recovery codes can be regenerated from Settings (`POST /api/auth/mfa/recovery-codes/regenerate`) with current password plus replay-protected TOTP; previous codes are invalidated and the new codes are shown once. Tests: `tests/test-v02-recovery-codes.mjs` 5/5, `tests/test-localization-az.mjs` 7/7.
- Remaining gaps: existing MFA users without codes must re-enroll; step-up authentication, Argon2id, WebAuthn, password reset, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 validation preflight update (2026-12-19)

- Added change request validation preflight (`src/validation/preflight.mjs`): snapshot integrity, base commit verification, path permission, file size limits, protected file detection, high-confidence secret scanning, review readiness and report hash. Blocking failures reject submit with `422 VALIDATION_FAILED`; clean changes carry the report. Tests: `tests/test-v02-validation-pipeline.mjs` 4/4; regressions `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-terminal-runtime.mjs` 9/9.
- Remaining gaps: isolated validation container execution with static/dependency/test/build analysis, artifact/approval hash binding, validation detail UI/API, Gitleaks/Semgrep/Trivy/OSV integration, step-up authentication, Argon2id, WebAuthn, password reset, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 password change update (2026-12-19)

- Added self-service password change in Settings (`POST /api/auth/password`) with current password verification, 10-character minimum, failed-attempt throttling, full session revocation, current session cookie rotation, SSE reconnect, and audit/security events. Tests: `tests/test-v02-password-change.mjs` 3/3, `tests/test-localization-az.mjs` 7/7.
- Remaining gaps: self-service password reset, Argon2id, WebAuthn, step-up authentication, complexity/breach checks, persistent rate limits, isolated validation container, artifact/approval hash binding, validation detail UI, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 validation approval binding update (2026-12-19)

- Approvals now verify snapshot diff hash and validation report hash, record an approval binding (`diffHash`, `validationReportHash`, approver, timestamp), and push re-verifies report integrity and approval binding before upload. Tests: `tests/test-v02-validation-pipeline.mjs` 4/4, `tests/test-localization-az.mjs` 7/7, `data/test-multiuser-api.mjs` 41/41, `data/test-multiuser-e2e.mjs` 24/24.
- Remaining gaps: append-only/signed approvals with expiry, commit/PR binding, separate report storage, validation detail UI, self-service password reset, Argon2id, WebAuthn, step-up auth, validation container execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 validation summary UI update (2026-12-19)

- Admin review and Changes view display a localized validation summary (ready/blocked badge, counts, short report hash, collapsible check list, localized secret findings). Tests: `tests/test-localization-az.mjs` 7/7, browser `data/test-optionc-ui.mjs` 50/50.
- Remaining gaps: append-only/signed approvals with expiry, commit/PR binding, separate report storage, self-service password reset, Argon2id, WebAuthn, step-up auth, validation container execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 Argon2id password hashing update (2026-12-19)

- Added zero-dependency Argon2id password hashing via Node's built-in `crypto.argon2Sync` (m=19456, t=2, p=1) with legacy scrypt verification and transparent upgrade on successful login, `AETHER_PASSWORD_HASHING` mode control and audit/security events. Tests: `tests/test-v02-password-hashing.mjs` 3/3; regressions `tests/test-v02-password-change.mjs` 3/3, `tests/test-v02-auth-hardening.mjs` 4/4, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41.
- Remaining gaps: Node 20/22 runtime falls back to scrypt, fixed cost parameters, WebAuthn, step-up auth, self-service password reset, breach checks, append-only approvals, validation container execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live container/PostgreSQL verification.

## v0.2 TOTP module extraction (2026-12-19)

- Extracted TOTP/base32 helpers into `src/auth/totp.mjs` with no behavior change; unit tests `tests/test-v02-totp.mjs` 4/4 plus MFA/recovery regressions 5/5 each.

## v0.2 audit hash chain update (2026-12-19)

- Audit trail entries are hash-chained (`seq`, `prevHash`, `hash`) with legacy migration at boot, tamper detection via admin `GET /api/audit/verify`, and no silent rewrite of already-chained logs. Tests: `tests/test-v02-audit-chain.mjs` 3/3; regressions optionc-api 28/28, multiuser-api 41/41, localization 7/7, auth-hardening 4/4.
- Remaining gaps: no external anchor/checkpoint, no entry signatures or append-only sink, retention window limits prefix-truncation detection, no audit UI verification indicator, no operational alert on boot failure.

## v0.2 audit chain verification UI update (2026-12-19)

- Admin Audit tab exposes on-demand chain verification with localized status. Tests: `tests/test-localization-az.mjs` 7/7, browser `data/test-optionc-ui.mjs` 50/50.
- Remaining gaps: external anchor/checkpoint, signatures/append-only sink, automatic check or operational alert on boot failure, retention-window prefix truncation.

## v0.2 step-up authentication (2026-12-19)

- Sensitive admin operations now prompt for fresh password + TOTP/recovery-code verification when the admin has MFA enabled; step-up lasts 300 seconds per session. UI modal opens automatically on `STEP_UP_REQUIRED` and retries the action once after success. Tests: `tests/test-v02-step-up.mjs` 3/3, browser `tests/test-v02-step-up-ui.mjs` 1/1, `data/test-optionc-ui.mjs` 50/50, plus identity/localization/API regressions.
- Remaining gaps: WebAuthn/passkey or hardware-key step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, step-up validity countdown.

## v0.2 signed audit checkpoints (2026-12-19)

- Audit head can be anchored with HMAC-SHA256 signed checkpoints in a separate file (configurable path/key), verified at boot and via admin verify endpoint; Admin Audit tab shows anchor status and has "Anchor yarat". Tamper detection covers rollback, head mismatch, invalid MAC/order, and missing anchored entry. Tests: `tests/test-v02-audit-checkpoints.mjs` 3/3, browser `tests/test-v02-audit-checkpoint-ui.mjs` 1/1, optionc-ui 50/50.
- Remaining gaps: off-host/remote anchor or transparency log, protected key storage beyond env/file separation, automatic checkpointing after every audit entry, boot-failure UI notification, retention interplay if no new checkpoint is made.

## v0.2 signed and expiring approvals (2026-12-19)

- Change request approvals now include a 24-hour default expiry and HMAC-SHA256 signature when a signing key is configured; push rejects expired or tampered approvals with `APPROVAL_EXPIRED` / `APPROVAL_SIGNATURE_INVALID`. Tests: `tests/test-v02-approval-signature.mjs` 4/4, validation-pipeline 4/4, localization 7/7.
- Remaining gaps: asymmetric reviewer signatures, append-only approval history, re-approval endpoint for expired/push_failed change requests, UI display of expiry/signature, legacy approvals accepted without signature.

## v0.2 health endpoints (2026-12-19)

- Added operational `/health/live` and `/health/ready` endpoints with real checks (storage writable, audit chain, audit anchor when configured, MFA vault when required), optional token gating, and admin-only detailed checks. Tests: `tests/test-v02-health.mjs` 4/4.
- Remaining gaps: no GitHub/AI/runtime probes in readiness, no cache, no deployment HEALTHCHECK sample, minimal public readiness reveals up/down state.

## v0.2 emergency controls (2026-12-19)

- Admin emergency panel and API (`/api/emergency/*`) provide idempotent stop agents/runtimes, freeze workspace, disable GitHub push, disable AI access, suspend user, revoke sessions, lockdown and RECOVER recovery with real enforcement, persistence, audit/security events, and step-up gating. Tests: `tests/test-v02-emergency.mjs` 6/6, browser `tests/test-v02-emergency-ui.mjs` 1/1, optionc-ui 50/50.
- Remaining gaps: break-glass recovery token/quorum, lockdown read-only handling for non-admin GETs, per-project freeze, cancelling in-flight prompts on AI disable, confirm dialogs for all destructive actions.

## v0.2 CI workflow (2026-12-19)

- Added GitHub Actions CI with read-only permissions, SHA-pinned actions and `scripts/run-ci-tests.mjs` running tracked non-UI tests (27/27 pass locally in no-jcode simulation, 1 skipped). `docs/audit/CI.md` records workflow and gaps.
- Remaining gaps: browser UI tests, data/ suite migration, lint/static/secret/dependency/container scans, release/deploy workflows, actual GitHub-hosted run verification.
