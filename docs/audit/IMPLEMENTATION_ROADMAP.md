# Aether Implementation Roadmap (Phase 00)

Date: 2026-12-19
Source of phases: shared master plan section "42. GELIŞTIRME FAZLARI" (FAZ 00 through FAZ 11), captured at `docs/audit/MASTER_PLAN_V0_2.md`.
Current repo baseline: `C:\Users\user\jcode-alt-ui` checked statically. No server start/stop, port 8787 untouched.
Environment facts: Windows x86_64 host, Node v24.18.0, npm 10.8.1, no `.git` directory in checkout, Docker not installed, Podman not installed, PostgreSQL not installed and migration not started. `package.json` version is still `0.1.0` while target is v0.2.0.

Status legend (no PASS claims without evidence):
- **Complete (audit only)**: deliverable written and source-grounded, not a production quality pass.
- **Partial**: some code exists, but phase acceptance is not met.
- **Blocked**: required environment/inputs unavailable on this host.
- **Not started**: no implementation evidence found.
- **Unverified**: code exists; this audit did not execute live verification.

## Phase status summary

| Phase | Name | Status | Honest basis |
|---|---|---|---|
| FAZ 00 | Repository Audit & Baseline | Partial (audit docs written; baseline git check blocked) | Seven `docs/audit/*.md` written. Existing test suites are present and prior reports claim results, but not re-run here. `.git` absent so commit `e9c68b3` and branch `aether-v0.2.0` could not be verified. No branch created because repo has no git metadata in this checkout and only docs/audit edits are allowed. |
| FAZ 01 | Runtime Security | Blocked / Partial (P0 not met) | Global shared Jcode ACP still exists; terminal runtime optional and disabled; Docker/Podman missing on host; secret isolation incomplete; OS-level ACL absent. |
| FAZ 02 | Backend Architecture | Partial (not complete) | Monolithic `server.mjs` (5071 lines); no `src/` modularization; authorization helpers partial; structured errors partial; API unversioned. |
| FAZ 03 | Database | Not started | JSON files only; no PostgreSQL schema, migration, transactions, or DB dependency. PostgreSQL migration not started. |
| FAZ 04 | Identity & Security | Partial (unverified live) | Multi-user auth, TOTP MFA, sessions, rate limit, audit, SSE filtering exist; several P1/P2 gaps open (S-05, S-06, S-07, S-10, S-20, S-21). |
| FAZ 05 | GitHub & Validation | Partial (unverified live) | GitHub App/PAT, REST push, signed webhook, snapshot hash check exist; no validation pipeline, no delivery dedup, approval state machine incomplete (S-11, S-16, S-19). |
| FAZ 06 | Frontend Architecture | Partial (unverified live) | UI/themes/i18n/CSP/escaping present; `public/app.js` still monolithic; i18n is hardcoded maps, not `public/i18n`; no modular services structure; performance/virtualization gaps. |
| FAZ 07 | Professional Developer Tools | Not started / Partial | Textarea editor only (no Monaco/CodeMirror); no interactive PTY terminal/xterm/Jupyter; advanced chat partial; advanced review/diff partial. Must follow successful P0 isolation for interactive terminal. |
| FAZ 08 | Workspace & Collaboration | Partial / Not started | Workspace copies and baseline diff, tasks, notifications exist; snapshot engine, version history/restore, live preview, task subtasks/dependencies/comments absent. |
| FAZ 09 | Observability | Partial / Not started | Real `/api/system/metrics` and local security center/audit exist; no Prometheus/OTel/Pino, quotas, alerting, emergency controls. |
| FAZ 10 | Testing & CI/CD | Partial (not complete) | Two `tests/*.mjs` plus many `data/` ad-hoc suites exist per prior reports; no GitHub Actions/CI config, no automated security scanning, no load/accessibility tooling; not re-run here. |
| FAZ 11 | Production Readiness | Not complete / Unverified | `deploy/` files exist; no recovery drill, no independent security review closure, no final regression run in this audit; host is Windows dev host, not production target. |

No phase is marked PASS.

## Implementation update (first v0.2 slice, 2026-12-19)

- GitHub branch `aether-v0.2.0` was created from `main` commit `e9c68b3` through the GitHub API (verified; this checkout still has no local `.git`).
- Master plan source captured at `docs/audit/MASTER_PLAN_V0_2.md`.
- New modules: `src/security/filesystem-policy.mjs`, `src/runtime/env-policy.mjs`, `src/runtime/runtime-policy.mjs`, `src/security/proxy-trust.mjs`. Zero npm dependencies added.
- Implemented: central path policy with optional `denyPaths` and protected paths; workspace materialization/listing/diff/read/write/delete/revert enforcement; Jcode env allowlist; fail-closed runtime policy and `/api/runtime/status` policy report; production/setup-token bootstrap gate; trusted proxy IP/proto policy with Nginx overwrite; 2 MiB JSON body cap; session/SSE revocation on password change, MFA reset and deactivation.
- Not implemented yet: multi-ACP per-workspace process manager, container isolation (host has no Docker/Podman), PostgreSQL migration, backend/frontend module split, validation pipeline, Monaco/CodeMirror, interactive terminal, observability stack, CI.
- Verification is listed below; FAZ 00 audit deliverables are complete except independent review, FAZ 01/02/04/10 remain Partial, container isolation remains Blocked.


## FAZ 00 - Repository Audit & Baseline

Required items from master plan: source analysis, existing tests run, threat model, feature inventory, git branch creation.

Status and evidence:
- Source analysis, threat model, feature inventory, API inventory, security audit, dependency audit written under `docs/audit/`.
- Existing tests were not executed because starting/stopping servers and touching port 8787 were prohibited. Prior results are recorded in `docs/ui/TEST_REPORT.md` and referenced only as prior claims.
- Git branch creation not performed: checkout has no `.git`, and worker scope was limited to `docs/audit/*.md`.
- Baseline identity (`main` `e9c68b3`, branch `aether-v0.2.0`) is taken from the task brief, not locally verified.

