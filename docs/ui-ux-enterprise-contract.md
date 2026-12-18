# Aether enterprise UI/UX + Option C API contract

This is the integration contract for the approved comprehensive scope (Option C). UI text is Turkish; code identifiers and APIs are English. Existing behavior and endpoints stay backward compatible. All new mutating endpoints require the existing Origin/CSRF check; all endpoints except `/api/auth/*` (public actions) and `/api/github/webhook` require a valid session cookie and active user. Errors are JSON `{ "error": "..." }` with correct status (400 validation, 401 auth, 403 forbidden, 404 missing, 409 conflict, 413 too large, 429 rate limit, 502 upstream).

## 1. Settings

Per-user settings stored in `data/settings.json` (`{ byUser: { userId: {...} }, system: {...} }`). Defaults:

```json
{
  "theme": "aether-dark",
  "accent": "iris",
  "density": "comfortable",
  "fontSize": 13,
  "sidebarWidth": 264,
  "inspectorWidth": 312,
  "bottomPanelHeight": 220,
  "wordWrap": true,
  "reduceMotion": false,
  "notificationsDesktop": false
}
```

- `GET /api/settings` (auth) → `{ settings: { ...defaults, ...userOverrides, updatedAt? } }`.
- `PUT /api/settings` (auth) body partial whitelist above. Validate: theme in `aether-dark|aether-light|midnight|graphite|emerald|nord|high-contrast`; accent `[a-z0-9-]{1,24}`; density `comfortable|compact|spacious`; fontSize 11-18; sidebarWidth 180-420; inspectorWidth 220-560; bottomPanelHeight 120-500; booleans. Unknown keys ignored. → `{settings}`. No audit (avoid noise).
- `GET /api/admin/settings` (admin) → `{ settings: { announcement: "", defaultTheme: "aether-dark", updatedAt: 0 } }`.
- `PUT /api/admin/settings` (admin) partial: announcement string max 280, defaultTheme allowed; audit `settings.system.update`; → `{settings}`.
- `GET /api/auth/status` adds `system: { announcement, defaultTheme }` (safe public) and `user` gains `mfaEnabled`.
- Theme values are applied to `<html data-theme="...">` tokens. Existing light/dark data tokens can remain internally; frontend maps the 7 themes. Legacy `/api/settings` works for `local` pseudo-user too.

## 2. Tasks

`data/tasks.json` array. Task shape (enriched on responses):

```json
{
  "id": "uuid", "title": "string 1..160", "description": "string <=5000",
  "projectId": "project id", "assigneeId": "user id|null",
  "createdBy": "user id", "status": "backlog|todo|in_progress|review|done|cancelled",
  "priority": "low|medium|high|urgent",
  "dueDate": 1760000000000, "labels": ["bug"], "aiTokenBudget": null,
  "createdAt": 0, "updatedAt": 0, "completedAt": null,
  "projectName": "string", "assigneeUsername": "string|null", "createdByUsername": "string|null"
}
```

- `GET /api/tasks?projectId=&status=&assigneeId=` auth. Admin sees all; developer sees tasks where `assigneeId === user.id` (own created tasks too if creator). Optional filters. Response is an array, newest updated first.
- `POST /api/tasks` admin only. `title` required; `projectId` must exist; `assigneeId` must be an existing active user or null; validate enum fields, `dueDate` ms timestamp or null, `labels` max 20 strings <=32 chars, `aiTokenBudget` positive number or null; defaults status `todo`, priority `medium`. Create, notify assignee (`task.assigned`, unless actor==assignee), audit `task.create`, → 201 task.
- `PATCH /api/tasks/:id` auth. Admin edits any field; a non-admin may PATCH only `status` and only when `assigneeId === user.id`. Any status in enum allowed; `completedAt` set when status becomes `done`, cleared otherwise. Reassign notifies new assignee. Audit `task.update`; → 200 task. 403 for other edits.
- `DELETE /api/tasks/:id` admin only; audit `task.delete`; → `{ok:true}`.

## 3. Notifications

`data/notifications.json` array; shape `{ id, userId, type, title, body, level: info|success|warning|error, link, read, createdAt, meta }`. Cap 500 per user (drop oldest). Helper `createNotification(userId, {...})` persists and broadcasts SSE `{type:"notification", userId, notification}`. SSE `broadcast()` must filter on `payload.userId`: when set, only clients whose `liveUser.id === payload.userId` receive it (local pseudo-user allowed). Never send another user's notifications to admins.

