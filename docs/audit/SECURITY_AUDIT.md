# Aether Security Audit (Phase 00)

Date: 2026-12-19
Scope: `server.mjs`, `terminal-runtime.mjs`, `public/app.js`, `public/index.html`, `public/styles` (not exhaustively reviewed), `deploy/`, `tests/`, `docs/`
Method: static code review only. No server start/stop, no port 8787 access, no live probing, no source edits. Only `docs/audit/*.md` was written.

Severity scale:

- P0: blocks production multi-user deployment or breaks a core security boundary.
- P1: serious security weakness that should be fixed before exposure to untrusted users.
- P2: meaningful hardening gap, defense-in-depth issue, or availability risk.
- P3: minor hardening, hygiene, or policy improvement.

No finding below is presented as a verified exploit beyond what the source shows. Container, GitHub, and live-provider behavior was not executed.

> **Implementation update (first v0.2 slice, 2026-12-19):** The findings below are the pre-implementation audit baseline. The first slice on branch `aether-v0.2.0` added `src/security/filesystem-policy.mjs`, `src/runtime/env-policy.mjs`, `src/runtime/runtime-policy.mjs` and `src/security/proxy-trust.mjs`, and changed `server.mjs` as follows:
>
> - S-02 partially mitigated: Jcode child receives an explicit allowlist env (`PATH`/system vars, `JCODE_*`, known provider credentials); Aether, GitHub, webhook, database, session/encryption/signing secrets are stripped. Same-uid filesystem access remains open until container isolation.
> - S-04 mitigated at the API/application layer: one central policy engine handles path normalization, symlink checks, READ_ONLY/READ_WRITE semantics, protected paths (`.env`, `.env.*` except examples, private keys, `.git`, ignored dirs) and optional `denyPaths` (deny wins). Denied/protected files are excluded from workspace materialization, listings, diffs, reads, writes, deletes and reverts. Admin is also blocked from protected files. OS-level enforcement inside the Jcode process is still missing.
> - S-05 mitigated: when `AETHER_SETUP_TOKEN` is configured or the server runs in production, `POST /api/auth/setup` requires a matching `x-aether-setup-token` header or `body.setupToken`; otherwise setup is refused.
> - S-06 fixed: forwarded headers are trusted only from a loopback proxy or when `AETHER_TRUST_PROXY=1`; `X-Real-IP` and valid `X-Forwarded-For` are validated, invalid values ignored; bundled Nginx overwrites `X-Forwarded-For` with `$remote_addr`; cookie `Secure` proto uses the same trust policy.
> - S-07 fixed: admin password change, MFA reset and deactivation now revoke all web sessions for the target user, clear MFA challenges and close that user's SSE clients.
> - S-09 fixed: JSON request bodies are capped at 2 MiB with HTTP 413.
> - S-01/S-03 remain open P0: Jcode still runs as one shared process in development/legacy mode and container isolation is not implemented (Docker/Podman absent on this host). A fail-closed guard now refuses multi-user production boot without container isolation and refuses unimplemented `AETHER_RUNTIME_ISOLATION=container`; `/api/runtime/status` reports the active policy.
> - Remaining open: S-08 plaintext TOTP/JSON file modes, S-10 strict CSRF, S-11 webhook dedup, S-12 SSE sequence/replay, S-13 multi-ACP request timeouts/reconnect, S-14 budget reservation, S-15 container lifecycle and image pinning, S-16 approval state machine, S-17 legacy exposure, S-18 mount-level ACL, S-19 validation pipeline, S-20 Argon2id migration, S-21 rate-limit pruning, S-23 audit sink.
>
> Verification for this slice is recorded in `docs/audit/IMPLEMENTATION_ROADMAP.md`; no production-readiness PASS is claimed.

## Summary

| ID | Severity | Finding | Primary location |
|---|---|---|---|
| S-01 | P0 | One shared Jcode ACP process for all users; agent tools run as the Aether service user | `server.mjs:846-865`, `server.mjs:977-990` |
| S-02 | P0 | Jcode child inherits most server env; only two secrets are deleted; same-uid access to data files | `server.mjs:850-860`, `server.mjs:14`, `server.mjs:998-1117` |
| S-03 | P0 (blocked) | Per-user container isolation for Jcode not implemented or verified; host has no Docker/Podman | `terminal-runtime.mjs:39-45`, host check |
| S-04 | P1 | Workspace file GET/listing does not enforce path ACL; ACL is write-only allowlist, no denyPaths | `server.mjs:3903-3960`, `server.mjs:3966-3995`, `server.mjs:2138-2214` |
| S-05 | P1 | First-run admin setup is unauthenticated while zero users exist | `server.mjs:2971-3002` |
| S-06 | P1 | Client-supplied X-Forwarded-For is trusted; rate limit and audit IP can be spoofed behind default Nginx config | `server.mjs:1855-1862`, `deploy/nginx-aether.conf` |
| S-07 | P1 | Admin password reset does not revoke existing web sessions | `server.mjs:3257-3262`, `server.mjs:3306-3311` |
| S-08 | P1 | TOTP secrets and state files readable by same-uid Jcode child; some writes are non-atomic/default mode | `server.mjs:1464-1541`, `server.mjs:38-40`, `server.mjs:1062-1072` |
| S-09 | P2 | JSON request bodies have no size cap; `readBody` buffers unbounded data | `server.mjs:2842-2861` |
| S-10 | P2 | CSRF check only runs when Origin is present; no strict cookie-auth origin requirement | `server.mjs:2925-2939` |
| S-11 | P2 | GitHub webhook has HMAC verification but no delivery-id deduplication/replay store | `server.mjs:2730-2830` |
| S-12 | P2 | Unscoped SSE broadcasts can reach every authenticated client; no sequence IDs or replay boundary | `server.mjs:799-835`, `server.mjs:2820` |
| S-13 | P2 | ACP RPC has no request timeout or reconnect; one hung or crashed shared runtime affects all users | `server.mjs:837-844`, `server.mjs:908-915`, `server.mjs:964-975` |
| S-14 | P2 | Budget check is pre-prompt only, no reservation; concurrent prompts can exceed limit | `server.mjs:1663-1676`, `server.mjs:4880-4894` |
| S-15 | P2 | Terminal runtime timeout kills CLI, not guaranteed container; mutable image tag; no custom seccomp/AppArmor | `terminal-runtime.mjs:53`, `terminal-runtime.mjs:84-122`, `terminal-runtime.mjs:329-336` |
| S-16 | P2 | Change approval is snapshot-hash checked but lacks validation report binding and full state machine | `server.mjs:2607-2725`, `server.mjs:4314-4418` |
| S-17 | P2 | Legacy single-user mode is unauthenticated admin by default if exposed | `server.mjs:13`, `server.mjs:1156-1158`, `server.mjs:1903-1905` |
| S-18 | P2 | `AETHER_TERMINAL_WRITABLE=1` mounts workspace rw and bypasses per-path ACL inside container | `terminal-runtime.mjs:83`, `terminal-runtime.mjs:122` |
| S-19 | P2 | No validation pipeline, secret scanning, or automated test execution on submitted changes | `server.mjs:4204-4290` (submit path only) |
| S-20 | P3 | Login user-enumeration timing; password min length 10 and scrypt instead of Argon2id policy | `server.mjs:3018-3023`, `server.mjs:1162-1179`, `server.mjs:2977`, `server.mjs:3206` |
| S-21 | P3 | In-memory rate-limit and MFA challenge maps lack full expiry pruning | `server.mjs:1022`, `server.mjs:1052`, `server.mjs:3030-3040` |
| S-22 | P3 | `workspaceDirWritable` is an approximation of actual path policy | `server.mjs:2428-2441` |
| S-23 | P3 | Audit log is mutable JSON capped at 5000 with no external append-only sink | `server.mjs:1923-1937` |
| S-24 | P3 | Repo hygiene: stray root files and `data/` filled with test artifacts/profiles | workspace root, `data/` |

## Findings

### S-01 (P0) Shared Jcode process and host-user agent tools

File/function/lines: `server.mjs:846-865` (`startAcp`), `server.mjs:382-390` (`createSessionForCwd`), `server.mjs:977-990` (`boot`), `server.mjs:4790-5023` (session routes).

Evidence: `startAcp` spawns one `jcode acp` child for the whole server. All sessions, including sessions owned by different developers, use that same process and its `-C WORKSPACE` root. Session creation passes arbitrary `cwd` to `session/new`. The ACP capability block disables ACP `fs` and `terminal` client capabilities (`server.mjs:981-987`), but Jcode's own `bash`/file tools run inside the child as the Aether service user. `docs/jcode-notes.md` states the same.

Risk: A developer can use the agent's tools to read or modify any file the Aether OS user can access, including other users' workspace copies, `data/users.json`, `data/web-sessions.json`, `data/change-requests/`, and environment secrets. API-level path ACL is only checked on API writes and later diff/submit, not while the agent runs. One user's long-running or crashing prompt also affects everyone through the shared process and `pending` map.

Suggested fix: one isolated runtime per user/workspace (container or separate OS user) with its own `JCODE_HOME`, `--socket`, state, and mounts; fail closed if isolation cannot be created. Never start Jcode on the host in production multi-user mode. Add the runtime registry (`userId`, `projectId`, `workspaceId`, `runtimeId`, `containerId`, `sessionId`, `policyVersion`) required by the master plan.

Acceptance test: with two developer accounts, run a prompt asking the agent to list or read the other user's workspace and the server `data/` directory; both attempts must fail in the sandbox. Verify one runtime crash does not affect the other user.

### S-02 (P0) Secret isolation incomplete in Jcode child environment

File/function/lines: `server.mjs:850-860` (`startAcp` env), `server.mjs:14` (`DATA_DIR`), `server.mjs:1974-1995` (GitHub App key env), `server.mjs:1016-1017` (admin bootstrap env), `terminal-runtime.mjs:127-149` (good allowlist pattern for terminal CLI).

Evidence: `acpEnv` spreads `...process.env`, then deletes only `GITHUB_TOKEN` and `AETHER_ADMIN_PASSWORD`. Other secrets remain inherited when configured, including `GITHUB_APP_PRIVATE_KEY` (inline PEM), `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_WEBHOOK_SECRET`, `AETHER_MODEL_PRICES`, and any deployment-injected secrets. The same OS user can also read files under `AETHER_DATA_DIR` (TOTP secrets in `users.json`, web session hashes, permissions, change-request snapshots). Only `GITHUB_TOKEN` and admin password are stripped.