Acceptance gate before leaving FAZ 00:
1. Restore/verify git metadata and confirm commit/branch outside this restricted audit environment.
2. Run existing test suites in an isolated environment (no production data, no port 8787).
3. Accept these audit docs as baseline and record open P0/P1 findings.

## FAZ 01 - Runtime Security

Plan items: Jcode container isolation, multi-ACP manager, container lifecycle, secret isolation, filesystem ACL.

Current implementation:
- Existing: single `jcode acp` child (`server.mjs:846-915`), optional one-shot Docker/Podman terminal console (`terminal-runtime.mjs`), API write ACL, symlink/traversal checks, partial secret deletion from child env, optional HTTPS deployment docs.
- Missing/blocked:
  - Per-user Jcode runtime/container and multi-ACP manager do not exist. No `RuntimeManager`, `ContainerManager`, `AgentManager`, runtime registry, or policy version.
  - Per-user `JCODE_HOME`, socket isolation, lifecycle states, orphan reconciliation do not exist.
  - Secret isolation incomplete: only `GITHUB_TOKEN` and admin password stripped; GitHub App key/webhook secret inherited; data files readable by same-uid child (S-02, S-08).
  - Filesystem ACL is API write-only, not OS-level, no `denyPaths`, read path unrestricted (S-04).
  - Docker and Podman are not installed on this Windows host (`docker --version`, `podman --version` failed), so terminal container execution and escape/lifecycle checks are blocked and unverified.
  - Fail-closed production behavior does not exist; legacy default is open (S-17).
- Existing terminal runtime defaults: disabled, read-only workspace, network none, caps dropped, limits (`terminal-runtime.mjs:39-67`, `73-124`). Writable opt-in bypasses ACL (S-18).

Roadmap:
1. Design and implement runtime manager registry (`userId`, `projectId`, `workspaceId`, `runtimeId`, `containerId`, `sessionId`, `policyVersion`) and one runtime per user/workspace.
2. Build explicit env allowlist for Jcode and secret broker/encryption at rest.
3. Implement container lifecycle and startup reconciliation, digest-pinned image, rootless runtime, preflight capability checks.
4. Move path policy into shared policy engine with READ_ONLY, READ_WRITE, ACCESS_DENIED, deny precedence, applied at OS/container level.
5. Fail closed in production multi-user mode when isolation is unavailable.

Acceptance gate: container escape/negative tests pass on Linux with rootless Podman or Docker; agent cannot read another workspace, data files, or secrets; crash/timeout cleanup leaves no orphan; no shared Jcode process in multi-user production.

## FAZ 02 - Backend Architecture

Plan items: modularization, central authorization, secure configuration, structured errors, API contracts.

Current implementation:
- Monolithic `server.mjs` holds config, storage, ACP bridge, GitHub, auth, API router, static server. `handleApi` is one large function (`2910-5026`).
- Authorization is scattered helper functions (`isAdmin`, `requireProjectAccess`, `canAccessSession`, `isPathAllowed`) rather than a central policy engine. `isPathAllowed` is write-only.
- Structured errors partially exist (`workspaceError`, `statusCode`, JSON error shape) but no shared error class hierarchy and some messages are lost in `readBody`.
- API is unversioned (`/api/...`), no formal schema validation layer, no `src/` directory.
- Config comes from env read at module load; secrets and proxy settings are not validated centrally.

Roadmap:
1. Incrementally extract modules into `src/` (config, auth, users, permissions, projects, workspaces, filesystem, acp, github, changes, tasks, usage, security, audit) while preserving API contract and running regression tests after each move.
2. Introduce central authorization engine with default deny, read/write/deny path policy, project/session ownership checks, and policy versioning.
3. Add schema validation and explicit error classes with stable error codes.
4. Keep zero-dependency production unless a technical need is proven and reviewed.

Acceptance gate: existing API contract and UI pass regression tests; every endpoint goes through central authorization; no behavioral regressions in legacy mode.

## FAZ 03 - Database

Plan items: PostgreSQL schema, JSON migration, transactions, backup, data integrity.

Current implementation:
- JSON files only under `AETHER_DATA_DIR` (`server.mjs:998-1117`, `1062-1072`). No PostgreSQL driver/ORM, no migration scripts, no schema, no transaction layer, no backup automation.
- Some writes are atomic with mode `0600`; some plain writes remain (`sessions.json`, `workspaces.json`, model cache).
- In-memory state arrays are rewritten whole on change; single Node process assumption.

Status: Not started. PostgreSQL migration not started.

Roadmap:
1. Define schema for users, roles, permissions, sessions, MFA credentials, projects, repositories, path permissions, workspaces, change requests/files, approvals, GitHub installations/webhooks, tasks, notifications, security events, audit, usage, settings.
2. Build idempotent JSON migration with dry-run, backup, count/integrity checks, rollback plan.
3. Separate DB roles (app, migration, audit writer, read-only monitoring, backup) and use parameterized queries/transactions.
4. Move in-memory rate limits/challenges to persistent TTL store or document single-instance limit.

Acceptance gate: migration dry-run and rollback tested on copy of data; record counts match; app works on PostgreSQL with transaction tests; JSON write path disabled or controlled.

## FAZ 04 - Identity & Security

Plan items: authentication V2, MFA hardening, session management, SSE security, audit engine.