- `GET /api/notifications?unread=1&limit=100` auth → `{ notifications: [...own newest first...], unreadCount }`. `limit` default 100 max 200.
- `POST /api/notifications/:id/read` auth (own only; 404 otherwise) → `{ notification }`.
- `POST /api/notifications/read-all` auth → `{ ok: true, unreadCount: 0 }`.
- Trigger notifications: change request submit → every active admin (`change.submitted`); approve/reject → CR owner (`change.approved`/`change.rejected`); pushed/push_failed → CR owner (`change.pushed`/`change.push_failed`); task assigned; permission update → affected user (`permission.updated`); webhook PR merged/closed → CR owner. `link` is a UI hint such as `changes`, `tasks`, `review:<id>`.

## 4. Security + MFA

### Security events
`data/security-events.json` newest first, cap 2000. Shape `{ id, at, type, severity: info|warning|critical, userId, username, ip, userAgent, detail }`. Helper `recordSecurityEvent(type, { req, userId, username, detail, severity })`. Record at least: `auth.login.success`, `auth.login.failed`, `auth.login.rate_limited`, `auth.login.disabled`, `auth.login.mfa_required`, `auth.login.mfa_failed`, `auth.login.mfa_success`, `auth.mfa.enabled`, `auth.mfa.disabled`, `auth.mfa.reset`, `security.session.revoked`. Avoid unbounded flood from repeated rate-limited calls (throttle same ip+username to one event/minute).

- `GET /api/security/events?limit=200&type=&since=` admin → array newest first; limit default 200 max 1000.
- `GET /api/security/sessions` admin → `{ sessions: [{ id, userId, username, role, createdAt, lastSeenAt, expiresAt, ip, userAgent, current }] }`. `id` stable non-secret (`s.id` stored at creation, fallback `sha256Hex(tokenHash).slice(0,16)`), never return tokenHash/token. Extend `startWebSession` to store `id`, `ip`, `userAgent`.
- `DELETE /api/security/sessions/:id` admin → remove session; close SSE clients with that tokenHash; audit `security.session.revoke`; security event; `{ok:true}`; 404 if none.

### TOTP MFA
Built-in crypto only, no deps. TOTP: RFC 6238 HMAC-SHA1, 30s, 6 digits, ±1 step tolerance, base32 secret (20 random bytes, no padding), reject replay of same/older step (`user.mfaLastStep`). Add user fields `mfaEnabled:false`, `mfaSecret:null`, `mfaLastStep:0`; never expose secret in public/auth summaries.

- `POST /api/auth/mfa/setup` auth → `{ secret, otpauthUri, digits:6, period:30, algorithm:"SHA1" }`. otpauth URI label `Aether:<username>`, issuer `Aether`. Does not enable yet.
- `POST /api/auth/mfa/enable` auth `{ secret, code }` → verify code for secret, save `mfaSecret` + `mfaEnabled:true`, audit `auth.mfa.enable`, security event, → `{ user }`.
- `POST /api/auth/mfa/disable` auth `{ password, code }` → verify current password + current TOTP; clear secret/enabled/lastStep; audit + security event; → `{ user }`.
- Login two-step: `POST /api/auth/login` stays public. On correct password: if `mfaEnabled`, create challenge random token (5 min expiry, stored server memory keyed by sha256(token), max 5 attempts, records ip/userAgent/userId), record `auth.login.mfa_required`, return 200 `{ mfaRequired: true, challengeToken, expiresInSeconds: 300 }` and NO cookie. Otherwise start session as today, update `user.lastLoginAt`, record security event, return `{ user }`.
- `POST /api/auth/login/mfa` public `{ challengeToken, code }` → validate challenge, expiry, attempts; verify TOTP; on success delete challenge, clear rate-limit, startWebSession, update lastLoginAt, audit `auth.login`, security events, return `{ user }`; failure increments attempts, records `auth.login.mfa_failed`, 401 `{ error: "Invalid code" }`; invalid/expired 400/401.
- Admin user PATCH: `resetMfa: true` clears secret/enabled/lastStep and any pending challenges; audit `user.reset_mfa`, security event `auth.mfa.reset`. publicUser/authUserSummary expose `mfaEnabled`, `lastLoginAt`, `aiMonthlyTokenLimit`, `aiMonthlyCostLimit`. Admin create/PATCH accept `aiMonthlyTokenLimit` and `aiMonthlyCostLimit` (positive finite number or null/0=>null).