Risk: Agent tool output can read environment variables or files as the service user. The source comment says "Never leak Aether's GitHub/admin secrets into the agent runtime", but the implementation does not meet that claim for GitHub App keys or webhook secrets.

Suggested fix: build the child env from an explicit allowlist (same approach as `buildCliEnv`), not a denylist; keep secrets out of same-uid reachable files, or run Jcode under a different UID/container with a secret broker; encrypt TOTP secrets and session data at rest.

Acceptance test: set `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, and a dummy `GITHUB_TOKEN` in the server environment; from a Jcode-driven command print the environment and read `/var/lib/aether/data/users.json`; none of the secret values or user data may be reachable.

### S-03 (P0, blocked on host) Container isolation for the agent runtime absent

File/function/lines: `terminal-runtime.mjs:39-45` (default disabled), `terminal-runtime.mjs:47-67` (config), `terminal-runtime.mjs:73-124` (`buildContainerArgs`).

Evidence: Container use exists only for the optional one-shot terminal command API (`POST /api/projects/:id/terminal/exec`, `server.mjs:4144-4171`). Jcode itself is never containerized. `AETHER_TERMINAL_RUNTIME` defaults to `disabled`; this host does not have `docker` or `podman`. The plan's P0 features (per-user runtime, lifecycle reconciliation, fail closed, digest pinning) are not implemented.

Risk: Production multi-user isolation cannot be claimed. Container lifecycle and escape resistance are unverified on this host.

Suggested fix: implement FAZ 01 runtime/container manager, digest-pinned image, rootless runtime, preflight capability verification, and refuse multi-user production start when isolation is unavailable. Keep terminal runtime disabled until verified.

Acceptance test: preflight rejects production startup without a verified runtime; container escape checks (host filesystem, network none, dropped caps, non-root UID, PID/CPU/memory limits) pass in a real environment.

### S-04 (P1) Read path not covered by ACL; no denyPaths

File/function/lines: `server.mjs:2186-2203` (`permissionFor`, `allowedPathsFor`, `isPathAllowed`, `canAccessProject`), `server.mjs:3903-3960` (workspace files list), `server.mjs:3962-3995` (workspace file GET), `server.mjs:3987-3995` (writable flag).

Evidence: `allowedPaths` is a write allowlist. `GET /api/projects/:id/workspace/file` verifies `requireProjectAccess` and path normalization (`normalizeWorkspaceRelPath`) and symlink checks, but never calls `isPathAllowed`. Any developer with project access can read any non-ignored, non-`.git` file in their workspace copy. Directory listing similarly exposes entries without read policy. There is no `denyPaths` concept. This is the current known behavior, not a regression.

Risk: A developer allowed to edit only `src/**` can still read `config/` or `.env` if present in the repository snapshot or workspace. The UI's writable flags do not enforce read policy.

Suggested fix: centralize access rules as explicit `READ_ONLY`, `READ_WRITE`, `ACCESS_DENIED` with deny precedence; enforce on read/list/write/delete and in the future OS-level policy engine; apply a default deny for files not explicitly readable; keep `.git` and ignore rules.

Acceptance test: with permission `paths: ["src/**"]`, GET on `config/secret.txt` and `docs/guide.md` returns 403; GET on `src/a.txt` succeeds; directory listing omits or marks denied entries consistently; deny pattern overrides broader allow pattern.

### S-05 (P1) First-run setup takeover window

File/function/lines: `server.mjs:2971-3002` (`POST /api/auth/setup`), `server.mjs:2966` (`needsSetup` status).

Evidence: When multi-user mode is on and `users.length === 0`, any caller can POST a username/password and become admin with a session cookie. There is no bootstrap token, loopback-only restriction, or CLI-only path. The API is public before auth (`server.mjs:2948-3181`). If the deployment is reachable before the owner completes setup (or `AETHER_ADMIN_USER`/password was not preconfigured), an attacker can claim the instance. `deploy/README.md` relies on either env bootstrap or interactive setup.

Risk: Instance takeover before legitimate setup; also a race if two setup requests arrive.

Suggested fix: require an env bootstrap secret (or admin password), or disable network setup in production multi-user mode and create the first admin via CLI/offline command; at minimum restrict setup to trusted local proxy request and document fail-closed start.

Acceptance test: with multi-user enabled and zero users, remote setup without bootstrap credential returns 403; setup with valid bootstrap credential succeeds once; second attempt returns 409.

### S-06 (P1) X-Forwarded-For spoofing bypasses login limits and audit IP

File/function/lines: `server.mjs:1855-1862` (`clientIp`), `server.mjs:3008-3024` (login rate limit key), `server.mjs:1270-1280` (security event IP), `server.mjs:1923-1936` (audit IP), `deploy/nginx-aether.conf` (proxy header config).

Evidence: `clientIp` takes the first comma-separated value of `x-forwarded-for` from any request. The provided Nginx config sets `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`, which preserves a client-supplied header chain and appends the real peer address. An attacker can therefore vary the first value per request and bypass the `ip|username` login attempt key; audit and security event IPs can also be forged. Node's own socket address is not used when the header is present.

Risk: Brute-force rate limiting and forensic IP data are unreliable in the documented default deployment.

Suggested fix: use a trusted-proxy configuration; ignore client-supplied XFF unless the direct peer is a trusted proxy, and derive the client IP from `X-Real-IP` or the rightmost trusted hop; in Nginx overwrite rather than append (`proxy_set_header X-Forwarded-For $remote_addr`) for this single-proxy deployment. Add per-account login throttling independent of IP.

Acceptance test: ten failed logins with rotating X-Forwarded-For values still trigger 429 for the username; audit events record the real socket/proxy IP.

### S-07 (P1) Password reset leaves existing sessions valid

File/function/lines: `server.mjs:3242-3298` (`PATCH /api/users/:id`), especially `server.mjs:3257-3262` password change, and `server.mjs:3159-3181` (MFA disable). `DELETE /api/users/:id` removes sessions (`server.mjs:3306-3311`), but PATCH password change does not.

Evidence: When an admin sets `body.password`, only `target.passwordHash` is updated. Web sessions are purged only when `nextActive` is false. There is no self-service password change endpoint, so password rotation only exists via admin PATCH. A stolen cookie remains usable after password reset until idle/absolute expiry (up to 12 h) and SSE streams are not closed.

Risk: Credential compromise response is incomplete; an attacker with a stolen session survives password rotation.

Suggested fix: when password changes, revoke all `webSessions` for that user, close SSE clients for those token hashes, and clear MFA challenges; require reauthentication; add audit and security event. For self-service change, require current password and rotate session.

Acceptance test: log in in two sessions; admin resets password; old cookies return 401 and SSE streams close; new login with new password works.

### S-08 (P1) TOTP secrets and state at rest readable by same-uid agent; write mode inconsistency

File/function/lines: `server.mjs:1464-1541` (TOTP helpers), `server.mjs:1111-1116` (`mfaSecret` field), `server.mjs:1062-1072` (`writeJsonAtomic`), `server.mjs:38-40` (`saveMeta`), `server.mjs:142-148` (`saveRecentWorkspaces`), `server.mjs:404-414` (`rememberModelOptions`).

Evidence: TOTP secrets are stored as plain base32 text in `users.json` (not encrypted). `writeJsonAtomic` sets mode `0600` where supported, but `saveMeta`, `saveRecentWorkspaces`, and `rememberModelOptions` use plain `fs.writeFileSync` without explicit mode or atomic rename. Even with `0600`, the Jcode child runs as the same Aether OS user and can read all data files. `docs/enterprise-gap.md` already acknowledges this same-uid limitation.

Risk: A compromised or malicious agent, or any same-uid process, can read TOTP secrets (allowing second-factor bypass) and session/workspace metadata; a crash during plain writes can corrupt JSON state.

Suggested fix: encrypt MFA secrets at rest with an authenticated key stored outside the data directory or in a secret manager; move Jcode to a different UID/container; use atomic writes for every JSON store with `0600`; document backup protection.

Acceptance test: inspect `users.json` and confirm no plaintext TOTP secret; run a Jcode tool reading the data directory from its runtime and confirm access denied; kill during writes leaves valid prior JSON.

### S-09 (P2) Unbounded JSON request body buffering

File/function/lines: `server.mjs:2842-2861` (`readBody`), `server.mjs:2862-2876` (`readRawBody`), callers such as `server.mjs:2974`, `server.mjs:3005`, `server.mjs:4003`, `server.mjs:4877`.

Evidence: `readRawBody` enforces a byte cap (used by the 2 MB webhook), but `readBody` has no limit and accumulates all chunks in memory before parsing. Most JSON routes use `readBody`, including login and prompt. There is also a catch block that replaces the "request body must be a JSON object" 400 with "invalid JSON body" (`server.mjs:2850-2859`), losing error precision.

Risk: Memory exhaustion DoS from large POST/PUT bodies in multi-user deployments; no per-request body limit or timeout configuration on the HTTP server.

Suggested fix: enforce a global max body size (for example 1 to 2 MB for JSON, with explicit per-route exceptions) and reject early with 413; use `readRawBody(req, limit)` inside `readBody`; configure `server.headersTimeout`, `requestTimeout`, `keepAliveTimeout`; preserve distinct validation messages.

Acceptance test: POST 50 MB JSON to `/api/auth/login` and `/api/sessions/:id/prompt` returns 413 without high memory growth; body just over limit returns 413; malformed shape returns 400 with the intended message.

### S-10 (P2) CSRF protection conditional on Origin presence

File/function/lines: `server.mjs:2924-2939` (CSRF check), `server.mjs:1863-1869` (cookie attributes), `deploy/nginx-aether.conf`.

Evidence: In multi-user mode, mutating methods are checked only if `Origin` header exists. Requests without Origin are allowed by design for curl/tests. The cookie is SameSite=Lax, which blocks cross-site POST cookies in modern browsers, but there is no Referer check, no Fetch Metadata (`Sec-Fetch-Site`) check, and no CSRF token. Proxied deployments that rewrite headers or older clients reduce confidence. Webhook is correctly exempted because it authenticates by HMAC (`server.mjs:2920-2922`).

Risk: Defense-in-depth gap; any browser/header edge case could allow cross-site state changes with the session cookie. Also logout and some destructive actions rely primarily on SameSite.

Suggested fix: for cookie-authenticated mutating requests, require same-origin Origin/Referer or `Sec-Fetch-Site: same-origin`; allow missing Origin only for explicitly authenticated non-browser APIs such as webhook with its own HMAC; keep SameSite=Lax/Strict.

Acceptance test: cross-origin POST with browser Origin is 403; same-origin succeeds; webhook with valid HMAC succeeds; missing Origin + cookie on a mutating route is rejected in strict mode.

### S-11 (P2) Webhook replay and duplicate delivery handling missing

File/function/lines: `server.mjs:2730-2830` (`handleGithubWebhook`).

Evidence: HMAC-SHA256 verification uses raw body and `timingSafeEqual` (good, `server.mjs:2738-2744`). There is no storage or check of `x-github-delivery` id, no processed-delivery set, and no expiration/retry dedup. Repeated deliveries of the same `pull_request` event reapply state and send duplicate notifications (`createNotification` at `server.mjs:2794`, broadcast at `server.mjs:2820`).

Risk: Duplicate or replayed deliveries cause repeated notifications/state writes; replay of an old signed delivery within HMAC validity is possible if captured (GitHub signatures do not carry a timestamp). No idempotency for webhook effects.

Suggested fix: record `x-github-delivery` ids with timestamps and reject/skip duplicates; make PR state updates idempotent (compare existing state before notifying); consider timestamped signature verification if provider allows; keep raw-body verification.

Acceptance test: deliver the same signed payload twice with the same delivery id; second call returns 200 without duplicate notification/state change; distinct ids process normally.

### S-12 (P2) SSE broadcast scope gaps and missing replay controls

File/function/lines: `server.mjs:799-835` (`broadcast`), `server.mjs:917-957` (`handleAcpMessage`), `server.mjs:2820` (`change_request_updated`), `server.mjs:4424-4465` (`/api/events`), `public/app.js:3494-3504`.

Evidence: Session-scoped broadcasts are filtered by ownership when payload has `sessionId` and multi-user mode is active. Broadcasts without `sessionId` go to all authenticated clients unless `userId` is set. `change_request_updated` has neither, so every authenticated user receives the change-request id; `ready` and `acp_exit` are global. There are per-user connection caps (5) and buffer cap (2 MB) with heartbeat and live-user recheck (good), but no event sequence ids, `Last-Event-ID` replay, or explicit event visibility classes.

Risk: Minor cross-user metadata leakage; clients cannot detect dropped events or recover deterministically after reconnect; revocation closes streams only on explicit logout/token close paths that use token hash (`clearWebSession`, `closeSseClientsForTokenHash`).

Suggested fix: require every event to carry a scope/visibility (`public`, `user`, `project`, `workspace`, `session`, `admin`); default deny unscoped events; include a sequence id and per-user replay boundary; add user-scoped filtering for change-request refresh events or send only to owner/admin.

Acceptance test: developer A must not receive developer B change-request/notification events; reconnect with `Last-Event-ID` either replays from a valid boundary or explicitly signals reset; expired/revoked session cannot reconnect.

### S-13 (P2) ACP RPC reliability and isolation of failures

File/function/lines: `server.mjs:837-844` (pending map), `server.mjs:908-915` (child exit), `server.mjs:964-975` (`rpc`), `server.mjs:977-990` (`boot`).

Evidence: `rpc` has no timeout. Pending requests can accumulate if Jcode hangs; all users share the same child. On child exit, pending requests reject and `acp_exit` is broadcast, but no restart occurs until the process manager restarts the Node server. `stdoutBuf` accumulates until newline (`server.mjs:891-906`); a huge non-newline output could grow memory.

Risk: Availability and denial of service; one stuck ACP call or a crashed child affects all sessions and leaves the UI without recovery until restart. Also no request/response validation beyond JSON parsing.

Suggested fix: per-runtime ACP connection with independent pending maps, request timeouts, cancellation propagation, health checks, reconnect/backoff, bounded stdout buffer, and structured error mapping; isolate users' runtimes as in S-01.

Acceptance test: simulate a hung prompt; other users' sessions continue; request times out with a clear error; killing the child triggers controlled restart with no cross-session attachment.

### S-14 (P2) Budget enforcement race and missing cost when unconfigured

File/function/lines: `server.mjs:1638-1685` (`computeUserUsage`, limit logic), `server.mjs:4880-4894` (prompt-time check), `server.mjs:1543-1586` (pricing).

Evidence: The prompt route checks current monthly usage and rejects if `limit.exceeded`. There is no reservation or concurrency lock; simultaneous prompts can all pass before usage is recorded (usage is recorded after prompt completion from transcript in `.then`, `server.mjs:4924-4934`). Cost is null when `AETHER_MODEL_PRICES` is unset, which is honest and does not invent prices. Token limits still work from transcripts once recorded.

Risk: A user with concurrent sessions can exceed token/cost budgets; budgets are approximate under concurrency. This is a P1-item in the master plan (AI gateway reservation).

Suggested fix: reserve estimated tokens/cost per request in a transaction, settle actuals on completion, reject when reserved plus actual reaches limit; enforce per-user concurrency limits; keep honest null cost behavior.

Acceptance test: fire concurrent prompts near the token limit; total accepted work must not exceed the configured budget (within documented estimation tolerance); reservations are released on error.

### S-15 (P2) Terminal container lifecycle and hardening gaps

File/function/lines: `terminal-runtime.mjs:53` (image default), `terminal-runtime.mjs:73-124` (`buildContainerArgs`), `terminal-runtime.mjs:255-356` (`runCommand`), `terminal-runtime.mjs:329-336` (timeout).

Evidence: Default flags include `--rm`, `--network none`, memory swap equal to memory, cpus, pids limit, `--cap-drop ALL`, `no-new-privileges`, `--read-only`, tmpfs `/tmp` `noexec,nosuid`, non-root UID fallback, workspace-only mount, env allowlist for CLI. Good baseline. Gaps: timeout sends SIGKILL to the CLI child only; Docker/Podman container may continue running if the CLI is killed; no `docker rm -f` by name, no startup reconciliation or orphan cleanup; image is a mutable tag (`node:22-bookworm-slim`); no explicit seccomp/AppArmor profile, no digest pin, no gVisor/microVM option; process spawn uses host binary from PATH or env `AETHER_TERMINAL_BIN`. Also network `bridge` is allowed via env though default none.

Risk: When enabled, orphan containers, unverified image content, and container-escape surface beyond CLI flags. Host lacks Docker/Podman so real behavior is untested.

Suggested fix: track container ids/names, implement lifecycle states, force removal on timeout and startup reconciliation, digest-pin and scan images, explicit seccomp/AppArmor, rootless runtime, verify capabilities at startup, fail closed if unavailable; keep disabled default.

Acceptance test: on a Linux host with rootless Podman/Docker, timeout/abort leaves no running container; restart reconciles stale containers; image digest matches; `network none` blocks egress; dropped caps and non-root verified inside container.

### S-16 (P2) Approval binding and state machine incomplete

File/function/lines: `server.mjs:2580-2599` (snapshot hash), `server.mjs:4204-4250` (submit snapshot/diffHash), `server.mjs:4314-4418` (approve/reject/push), `server.mjs:4362-4374` (push integrity check).

Evidence: Submitted snapshots are immutable files and push recomputes `diffHash` and checks snapshot id (good). Approval updates metadata only. The status set is limited to `pending`, `approved`, `rejected`, `pushed`, `push_failed`; no `CHANGES_REQUESTED`, `CONFLICT` stored state, `CANCELLED`, `EXPIRED`, validation states, approval binding to validation report hash, approver identity/timestamp fields explicit beyond `reviewedBy`/`reviewedAt`, no two-reviewer rule, no approval invalidation when new content appears. Concurrent pushes for the same CR are not locked; two requests could both see `approved` and push.

Risk: Weak approval integrity under concurrent or validating workflows; no automated checks before human approval; not yet enterprise review-ready.

Suggested fix: implement explicit transition table and server-side rejection of invalid transitions; bind approval tuple (cr id, project/repo, workspace, author, base SHA, candidate digest, snapshot hash, policy version, validation report hash, approver, timestamp); lock CR during push; invalidate approvals on content change.

Acceptance test: invalid transitions return 409; concurrent push attempts allow only one; changing snapshot after approval makes push fail; validation report mismatch blocks push.

### S-17 (P2) Legacy default is unauthenticated admin

File/function/lines: `server.mjs:13` (`MULTI_USER`), `server.mjs:1156-1158` (`localUser`), `server.mjs:1903-1905` (`authenticate`), `server.mjs:3184-3186`.

Evidence: When `AETHER_MULTI_USER` is unset, every request authenticates as local admin, auth endpoints are no-ops, workspace file operations and admin endpoints are available. Binding defaults to `127.0.0.1`, which limits exposure on a correctly configured host, but any proxy, port forward, or misconfigured `HOST` exposes full admin. The UI calls this legacy mode.

Risk: Fail-open if deployed publicly without enabling multi-user. The master plan requires fail-closed production behavior.

Suggested fix: refuse to bind non-loopback or start in production mode without `AETHER_MULTI_USER=1`; add an explicit `AETHER_LEGACY_SINGLE_USER=1` opt-in; require auth regardless in production; document and enforce in deployment checks.

Acceptance test: starting with default env and `HOST=0.0.0.0` either refuses or requires explicit legacy flag; legacy mode is only allowed on loopback.

### S-18 (P2) Writable terminal mount bypasses per-path ACL

File/function/lines: `terminal-runtime.mjs:83` (`mountMode`), `terminal-runtime.mjs:122` (mount), `deploy/aether.env.example` comment, `deploy/README.md`.

Evidence: With `AETHER_TERMINAL_WRITABLE=1`, the whole user workspace is mounted `rw`; commands can write anywhere in that workspace regardless of per-path ACL through the terminal endpoint. Change-request submit and diff still detect unauthorized paths, but files can be damaged or secrets written before review. Default is read-only (`false`), so impact only when opted in.

Risk: Policy bypass inside the container and accidental workspace modification if enabled.

Suggested fix: keep read-only default; if writable needed, mount only ACL-allowed subpaths read-write or enforce filesystem policy inside container (read-only bind per path), never bypass per-path rules silently; surface warning in API status.

Acceptance test: with writable mode enabled and permission `src/**`, a terminal command writing `docs/x` must fail at filesystem policy level, not only at submit.

### S-19 (P2) No change validation pipeline or secret scanning

File/function/lines: `server.mjs:4204-4290` (`POST /api/projects/:id/submit`), `server.mjs:2607-2725` (`pushChangeRequest`); `docs/enterprise-gap.md` section 15.

Evidence: Submit computes diff, checks ACL and duplicate diff hash, stores snapshot. No secret scanning, static analysis, dependency scan, test runner, build verification, validation report, or isolated validation container exists. Test/build execution is not performed on host or container.

Risk: Secrets or malicious code can be approved and pushed if an admin is not careful; no evidence artifact bound to approval. Prompt injection could ask the agent to insert credentials, and no scanner warns the reviewer.

Suggested fix: implement validation pipeline in isolated containers (Gitleaks, Semgrep, Trivy, OSV, tests, build), store signed/hashed validation report and bind to approval; never run repository scripts on the host.

Acceptance test: submit a change containing a fake token or failing test; validation fails and blocks approval/push until clean; validation report hash mismatch blocks push.

### S-20 (P3) Authentication policy and timing details

File/function/lines: `server.mjs:3018-3023` (login lookup/hash verify), `server.mjs:1159-1179` (scrypt), `server.mjs:2977`, `server.mjs:3206` (min password 10).

Evidence: When username is unknown, no scrypt computation runs, so response timing differs from wrong password on existing user (user enumeration side channel). Password policy is minimum 10 characters, plan asks 15+ and Argon2id; current hashing is scrypt with sound salt/compare. No WebAuthn/passkey, recovery codes, self-service password reset, or step-up auth for sensitive changes.

Risk: Low-to-moderate account enumeration and policy gap; not currently exploitable beyond username discovery.

Suggested fix: perform a dummy hash verify for unknown users; raise minimum length and add breach checks; evaluate Argon2id migration path; add self-service change with current password, recovery codes, WebAuthn, step-up for MFA/role/GitHub changes.

Acceptance test: login timing distributions for unknown vs wrong password are comparable; weak passwords rejected; step-up required for MFA enable/disable and user role changes.

### S-21 (P3) In-memory throttling maps unbounded growth

File/function/lines: `server.mjs:1020-1022` (`loginAttempts`), `server.mjs:1049-1052` (`mfaChallenges`), `server.mjs:3008-3024`, `server.mjs:3030-3040`.

Evidence: `loginAttempts` entries are only pruned for the key being accessed; `mfaChallenges` entries are deleted on use/expiry check, not globally swept. `securityEventThrottle` is pruned when over 1000 (`server.mjs:1264-1268`), which is good. Many random usernames/IPs or incomplete MFA logins can grow memory over time. On restart all throttles reset, allowing retries.

Risk: Slow memory growth and rate-limit reset on restart; not a high-impact DoS alone.

Suggested fix: periodic sweep job for expired entries, size cap, or move limits/challenges to a persistent store with TTL; consider account-based rate limit in addition to IP.

Acceptance test: create thousands of distinct failed login keys and expired challenges; memory remains bounded and entries expire; restart continues lockout policy if required.

### S-22 (P3) Directory writable approximation

File/function/lines: `server.mjs:2428-2441` (`workspaceDirWritable`), used at `server.mjs:3948` for listing `writable` flags.

Evidence: `workspaceDirWritable` guesses whether a directory is writable based on prefix overlap with allowed patterns; actual writes re-check exact `rel` with `isPathAllowed` (`server.mjs:4000`, `server.mjs:4027`, `server.mjs:4050`). The heuristic can mark a directory writable when no child path is allowed, or the reverse in edge cases, causing UI mismatch only.

Risk: Misleading UI state; server enforcement still protects writes. Low severity.

Suggested fix: compute writable from actual rule evaluation for representative paths or return policy metadata (`READ_WRITE`, `READ_ONLY`, `DENIED`) per entry.

Acceptance test: directory flags match actual PUT results for every listed entry under a permission set with globs and exclusions.

### S-23 (P3) Audit log mutability and retention

File/function/lines: `server.mjs:1923-1937` (`auditAction`), `server.mjs:1023` (`AUDIT_LIMIT`), `server.mjs:3319-3344` (`GET /api/audit`).

Evidence: Audit entries are stored in `data/audit.json` (rewritten atomically), capped at 5000 newest entries. No append-only external sink, no signatures, no correlation IDs, no separate writer role, no SIEM export. Admin can query and filter but there is no tamper evidence. Security events are similarly capped at 2000 (`server.mjs:1027-1032`).

Risk: Audit history can be lost on rollover or modified by same-uid processes; not enterprise compliance-grade.

Suggested fix: append-only external log/SIEM sink, tamper-evident hash chain or signed batches, retention policy, correlation/request ids, separate audit writer identity in PostgreSQL migration.

Acceptance test: audit entries flow to external sink; modifying local file is detectable; retention preserves required window.

### S-24 (P3) Repository and workspace hygiene

File/function/lines: workspace root files, `data/` directory, `README.md` duplicate `deploy/` bullet lines 121 and 131.

Evidence: Root contains stray files `ids.indexOf(x)!`, `x[1])`, `{`. `data/` contains test scripts, test reports, screenshots, browser profiles, and runtime JSON. `.gitignore` ignores `data/`, so it is not tracked, but running the app from the repo defaults `AETHER_DATA_DIR` to this polluted directory. Documentation has a duplicated `deploy/` line in README. No `.git` metadata in this checkout.

Risk: Confusion between test fixtures and production state, accidental exposure of test or live data in backups or shares, disk bloat from browser profiles. Low direct security impact if ignored by git, but operationally risky.

Suggested fix: remove stray root files, keep test artifacts under a separate ignored temp path (for example `data-test/`), use isolated `AETHER_DATA_DIR` for every test and dev run, add a startup warning if `DATA_DIR` contains test markers, clean README duplicates.

Acceptance test: clean checkout has only intended files; default start creates only expected JSON files; test scripts all use temp data dirs.

## Positive controls observed

- HTTPS-oriented security headers and strict CSP on all responses: `server.mjs:5028-5036` (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, CSP with `frame-ancestors 'none'`, no `unsafe-eval`).
- Password hashing with scrypt and timing-safe compare: `server.mjs:1162-1179`.
- Session cookie HttpOnly, SameSite=Lax, optional Secure; server stores only SHA-256 token hash: `server.mjs:1863-1891`, `server.mjs:1903-1921`.
- Login rate limit (subject to S-06) and security event recording: `server.mjs:3008-3024`, `server.mjs:1243-1287`.
- TOTP replay protection and challenge attempt cap: `server.mjs:1514-1531`, `server.mjs:3057-3103`.
- Last active admin protection and self-delete prevention: `server.mjs:3251-3256`, `server.mjs:3302-3305`.
- Path normalization rejects traversal, absolute paths, `.git`, ignored dirs, NUL; symlink checks: `server.mjs:2139-2153`, `server.mjs:2377-2427`.
- Zip extraction rejects zip-slip, absolute paths, NUL, encrypted entries, Zip64, unsupported methods; per-entry and total size limits: `server.mjs:271-380`.
- Webhook raw-body HMAC with `timingSafeEqual`: `server.mjs:2730-2744`.
- Secrets stripped from Jcode env for `GITHUB_TOKEN` and admin password only (partial, see S-02); terminal CLI env uses explicit allowlist: `server.mjs:857-860`, `terminal-runtime.mjs:127-149`.
- SSE per-user connection cap, buffer cap, live-user recheck, session ownership filter: `server.mjs:798-835`, `server.mjs:4424-4465`.
- Final ACL-on-submit and snapshot hash integrity check on push: `server.mjs:4194-4200`, `server.mjs:4370-4374`.
- Atomic `0600` writes for most JSON stores: `server.mjs:1062-1072`.
- Frontend escapes interpolated values and has no external CDN dependencies; no `eval`/`new Function` found in inspected source; CSP is set server-side.

## Verification gaps

- No live container execution (Docker/Podman not installed on host). Terminal runtime unit tests exist but were not re-run in this audit.
- No real GitHub App/PAT push, webhook delivery, or provider streaming verified here.
- No penetration test, SAST/DAST, dependency scan, load test, or browser accessibility scan was run during this audit.
- Git baseline commit `e9c68b3` and branch `aether-v0.2.0` could not be verified locally because `.git` is absent.
- Threat scenarios are in `docs/audit/THREAT_MODEL.md`; roadmap status is in `docs/audit/IMPLEMENTATION_ROADMAP.md`.

## v0.2 multi-ACP runtime implementation update (2026-12-19, root agent)

S-01 (shared Jcode process) and S-03 (cross-session isolation) are partially mitigated:

- `src/runtime/acp-manager.mjs` replaces the single global ACP child with one Jcode process per workspace/owner pair in multi-user mode. Each runtime has its own `JCODE_HOME` under `DATA_DIR/runtime-homes/<sha256(ownerId|cwd) prefix>/jcode-home`, created with mode `600`, seeded only with Jcode auth/config files (`config.toml`, `connect.json`, OAuth files) and no session history.
- Pending JSON-RPC maps, stdout framing, kill/reject cleanup and timeouts are per runtime. The shared default runtime is kept for legacy single-user mode only. Different users get different workspace directories and therefore different Jcode processes and `JCODE_HOME` values.
- `session/update` notifications for sessions not registered on the emitting runtime are dropped (`ACP_SESSION_MISMATCH`). The session id from the `session/new` result is bound before notifications are routed.
- Added request timeout `AETHER_ACP_REQUEST_TIMEOUT_MS` (default 60000) and prompt timeout `AETHER_ACP_PROMPT_TIMEOUT_MS` (default 0, disabled) returning structured `ACP_TIMEOUT`; stdin backpressure cap 4 MiB; stdout line cap 8 MiB; agent-to-client requests receive `-32601`; unexpected child exit rejects pending requests and clears the runtime so the next request spawns a fresh process.
- Session creation in isolated runtimes copies only auth/config files; session metadata stores `jcodeHome`; `readJcodeSession`, `session/load`, `session/fork` and `session/cancel` route through the owning runtime. `session/fork` preserves owner, project and workspace and uses the fork runtime home.
- `/api/runtime/status` adds `acp: { counts: { total, alive, isolated, pending }, defaultReady }` without secrets or session identifiers.

Remaining gaps and limits:

- All Jcode children still run as the same OS user and share the host filesystem and network, protected only by env allowlist, workspace cwd and the Aether HTTP-layer ACL. There is no per-runtime mount namespace, PID namespace, cgroup or seccomp profile. S-01 and S-03 stay open until container isolation is implemented and verified on Linux.
- No real container execution was verified on this Windows host (Docker/Podman absent). `AETHER_RUNTIME_ISOLATION=container` remains refused as unimplemented.
- No live model/provider streaming after prompt was exercised in the isolated runtime beyond session creation; tests use mock ACP plus real `jcode acp` session creation.

Tests run after this update:

- `tests/test-v02-acp-manager.mjs`: 9/9
- `tests/test-v02-filesystem-api.mjs`: 9/9 (includes real Jcode isolated session creation for two users)
- `data/test-multiuser-e2e.mjs`: 24/24
- Regression: `test-localization-az` 7/7, `test-optionc-api` 28/28, `test-multiuser-api` 41/41, `test-deploy-modes` 11/11, `test-terminal-runtime` 9/9, `test-az-ui` 38/38, `test-optionc-ui` 50/50, `test-v02-acp-manager` 9/9, `test-v02-filesystem-policy` 7/7, `test-v02-runtime-policy` 4/4, `test-v02-proxy-trust` 4/4, `test-v02-auth-hardening` 4/4.
- Not rerun: `data/e2e-multiuser.mjs`, `data/test-legacy-smoke-isolated.mjs`, `data/ui-smoke.mjs`, container lifecycle tests. Live server on port 8787 still runs the process started before the v0.2 slices.

## v0.2 MFA secret vault implementation update (2026-12-19, root agent)

S-08 (TOTP secrets readable at rest) is partially mitigated:

- Added `src/auth/secret-vault.mjs` (zero dependencies, node:crypto only): AES-256-GCM with random 12-byte IV, 16-byte auth tag and key-id AAD. Stored value format is `aeg1:<kid>:<iv>:<tag>:<ciphertext>` with base64url fields. Authenticated tampering, malformed envelopes and unknown key ids are rejected with structured codes.
- Key sources in priority order: `AETHER_ENCRYPTION_KEY` (32 bytes base64/base64url/64 hex) with `AETHER_ENCRYPTION_KEY_ID` (default `v1`), optional `AETHER_ENCRYPTION_KEYS` JSON map for rotation with an active key id, or `AETHER_ENCRYPTION_KEY_FILE`. A key file inside `AETHER_DATA_DIR` is rejected (`SECRET_VAULT_KEY_LOCATION`). Non-production development may auto-generate a mode `600` key at `~/.aether/encryption.key` (outside the data dir); production never auto-generates and refuses MFA setup with HTTP 503 `MFA secret encryption is not configured`.
- `POST /api/auth/mfa/enable` stores only the encrypted envelope in `users.json`. Login MFA, disable MFA and boot-time migration decrypt through the vault. Existing plaintext base32 secrets are migrated to encrypted envelopes at boot and during successful MFA verification. Rotation re-encrypts old key ids on migration/verification. A malformed or undecryptable secret fails MFA closed without logging secret material.
- Production boot fails closed when an explicitly configured key is invalid or when MFA users exist without a usable key. Production boot without MFA users and without a key still starts, but MFA setup/enable is refused.
- `/api/runtime/status` and all user serializers still omit `mfaSecret`; `users.json` remains mode `600` atomic writes.

Remaining gaps:

- The key must be isolated from the agent by deployment (separate env file/root-only file and, ideally, container/OS isolation). Until container isolation exists, a same-UID agent process with host filesystem access could still attempt to read the key file or process environment; this does not close S-08 completely.
- No passphrase-protected KMS, no hardware-backed key, no encrypted backups procedure, no Argon2id, recovery codes or step-up reauthentication yet.
- Production policy is verified with legacy-mode boot and MFA setup refusal; production multi-user still fails earlier on missing container isolation.

Tests run after this update:

- `tests/test-v02-secret-vault.mjs`: 6/6 (roundtrip/random IV, tamper/malformed/unknown key rejection, rotation and key ids, legacy migration, production fail-closed and dev key outside data dir, key validation/file location)
- `tests/test-v02-mfa-vault-api.mjs`: 5/5 (encrypted storage assertion, encrypted challenge login, plaintext migration at boot, production MFA setup refusal, invalid production key boot failure)
- Regression: `tests/test-localization-az.mjs` 7/7 (82/82 backend errors, 102 entries), `tests/test-v02-auth-hardening.mjs` 4/4, `tests/test-v02-acp-manager.mjs` 9/9, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41.

## v0.2 webhook replay and auth throttle hardening update (2026-12-19, root agent)

S-11 (webhook replay and duplicate delivery handling) is partially mitigated:

- Added `src/gateway/webhook-dedup.mjs` (zero dependencies): persistent delivery id tracker at `DATA_DIR/webhook-deliveries.json` with 24 hour default TTL, 5000 entry cap, mode `600` atomic writes, duplicate detection and `forget`/`sweep` helpers.
- `POST /api/github/webhook` verifies HMAC-SHA256 before any tracking; invalid signatures are rejected with 401 and never recorded. `x-github-delivery` is used when valid; missing or malformed ids fall back to `fallback:sha256(event + raw)` so unsigned-id replays of the same payload are still deduplicated. `ping` still returns 200 without tracking.
- Duplicate deliveries return HTTP 200 `{ok:true, duplicate:true}` before payload processing: no notification, audit entry, state write or broadcast. Distinct deliveries with unchanged PR state (`prState`, `prMerged`, `prNumber`) return `{ok:true, unchanged:true}` without repeating notifications or audit. Real state transitions still notify, audit and broadcast.
- Added `tests/test-v02-webhook-dedup.mjs`: 7/7 (tracker dedup/trim/TTL/persistence, first delivery, duplicate id, unchanged state idempotency, real transition, invalid signature not recorded, missing header fallback).

S-20 (login timing enumeration) and S-21 (unbounded auth throttle maps) are partially mitigated:

- Unknown username login now performs a dummy scrypt verification (`dummyPasswordCheck`) so unknown-user and wrong-password attempts share the same expensive password check. Password policy (10 chars, scrypt) and lack of Argon2id/recovery codes/step-up remain unchanged.
- `loginAttempts` and `mfaChallenges` are pruned every 60 seconds by an unref timer, on insertion when over 5000 entries, and expired entries are removed. This bounds memory and clears expired challenges; throttles still reset on process restart.
- Regression after these changes: `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `data/test-deploy-modes.mjs` 11/11, `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-v02-webhook-dedup.mjs` 7/7, `tests/test-v02-auth-hardening.mjs` 4/4.

Remaining gaps:

- GitHub webhook signatures carry no timestamp; a captured delivery can be replayed after the 24 hour TTL expires. Delivery dedup is local to one data directory and not shared across multiple server instances; PostgreSQL/shared store is needed for horizontal scale.
- No ordering guarantee for out-of-order PR events; last received state wins.
- No dedicated timing-distribution measurement test for unknown vs wrong password; dummy scrypt check is verified by code inspection and regression suite only. Rate limits are still in-memory only and reset on restart. Argon2id, account-based throttling beyond IP+username, recovery codes and step-up authentication remain open.

## v0.2 strict CSRF policy update (2026-12-19, root agent)

S-10 (CSRF protection conditional on Origin presence) is partially mitigated:

- Added `src/security/csrf.mjs` (zero dependencies) with `createCsrfPolicy` and `isCsrfStrictConfigured`. Safe methods (`GET`, `HEAD`, `OPTIONS`) and legacy single-user mode are exempt; the GitHub webhook is exempt because it authenticates with HMAC before the CSRF check.
- Multi-user mutating requests: `Origin` when present must match the request host (`x-forwarded-host` first, then `host`); a present `Referer` must match the host; `Sec-Fetch-Site` when present must be `same-origin`. Invalid/mismatched headers return HTTP 403 `{error: "invalid origin"}` (existing API error contract unchanged).
- Strict mode is enabled by `AETHER_CSRF_STRICT=1` or automatically when the server runs in production (`NODE_ENV=production` / `AETHER_PRODUCTION=1`). In strict mode a cookie-authenticated mutating request with no `Origin`, `Referer` or `Sec-Fetch-Site` is rejected. Non-production development keeps the previous missing-Origin allowance so existing API tests and CLI clients continue to work there.
- `deploy/aether.env.example` documents `AETHER_CSRF_STRICT=1`; `tests/test-v02-csrf.mjs`: 3/3 (policy unit cases, strict HTTP Origin/Referer/Sec-Fetch-Site/no-evidence cases, safe-method/login/webhook exemptions); `data/test-multiuser-api.mjs` regression 41/41 (including the existing bad-Origin test); `data/test-multiuser-e2e.mjs` 24/24 with `AETHER_CSRF_STRICT=1` (browser fetch/EventSource same-origin requests pass strict mode).

Remaining gaps:

- No per-session CSRF token or double-submit cookie; protection relies on SameSite=Lax plus Origin/Referer/Fetch Metadata. Non-browser API clients in production must send a same-origin `Origin` or `Referer` header (or run outside production strict mode); document this for integrations.
- Strict mode is verified with isolated server tests and the multi-user browser E2E; the az-ui/optionc-ui suites were not rerun for this slice. Production multi-user still fails earlier on missing container isolation; production legacy mode keeps CSRF disabled by design.

## v0.2 SSE scoping and replay update (2026-12-19, root agent)

S-12 (SSE broadcast scope gaps and missing replay controls) is partially mitigated:

- Added `src/gateway/sse-events.mjs` (zero dependencies): `createEventHistory` assigns monotonic `seq` ids, keeps an in-memory ring buffer capped at 500 entries and 4 MiB of serialized data, and implements `Last-Event-ID` replay with explicit `sequence_reset`, `replay_unavailable`, `uptodate` and `replay` modes. `isSseEventAllowed` centralizes audience rules; `formatSseFrame` emits `id: <seq>\ndata: <json>\n\n`.
- Every server broadcast now carries an SSE `id`. `GET /api/events` accepts `Last-Event-ID` header or `?lastEventId=` and replays only events allowed for the connecting user; when the cursor is ahead of the server sequence or older than retained history it sends `{type:"events_reset", reason, latest}` so the client explicitly refreshes instead of silently assuming continuity.
- Audience changes: session updates and prompts stay owner/admin scoped; `notification` remains targeted to `userId`; `change_request_updated` is now sent only to the change-request owner and admins (`userIds:[owner], includeAdmins:true`); isolated runtime `acp_exit` goes to its owner and admins; `agent_request` is session-scoped when a session id is present, otherwise admin-only; the startup `ready` broadcast no longer includes the host `workspace` path in multi-user mode.
- `public/app.js` handles `events_reset` by refreshing state, change-request summary, notifications and the open changes view. Existing EventSource reconnect uses the browser-managed `Last-Event-ID` automatically.
- Added `tests/test-v02-sse-replay.mjs`: 3/3 (history trimming/replay/reset/filtering and visibility unit cases; HTTP SSE sequence id, targeted notification non-leak to another user, Last-Event-ID replay and replay_unavailable/sequence_reset behavior). Regression: `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-v02-webhook-dedup.mjs` 7/7, `tests/test-v02-csrf.mjs` 3/3, `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-v02-acp-manager.mjs` 9/9.

Remaining gaps:

- The event history is in-memory per server process and is lost on restart; a reconnect after restart can receive a reset but missed events are not durably replayed. Multi-instance deployments need a shared event bus/store.
- `events_reset` triggers a client refresh of state summaries, not a full transcript replay; active chat transcripts rely on the existing `/api/sessions/:id/load` path.
- Some global events remain intentionally unscoped (`ready` with minimal agent info, default shared runtime `acp_exit`); there is no typed visibility enum on every event payload, only centralized server-side rules. Event history memory is capped by count and bytes but is not persisted or sampled.
- Browser suites rerun after this slice: `data/test-az-ui.mjs` 38/38, `data/test-optionc-ui.mjs` 50/50 (`badSig=401`, webhook merge and SSE live updates still pass). No penetration/load test for SSE reconnect storms was run.

## v0.2 prompt budget reservation update (2026-12-19, root agent)

S-14 (budget enforcement race under concurrent prompts) is partially mitigated:

- Added `src/gateway/budget-reservations.mjs` (zero dependencies): per-user in-flight token reservations with unique ids, release, `reservedFor`, `countFor`, TTL sweep (default 30 minutes via `AETHER_PROMPT_RESERVATION_TTL_MS`) and a 10000 entry total cap.
- `POST /api/sessions/:id/prompt` in multi-user mode now checks actual monthly usage first (existing 402), then rejects with 402 `{error:"AI usage budget exceeded", reason:"tokens", reservedTokens}` when `totalTokens + reservedTokens >= aiMonthlyTokenLimit`. Users with an active token or cost limit get a reservation of `AETHER_PROMPT_RESERVATION_TOKENS` (default 1000) before `session/prompt` starts. The reservation is released on prompt completion, prompt error and synchronous RPC failure; stale entries expire by TTL.
- `deploy/aether.env.example` documents both reservation variables. Existing 402 behavior without concurrency is unchanged.
- Added `tests/test-v02-budget-reservations.mjs`: 3/3 (per-user totals/release, TTL expiry/cap, input validation). Regression: `data/test-optionc-api.mjs` 28/28 (including existing 402 exceeded-token test), `data/test-multiuser-api.mjs` 41/41, `tests/test-localization-az.mjs` 7/7.

Remaining gaps:

- The reservation amount is a fixed configurable token estimate, not a real prompt/output token count; a single long prompt can still exceed the remaining budget beyond the reservation. No cost reservation is made when `aiMonthlyCostLimit` is active because token-to-cost estimation is unreliable without a tokenizer and model pricing.
- No per-user concurrent prompt limit or queue was added; reservations only prevent a batch of concurrent prompts from all passing when reserved tokens already cover the remaining token budget.
- Concurrency behavior was unit-tested at the reservation module level; a live concurrent prompt test against a real provider was not run (no provider streaming test in this environment). In-memory reservations reset on server restart.

## v0.2 container isolation driver update (2026-12-19, root agent)

S-01 and S-03 are advanced at the code/driver level, but remain open until verified on a real Linux container host:

- Added `src/runtime/container-driver.mjs` (zero dependencies plus existing terminal-runtime CLI env helper): builds a locked-down `docker`/`podman run` invocation for Jcode ACP with `--rm`, `--interactive`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--network none` (or explicit `bridge`), `--pull never` (or `missing`), non-root `--user`, memory/cpu/pids limits, `/tmp` tmpfs `noexec,nosuid`, workspace mounted at `/workspace:rw`, isolated `JCODE_HOME` mounted at `/jcode-home:rw`, and an image-provided `jcode` binary path. Provider/JCODE env keys are passed by name only (`--env KEY`) so values never appear in the host process argument list; host PATH/HOME/system keys are excluded from container env; denied Aether/GitHub/database secrets are never in the container env.
- Runtime policy now reports `containerImplemented: true` and `containerConfigured`; `AETHER_RUNTIME_ISOLATION=container` requires `AETHER_ACP_CONTAINER_IMAGE` and otherwise fails closed at boot. Production multi-user still requires container isolation (`AETHER_RUNTIME_ISOLATION=process` remains refused in production).
- `src/runtime/acp-manager.mjs` accepts an optional `containerDriver`; when present, every runtime spawn goes through the driver and `cleanupRuntime`/`stopAll` call `driver.cleanup(containerName)` (`docker/podman rm -f`) in addition to killing the client child process.
- `deploy/aether.env.example` documents the container runtime, image, network, pull and resource settings.

Tests run after this update:

- `tests/test-v02-container-driver.mjs`: 5/5 (config clamping, sandbox flags/mounts/env-name secret isolation, invalid input rejection, spawn/probe/cleanup with mocked CLI, ACP manager spawn/cleanup integration with the mock ACP fixture)
- `tests/test-v02-runtime-policy.mjs`: 4/4 (updated for image requirement and container policy fields)
- `tests/test-v02-acp-manager.mjs`: 9/9
- `tests/test-v02-filesystem-api.mjs`: 9/9

Remaining gaps and verification limits:

- No live Docker or Podman exists on this Windows host, so actual container execution, mount permissions, UID mapping, image contents, network reachability and cleanup were NOT verified. All container tests use mocked CLI or a fake driver. S-01 and S-03 stay open until a Linux rootless Podman/Docker deployment test passes.
- No hardened image is built or pinned in this repository; the operator must provide an image containing `jcode` and review its supply chain (digest pinning, scanning). `--pull=never` prevents silent pulls.
- With `--network none` the agent cannot reach remote model providers unless an egress proxy/sidecar is added; setting `bridge` restores provider access but weakens network isolation. No egress allowlist/proxy was implemented.
- Default engine seccomp profile is used; no custom seccomp/AppArmor/SELinux profile, cgroup v2 delegation check or container escape test was added. `--env KEY` inheritance assumes Docker/Podman CLI passes the value from its environment without exposing it in args.

## v0.2 PostgreSQL schema and export design update (2026-12-19, root agent)

FAZ 03 design artifacts were added, without switching the runtime:

- Added `deploy/postgres/schema.sql` (16 domain tables plus `schema_migrations` and `system_settings`), `deploy/postgres/README.md` runbook, and `tools/postgres-export.mjs` (zero-dependency JSON exporter). Design details are in `docs/audit/POSTGRESQL_DESIGN.md`.
- Security-relevant properties: MFA secrets remain AES-256-GCM envelopes (`users.mfa_secret_encrypted`), never plaintext TOTP secrets; password hashes stay scrypt; the SQL export contains password hashes and encrypted MFA material so it is written mode `600`, excluded from logs and documented for deletion after migration; raw JSON fidelity columns keep source documents; enum check constraints and FKs (`web_sessions`, `permissions`, `user_workspaces`, `change_requests`) exist in schema; case-insensitive uniqueness uses `lower(...)` indexes without extensions.
- Migration SQL is one-way and idempotent (`INSERT ... ON CONFLICT DO NOTHING`) inside a transaction; the runbook requires stopping writers, backing up data before export, verifying counts and forbids uncontrolled dual-write. Malformed JSON aborts the export; invalid enum values are normalized with warnings; rows without required ids are skipped with warnings.

Tests run after this update:

- `tests/test-v02-postgres-export.mjs`: 5/5 (SQL helpers/escaping, full mapping and counts, schema inclusion/empty tables, invalid-row warnings and malformed JSON rejection, CLI mode `600` output and stderr summary).

Remaining gaps and verification limits:

- PostgreSQL and `psql` are not installed on this Windows host. The schema was NOT applied, no inserts/constraints/indexes were exercised by a database engine, and no real-data count/rollback verification was run. This is design/export verification only, not a FAZ 03 PASS.
- The Aether runtime still reads/writes JSON files; no PostgreSQL storage adapter, connection pool, transaction layer or cutover exists. Zero-dependency policy leaves the PostgreSQL driver strategy as an open decision.
- Audit hash chain/tamper evidence, external audit sink, snapshot/baseline blob storage, multi-instance locking and shared event/dedup state remain unimplemented.

## v0.2 single-use MFA recovery codes update (2026-12-19, root agent)

- Added `src/auth/recovery-codes.mjs`: 10 recovery codes (50-bit, 5-5 groups, unambiguous alphabet excluding I/O/0/1), generated with `crypto.randomInt`; each stored as a per-code 16-byte salt plus scrypt (N=16384, r=8, p=1) derived hash. Plaintext codes are returned only once in the `POST /api/auth/mfa/enable` response and never stored, logged or written to audit/security events (only counts are recorded).
- `POST /api/auth/login/mfa` verifies TOTP first; only when TOTP fails does it try a recovery code. A matched code is atomically marked `usedAt` before saving, so replay of the same code fails after a successful login. Recovery acceptance keeps `mfaLastStep` unchanged, records `recoveryCode: true` in the login audit and security event, and updates `lastLoginAt`.
- Recovery code records are cleared on MFA disable and admin MFA reset; user summaries expose only `mfaRecoveryCodesRemaining`, never salts or hashes. Existing MFA users without stored codes get an empty list and must disable/re-enable MFA to obtain codes.
- UI: Settings shows the codes once after activation with a warning to store them safely and displays remaining count; login MFA input accepts a 6-digit TOTP code or `XXXXX-XXXXX` recovery code (case, spaces and hyphen tolerant) and the recovery panel is cleared on logout, disable and new setup.

Tests executed after this update:

- `tests/test-v02-recovery-codes.mjs`: 4/4 (module format/hash/consume checks, enable stores hashes and returns 10 codes once, challenge login accepts code once and rejects replay, disable clears codes).
- `tests/test-v02-mfa-vault-api.mjs`: 5/5; `tests/test-localization-az.mjs`: 7/7; `data/test-optionc-api.mjs`: 28/28; browser `data/test-optionc-ui.mjs`: 50/50.

Remaining gaps: no endpoint to regenerate codes without disabling MFA, recovery codes cannot disable MFA or perform step-up, codes are not rate-limited differently from TOTP attempts (shared challenge attempt counter applies), no Argon2id, no recovery-code management/regeneration UI, existing MFA users need re-enrollment.

## v0.2 admin MFA enforcement update (2026-12-19, root agent)

- Added `src/auth/admin-mfa.mjs`: `AETHER_REQUIRE_ADMIN_MFA` explicit override (`1/true/on/yes` or `0` to disable); when unset it defaults to enabled in production (`NODE_ENV=production` or `AETHER_PRODUCTION=1`) for multi-user mode only. Legacy mode is never blocked.
- `server.mjs` request gate: an authenticated admin without MFA (`mfaEnabled !== true`) receives `403 { error: "Admin MFA is required", code: "ADMIN_MFA_REQUIRED" }` for guarded routes: `/api/users`, `/api/audit`, `/api/admin/*`, `/api/security/*`, `/api/system/*`, `/api/github/*`, `/api/runtime/status`, global `GET /api/usage`, non-GET `/api/projects*` and `/api/tasks*`, and change-request `approve`/`reject`/`push`. Non-admin roles still receive `"admin required"`. Auth MFA setup/enable routes remain reachable so an admin can enroll; project/task lists and own workspace/usage/notification routes remain available.
- `GET /api/auth/status` exposes additive `adminMfaRequired` boolean. Frontend maps the new backend error to Azerbaijani; localization test dynamically confirms 83 backend errors / 103 map entries.
- `deploy/aether.env.example` documents the flag and production default.

Tests executed after this update:

- `tests/test-v02-admin-mfa.mjs`: 3/3 (policy defaults/override and guard path matrix; live API block until MFA enabled, access after enable, developer non-admin contract).
- `tests/test-localization-az.mjs`: 7/7; `data/test-optionc-api.mjs`: 28/28; `data/test-multiuser-api.mjs`: 41/41; `data/test-deploy-modes.mjs`: 11/11; `tests/test-v02-auth-hardening.mjs`: 4/4.

Remaining gaps: enforcement is path-based, not a central authorization policy engine; admins can still disable their own MFA (then privileged routes block again); there is no forced first-run enrollment screen or grace period; sensitive-operation step-up, Argon2id, WebAuthn, password reset self-service remain unimplemented.

## v0.2 recovery code regeneration update (2026-12-19, root agent)

- Added `POST /api/auth/mfa/recovery-codes/regenerate`: requires an authenticated MFA-enabled user, current password and a non-replayed TOTP code (same replay-protection as MFA disable). Wrong password or code is rejected with `401` and records `auth.login.mfa_failed`; success replaces all stored hashes with a new set of 10 codes, advances `mfaLastStep`, returns plaintext codes once, writes audit action `auth.mfa.recovery_regenerate` (count only) and security event `auth.mfa.recovery_regenerated`. Old codes become invalid immediately.
- Settings UI adds `#mfa-regenerate-btn` in the MFA disable panel using the existing password/code inputs; shows the new codes once and displays the Azerbaijani audit label and success message.

Tests executed after this update:

- `tests/test-v02-recovery-codes.mjs`: 5/5 (added regeneration: wrong password/code rejected, old codes invalid, new code consumed once, stored hashes only).
- `tests/test-localization-az.mjs`: 7/7.

Remaining gaps: existing MFA users who have no stored codes must still disable/re-enable MFA or regenerate once (after re-enrollment); no step-up token mechanism, no Argon2id, no recovery-code-only MFA disable.

## v0.2 validation preflight update (2026-12-19, root agent)

- Added `src/validation/preflight.mjs` and run it on change request submit before writing a snapshot. Blocking checks: `snapshot_integrity` (unsafe/duplicate paths, malformed base64, hash mismatch, empty snapshot), `path_permission` (unauthorized diff paths), `file_size` (5 MiB per file, 25 MiB total new content) and `secret_scanning` (private key blocks, AWS/GitHub/Slack/OpenAI/Google token patterns). Warnings: `protected_files` (workflow/deploy/Docker/env/package files) and `base_commit` divergence. Execution checks (`static_analysis`, `dependency_analysis`, unit/integration tests, build) are explicitly `skipped` with reasons.
- Failed preflight returns `422 { error: "Validation failed", code: "VALIDATION_FAILED", validation }`, writes audit `change.validation_failed` with blocking ids and report hash, and does not create a change request. Clean submissions store `validation` on the change request metadata (including SHA-256 `reportHash`) and audit `validation`/`validationReportHash`. Findings contain path, line and rule id only, never the matched secret value.
- Design and limits are in `docs/audit/VALIDATION_PIPELINE.md`; frontend maps `Validation failed` to Azerbaijani (localization test now 84 backend errors / 104 entries).

Tests executed after this update:

- `tests/test-v02-validation-pipeline.mjs`: 4/4 (unit checks for clean/secret/integrity/size/base/protected cases, report hash determinism, API blocking and clean submission integration with audit).
- Regressions: `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-terminal-runtime.mjs` 9/9.

Remaining gaps: static/dependency/test/build analysis and isolated validation container execution are unimplemented; reports are not separately chained to snapshots or approvals; no validation detail API/UI (only localized error); secret scanning is regex best-effort with false-positive/negative risk; no full Gitleaks/Semgrep/Trivy/OSV integration.

## v0.2 password change and session rotation update (2026-12-19, root agent)

- Added `POST /api/auth/password` for authenticated multi-user accounts. Requires current password verification, new password length >= 10, and new password different from current. Legacy mode returns `400 "Password change is not available in legacy mode"`. Wrong current password attempts are throttled per user in the bounded `loginAttempts` map (10 attempts per login window, then `429 "Too many failed login attempts"` with `retryAfter`).
- On success: password hash is updated with scrypt (existing algorithm, not Argon2id), all web sessions for the user are revoked and closed (including other devices), pending MFA challenges are cleared, and a fresh session cookie is issued for the current request (`rotated: true`); SSE connections are closed and frontend reconnects. Audit `auth.password.change` with `sessionsRevoked: true`; security events `auth.password.changed` and `auth.password.change_failed`.
- Settings account section adds `#password-change-box` with current/new/confirm inputs and localized messages; hidden in legacy mode. New backend errors are mapped to Azerbaijani (localization test now 87 backend errors / 106 entries).

Tests executed after this update:

- `tests/test-v02-password-change.mjs`: 3/3 (unauthenticated/wrong/weak/unchanged rejection; successful rotation, old password rejection, other-session revocation, stored hash check, audit/security event; repeated wrong attempts rate limited).
- `tests/test-localization-az.mjs`: 7/7.

Remaining gaps: Argon2id migration, self-service password reset (email/token delivery), password complexity/breach checks, WebAuthn, step-up reauthentication, persistent rate limits; password change does not require step-up beyond knowing the current password.

## v0.2 validation approval binding update (2026-12-19, root agent)

- `POST /api/change-requests/:id/approve` now verifies the on-disk snapshot (`snapshot.id` and `computeSnapshotDiffHash(snapshot.files) === cr.diffHash`) and, when present, `verifyValidationReportHash(cr.validation)` before approving. Failures return `409` with `"Change request snapshot integrity check failed"` or `"Validation report integrity check failed"`. On success it records `approval: { approvedBy, approvedByUsername, approvedAt, diffHash, validationReportHash }` and writes `diffHash`/`validationReportHash` to the `change.approve` audit detail.
- `POST /api/change-requests/:id/push` now also verifies the validation report hash and that the stored approval binding matches the current `diffHash` and `validationReportHash`; mismatch returns `409 "Approval is no longer valid for this change request"`. Legacy approved change requests without `approval` remain pushable after snapshot verification.
- Added `computeValidationReportHash` and `verifyValidationReportHash` to `src/validation/preflight.mjs`; new error strings mapped to Azerbaijani (localization test now 89 backend errors / 108 entries).

Tests executed after this update:

- `tests/test-v02-validation-pipeline.mjs`: 4/4 (added report hash verification/tamper unit checks, approval binding fields/audit assertions and push verification in API test).
- Regressions: `tests/test-localization-az.mjs` 7/7, `data/test-multiuser-api.mjs` 41/41, `data/test-multiuser-e2e.mjs` 24/24.

Remaining gaps: approvals are mutable JSON without signature/append-only history or expiry; pushed commit/PR metadata is not cryptographically bound to the approval record; validation report file is not separately stored outside change request metadata; no UI for validation checks.

## v0.2 validation summary UI update (2026-12-19, root agent)

- Admin review detail and Changes view now show a localized validation summary (`renderValidationSummary`): ready/blocked badge, counts, short report hash, and a collapsible Azerbaijani check list (status labels, check labels, localized secret rule names with path/line). Raw English server details are not rendered; full report remains in API responses. CSS added in `public/styles/views.css`.

Tests executed after this update:

- `tests/test-localization-az.mjs`: 7/7; browser `data/test-optionc-ui.mjs`: 50/50.

## v0.2 step-up authentication (2026-12-19, root agent)

- Added session-bound step-up re-authentication for admins with MFA enabled: `POST /api/auth/step-up` verifies password plus replay-protected TOTP or a single-use recovery code; failures are throttled per user (10 per 5 minutes) and recorded as `auth.step_up_failed`; success sets `stepUpAt` for 300 seconds on the current web session, records audit `auth.step_up` and security event `auth.step_up.success`.
- Gated actions return `403 { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" }`: `PATCH/DELETE /api/users/:id`, `PUT /api/admin/settings`, `POST /api/change-requests/:id/{approve,reject,push}`. GET routes, `POST /api/users`, and inline password+TOTP MFA changes are not gated.
- Frontend adds `#stepup-modal`; `api()` transparently prompts on `STEP_UP_REQUIRED`, retries the original request once after success, restores focus, and localizes labels/errors. `docs/audit/STEP_UP_AUTH.md` documents scope and gaps.
- Tests: `tests/test-v02-step-up.mjs` 3/3, browser `tests/test-v02-step-up-ui.mjs` 1/1; regressions `tests/test-localization-az.mjs` 7/7, `data/test-multiuser-api.mjs` 41/41, `tests/test-v02-admin-mfa.mjs` 3/3, `tests/test-v02-recovery-codes.mjs` 5/5.
- Full browser regression after the modal/API wrapper change: `data/test-optionc-ui.mjs` 50/50; also `tests/test-v02-audit-chain.mjs` 3/3, `data/test-optionc-api.mjs` 28/28, `tests/test-v02-validation-pipeline.mjs` 4/4.
- Limits: no WebAuthn/passkey step-up, shared 300 s TTL, `POST /api/users` not gated, no legacy-mode MFA, no UI countdown.

## v0.2 signed audit checkpoints (2026-12-19, root agent)

- Added `src/audit/audit-checkpoints.mjs`: HMAC-SHA256 signed checkpoints (`v`, `seq`, `headHash`, `length`, `at`, `mac`), atomic checkpoint file writes, boot verification/migration warning without rewriting a bad anchor file, and admin endpoints `POST /api/audit/checkpoint` plus checkpoint status in `GET /api/audit/verify`.
- Checkpoints detect rollback, head mismatch, missing anchored entry, invalid MAC/order, and unreadable anchor files. Config via `AETHER_AUDIT_ANCHOR_KEY` (fallback `AETHER_ENCRYPTION_KEY`) and `AETHER_AUDIT_ANCHOR_FILE` (default in data dir). UI adds "Anchor yarat" and localized anchor status.
- Tests: `tests/test-v02-audit-checkpoints.mjs` 3/3 (unit tamper cases, API create/verify outside data dir, rollback on restart + invalid MAC not overwritten), browser `tests/test-v02-audit-checkpoint-ui.mjs` 1/1; regressions localization 7/7, audit-chain 3/3, optionc-api 28/28, optionc-ui 50/50.
- Limits: shared HMAC key (host key compromise forges checkpoints), deleting anchor file before boot is not locally detectable, no automatic checkpoint per audit action, no off-host sink/transparency log, no boot-failure UI badge.

## v0.2 signed and expiring approvals (2026-12-19, root agent)

- Added `src/validation/approval-signature.mjs`: HMAC-SHA256 approval signature over canonical payload (`changeRequestId`, approver identity, timestamps, expiry, diff hash, validation report hash), key precedence (`AETHER_APPROVAL_SIGNING_KEY` > `AETHER_AUDIT_ANCHOR_KEY` > `AETHER_ENCRYPTION_KEY`), TTL resolution (`AETHER_APPROVAL_TTL_MS`, default 24h, min 60s), and expiry check.
- Approve stores `changeRequestId`, `expiresAt`, `signatureAlgorithm`, `signature`; push verifies expiry (`409 APPROVAL_EXPIRED`) and signature (`409 APPROVAL_SIGNATURE_INVALID`) after existing binding checks. Audit `change.approve` adds `approvalExpiresAt`/`approvalSigned`; localized UI error map extended.
- Tests: `tests/test-v02-approval-signature.mjs` 4/4, `tests/test-v02-validation-pipeline.mjs` 4/4 (signed approval verification before push), localization 7/7 (95 errors / 114 entries); regressions optionc-api 28/28, multiuser-api 41/41, optionc-ui 50/50.
- Limits: symmetric HMAC (key holder can forge), mutable approval fields, no re-approval endpoint after expiry/push_failed, legacy approvals without expiry/signature remain accepted, no UI expiry/signature display.

## v0.2 health endpoints (2026-12-19, root agent)

- Added `/health/live` and `/health/ready` (outside `/api`) backed by `src/runtime/health.mjs`: readiness checks data directory writability, audit chain integrity, optional/required signed audit anchor verification, and MFA vault configuration when admin MFA is required in multi-user mode. `503 not_ready` on failed required checks.
- Access control: optional `AETHER_HEALTH_TOKEN` (`X-Aether-Health-Token` or `Authorization: Bearer`, constant-time compare) gates both endpoints and reveals full checks; without a token unauthenticated callers get minimal `{ ok, status, timestamp }` and authenticated admins get full checks. Reuses existing `authentication required` error string.
- Tests: `tests/test-v02-health.mjs` 4/4 (helper unit tests, public minimal/admin detailed, audit tamper returns 503, health-token gating).
- Limits: does not probe GitHub/AI/container runtime services; public minimal readiness still reveals up/down state; no deployment HEALTHCHECK examples; no caching.

## v0.2 emergency controls (2026-12-19, root agent)

- Added persisted emergency state (`emergency.json`) and admin endpoints: `GET /api/emergency/status`; `POST` `stop-agents`, `stop-runtimes`, `freeze-workspace`, `disable-github-push`, `disable-ai`, `suspend-user`, `revoke-sessions`, `lockdown`, `recover` (`RECOVER` confirmation). Admin-only, idempotent, step-up gated for MFA admins, and covered by the admin MFA guard.
- Real enforcement: ACP `stopAll({ permanent: false })` terminates runtimes and allows later restart; workspace freeze blocks workspace/file/submit/clone/reveal/terminal writes (`423 WORKSPACE_FROZEN`); push disable blocks push (`423 GITHUB_PUSH_DISABLED`); AI disable blocks new sessions/prompts (`423 AI_ACCESS_DISABLED`); lockdown blocks non-admin API mutations (`423 LOCKDOWN_ACTIVE`), stops runtimes, revokes all other sessions and MFA challenges while retaining current admin access; suspend deactivates user and revokes sessions; recovery clears flags without reactivating users or restoring sessions.
- Audit/security events cover every action; lockdown event severity is `critical`. Admin UI adds "Fövqəladə" tab with localized controls.
- Tests: `tests/test-v02-emergency.mjs` 6/6, browser `tests/test-v02-emergency-ui.mjs` 1/1; `tests/test-v02-step-up.mjs` adds `403 STEP_UP_REQUIRED` for emergency action; `tests/test-v02-admin-mfa.mjs` path matrix adds emergency endpoints; regressions localization 7/7, optionc-api 28/28, acp-manager 9/9, optionc-ui 50/50.
- Limits: recovery requires current admin session (no break-glass token/quorum), non-admin GET reads remain open during lockdown, no per-project freeze granularity, in-flight prompts are not cancelled when AI is disabled, UI confirmation only for lockdown.

## v0.2 CI workflow (2026-12-19, root agent)

- Added least-privilege GitHub Actions CI (`.github/workflows/ci.yml`): read-only repository permissions, SHA-pinned checkout/setup-node actions, concurrency cancellation, 30-minute timeout, no secrets, syntax validation then `scripts/run-ci-tests.mjs` over tracked non-UI tests.
- Test runner detects a missing `jcode` binary and runs API/integration tests with `AETHER_SKIP_ACP_BOOT=1`; `test-v02-filesystem-api.mjs` (requires real isolated ACP runtimes) is reported as skipped. No-jcode branch verified locally: 27/27 files passed, 1 skipped.
- Limits: no lint/secret/dependency/container image scanning or build verification; browser/UI and data/ suites still outside CI; workflow not yet executed on GitHub-hosted Ubuntu.

Remaining gaps: approvals remain mutable JSON records (signed/expiring, not append-only), no separate report artifact, execution-dependent validation checks skipped.

## v0.2 Argon2id password hashing update (2026-12-19, root agent)

- Added `src/auth/passwords.mjs` using Node's built-in `crypto.argon2Sync` (no npm dependency) when available. Argon2id parameters: memory 19456 KiB, passes 2, parallelism 1, 16-byte random salt, 32-byte tag; stored format `argon2id$m=19456,t=2,p=1$<saltHex>$<tagHex>`. Verified on Node.js v24.18.0.
- `AETHER_PASSWORD_HASHING=auto|argon2id|scrypt` (default `auto`): `auto` selects Argon2id when the runtime supports it, otherwise falls back to scrypt and logs a production warning; `argon2id` fails boot if unsupported; `scrypt` forces legacy hashing; invalid values fail boot. `deploy/aether.env.example` documents the option.
- Legacy `scrypt$` hashes remain verifiable. On successful password verification, the login route upgrades the stored hash to Argon2id, saves users, and records audit `auth.password.rehash` and security event `auth.password.rehashed` (algorithm only). New accounts, password changes, admin password reset and dummy timing checks all use the shared module.
- Frontend audit label added for `auth.password.rehash`; no HTTP contract changes. Localization test remains 89 backend errors / 108 entries.

Tests executed after this update:

- `tests/test-v02-password-hashing.mjs`: 3/3 (module selection/verification/scrypt mode/env validation; new account Argon2id hash and legacy scrypt upgrade on login with audit/security event; forced scrypt server and invalid mode boot failure).
- Regressions: `tests/test-v02-password-change.mjs` 3/3, `tests/test-v02-auth-hardening.mjs` 4/4, `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41.
- Browser regressions: `data/test-optionc-ui.mjs` 50/50, `data/test-multiuser-e2e.mjs` 24/24.

Remaining gaps: Node 20/22 deployments fall back to scrypt until upgraded to a Node release with `crypto.argon2Sync`; Argon2id cost parameters are not operator-tunable; no WebAuthn, step-up authentication, self-service password reset, breach checks or persistent rate limits.

## v0.2 TOTP module extraction update (2026-12-19, root agent)

- Moved TOTP/base32 logic to `src/auth/totp.mjs` without behavior changes; verified against RFC 6238 SHA1 vectors and existing MFA/recovery API suites.
- Tests: `tests/test-v02-totp.mjs` 4/4, `tests/test-v02-mfa-vault-api.mjs` 5/5, `tests/test-v02-recovery-codes.mjs` 5/5.

## v0.2 audit hash chain update (2026-12-19, root agent)

- Added `src/audit/audit-chain.mjs` and integrated it into `auditAction`: every audit entry now carries `seq`, `prevHash` and SHA-256 `hash` over canonical sorted-key entry fields (`id`, `at`, actor, action, project, target, detail, ip, prevHash). Legacy `audit.json` entries are migrated once at boot and saved; an already-hashed chain is verified but never rewritten.
- Added admin-only `GET /api/audit/verify` (admin MFA gate applies) returning chain status; boot verification failure logs a warning on stderr without mutating the audit log. Design and limitations are in `docs/audit/AUDIT_CHAIN.md`.
- Security limits documented: retention trims oldest entries so prefix truncation is not detectable without an external anchor; a host attacker who rewrites the whole chain can recompute hashes; no signatures, external sink or UI status yet.

Tests executed after this update:

- `tests/test-v02-audit-chain.mjs`: 3/3 (unit migration/append/tamper reasons, legacy API migration and admin verification/role checks, tampered file detection on restart without silent rewrite).
- Regressions: `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `tests/test-localization-az.mjs` 7/7, `tests/test-v02-auth-hardening.mjs` 4/4.

## v0.2 audit chain verification UI update (2026-12-19, root agent)

- Admin Audit tab now has `#admin-audit-verify-btn` ("Zənciri yoxla") and `#admin-audit-verify-status`; clicking calls `GET /api/audit/verify` and shows localized valid details or localized failure reason + entry id (`auditChainReasonLabel`). No server changes.

Tests executed after this update:

- `tests/test-localization-az.mjs`: 7/7; browser `data/test-optionc-ui.mjs`: 50/50.