Current implementation:
- Present: scrypt password hashing, HttpOnly/SameSite/Secure cookies, hashed session tokens, idle/absolute expiry, login rate limit (spoofable IP), first-run setup (open takeover risk), TOTP MFA with replay protection, admin MFA reset, security events, active-session revoke, audit filters, SSE per-user caps and session filtering.
- Gaps: S-05 open setup, S-06 XFF trust, S-07 password reset leaves sessions, S-08 plaintext TOTP at rest, S-10 conditional CSRF, S-12 SSE unscoped events/replay, S-20 policy/timing, S-21 in-memory maps, S-23 audit sink. No self-service password reset/change, WebAuthn, recovery codes, step-up auth, 6-role RBAC, IP/account-based combined throttles.
- No live verification of MFA/login/session flows in this audit.

Roadmap:
1. Close P1 auth/session gaps (bootstrap trust, proxy IP, session revocation on password change, body limits, CSRF hardening).
2. Add self-service password change with current password, recovery codes, optional WebAuthn, step-up reauth for sensitive actions.
3. Harden MFA secret storage and move throttles/challenges to persistent TTL store.
4. Upgrade SSE with event visibility classes, sequence ids, replay boundary, user revocation enforcement.
5. Upgrade audit to append-only/tamper-evident store and external export.

Acceptance gate: security tests for setup, XFF spoof, password reset revocation, CSRF, SSE isolation, MFA replay, rate limit, audit tamper; penetration review of auth flows.

## FAZ 05 - GitHub & Validation

Plan items: GitHub App, immutable approvals, webhook security, validation pipeline, conflict management.

Current implementation:
- Present: PAT and GitHub App JWT/installation token cache, repo create/sync via codeload zip, branch/PR listing, REST push creating `aether/<user>/<cr-id>` branch and PR, remote compare conflict detection, raw-body HMAC webhook with PR state/merge notifications, immutable change-request snapshot files and `diffHash` verification at push.
- Gaps: no webhook delivery-id dedup/replay store (S-11), no validation pipeline/secret scanning/static analysis/test execution (S-19), approval not bound to validation report or policy version, limited CR state machine and no concurrent push lock (S-16), GitHub App key/webhook secret inherited by Jcode child (S-02), branch protection/ruleset automation absent, real GitHub unverified.

Roadmap:
1. Harden GitHub secret isolation and webhook delivery idempotency.
2. Implement validation pipeline in isolated containers (secret scan, SAST, dependency scan, tests, build), store signed/hashed report.
3. Extend CR state machine and approval tuple binding; add push locking and approval invalidation.
4. Add branch protection verification and GitHub API rate-limit/retry handling.

Acceptance gate: mock and real GitHub integration tests; duplicate webhook delivery ignored; invalid transition rejected; validation report mismatch blocks push; concurrent push blocked; no secrets in agent env.

## FAZ 06 - Frontend Architecture

Plan items: JavaScript modularization, state management, i18n, security hardening, performance.

Current implementation:
- Present: vanilla ES module UI in `public/app.js` (7516 lines), `public/index.html` (924 lines), layered CSS in `public/styles/*` (tokens, base, components, layout, views), 7 themes, Azerbaijani interface and error translation, local Markdown renderer with escaping, CSP self-only, no external dependencies, incremental rendering features, responsive layout and accessibility basics per existing reports.
- Gaps: no `public/core`, `public/services`, `public/components`, `public/features` module split; i18n text and error map are hardcoded in `app.js`, not `public/i18n/{index.js,az.json,en.json,tr.json}`; no virtualization; no DOMPurify (local renderer used); localStorage drafts/pins need documented shared-device caveat; prior UI test claims not re-run here.

Roadmap:
1. Extract modules without changing DOM IDs/behavior, keeping Azerbaijani default.
2. Move strings to centralized i18n JSON with az default and en/tr options, stable backend error codes for frontend translation.
3. Add virtualization for large transcripts, performance tests with synthetic 10k messages, memory/listener cleanup.
4. Keep escaping discipline and CSP; evaluate nonce/hash for styles.

Acceptance gate: existing IDs and localization tests pass; no regression in UI E2E; 10k-message performance target; zero unexpected console errors.

## FAZ 07 - Professional Developer Tools

Plan items: Monaco or CodeMirror, interactive terminal, advanced AI chat, advanced diff, code review.

Current implementation:
- Editor: textarea-based file editor with line numbers, save/revert/delete, binary/too-large states, write ACL enforced server-side, unsaved guard. Monaco/CodeMirror not present.
- Terminal: optional one-shot container command console only; no xterm.js, WebSocket, or PTY. Plan says interactive terminal only after P0 isolation succeeds; P0 is not complete.
- Chat: streaming renderer, Markdown, tool cards, reasoning, plan/subagents, command palette, fork/export per source and existing reports; advanced caching/prompt history/draft recovery partial; virtualization absent; live provider unverified.
- Diff/code review: unified diff with line numbers, markers, collapse, file filter; no side-by-side diff, inline comments, multi-reviewer, validation results UI.
- No LSP/IntelliSense.

Roadmap:
1. Do not enable interactive terminal until FAZ 01 P0 gates pass.
2. Choose editor approach (self-hosted CodeMirror or Monaco with CSP review), implement tabs, find/replace, diff view, read-only policy from backend.
3. Expand diff/review UI with side-by-side, inline comments, viewed state, validation report display.
4. Improve chat with large transcript virtualization, prompt history, reconnect improvements, safe rendering.

Acceptance gate: editor write attempts on read-only paths rejected by server; terminal WebSocket auth/origin/ownership checks pass if added; review UI matches server state; CSP preserved.

## FAZ 08 - Workspace & Collaboration

Plan items: snapshot engine, task management, application preview, notifications.

Current implementation:
- Present: per-user workspace copies with baseline manifest, workspace diff, immutable change-request snapshots, tasks with CRUD/assignment/status/priority/due date/labels/project and assignment notifications, in-app notification center with read state, SSE notifications.
- Missing: manual/automatic snapshots, before-agent/before-revert snapshots, version history/restore, retention/storage quotas, snapshot integrity checks; task subtasks/dependencies/comments/attachments/acceptance criteria/per-task ACL narrowing; task-linked workspace flow; live application preview; notification preferences/desktop delivery verified.