## 5. AI usage, cost, budgets

- Env `AETHER_MODEL_PRICES` optional JSON, USD per 1M tokens: `{"model-name":{"input":0.14,"output":0.28,"cachedRead":0.014,"cachedWrite":0.14}}`. Also accept `cache_read_input`/`cache_write_input` aliases. No default invented prices; if env missing, costs are null and `pricing.configured=false`. Never invent prices.
- `data/usage.json` `{ records: [...] }` cap 20000. Record `{ id, at, userId, sessionId, model, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, elapsedMs, costUsd, ref }` where `ref = "<sessionId>:<messageTimestampOrIndex>"` dedupes. Record real token usage from Jcode transcripts after prompts complete: scan `readJcodeSession(sessionId).messages` for assistant messages having `token_usage`, insert any ref not yet recorded; fall back to `result.usage` from `session/prompt` when shaped `{input_tokens|prompt_tokens, output_tokens, ...}` if no transcript record. Owner comes from session meta. Also works in legacy mode with userId `local`. When cost prices configured for model, compute `costUsd = (input*price.input + output*price.output + cachedRead*price.cachedRead + cachedWrite*price.cachedWrite) / 1e6`, else null.
- `GET /api/usage/me?month=YYYY-MM` auth (default current UTC month) → `{ month, totals: { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens, requests, costUsd }, byModel: [{ model, ...totals }], byDay: [{ date, ...totals }], limit: { aiMonthlyTokenLimit, aiMonthlyCostLimit, tokensRemaining, costRemaining, exceeded, reason }, pricing: { configured } }`. `totalTokens` = sum of the four token fields; `requests` = records count; `costUsd` is sum of known costs or null when no priced records; when some priced, sum priced and add `unpricedTokens` field. Remaining fields null when no limit; exceeded true if limit positive and used >= limit.
- `GET /api/usage` admin `?month=&userId=` → `{ month, users: [{ userId, username, role, ...totals, limit: {...} }], totals, pricing: { configured, models: ["..."] } }`. `models` only names.
- Budget enforcement: in `POST /api/sessions/:id/prompt` (multi-user), compute owner's current-month usage before accepting; if token/cost budget exceeded return 402 `{ error: "AI usage budget exceeded", reason: "tokens"|"cost", usage: {...} }`. Unlimited (null/0) never blocks. After prompt completion (success or failure) scan transcript and record usage.
- Frontend never invents costs; shows estimated USD only if `costUsd` not null; labels token budget separately.

## 6. System metrics

- `GET /api/system/metrics` admin only → `{ at, hostname, platform, release, uptimeSec, nodeVersion, cpu: { model, cores, load1, load5, load15, usagePct|null }, memory: { total, free, used, usedPct }, process: { pid, rss, heapUsed, heapTotal }, disk: { path, total, free, used, usedPct }|null }`. Real `os` + `fs.statfsSync` (fallback null). CPU usage from `os.cpus()` tick deltas cached between calls (first call null). Disk path = DATA_DIR. Auth admin. No fake metrics.

## 7. Workspace files + editor + revert (ACL enforced)

Developer workspace = `workspaceDirFor(projectId, userId)`. All endpoints require project access and existing/ensured workspace (`ensureUserWorkspace`); admin bypasses path ACL, developer must satisfy `isPathAllowed(user, projectId, path)` for writes/delete/revert. Reads/list allowed for any user with project access. Path safety: normalize relative POSIX path, reject empty for file, absolute/drive/UNC, `..`, NUL, `.git` paths, ignored dirs for listing, symlink traversal; resolve realpath and verify containment under workspace root. Never return files outside workspace.

