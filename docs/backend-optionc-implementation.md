# Option C backend implementation (server.mjs)

This document lists the backend endpoints and helpers added for Option C, plus
what was verified by automated tests and what remains unverified end-to-end.

Files touched:
- `server.mjs` (all Option C backend work)
- `data/test-optionc-api.mjs` (new isolated API test suite)
- `data/mock-github.mjs` (test helper: added branches listing and GitHub App mock endpoints)
- `docs/backend-optionc-implementation.md` (this file)

No frontend files (`public/*`) and no production data files under `data/`
(`users.json`, `sessions.json`, `web-sessions.json`, etc.) were modified.

## Data files written under `AETHER_DATA_DIR`

All JSON stores use atomic temp-file writes with mode `0o600` plus best-effort
`chmod 0600` after rename (POSIX; harmless no-op on Windows).

- `settings.json` — `{ byUser: { [userId]: {...} }, system: { announcement, defaultTheme, updatedAt } }`
- `tasks.json` — array of tasks
- `notifications.json` — array, capped at 500 per user (oldest dropped)
- `security-events.json` — array, newest first, capped at 2000
- `usage.json` — `{ records: [...] }`, capped at 20000

## Endpoints

### Settings
- `GET /api/settings` (auth) — merged defaults + per-user overrides + `updatedAt?`.
- `PUT /api/settings` (auth) — partial whitelist validation; unknown keys ignored; no audit.
- `GET /api/admin/settings` (admin) — `{ announcement, defaultTheme, updatedAt }`.
- `PUT /api/admin/settings` (admin) — announcement max 280, allowed theme; audit `settings.system.update`.
- `GET /api/auth/status` — now includes public `system: { announcement, defaultTheme }`; user summary includes `mfaEnabled`, `lastLoginAt`, `aiMonthlyTokenLimit`, `aiMonthlyCostLimit`.

### Tasks
- `GET /api/tasks?projectId=&status=&assigneeId=` (auth) — admin sees all; developer sees assigned/created tasks; enriched fields; newest updated first.
- `POST /api/tasks` (admin) — validation, assignee notification `task.assigned`, audit `task.create`.
- `PATCH /api/tasks/:id` (auth) — admin edits any field; assignee may only change `status`; `completedAt` maintained; reassign notifies; audit `task.update`.
- `DELETE /api/tasks/:id` (admin) — audit `task.delete`.

### Notifications
- `GET /api/notifications?unread=1&limit=100` (auth) — own newest first, `unreadCount`, max limit 200.
- `POST /api/notifications/:id/read` (auth, own only; 404 otherwise).
- `POST /api/notifications/read-all` (auth).
- SSE `broadcast()` filters on `payload.userId`; notifications are delivered only to the target user (never to admins for another user). Legacy `local` pseudo-user also receives legacy change-submit notifications.
- Triggers: `change.submitted` (active admins, or `local` in legacy), `change.approved`, `change.rejected`, `change.pushed`, `change.push_failed`, `change.pr_merged`, `change.pr_closed`, `task.assigned`, `permission.updated`.

### Security + MFA
- `GET /api/security/events?limit=200&type=&since=` (admin).
- `GET /api/security/sessions` (admin) — stable non-secret session ids, no token/tokenHash.
- `DELETE /api/security/sessions/:id` (admin) — removes session, closes matching SSE clients, audit `security.session.revoke`, security event `security.session.revoked`.
- `POST /api/auth/mfa/setup` (auth) — base32 secret (20 random bytes, no padding) + otpauth URI (`Aether:<username>`, issuer `Aether`).
- `POST /api/auth/mfa/enable` (auth, `{ secret, code }`).
- `POST /api/auth/mfa/disable` (auth, `{ password, code }`).
- `POST /api/auth/login` — returns `{ mfaRequired: true, challengeToken, expiresInSeconds: 300 }` and no cookie when MFA is enabled.
- `POST /api/auth/login/mfa` — public challenge exchange; 5 minute expiry, max 5 attempts, replay-protected via `mfaLastStep`.
- Admin `PATCH /api/users/:id` supports `resetMfa: true` and `aiMonthlyTokenLimit` / `aiMonthlyCostLimit`.
- Recorded security event types: `auth.login.success`, `auth.login.failed`, `auth.login.rate_limited` (throttled per IP+username to one per minute), `auth.login.disabled`, `auth.login.mfa_required`, `auth.login.mfa_failed`, `auth.login.mfa_success`, `auth.mfa.enabled`, `auth.mfa.disabled`, `auth.mfa.reset`, `security.session.revoked`.

### AI usage / cost / budgets
- Env `AETHER_MODEL_PRICES` JSON (accepts `cachedRead`/`cachedWrite` and `cache_read_input`/`cache_write_input` aliases). Missing/invalid env => costs `null`, `pricing.configured=false`.
- `GET /api/usage/me?month=YYYY-MM` (auth).
- `GET /api/usage?month=&userId=` (admin) — includes per-user usage and pricing model names.
- `POST /api/sessions/:id/prompt` (multi-user) checks owner current-month budget before accepting; exceeded => `402 { error: "AI usage budget exceeded", reason, usage }`. Prompt completion (success or failure) scans the Jcode transcript and records new `token_usage` refs; falls back to `result.usage` when shaped.