Roadmap:
1. Implement workspace snapshot engine with hashes, retention, restore, ACL reapplication on restore.
2. Extend task model and API; link tasks to workspaces/change requests; enforce per-task narrowing.
3. Evaluate application preview in isolated runtime with port policy and auth.
4. Expand notification delivery and preferences.

Acceptance gate: snapshot restore respects ACL and integrity; task permission never expands user rights; preview cannot expose host services; notifications survive reload.

## FAZ 09 - Observability

Plan items: metrics, runtime monitoring, resource quotas, security center, emergency controls.

Current implementation:
- Present: `/api/system/metrics` with real CPU/load/memory/disk/process/uptime; local security events and active session UI; audit UI; runtime status endpoint honest about disabled terminal.
- Missing: Prometheus/OpenTelemetry/Pino integration, runtime health monitoring per user container, resource quotas/cgroups, alerting, emergency lockdown/kill switch, external audit export/SIEM, structured correlation IDs.
- Existing metrics are local-process only and admin-gated.

Roadmap:
1. Add structured logs with correlation/request IDs and secret masking.
2. Add runtime/container health monitoring and lifecycle reconciliation.
3. Enforce CPU/memory/disk quotas for runtimes and workspaces.
4. Add alerting, emergency disable/revoke controls, external metrics/log sink.

Acceptance gate: metrics/logs do not leak secrets; alerting works on failed runtimes/auth spikes; emergency lockdown revokes sessions and agents; quota enforcement tested.

## FAZ 10 - Testing & CI/CD

Plan items: repository test migration, automated security testing, browser testing, accessibility, load testing, GitHub Actions.

Current implementation:
- `tests/test-terminal-runtime.mjs` and `tests/test-localization-az.mjs` exist. Many ad-hoc suites under `data/` (`test-multiuser-api.mjs`, `test-optionc-api.mjs`, `test-deploy-modes.mjs`, `test-multiuser-e2e.mjs`, `test-optionc-ui.mjs`, mock GitHub, CDP helpers) are present according to directory listing and prior reports.
- No `package.json` test script, no CI workflow (`.github/` absent), no Playwright/axe-core/k6/autocannon dependencies, no semgrep/gitleaks/trivy/OSV/ZAP configs.
- Tests were not re-run in this audit.

Roadmap:
1. Move/keep deterministic tests in `tests/`, remove dependence on production `data/`, use isolated `AETHER_DATA_DIR` and ephemeral ports.
2. Add CI workflow with syntax checks, unit/API tests, isolated browser tests, and security scans (gitleaks, semgrep, OSV/Trivy for images).
3. Add accessibility scan (axe-core) and load tests (k6/autocannon) for SSE and API.
4. Add container escape/lifecycle tests on Linux runner with rootless Podman/Docker.
5. Add restore/backup tests.

Acceptance gate: CI green on clean checkout; no test touches port 8787 or real data; security scans configured; coverage includes P0 isolation and negative auth/ACL cases.

## FAZ 11 - Production Readiness

Plan items: secure deployment, recovery testing, independent security review, final regression testing, documentation.

Current implementation:
- `deploy/aether.env.example`, `deploy/aether.service`, `deploy/nginx-aether.conf`, `deploy/README.md` exist and document systemd hardening, TLS proxy, env, backup tar example, security notes.
- Missing/blocked: no recovery drill evidence, no independent security review closure, no final regression run in this audit, no CI/CD, no PostgreSQL, no per-user runtime isolation, no scheduled backups, package version still 0.1.0, checkout lacks `.git`, Windows dev host lacks Docker/Podman/PostgreSQL.
- `docs/enterprise-gap.md` and `docs/ui/TEST_REPORT.md` record known gaps; audit findings S-01 to S-24 remain open unless separately fixed.

Roadmap:
1. Complete FAZ 01-05 P0/P1 gates first; do not expose production multi-user without them.
2. Add automated backup/restore drill and document RPO/RTO.
3. External/independent security review and penetration test; close P0/P1 findings.
4. Final regression across API, browser, container, real GitHub mock/live, localization, accessibility, load.
5. Update version metadata to v0.2.0 only when release gates pass; finalize runbooks and incident/emergency procedures.

Acceptance gate: all P0 closed with evidence; P1 accepted or closed; restore tested; penetration review documented; CI green; deployment validated on Linux VPS with HTTPS and multi-user mode; no open secret/isolation gaps.

## Cross-phase dependencies and immediate next priorities

1. FAZ 01 P0 (per-user runtime isolation, secret isolation, fail-closed startup) is the hard blocker for production multi-user and for interactive terminal; it is currently blocked on this Windows host due to missing Docker/Podman and requires Linux verification.
2. FAZ 04 P1 fixes (setup takeover, XFF trust, password-reset session revocation, body caps, CSRF) are low-cost and should precede any external exposure.
3. FAZ 02 central authorization/read ACL and FAZ 05 validation pipeline are the next core security milestones.
4. FAZ 03 PostgreSQL migration has not started and can proceed in parallel with modularization once contracts are stable.
5. FAZ 06/07/08 feature work should not jump ahead of P0 security gates; no P2 feature should be enabled in production while P0 phases fail.
6. FAZ 10 CI and security scanning should be added early enough to verify every later phase.

## Audit honesty statement