- `GET /api/projects/:id/workspace/files?path=<relDir>` → `{ path, allowedPaths, entries: [{ name, path, type: "file"|"dir", size, modifiedAt, writable }], truncated }`. Sorted dirs first, then files; skip IGNORED_DIRS; cap 2000 entries; `writable` true for admin or allowed path; for dirs compute best-effort (`isPathAllowed(dir + "/x")` or admin or any allowed path could match; simpler admin true, else `isPathAllowed` on dir or any allowed prefix) — backend enforces on write regardless.
- `GET /api/projects/:id/workspace/file?path=<relFile>` → `{ path, size, modifiedAt, binary, encoding: "utf8"|null, content: string|null, writable }`. Max 1 MiB → 413 `{error:"file too large"}`; binary (NUL in first bytes or invalid) → `{binary:true, encoding:null, content:null}`; 404 if missing; directory 400.
- `PUT /api/projects/:id/workspace/file` `{path, content}` → 403 if path not allowed (include `{path}`), validate text (no NUL, <=1 MiB as UTF-8), reject `.git`/ignored dirs/dir target/symlink; auto-create parent dirs inside workspace; atomic write (tmp + rename); audit `workspace.file.write`; → `{ok:true, file:{path,size,modifiedAt,writable:true}}`.
- `POST /api/projects/:id/workspace/file/revert` `{path}` → allowed path required; restore from project base snapshot (`projectBaseDir(project.id)` + rel) if exists, else delete workspace file; reject dirs; audit `workspace.file.revert`; → `{ok:true, path, restored:boolean, deleted:boolean}`.
- `DELETE /api/projects/:id/workspace/file?path=` → allowed path required; delete workspace file only (not dirs); audit `workspace.file.delete`; → `{ok:true, path}`; 404 if absent.
- File changes automatically show in existing `/api/projects/:id/workspace/diff` and `/submit` remains authoritative for change requests.

## 8. GitHub App auth, branches, PRs, webhooks

- Env additions: `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` optional, `GITHUB_APP_PRIVATE_KEY` (PEM, `\n` allowed) or `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_WEBHOOK_SECRET`. Keep existing PAT `GITHUB_TOKEN` path working (mock tests must keep passing).
- `getGitHubToken({ owner, repo })`: if app configured, create RS256 JWT (`iat` now-60, `exp` now+540, `iss`=app id) using `crypto.createSign("RSA-SHA256")`; find installation via `GET /repos/{owner}/{repo}/installation` unless `GITHUB_APP_INSTALLATION_ID`; exchange `POST /app/installations/{id}/access_tokens`; cache token until expires_at-60s. On errors throw meaningful non-secret error. If app not configured use `GITHUB_TOKEN`. Refactor `ghFetch` (when no explicit token passed) and push/codeload paths to use `await getGitHubToken`. Test mock must support app endpoints if tested; PAT path must stay unchanged.
- `GET /api/github/status` admin → `{ configured, authMode: "app"|"token"|"none", apiBase, appId: boolean|string? (masked ok), installationId: boolean, webhookConfigured, capabilities: { app, webhook, branchProtection: false }, message }`. No fake connection state.
- `GET /api/projects/:id/branches` project access → `{ defaultBranch, branches: [{ name, sha, protected }] }` via GitHub `/repos/{owner}/{repo}/branches?per_page=100`; upstream error → 502 `{error}`.
- `GET /api/projects/:id/pulls?state=open|closed|all` project access (default open) → `{ pulls: [{ number, title, state, draft, merged, htmlUrl, headRef, baseRef, author, createdAt, updatedAt }] }` via GitHub `/repos/{owner}/{repo}/pulls?state=...&per_page=30&sort=updated&direction=desc`. Do not leak token.
- `POST /api/github/webhook` public, before auth/CSRF-origin logic; verify `X-Hub-Signature-256` HMAC-SHA256 over raw body with timingSafeEqual; missing secret → 503; bad signature → 401. Handle `ping` → 200 `{ok:true}`. On `pull_request`: find project by repo full_name; match CR by `prUrl` or `branch`/`head.ref`; store `prState` (open/closed), `prMerged`, `prNumber`, `prUpdatedAt` on CR; on merged/closed notify CR owner; audit `github.webhook.pull_request`; broadcast `{type:"change_request_updated", changeRequestId}`. Other events accepted with 200 `{ok:true}`; optionally audit `github.webhook.<event>` with minimal safe detail. Existing push should store `prNumber` too. Limit raw body (e.g. 2 MB).
- Frontend shows real GitHub status/branches/PRs and existing CR PR link; no PR merge/reopen buttons unless an API exists (do not add fake controls).