### System metrics
- `GET /api/system/metrics` (admin) — real `os` values, `fs.statfsSync(DATA_DIR)` with null fallback, CPU tick deltas cached between calls (first call `usagePct: null`).

### Workspace files + editor + revert (ACL enforced)
- `GET /api/projects/:id/workspace/files?path=` (project access).
- `GET /api/projects/:id/workspace/file?path=` (project access; 1 MiB limit; binary detection).
- `PUT /api/projects/:id/workspace/file` `{ path, content }` (write ACL; atomic write; audit `workspace.file.write`).
- `POST /api/projects/:id/workspace/file/revert` `{ path }` (write ACL; restore from project base snapshot or delete; audit `workspace.file.revert`).
- `DELETE /api/projects/:id/workspace/file?path=` (write ACL; files only; audit `workspace.file.delete`).
- Path safety rejects absolute/drive/UNC paths, `..`, NUL, `.git`, ignored dirs, symlinks and realpath escapes. Listing skips ignored dirs and symlinks and caps at 2000 entries.

### GitHub App auth, branches, PRs, webhooks
- Env: `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` (escaped `\n` allowed) or `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_WEBHOOK_SECRET`. PAT `GITHUB_TOKEN` path remains supported.
- `getGitHubToken({ owner, repo })`: RS256 JWT (`iat` now-60, `exp` now+540), installation lookup via `/repos/{owner}/{repo}/installation`, installation access token exchange with cache until `expires_at - 60s`.
- `GET /api/github/status` (admin).
- `GET /api/projects/:id/branches` (project access).
- `GET /api/projects/:id/pulls?state=open|closed|all` (project access).
- `POST /api/github/webhook` — public, before CSRF/auth; raw body <= 2 MiB; HMAC-SHA256 `X-Hub-Signature-256` verified with `timingSafeEqual`; missing secret => 503; bad signature => 401; `ping` => 200; `pull_request` updates CR `prState`/`prMerged`/`prNumber`/`prUpdatedAt`, notifies owner on merge/close, audits `github.webhook.pull_request`, broadcasts `change_request_updated`.
- Push stores `prNumber` on `cr.pushed` in addition to `branch`, `commitSha`, `prUrl`.

### Audit filters
- `GET /api/audit` (admin) — default array behavior preserved; optional `action` (case-insensitive substring/prefix), `projectId`, `actorId`, `since`, `until`, `q`; limit default 200, max 1000.

### Sandboxed terminal runtime (section 8b)
- Imports `createTerminalRuntime` from `terminal-runtime.mjs` (unchanged).
- `GET /api/runtime/status` (auth) — returns `{ terminal: { available, configured, provider, reason, image, network, workspaceAccess, interactive: false, limits, checkedAt } }`.
- `POST /api/projects/:id/terminal/exec` (auth + project access) — ensures user workspace, calls `terminalRuntime.runCommand`; failure returns `result.statusCode` with `{ error }` (503 when disabled/unavailable); success logs `terminal.exec` audit with `{ commandChars, exitCode, timedOut, durationMs, provider }` only (never command/output).

### Hardening / headers
- All HTTP responses (API, static, errors) set `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and the contract CSP (`default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`). No `unsafe-eval`.

## Verification

All tests run against isolated `AETHER_DATA_DIR`/workspace directories and alternate ports; the live server on 8787 was not touched.

- `node data/test-deploy-modes.mjs`: 11/11 passed.
- `node data/test-multiuser-api.mjs`: 41/41 passed.
- `node data/test-optionc-api.mjs`: 28/28 passed.
  - Covers: security headers/CSP, auth status system defaults, settings validation/per-user isolation, admin settings + audit, task CRUD/ACL/notifications, notification privacy/mark-read/read-all, targeted SSE delivery (and non-delivery to admin), security events + filters, session listing/revocation invalidating cookies, TOTP setup/enable/two-step login/replay rejection/admin reset/disable with an independently computed RFC 6238 code, usage response structure (pricing configured and unconfigured legacy modes), real system metrics, runtime status + disabled terminal 503, workspace listing/read/binary/too-large/path traversal`/`.git`/ignored-dir/ ACL enforcement, PUT/DELETE/revert + diff updates + audit, GitHub status/branches/pulls, change-request notifications + push `prNumber`, webhook signature rejection/ping/pull_request merge update/audit, audit query filters, GitHub App JWT/installation token flow against mock endpoints, seeded-usage `402` budget enforcement (`reason: "tokens"`, `/api/usage/me` totals/remaining/exceeded) without creating a Jcode prompt, and legacy-mode new endpoints.

### Not verified end-to-end in this environment
- Usage recording from a real Jcode prompt transcript: implementation is present and syntax/integration reviewed, but no test sends a live prompt through the Jcode ACP process, so automatic token extraction after prompt completion was not exercised end-to-end. The `402` budget-blocking path itself is covered by a seeded-usage test that restarts the isolated server and verifies `/api/usage/me` plus the prompt rejection.
- Real authenticator-app interoperability for TOTP: verified against an independently computed RFC 6238 code in the test, not with a physical authenticator.
- Real GitHub App push/PR creation and real GitHub webhook delivery: App token issuance and repository/branches calls were verified against the extended mock; no real GitHub credentials were used.
- Successful terminal container execution: the runtime is disabled by default in this environment; `/api/runtime/status` and the disabled `503` path were verified, and `terminal-runtime.mjs` has its own unit tests.