- No phase is recorded as PASS.
- No live server, test suite, container, GitHub call, PostgreSQL database, or browser session was executed during this audit.
- Prior test claims from `docs/ui/TEST_REPORT.md` are annotated as prior records, not current verification.
- Git baseline commit `e9c68b3` and branch `aether-v0.2.0` should be verified in an environment with `.git` metadata before merging or release tagging.
- Only files written by this worker: `docs/audit/SOURCE_CODE_AUDIT.md`, `SECURITY_AUDIT.md`, `API_INVENTORY.md`, `DEPENDENCY_AUDIT.md`, `THREAT_MODEL.md`, `FEATURE_INVENTORY.md`, `IMPLEMENTATION_ROADMAP.md`.

## First-slice verification addendum (2026-12-19, root agent)

Branch: `aether-v0.2.0` created on GitHub from `main` `e9c68b3` (API status 201, same SHA). Pushed changes stay on the development branch; `main` is unchanged.

Tests executed after the first slice on this host:

- `tests/test-localization-az.mjs`: 7/7 (includes 81/81 backend error mappings)
- `tests/test-v02-filesystem-policy.mjs`: 7/7
- `tests/test-v02-runtime-policy.mjs`: 4/4
- `tests/test-v02-filesystem-api.mjs`: 8/8
- `tests/test-v02-proxy-trust.mjs`: 4/4
- `tests/test-v02-auth-hardening.mjs`: 4/4
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41
- `data/test-deploy-modes.mjs`: 11/11
- `data/test-az-ui.mjs`: 38/38
- `data/test-optionc-ui.mjs`: 50/50

Not run or blocked for this slice: container lifecycle/isolation tests (Docker/Podman absent on host), PostgreSQL migration tests (not implemented), and the local `e2e-multiuser`, `multiuser-e2e`, `legacy-smoke-isolated`, `ui-smoke` and `test-terminal-runtime` suites were not rerun after this slice. Live server process on port 8787 was left running the pre-slice process; v0.2 changes were verified with isolated servers only.

## Multi-ACP runtime verification addendum (2026-12-19, root agent)

Implemented `src/runtime/acp-manager.mjs` and refactored `server.mjs` so multi-user workspaces use per-workspace/per-owner Jcode ACP processes with isolated `JCODE_HOME` under `DATA_DIR/runtime-homes`, per-runtime pending/timeout/backpressure handling, session registration guards and structured timeout/mismatch errors. Legacy mode keeps the shared default runtime. See `docs/audit/SECURITY_AUDIT.md` and `docs/audit/SOURCE_CODE_AUDIT.md` for details and remaining limits.

Tests executed after this update:

- `tests/test-v02-acp-manager.mjs`: 9/9 (mock ACP fixture)
- `tests/test-v02-filesystem-api.mjs`: 9/9 (real Jcode isolated session creation for two users)
- `data/test-multiuser-e2e.mjs`: 24/24 (browser E2E with isolated runtime session creation)
- `data/test-az-ui.mjs`: 38/38
- `data/test-optionc-ui.mjs`: 50/50
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41
- `data/test-deploy-modes.mjs`: 11/11
- `tests/test-terminal-runtime.mjs`: 9/9
- `tests/test-localization-az.mjs`: 7/7
- `tests/test-v02-filesystem-policy.mjs`: 7/7
- `tests/test-v02-runtime-policy.mjs`: 4/4
- `tests/test-v02-proxy-trust.mjs`: 4/4
- `tests/test-v02-auth-hardening.mjs`: 4/4

Still not run or not implemented for this update: container execution/isolation on Linux (Docker/Podman unavailable here), `data/e2e-multiuser.mjs`, `data/test-legacy-smoke-isolated.mjs`, `data/ui-smoke.mjs`, PostgreSQL migration, OS-level ACL, TOTP encryption, strict CSRF, webhook dedup, SSE replay, budget reservation, validation pipeline, modular frontend, Monaco/CodeMirror, interactive terminal. No phase is marked PASS.

## MFA secret vault verification addendum (2026-12-19, root agent)

Implemented `src/auth/secret-vault.mjs`: AES-256-GCM authenticated encryption for MFA TOTP secrets, key-id envelope, key rotation support, production fail-closed MFA setup without a key, boot-time legacy plaintext migration and encrypted login/disable paths. `deploy/aether.env.example` documents `AETHER_ENCRYPTION_KEY`, `AETHER_ENCRYPTION_KEY_FILE`, `AETHER_ENCRYPTION_KEYS` and `AETHER_ENCRYPTION_KEY_ID`. `public/app.js` maps the new 503 error to Azerbaijani.

Tests executed after this update:

- `tests/test-v02-secret-vault.mjs`: 6/6
- `tests/test-v02-mfa-vault-api.mjs`: 5/5
- `tests/test-localization-az.mjs`: 7/7 (82/82 backend errors, 102 entries)
- `tests/test-v02-auth-hardening.mjs`: 4/4
- `tests/test-v02-acp-manager.mjs`: 9/9
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41

Still not implemented or not verified: production multi-user boot (blocked on container isolation), OS-level key separation from a same-UID agent, Argon2id, recovery codes, step-up authentication, strict CSRF, webhook dedup, SSE replay, budget reservation, PostgreSQL migration, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, browser rerun after this vault slice. No phase is marked PASS.

## Webhook dedup and auth throttle verification addendum (2026-12-19, root agent)

Implemented `src/gateway/webhook-dedup.mjs` and wired it into `POST /api/github/webhook`: delivery id tracking with 24 hour TTL, 5000 entry cap, payload-hash fallback, duplicate 200 responses, idempotent unchanged PR state handling, and signature verification before tracking. Also added dummy scrypt verification for unknown usernames and periodic/insertion-time pruning of `loginAttempts` and `mfaChallenges` with a 5000 entry cap and 60 second unref sweep.

Tests executed after this update:

- `tests/test-v02-webhook-dedup.mjs`: 7/7
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41
- `data/test-deploy-modes.mjs`: 11/11
- `tests/test-v02-mfa-vault-api.mjs`: 5/5
- `tests/test-v02-auth-hardening.mjs`: 4/4