## 8b. Sandboxed terminal console (`terminal-runtime.mjs`)

`terminal-runtime.mjs` (new, already unit-tested in `data/test-terminal-runtime.mjs`) runs each command in a one-off Docker/Podman container: workspace-only bind mount, network `none` by default, read-only root, dropped caps, no-new-privileges, CPU/memory/PID limits, read-only workspace by default, output/time limits, disabled unless `AETHER_TERMINAL_RUNTIME` is set. It is a command console (not a persistent PTY) and never runs a host shell.

- Wire into `server.mjs`: import `{ createTerminalRuntime } from "./terminal-runtime.mjs"`; create `const terminalRuntime = createTerminalRuntime({ env: process.env })` lazily/once.
- `GET /api/runtime/status` auth → `{ terminal: { available, configured, provider, reason, image, network, workspaceAccess: "read-only"|"read-write", interactive: false, limits: { timeoutMs, outputBytes, memoryMb, cpus, pids, maxCommandChars }, checkedAt } }`.
- `POST /api/projects/:id/terminal/exec` auth + project access, body `{ command, timeoutMs? }`: ensure the user workspace via `ensureUserWorkspace(user, project)`; call `terminalRuntime.runCommand({ workspaceDir: w.dir, command, timeoutMs })`. If result `ok:false` → status `result.statusCode` with `{error: result.error}` (503 when runtime unavailable). Success → 200 result `{ ok:true, stdout, stderr, exitCode, signal, timedOut, truncated, durationMs, timeoutMs, provider, sandbox }`. Audit `terminal.exec` with detail `{ commandChars, exitCode, timedOut, durationMs, provider }` (never log the command or output). No SSE.
- Env: `AETHER_TERMINAL_RUNTIME=disabled|auto|docker|podman`, `AETHER_TERMINAL_IMAGE`, `AETHER_TERMINAL_WRITABLE=1` (opt-in rw mount; bypasses per-path write ACL inside the container, so default read-only), `AETHER_TERMINAL_NETWORK=none|bridge`, `AETHER_TERMINAL_TIMEOUT_MS`, `AETHER_TERMINAL_MEMORY_MB`, `AETHER_TERMINAL_CPUS`, `AETHER_TERMINAL_PIDS`, `AETHER_TERMINAL_OUTPUT_BYTES`, `AETHER_TERMINAL_TMPFS_MB`. Existing tests must still pass with runtime disabled.

## 9. Audit query filters

`GET /api/audit` admin: keep returning array, limit default 200 max 1000 (`limit` capped by audit cap). Add optional query filters `action` (substring or prefix match; e.g. `auth.`), `projectId`, `actorId`, `since` (ms), `until` (ms), `q` (case-insensitive substring over actorUsername/action/targetId/detail JSON). Existing no-param behavior unchanged.

## 10. Hardening / headers

Add response security headers on all HTTP responses: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Add CSP for HTML/API/static (careful not to break app): `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`. Verify app + tests still work; if a CSP directive breaks a legitimate feature, narrow/adjust safely. Never add `unsafe-eval`. Also existing zip/SSE limits must stay.

## 11. Frontend scope (Option C)

Read `docs/chatgpt-share5-prompt.md`, `docs/ui-ux-plan.md`, and this contract first. Use vanilla HTML/CSS/JS, zero runtime dependencies, no external CDNs/fonts. Keep existing IDs and workflows functional for tests.