Remaining gaps: webhook replay after 24h TTL or across multiple instances, out-of-order events, strict CSRF, SSE replay, budget reservation, PostgreSQL migration, Argon2id, recovery codes, step-up auth, container isolation, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## Strict CSRF verification addendum (2026-12-19, root agent)

Implemented `src/security/csrf.mjs` and replaced the inline Origin-only check in `server.mjs`: Origin, Referer and Sec-Fetch-Site are validated in multi-user mode, invalid values return 403 `invalid origin`, and `AETHER_CSRF_STRICT=1` or production mode rejects mutating requests without same-origin evidence. Safe methods, legacy mode and the HMAC-authenticated webhook stay exempt. `deploy/aether.env.example` documents the strict setting.

Tests executed after this update:

- `tests/test-v02-csrf.mjs`: 3/3
- `data/test-multiuser-api.mjs`: 41/41
- `data/test-multiuser-e2e.mjs` with `AETHER_CSRF_STRICT=1`: 24/24

Remaining gaps: no per-session CSRF token, non-browser production clients must send same-origin Origin/Referer, SSE replay, budget reservation, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## SSE scoping and replay verification addendum (2026-12-19, root agent)

Implemented `src/gateway/sse-events.mjs` (monotonic sequence ids, 500-entry / 4 MiB history cap, Last-Event-ID replay with reset reasons, centralized audience scoping) and wired it into `broadcast`, `/api/events`, ACP exit/agent-request events, `change_request_updated`, and the `ready` workspace field. `public/app.js` handles `events_reset` with state/notification refreshes.

Tests executed after this update:

- `tests/test-v02-sse-replay.mjs`: 3/3
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41
- `tests/test-v02-webhook-dedup.mjs`: 7/7
- `tests/test-v02-csrf.mjs`: 3/3
- `tests/test-v02-mfa-vault-api.mjs`: 5/5
- `tests/test-v02-acp-manager.mjs`: 9/9
- `data/test-az-ui.mjs`: 38/38
- `data/test-optionc-ui.mjs`: 50/50

Remaining gaps: replay is in-memory and process-local, reset triggers refresh rather than full transcript replay, no typed visibility enum or SSE load/storm test, budget reservation, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## Prompt budget reservation verification addendum (2026-12-19, root agent)

Implemented `src/gateway/budget-reservations.mjs` and wired reservation checks/release into `POST /api/sessions/:id/prompt` for users with token or cost limits: 402 when actual plus reserved tokens reach the token limit, reservation release on completion/error, TTL expiry and a 10000 entry cap. Documented `AETHER_PROMPT_RESERVATION_TOKENS` and `AETHER_PROMPT_RESERVATION_TTL_MS` in `deploy/aether.env.example`.

Tests executed after this update:

- `tests/test-v02-budget-reservations.mjs`: 3/3
- `data/test-optionc-api.mjs`: 28/28
- `data/test-multiuser-api.mjs`: 41/41
- `tests/test-localization-az.mjs`: 7/7

Remaining gaps: fixed token estimate is not a real tokenizer, no cost reservation, no per-user prompt concurrency limit, no live concurrent provider test, reservations are in-memory only, PostgreSQL migration, container isolation, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## Container isolation driver verification addendum (2026-12-19, root agent)

Implemented `src/runtime/container-driver.mjs` and wired it into `acp-manager.mjs` and `runtime-policy.mjs`: hardened docker/podman arguments, per-runtime workspace/JCODE_HOME mounts, env-by-name secret passing, image requirement fail-closed, container cleanup on runtime failure/stopAll, and documented env settings. Container execution remains unverified on this Windows host (no Docker/Podman).

Tests executed after this update:

- `tests/test-v02-container-driver.mjs`: 5/5 (mock CLI + mock ACP integration)
- `tests/test-v02-runtime-policy.mjs`: 4/4
- `tests/test-v02-acp-manager.mjs`: 9/9
- `tests/test-v02-filesystem-api.mjs`: 9/9

Blocked/remaining: live Linux rootless container run and escape/cleanup verification, image build/digest pinning, egress proxy for `--network none`, custom seccomp/AppArmor profile, PostgreSQL migration, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## PostgreSQL schema and exporter design addendum (2026-12-19, root agent)

Started FAZ 03 with `deploy/postgres/schema.sql`, `deploy/postgres/README.md`, `docs/audit/POSTGRESQL_DESIGN.md` and `tools/postgres-export.mjs` (JSON to idempotent SQL, mode `600` output, count/warning summary, schema inclusion option). Runtime storage remains JSON; no PostgreSQL driver or storage adapter exists yet.

Tests executed after this update:

- `tests/test-v02-postgres-export.mjs`: 5/5

Blocked/remaining: PostgreSQL/psql absent on host, so schema application, inserts, constraints, count/rollback verification and dry run are unverified; runtime cutover/storage adapter and driver decision open; audit hash chain, snapshot/blob storage, multi-instance locks, Argon2id, recovery codes, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI. No phase is marked PASS.

## MFA recovery codes addendum (2026-12-19, root agent)

Added single-use recovery codes for MFA (`src/auth/recovery-codes.mjs`, server integration, Azerbaijani UI display at activation and recovery-code login input). Recovery codes are salted scrypt hashes, shown once, replay-protected, counted in user summaries and cleared on disable/admin reset.

Tests executed after this update:

- `tests/test-v02-recovery-codes.mjs`: 4/4
- Regressions: `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, browser `data/test-optionc-ui.mjs` 50/50.

Blocked/remaining: no regenerate/management UI; existing MFA users must re-enroll; recovery codes not accepted for disable/step-up; Argon2id, step-up auth, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Admin MFA enforcement addendum (2026-12-19, root agent)

Added admin MFA enforcement for privileged admin endpoints (`src/auth/admin-mfa.mjs`, `AETHER_REQUIRE_ADMIN_MFA` with production default, `GET /api/auth/status` `adminMfaRequired`, Azerbaijani error mapping).

Tests executed after this update:

- `tests/test-v02-admin-mfa.mjs`: 3/3
- Regressions: `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `data/test-deploy-modes.mjs` 11/11, `tests/test-v02-auth-hardening.mjs` 4/4.

Blocked/remaining: path-based admin MFA gate, no first-run enrollment wizard/grace, step-up authentication, Argon2id, WebAuthn, password reset, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Recovery code regeneration addendum (2026-12-19, root agent)

Added `POST /api/auth/mfa/recovery-codes/regenerate` (password plus replay-protected TOTP) and Settings UI button, closing the earlier regeneration gap. Tests: `tests/test-v02-recovery-codes.mjs` 5/5, `tests/test-localization-az.mjs` 7/7.

Blocked/remaining: existing MFA users without codes must re-enroll; step-up authentication, Argon2id, WebAuthn, password reset, validation pipeline, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Validation preflight addendum (2026-12-19, root agent)

Started FAZ 05 with `src/validation/preflight.mjs` and submit integration: snapshot integrity, base commit, path permission, file size, protected file warning, high-confidence secret scanning, review readiness and SHA-256 report hash. Blocking failures reject with `422 VALIDATION_FAILED`; clean submissions store the report. Design and gaps: `docs/audit/VALIDATION_PIPELINE.md`.

Tests executed after this update:

- `tests/test-v02-validation-pipeline.mjs`: 4/4
- Regressions: `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-terminal-runtime.mjs` 9/9.

Blocked/remaining: static analysis, dependency analysis, unit/integration tests and build verification are `skipped` until an isolated validation container runner exists; report hash not bound to approval/artifact; no validation detail UI; Linux container runtime and PostgreSQL dry run absent on this host; step-up auth, Argon2id, WebAuthn, password reset, frontend module split, Monaco/CodeMirror, interactive terminal, CI; no phase is marked PASS.

## Password change addendum (2026-12-19, root agent)

Added self-service password change (`POST /api/auth/password`) with session rotation, other-session revocation, failed-attempt throttling and Azerbaijani Settings UI.

Tests executed after this update:

- `tests/test-v02-password-change.mjs`: 3/3
- Regressions: `tests/test-localization-az.mjs` 7/7.

Blocked/remaining: self-service password reset, Argon2id, WebAuthn, step-up auth, complexity/breach checks, persistent rate limits, validation container/tool execution, artifact/approval hash binding, validation detail UI, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Validation approval binding addendum (2026-12-19, root agent)

Bound approvals and pushes to validation report integrity: `approve` verifies snapshot/report hashes and stores `approval`; `push` verifies report hash and approval binding; report hash helpers added.

Tests executed after this update:

- `tests/test-v02-validation-pipeline.mjs`: 4/4
- Regressions: `tests/test-localization-az.mjs` 7/7, `data/test-multiuser-api.mjs` 41/41, `data/test-multiuser-e2e.mjs` 24/24.

Blocked/remaining: append-only/signed approvals and commit/PR binding, validation container/tool execution, validation detail UI, self-service password reset, Argon2id, WebAuthn, step-up auth, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Validation summary UI addendum (2026-12-19, root agent)

Displayed localized validation report summary in admin review and Changes views, closing the validation UI display gap.

Tests executed after this update:

- `tests/test-localization-az.mjs`: 7/7
- Browser `data/test-optionc-ui.mjs`: 50/50.

Blocked/remaining: append-only/signed approvals and commit/PR binding, validation container/tool execution, self-service password reset, Argon2id, WebAuthn, step-up auth, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Argon2id password hashing addendum (2026-12-19, root agent)

Implemented zero-dependency Argon2id password hashing with Node built-in `crypto.argon2Sync`, legacy scrypt verification and login-time hash upgrade, `AETHER_PASSWORD_HASHING` mode control and audit/security events.

Tests executed after this update:

- `tests/test-v02-password-hashing.mjs`: 3/3
- Regressions: `tests/test-v02-password-change.mjs` 3/3, `tests/test-v02-auth-hardening.mjs` 4/4, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41.
- Browser regressions: `data/test-optionc-ui.mjs` 50/50, `data/test-multiuser-e2e.mjs` 24/24.

Blocked/remaining: Node 20/22 runtimes fall back to scrypt; tunable Argon2 cost parameters, WebAuthn, step-up auth, self-service password reset, breach checks, append-only/signed approvals and commit/PR binding, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## TOTP module extraction addendum (2026-12-19, root agent)

Extracted TOTP/base32 helpers into `src/auth/totp.mjs` (FAZ 02 modularization) with RFC 6238 vector tests. Tests: `tests/test-v02-totp.mjs` 4/4; regressions `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-v02-recovery-codes.mjs` 5/5.

Blocked/remaining unchanged: Node 20/22 scrypt fallback, tunable Argon2 cost, WebAuthn, step-up auth, self-service password reset, breach checks, append-only/signed approvals and commit/PR binding, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Audit hash chain addendum (2026-12-19, root agent)

Implemented tamper-evident audit hash chaining (`src/audit/audit-chain.mjs`, boot migration, chained `auditAction`, admin `GET /api/audit/verify`, `docs/audit/AUDIT_CHAIN.md`). Design honestly documents missing external anchor/signing.

Tests executed after this update:

- `tests/test-v02-audit-chain.mjs`: 3/3
- Regressions: `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-localization-az.mjs` 7/7, `tests/test-v02-auth-hardening.mjs` 4/4.

Blocked/remaining: external audit anchor/checkpoints, entry signatures or append-only sink, UI verification status and operational alert, Node 20/22 scrypt fallback, WebAuthn, step-up auth, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Audit chain UI addendum (2026-12-19, root agent)

Added on-demand audit chain verification button/status in Admin Audit tab with localized output. Tests: `tests/test-localization-az.mjs` 7/7, browser `data/test-optionc-ui.mjs` 50/50.

Blocked/remaining: external audit anchor/checkpoints, signatures/append-only sink, automatic check or operational alert on boot failure, Node 20/22 scrypt fallback, WebAuthn, step-up auth, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Step-up authentication addendum (2026-12-19, root agent)

Implemented session-bound step-up authentication for admins with MFA enabled: `POST /api/auth/step-up`, sensitive-action gate (`403 STEP_UP_REQUIRED`), localized prompt modal with automatic retry, audit/security events, and tests (`tests/test-v02-step-up.mjs` 3/3, browser `tests/test-v02-step-up-ui.mjs` 1/1).

Blocked/remaining: WebAuthn/passkey step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, step-up validity countdown; external audit anchor/checkpoints, signatures/append-only sink, automatic check or operational alert on boot failure, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Signed audit checkpoint addendum (2026-12-19, root agent)

Added HMAC-SHA256 signed audit checkpoints (`src/audit/audit-checkpoints.mjs`), boot verification, `POST /api/audit/checkpoint`, checkpoint status in `GET /api/audit/verify`, localized Admin Audit anchor status/button, and `tests/test-v02-audit-checkpoints.mjs` 3/3 plus browser `tests/test-v02-audit-checkpoint-ui.mjs` 1/1. `docs/audit/AUDIT_ANCHOR_CHECKPOINTS.md` documents format, API, and limits.

Blocked/remaining: off-host/remote audit anchor or transparency log (local signed checkpoints exist; local anchor deletion is not detectable), per-entry signatures/append-only sink, automatic checkpoint after every audit entry, boot-failure operational alert, WebAuthn/passkey step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, UI step-up countdown, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Signed approval addendum (2026-12-19, root agent)

Added expiring HMAC-SHA256 signed change approvals (`src/validation/approval-signature.mjs`): approve stores expiry + signature; push verifies both. Tests: `tests/test-v02-approval-signature.mjs` 4/4, `tests/test-v02-validation-pipeline.mjs` 4/4, localization 7/7. Docs: `docs/audit/APPROVAL_SIGNING.md`.

Blocked/remaining: asymmetric reviewer signatures/append-only approval history/re-approval endpoint/UI expiry display; off-host audit anchor, per-entry signatures/append-only sink, automatic checkpointing, boot alert, WebAuthn step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, UI step-up countdown, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Health endpoint addendum (2026-12-19, root agent)

Added `/health/live` and `/health/ready` (`src/runtime/health.mjs`, optional `AETHER_HEALTH_TOKEN` gating, real storage/audit-chain/anchor/MFA-vault checks, 503 when not ready) with `tests/test-v02-health.mjs` 4/4 and `docs/audit/HEALTH_ENDPOINTS.md`.

Blocked/remaining: health probes for external GitHub/AI/container runtime and deployment HEALTHCHECK examples; emergency/lockdown controls; asymmetric reviewer signatures/append-only approval history/re-approval endpoint/UI expiry display; off-host audit anchor, per-entry signatures/append-only sink, automatic checkpointing, boot alert, WebAuthn step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, UI step-up countdown, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## Emergency control addendum (2026-12-19, root agent)

Implemented admin emergency controls (`/api/emergency/*`, persisted `emergency.json`, admin "Fövqəladə" tab, ACP non-permanent `stopAll`, workspace/push/AI/lockdown gates, suspend user/session revoke, RECOVER recovery, audit/security events, step-up/admin-MFA coverage). Tests: `test-v02-emergency.mjs` 6/6, browser `test-v02-emergency-ui.mjs` 1/1, step-up, admin-mfa, acp-manager 9/9, optionc-api 28/28, optionc-ui 50/50, localization 7/7. Docs: `docs/audit/EMERGENCY_CONTROLS.md`.

Blocked/remaining: break-glass recovery token/quorum, lockdown GET restriction for non-admins, per-project freeze, cancelling in-flight prompts; health probes for external GitHub/AI/container runtime and deployment HEALTHCHECK examples; asymmetric reviewer signatures/append-only approval history/re-approval endpoint/UI expiry display; off-host audit anchor, per-entry signatures/append-only sink, automatic checkpointing, boot alert, WebAuthn step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, UI step-up countdown, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, CI, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.

## CI addendum (2026-12-19, root agent)

Added `.github/workflows/ci.yml` (read-only permissions, SHA-pinned checkout/setup-node, syntax check + `scripts/run-ci-tests.mjs`), `AETHER_SKIP_ACP_BOOT` test-only handling for runners without jcode, and `docs/audit/CI.md`. Local no-jcode simulation: 27/27 test files passed, `test-v02-filesystem-api.mjs` skipped.

Blocked/remaining: actual GitHub-hosted run, browser UI CI, data/ tests migration, lint/static/secret/dependency/container scans, release/deploy workflows; break-glass recovery token/quorum, lockdown GET restriction, per-project freeze, in-flight prompt cancellation; health probes for external GitHub/AI/container runtime and deployment HEALTHCHECK examples; asymmetric reviewer signatures/append-only approval history/re-approval endpoint/UI expiry display; off-host audit anchor, per-entry signatures/append-only sink, automatic checkpointing, boot alert, WebAuthn step-up, per-action TTLs, gating `POST /api/users`, legacy-mode MFA, UI step-up countdown, self-service password reset, validation container/tool execution, frontend module split, Monaco/CodeMirror, interactive terminal, live Docker/Podman, live PostgreSQL migration dry run and runtime storage adapter; no phase is marked PASS.