Must deliver:
1. Design system + 7 themes (dark-first default `aether-dark`, plus light, midnight, graphite, emerald, nord, high-contrast), tokens, focus rings, 4px spacing scale, reduced motion, high contrast >= 4.5:1; inline SVG icon sprite/system.
2. App shell: 48px top bar (project/workspace, connection, agent count, search, notifications, theme, user menu), left sidebar with navigation (Overview/Home, Chat/Sessions, Files/Editor, Changes, Tasks, Usage, Admin sections), main views, right inspector, bottom panel, resizable widths persisted via `/api/settings`, collapsible/mobile drawers; responsive at 1920/1440/1366/1024/768/390 with no horizontal overflow.
3. Auth screen redesign + login MFA code step (`mfaRequired` → `/api/auth/login/mfa`), setup, errors/loading, a11y; password managers.
4. Chat/streaming/tool cards/plan/subagent/inspector redesign preserving all existing logic; session grouping/search/pin; draft persistence; jump-to-bottom; compact composer model/effort/context controls; real data only.
5. Files/Editor view using new workspace file APIs: file tree (permission locks), tabs, editor with line numbers (textarea-based, no Monaco dependency), save/revert/delete, unsaved guard, binary/too-large states, diff link; real API only. Add a Terminal (sandboxed console) view/panel that calls `GET /api/runtime/status`: when `available`, show command input, run button, output history (stdout/stderr/exit code/timedOut/truncated), sandbox badges (`network none`, read-only, image), Ctrl+Enter run; when unavailable, show the honest reason and no working shell. Never fake a host shell.
6. Changes/Admin Reviews: improved diff viewer with line numbers, +/- markers, search/filter, collapse, real statuses/PR link/PR state/merged; approve/reject/push/conflict/errors; admin tabs/tables (Users, Projects, Permissions, Reviews, Audit, Security, GitHub, Usage, System/Settings) with search/filter/sort/pagination where data exists; real metrics only.
7. Tasks board/list: status columns, filters, create/edit/delete (admin), assignee status changes, priority, due date, labels, budget; notification on assignment; empty/error/loading states; API-driven.
8. Dashboard/Overview: real counts and lists from existing + new APIs (sessions/projects/changes/tasks/usage/system metrics for admin/security summary), quick actions; no invented charts or metrics.
9. Notifications center: topbar bell + unread badge, SSE live `notification` events, list, mark read/read all; no fake entries.
10. Command palette `Ctrl/Cmd+K` with real actions (new session, switch session, open projects/views, changes, admin, theme, focus composer), keyboard nav; composer focus remapped to `Alt+K` and shortcut hints updated. Global search over loaded real data (sessions, projects, changes/tasks/users where authorized); no fake file/user search if data not authorized.
11. Settings modal: appearance (theme/accent/density/font size/word wrap/reduced motion), workspace widths, desktop notifications preference, shortcuts help, account MFA setup/enable/disable (TOTP secret + otpauth URI + code), logout. All persisted through `/api/settings`; MFA via API.
12. Usage view for all: own token usage, by-model/day bars, estimated cost only when provided, monthly limits/progress; admin team usage table. Budget-exceeded 402 handled.
13. Security view admin: events table (filters), active sessions with revoke; account MFA state. System metrics view admin real data. GitHub view admin/project: auth status, branches, PRs (if errors show honest error).
14. Accessibility: semantic landmarks, labels, aria, focus trap/restore for modals/drawer, Escape close, visible focus, contrast, live regions not noisy, skip link.
15. Performance: no re-render loops, streaming layout stable, debounced search, clean interval/listeners, charts simple DOM/CSS/SVG; measure.
16. Docs in `docs/ui/`: FRONTEND_AUDIT.md, DESIGN_SYSTEM.md, UI_UX_CHANGELOG.md, FRONTEND_ARCHITECTURE.md, ACCESSIBILITY_REPORT.md, PERFORMANCE_REPORT.md, SECURITY_REVIEW.md, TEST_REPORT.md (may be filled/updated with QA verified results). Write honest gaps: terminal/container runtime remainder if not delivered, no invented claims.
17. QA tests: update/extend CDP E2E and API tests; existing suites must stay green. Capture screenshots (data/ui-screens/) for login, chat/streaming/tool, files/editor, changes/review, tasks, usage, admin/security/usage/system, settings, mobile.

## 12. Backend path mapping quick reference

- Existing auth route block at `parts[1] === "auth"`; add MFA login route + public webhook before auth.
- Existing user/project/change/session handlers are inside `handleApi`.
- Existing `broadcast` needs `payload.userId` targeting.
- Existing `pushChangeRequest` and cwd/codeload need async GitHub token.
- Existing `POST /api/sessions/:id/prompt` gets budget check + usage recording.
- Keep legacy mode (`AETHER_MULTI_USER` unset) working for all new endpoints (`local` admin pseudo-user; settings/usage work; budgets skipped).
