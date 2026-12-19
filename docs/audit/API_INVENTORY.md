# Aether API Inventory (Phase 00)

Date: 2026-12-19
Source: static inspection of `server.mjs` (`handleApi`, lines 2910-5026; `handleGithubWebhook`, lines 2730-2830; static dispatch lines 5028-5046).
Base URL examples assume `http://127.0.0.1:8787`. All `/api/*` routes return JSON unless noted.

## Global behavior

- Static files: `GET /` and `GET /<path>` are served from `public/` with path containment checks (`serveStatic`, `server.mjs:2887-2905`, dispatch `server.mjs:5037-5040`).
- Health `GET /api/health` and `POST /api/github/webhook` are public. All other routes require auth in multi-user mode (`AETHER_MULTI_USER=1`). In legacy mode every request acts as local admin `{id:"local", role:"admin"}` (`server.mjs:1156-1158`, `server.mjs:1903-1905`).
- CSRF in multi-user mode: mutating methods with an `Origin` header must match the request host (`x-forwarded-host` or `host`), else 403. Missing Origin is allowed (`server.mjs:2924-2939`).
- Admin gate: `isAdmin` (`role === "admin"`) returns 403 `{"error":"admin required"}` (`server.mjs:3186-3187`, `adminDenied`).
- Session access: `canAccessSession(id)` allows admin or session owner in multi-user mode; otherwise 404 to avoid existence leaks (`server.mjs:3188-3192`, applied at `server.mjs:4790-4798`).
- Project access: `requireProjectAccess(user, project)` requires permission entry for developer; admin bypasses (`server.mjs:2200-2214`).
- Error shape generally `{ "error": "..." }`; body JSON must be an object (`readBody`, `server.mjs:2842-2861`).
- No `/api/v1` prefix; paths are unversioned.

## Auth endpoints (public)

| Method | Path | Auth | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/auth/status` | Public | Returns `{multiUser, authenticated, needsSetup, user, system:{announcement,defaultTheme}}`; legacy always authenticated | `server.mjs:2950-2970` |
| POST | `/api/auth/setup` | Public until first admin when multi-user and users empty | Create first admin from `{username,password}`, set session cookie; 409 if already set up | `server.mjs:2971-3002` |
| POST | `/api/auth/login` | Public | `{username,password}`; rate limited; may return `{mfaRequired, challengeToken}` or user + cookie; 401/403/429 | `server.mjs:3003-3056` |
| POST | `/api/auth/login/mfa` | Public with challenge token | `{challengeToken,code}`; verifies TOTP, sets session cookie | `server.mjs:3057-3104` |
| POST | `/api/auth/logout` | Public (clears cookie if present) | Clears `aether_session`, removes web session, closes SSE clients | `server.mjs:3105-3111` |
| POST | `/api/auth/mfa/setup` | Authenticated | Generates new base32 secret and `otpauth://` URI (not enabled until enable call) | `server.mjs:3112-3125` |
| POST | `/api/auth/mfa/enable` | Authenticated | `{secret,code}`; verifies code, enables MFA | `server.mjs:3126-3142` |
| POST | `/api/auth/mfa/disable` | Authenticated | `{password,code}`; password + replay-protected TOTP required | `server.mjs:3143-3180` |

## Authenticated endpoints

Request-level access is shown as: Any (any authenticated user), Admin, Session owner/admin, Project access. Legacy mode is all admin.

### Users, audit, settings

| Method | Path | Access | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/users` | Admin | List public user records | `server.mjs:3199-3201` |
| POST | `/api/users` | Admin | Create user `{username,password,role?,aiMonthlyTokenLimit?,aiMonthlyCostLimit?}`; 201/400/409 | `server.mjs:3202-3241` |
| PATCH | `/api/users/:id` | Admin | Update role, active, password, limits, `resetMfa`; last-admin protection; password change does not revoke sessions | `server.mjs:3242-3299` |
| DELETE | `/api/users/:id` | Admin | Delete user and sessions/permissions; blocks self/last active admin | `server.mjs:3300-3314` |
| GET | `/api/audit` | Admin | Audit list with `limit`, `action`, `projectId`, `actorId`, `since`, `until`, `q` filters | `server.mjs:3319-3344` |
| GET | `/api/settings` | Any | Effective per-user settings | `server.mjs:3348-3349` |
| PUT | `/api/settings` | Any | Validate and save per-user settings (theme, accent, layout, etc.) | `server.mjs:3350-3357` |
| GET | `/api/admin/settings` | Admin | Effective system settings (announcement, defaultTheme) | `server.mjs:3358-3360` |
| PUT | `/api/admin/settings` | Admin | Update system announcement/defaultTheme | `server.mjs:3361-3378` |

### Tasks, notifications, security, usage, system, runtime, GitHub

| Method | Path | Access | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/tasks` | Any (non-admin filtered to own/assigned) | List tasks with `projectId`, `status`, `assigneeId` filters | `server.mjs:3382-3394` |
| POST | `/api/tasks` | Admin | Create task; assignee notification | `server.mjs:3395-3431` |
| PATCH | `/api/tasks/:id` | Admin or assignee status-only | Admin full update; developer may only set `status` if assignee | `server.mjs:3432-3475` |
| DELETE | `/api/tasks/:id` | Admin | Delete task | `server.mjs:3476-3482` |
| GET | `/api/notifications` | Any (own only) | List own notifications; `unread`, `limit`; returns unreadCount | `server.mjs:3487-3498` |
| POST | `/api/notifications/read-all` | Any | Mark own notifications read | `server.mjs:3499-3509` |
| POST | `/api/notifications/:id/read` | Any (own only) | Mark one notification read | `server.mjs:3510-3519` |
| GET | `/api/security/events` | Admin | Security event list; `limit`, `type` prefix, `since` | `server.mjs:3524-3535` |
| GET | `/api/security/sessions` | Admin | Active web session list (includes current marker, IP, UA) | `server.mjs:3536-3560` |
| DELETE | `/api/security/sessions/:id` | Admin | Revoke a web session, close SSE for its token hash; audit/security event | `server.mjs:3561-3578` |
| GET | `/api/usage/me` | Any | Current user's monthly usage (`month=YYYY-MM`) | `server.mjs:3583-3587` |
| GET | `/api/usage` | Admin | Team usage; optional `userId`, `month`; includes pricing configured flag | `server.mjs:3588-3620` |
| GET | `/api/system/metrics` | Admin | Host CPU, load, memory, disk, process, uptime, Node version | `server.mjs:3624-3627` |
| GET | `/api/runtime/status` | Any | Terminal runtime status/config/limits (available flag honest) | `server.mjs:3630-3632` |
| GET | `/api/github/status` | Admin | GitHub auth mode (app/token/none), apiBase, appId configured flag, webhook flag, capabilities | `server.mjs:3635-3654` |

### Projects and workspace (developer-facing)

| Method | Path | Access | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/projects` | Any (admin all, developer permitted only) | Project list with allowedPaths and workspace summary | `server.mjs:3657-3660` |
| POST | `/api/projects` | Admin | Create project from GitHub URL/`owner/repo`, resolve branch/commit, download snapshot zip; 201 | `server.mjs:3661-3730` |
| DELETE | `/api/projects/:id` | Admin | Delete project, CRs/snapshots, permissions, workspaces, base snapshot | `server.mjs:3733-3771` |
| POST | `/api/projects/:id/sync` | Admin | Resolve remote head and download fresh base snapshot | `server.mjs:3772-3798` |
| GET | `/api/projects/:id/permissions` | Admin | List per-user paths for project | `server.mjs:3799-3812` |
| PUT | `/api/projects/:id/permissions` | Admin | Upsert `{userId, paths[]}` validated glob patterns | `server.mjs:3813-3854` |
| DELETE | `/api/projects/:id/permissions/:userId` | Admin | Remove user permission entry | `server.mjs:3855-3864` |
| POST | `/api/projects/:id/workspace` | Project access | Ensure per-user workspace copy from base; returns workspace + allowedPaths | `server.mjs:3865-3876` |
| GET | `/api/projects/:id/workspace` | Project access | Workspace summary + changes counts or workspace null | `server.mjs:3877-3892` |
| GET | `/api/projects/:id/workspace/diff` | Project access | Diff vs baseline with `unauthorized` path list | `server.mjs:3893-3902` |
| GET | `/api/projects/:id/workspace/files` | Project access | Directory listing (`?path=...`); skips ignored dirs, `.git`, symlinks; write flag heuristic | `server.mjs:3903-3961` |
| GET | `/api/projects/:id/workspace/file` | Project access (read not ACL-restricted) | Read text file `?path=...`; 413 over 1 MiB; binary flag; no symlink/dir | `server.mjs:3962-3995` |
| PUT | `/api/projects/:id/workspace/file` | Project access + write ACL | `{path,content}`; rejects `.git`, ignored, symlinks, traversal, >1 MiB; atomic write | `server.mjs:3997-4024` |
| DELETE | `/api/projects/:id/workspace/file` | Project access + write ACL | Delete file by `?path=...`; symlink/dir rejected | `server.mjs:4025-4043` |
| POST | `/api/projects/:id/workspace/file/revert` | Project access + write ACL | Restore file from base snapshot or delete if not in base | `server.mjs:4044-4086` |
| GET | `/api/projects/:id/branches` | Project access | GitHub branch list (per_page=100) | `server.mjs:4087-4110` |
| GET | `/api/projects/:id/pulls` | Project access | GitHub pull list; `state=open\|closed\|all` | `server.mjs:4111-4143` |
| POST | `/api/projects/:id/terminal/exec` | Project access | `{command,timeoutMs?}` one-shot container command via terminal runtime; 503 if disabled | `server.mjs:4144-4171` |
| POST | `/api/projects/:id/sessions` | Project access | Create ACP session at user's workspace dir with owner/project/workspace meta | `server.mjs:4172-4184` |
| POST | `/api/projects/:id/submit` | Project access + write ACL on all changed paths | Store immutable change snapshot, create pending change request; 403 unauthorized paths; 201 | `server.mjs:4185-4291` |

### Change requests

| Method | Path | Access | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/change-requests` | Any (admin all, developer own) | List change requests; optional `status` filter | `server.mjs:4297-4303` |
| GET | `/api/change-requests/:id` | Admin or owner | Metadata + computed files/diffs from immutable snapshot | `server.mjs:4304-4313` |
| POST | `/api/change-requests/:id/reject` | Admin | Reject pending/approved CR with comment; notify owner | `server.mjs:4314-4338` |
| POST | `/api/change-requests/:id/approve` | Admin | Approve pending CR with comment; notify owner | `server.mjs:4339-4361` |
| POST | `/api/change-requests/:id/push` | Admin | Push approved/push_failed CR to GitHub REST (branch + PR); verifies snapshot hash; 409 conflicts, 502 failure | `server.mjs:4362-4419` |

### SSE, state, sessions, workspaces

| Method | Path | Access | Purpose | Lines |
|---|---|---|---|---|
| GET | `/api/events` | Any authenticated | SSE stream (`text/event-stream`), max 5 per user, heartbeat 15 s, ready frame | `server.mjs:4424-4465` |
| GET | `/api/state` | Any | Legacy: full state; multi-user: filtered sessions by ownership, user summary, ready/agentInfo | `server.mjs:4468-4487` |
| POST | `/api/sessions` | Any (developer multi-user requires projectId; no arbitrary cwd) | Create session; admin/legacy may pass validated `cwd`; returns session/config/models/meta | `server.mjs:4490-4535` |
| GET | `/api/workspaces` | Admin in multi-user, open in legacy | Workspace roots/dir/home/recent list | `server.mjs:4538-4547` |
| GET | `/api/fs/list` | Admin in multi-user, open in legacy | List directories under `?path=` (validated against allowed roots if env set) | `server.mjs:4549-4595` |
| POST | `/api/workspaces/open` | Admin in multi-user, open in legacy | Open session for validated directory `{path}` and record recent | `server.mjs:4597-4604` |
| POST | `/api/workspaces/clone` | Admin in multi-user, open in legacy | Streams NDJSON progress while downloading/extracting GitHub repo zip; `{repo, branch?, parentDir?}` | `server.mjs:4606-4733` |
| POST | `/api/workspaces/reveal` | Admin in multi-user, open in legacy | Open path in OS file manager (`explorer`/`open`/`xdg-open`) | `server.mjs:4735-4769` |
| DELETE | `/api/sessions/:id` | Session owner/admin | Remove from session index and call `session/close` | `server.mjs:4771-4788` |
| GET | `/api/sessions/:id/image` | Session owner/admin | Return image part from Jcode transcript `?m=<msg>&p=<part>` | `server.mjs:4801-4818` |
| GET | `/api/sessions/:id/history` | Session owner/admin | Normalized Jcode session transcript | `server.mjs:4820-4824` |
| POST | `/api/sessions/:id/load` | Session owner/admin | `session/load` via ACP; returns config, replay updates, history, meta | `server.mjs:4826-4874` |
| POST | `/api/sessions/:id/prompt` | Session owner/admin | `{text}`; budget check, preferred model enforcement, async ACP `session/prompt`; 202 accepted; SSE prompt_done/error | `server.mjs:4876-4945` |
| POST | `/api/sessions/:id/cancel` | Session owner/admin | Sends `session/cancel` notification | `server.mjs:4947-4951` |
| POST | `/api/sessions/:id/config` | Session owner/admin | `{configId,value}` calls `session/set_config_option` | `server.mjs:4953-4982` |
| POST | `/api/sessions/:id/fork` | Session owner/admin | Calls `session/fork`, creates meta with inherited ownership | `server.mjs:4984-5013` |
| POST | `/api/sessions/:id/close` | Session owner/admin | Calls `session/close` | `server.mjs:5015-5022` |

Unmatched `/api/*` routes return 404 `{"error":"not found"}` (`server.mjs:5025`).

## GitHub webhook (public)

| Method | Path | Auth | Purpose | Lines |
|---|---|---|---|---|
| POST | `/api/github/webhook` | HMAC-SHA256 `x-hub-signature-256` using `GITHUB_WEBHOOK_SECRET`; 503 if unset, 401 if invalid | Handles `ping` and `pull_request`; updates change request PR state/merged, notifies owner, broadcasts `change_request_updated`, audits | `server.mjs:2730-2830`, dispatched at `server.mjs:2920-2922` |

## SSE event types observed in server broadcasts

| `type` | Emitted from | Notes |
|---|---|---|
| `ready` | `boot` (`server.mjs:990`), SSE connect (`server.mjs:4443-4450`) | Agent info, workspace (hidden for non-admin in multi-user on SSE ready) |
| `update` | `handleAcpMessage` (`server.mjs:943`), model config (`server.mjs:4910`) | Session-scoped payload includes `sessionId` and ACP `update` |
| `server_event` | `_jcode/server_event` (`server.mjs:946-949`) | Session-scoped raw Jcode event |
| `agent_request` | Unsupported agent to client requests (`server.mjs:951-956`) | Currently replies method not found to agent |
| `acp_exit` | child error/exit (`server.mjs:880`, `server.mjs:913`) | Global |
| `prompt_done` | prompt completion (`server.mjs:4934`) | Session-scoped |
| `prompt_error` | prompt failure (`server.mjs:4942`) | Session-scoped |
| `session_meta` | title update after prompt (`server.mjs:4920`) | Session-scoped |
| `notification` | `createNotification` (`server.mjs:1229`) | Targeted by `userId` |
| `change_request_updated` | webhook PR update (`server.mjs:2820`) | No `sessionId` or `userId`; currently broadcast to all authenticated clients |

In legacy mode `broadcast` has no filtering. In multi-user mode payloads with `sessionId` are filtered to admin or session owner; payloads with `userId` are filtered to that user (`server.mjs:799-835`).

## ACP JSON-RPC methods used by Aether

Outbound to `jcode acp` over NDJSON stdio:

- Requests: `initialize` (`server.mjs:979`), `session/new` (`server.mjs:383`), `session/load` (`server.mjs:4843`), `session/prompt` (`server.mjs:4924`), `session/set_config_option` (`server.mjs:781`, `server.mjs:4902`, `server.mjs:4962`), `session/fork` (`server.mjs:4973`), `session/close` (`server.mjs:4783`, `server.mjs:5017`).
- Notification: `session/cancel` (`server.mjs:4949`).
- Inbound notifications handled: `session/update` (`server.mjs:926-945`), `_jcode/server_event` (`server.mjs:946-950`); responses matched by id in `pending` (`server.mjs:917-925`).
- Agent-to-client requests receive JSON-RPC error `-32601` ("Not supported by this client") (`server.mjs:953-956`).

## Frontend API call map (public/app.js)

Confirmed calls in `public/app.js` cover every route above except some admin-only branches not exercised (for example `DELETE /api/projects/:id/permissions/:userId` exists server-side; UI uses the permission save/remove endpoints). Notable call sites:

- State/session: `/api/state` (`app.js:1605`), `/api/sessions` (`app.js:3281`), `/api/sessions/:id/load`, `prompt`, `cancel`, `config`, `fork`, delete (`app.js:3309-3450`), `/api/projects/:id/sessions` (`app.js:1941`, `app.js:3252`).
- Auth/MFA: `/api/auth/status` (`app.js:4296`), setup/login/MFA/logout (`app.js:1717-1835`), `/api/auth/mfa/*` (`app.js:4552-4602`).
- Workspaces/files/changes: `/api/projects`, `/api/fs/list`, `/api/workspaces*`, `/api/projects/:id/workspace/*`, `/api/projects/:id/submit`, `/api/change-requests*` (`app.js:1876-2131`, `app.js:2621-2753`, `app.js:2916-3119`, `app.js:5580-5951`).
- Admin/security/usage/tasks/terminal/GitHub: `/api/users*`, `/api/audit`, `/api/settings`, `/api/tasks*`, `/api/usage*`, `/api/security/*`, `/api/system/metrics`, `/api/runtime/status`, `/api/github/status`, `/api/projects/:id/terminal/exec`, `/api/projects/:id/branches`, `/api/projects/:id/pulls` (`app.js:2218-2790`, `app.js:4841-4939`, `app.js:6059-7102`, `app.js:6478`, `app.js:6590`, `app.js:6621-6743`).
- SSE: `new EventSource("/api/events")` (`app.js:3504`).

## v0.2 implementation additions (2026-12-19)

- `PUT /api/projects/:id/permissions` accepts optional `denyPaths` (array of ACL patterns); `GET /api/projects/:id/permissions` and permission updates return `denyPaths` (defaults to `[]` for existing entries). Invalid deny patterns return 400.
- `GET /api/projects`, `POST /api/projects/:id/workspace`, `GET /api/projects/:id/workspace`, and workspace listing/response payloads include `deniedPaths` for the current user.
- `GET /api/runtime/status` keeps the existing terminal payload and adds `runtimeIsolation`: `{isolation, production, enforce, containerImplemented, secureForProduction, requiresContainer}`.
- `POST /api/auth/setup` requires `x-aether-setup-token` or `body.setupToken` when `AETHER_SETUP_TOKEN` is configured or the server runs in production; denied attempts are recorded as `auth.setup.denied` security events.
- `PATCH /api/users/:id` with a new `password`, `resetMfa: true`, or deactivation revokes that user's web sessions, clears MFA challenges and closes that user's SSE connections.
- JSON request bodies larger than 2 MiB return HTTP 413 `{error: "request body too large"}`.
- In multi-user production mode without container isolation the process refuses to start (`boot()` before `startAcp()`), so `/api/health` is not reachable in that configuration.
- Source modules (not routes): `src/security/filesystem-policy.mjs`, `src/security/proxy-trust.mjs`, `src/runtime/env-policy.mjs`, `src/runtime/runtime-policy.mjs`.

## v0.2 multi-ACP additions (2026-12-19)

- `GET /api/runtime/status` adds `acp` with `{ counts: { total, alive, isolated, pending }, defaultReady }`. Counts cover live and dead runtime entries; no session ids, prompts, env values or secrets are exposed.
- Multi-user project session creation (`POST /api/projects/:id/sessions`) and `session/new` through the UI now return session metadata including `jcodeHome` pointing at the isolated runtime home under `DATA_DIR/runtime-homes/`. Existing response fields are unchanged.
- `session/update` notifications from an emitter runtime are routed only to sessions registered on that runtime; unknown session updates are dropped without broadcast. Request timeout errors use `ACP_TIMEOUT`; unmatched session ids return a structured ACP error.
- Agent-to-client JSON-RPC requests receive error `-32601` ("Not supported by this client"); `session/cancel` is sent as a notification on the owning runtime.
- Source module (not a route): `src/runtime/acp-manager.mjs`.

## v0.2 MFA secret vault additions (2026-12-19)

- `POST /api/auth/mfa/setup` and `POST /api/auth/mfa/enable` return HTTP 503 `{error: "MFA secret encryption is not configured"}` when the secret vault is not configured (for example production without `AETHER_ENCRYPTION_KEY` or `AETHER_ENCRYPTION_KEY_FILE`).
- `POST /api/auth/mfa/enable` persists an encrypted envelope in `users.json` (`mfaSecret` is no longer the raw base32 secret). API responses and user serializers do not change shape and never return `mfaSecret`.
- MFA challenge login and disable accept encrypted secrets; existing plaintext secrets are migrated at boot or on successful verification. No new endpoint was added.
- Production boot fails before serving when an explicitly provided encryption key is invalid or when MFA-enabled users exist without a usable key.
- Source module (not a route): `src/auth/secret-vault.mjs`.

## v0.2 webhook dedup additions (2026-12-19)

- `POST /api/github/webhook` accepts optional `x-github-delivery` (validated id chars/length; fallback to `sha256(event + raw)` when missing or malformed).
- Duplicate delivery id returns HTTP 200 `{ok: true, duplicate: true}` before payload processing. Distinct delivery id with unchanged PR state returns HTTP 200 `{ok: true, unchanged: true}` without notification, audit or broadcast.
- Invalid signatures still return HTTP 401 `{error: "invalid webhook signature"}` and are not recorded. `ping` returns `{ok: true}` without delivery tracking.
- Delivery ids persist in `DATA_DIR/webhook-deliveries.json` (24 hour TTL, 5000 entry cap). No other API shapes changed.
- Source module (not a route): `src/gateway/webhook-dedup.mjs`.

## v0.2 CSRF policy additions (2026-12-19)

- Multi-user mutating requests with mismatched `Origin`, `Referer` or non-`same-origin` `Sec-Fetch-Site` return HTTP 403 `{error: "invalid origin"}` (existing error string preserved).
- Strict mode (`AETHER_CSRF_STRICT=1` or production) rejects mutating requests that provide no `Origin`, `Referer` or `Sec-Fetch-Site`. Safe methods, legacy single-user mode and `POST /api/github/webhook` are exempt.
- Host comparison uses the first `x-forwarded-host` value when present, otherwise `host`. No response shape changed for allowed requests.
- Source module (not a route): `src/security/csrf.mjs`.

## v0.2 SSE event additions (2026-12-19)

- `GET /api/events` frames now include `id: <seq>` before `data:` for every broadcast event. Initial `ready` frame remains id-less.
- Reconnect accepts `Last-Event-ID` header or `?lastEventId=<number>` query. Valid retained cursors replay allowed missed frames with their original ids. Invalid or ahead cursors produce `{type:"events_reset", reason:"sequence_reset"|"replay_unavailable", latest}`.
- Replay respects the same audience rules as live delivery: notifications by `userId`, session events by session owner/admin, change-request updates by owner/admin, isolated runtime exits by owner/admin, and unscoped agent requests admin-only. Multi-user `ready` broadcasts omit `workspace`.
- Duplicate/unallowed events are omitted from replay for that user; history is in-memory only (500 entries / 4 MiB cap).
- Source module (not a route): `src/gateway/sse-events.mjs`.

## v0.2 prompt budget reservation additions (2026-12-19)

- `POST /api/sessions/:id/prompt` in multi-user mode can return HTTP 402 `{error:"AI usage budget exceeded", reason:"tokens", reservedTokens, usage}` when in-flight token reservations plus recorded monthly usage reach the user's token limit. Existing exceeded-usage 402 payload is unchanged.
- Reservations use `AETHER_PROMPT_RESERVATION_TOKENS` (default 1000) and expire after `AETHER_PROMPT_RESERVATION_TTL_MS` (default 1800000 ms). They are released on prompt completion, prompt error or synchronous RPC failure.
- Source module (not a route): `src/gateway/budget-reservations.mjs`.

## v0.2 container isolation policy additions (2026-12-19)

- `GET /api/runtime/status` `runtimeIsolation` keeps existing fields and adds `containerConfigured`; `containerImplemented` is now `true` because the container driver exists. `secureForProduction` is true only for `isolation: "container"` with `AETHER_ACP_CONTAINER_IMAGE` configured.
- `AETHER_RUNTIME_ISOLATION=container` without `AETHER_ACP_CONTAINER_IMAGE` fails boot with a configuration error. Production multi-user with process isolation still fails boot.
- Source module (not a route): `src/runtime/container-driver.mjs`.

## v0.2 PostgreSQL migration tooling additions (2026-12-19)

- No HTTP API endpoints or payload shapes changed. Added operator CLI `node tools/postgres-export.mjs --data <dir> [--out <file.sql>] [--with-schema]`; it writes SQL to stdout or a mode `600` file and prints a JSON summary of per-table counts and warnings to stderr.
- Target schema lives in `deploy/postgres/schema.sql`; mapping and runbook are in `docs/audit/POSTGRESQL_DESIGN.md` and `deploy/postgres/README.md`. The server still uses JSON storage.

## v0.2 MFA recovery code API additions (2026-12-19)

- `POST /api/auth/mfa/enable` response adds `recoveryCodes: string[]` (10 plaintext `XXXXX-XXXXX` single-use codes, returned once) and `user.mfaRecoveryCodesRemaining: 10`. Codes are not logged or stored in plaintext.
- `POST /api/auth/login/mfa` accepts either a 6-digit TOTP code or a recovery code in `code` (case, spaces and hyphens tolerant). Recovery logins return `200` with `user.mfaRecoveryCodesRemaining` decremented; wrong or already-used codes return `401 { error: "Invalid code" }` and count against the existing challenge attempt limit.
- All user summaries from auth endpoints add `mfaRecoveryCodesRemaining` (additive; existing fields and contracts unchanged). MFA disable and admin MFA reset clear stored recovery codes.

## v0.2 admin MFA enforcement API additions (2026-12-19)

- `GET /api/auth/status` adds `adminMfaRequired: boolean` (`false` in legacy; in multi-user it follows `AETHER_REQUIRE_ADMIN_MFA` or production default).
- Guarded privileged requests from an authenticated admin with `mfaEnabled: false` return `403 { error: "Admin MFA is required", code: "ADMIN_MFA_REQUIRED" }`: `/api/users*`, `/api/audit*`, `/api/admin/*`, `/api/security/*`, `/api/system/*`, `/api/github/*`, `/api/runtime/status`, `GET /api/usage`, non-GET `/api/projects*` and `/api/tasks*`, `/api/change-requests/:id/approve|reject|push`. Non-admin users keep `403 { error: "admin required" }`.
- `/api/auth/mfa/setup` and `/api/auth/mfa/enable` remain usable for the admin to enroll; MFA-enabled admins and non-admin workspace routes keep existing contracts.

## v0.2 recovery code regeneration API addition (2026-12-19)

- `POST /api/auth/mfa/recovery-codes/regenerate` body `{ password, code }`: authenticated MFA-enabled user only. `400 { error: "MFA is not enabled" }` when MFA is off; `401 { error: "Invalid password or code" }` on wrong password or invalid/replayed TOTP; `200 { user, recoveryCodes: string[] }` returns 10 new one-time codes and invalidates all previous codes. Records audit `auth.mfa.recovery_regenerate` and security event `auth.mfa.recovery_regenerated`.

## v0.2 change validation preflight API additions (2026-12-19)

- `POST /api/projects/:id/submit`: adds validation preflight. On blocking failure (`snapshot_integrity`, `path_permission`, `file_size`, `secret_scanning`) returns `422 { error: "Validation failed", code: "VALIDATION_FAILED", validation: { version, generatedAt, status, ready, blockingFailures, summary, checks, reportHash } }`; no change request or snapshot is created. Clean submissions return existing `201` change request metadata with additive `validation` report (including skipped execution checks and `reportHash`). `GET /api/change-requests` and `GET /api/change-requests/:id` expose the stored `validation` object; audit detail adds `validation` and `validationReportHash`, failed preflight audit action is `change.validation_failed`.
- New audit action label localized; no other endpoint shapes changed.

## v0.2 password change API addition (2026-12-19)

- `POST /api/auth/password` body `{ currentPassword, newPassword }`: authenticated multi-user user. Legacy mode returns `400 { error: "Password change is not available in legacy mode" }`; unauthenticated `401 authentication required`; wrong current password `401 { error: "Invalid password" }` and is throttled (`429 { error: "Too many failed login attempts", retryAfter }` after 10 failures in the login window); new password under 10 chars `400 { error: "Password must be at least 10 characters" }`; unchanged password `400 { error: "New password must differ from current password" }`. Success returns `200 { user, rotated: true }`, issues a new `aether_session` cookie and invalidates all previous sessions, clears pending MFA challenges, and records audit action `auth.password.change` plus security event `auth.password.changed`.

### Step-up authentication addendum (2026-12-19)

- `POST /api/auth/step-up` body `{ password, code }`: authenticated MFA-enabled user. Legacy mode returns `400 { error: "MFA is not available in legacy mode" }`; unauthenticated `401 authentication required`; MFA disabled `400 { error: "MFA is not enabled" }`; wrong password/code `401 { error: "Invalid password or code" }` and is throttled (10 failures in 5 minutes, `429 { error: "Too many failed login attempts", retryAfter }`); success returns `200 { ok: true, expiresInSeconds: 300 }`, sets `stepUpAt` on the current web session, and records audit `auth.step_up` plus security events `auth.step_up.success` / `auth.step_up_failed`. TOTP codes are replay-protected; recovery codes are single-use.
- Sensitive admin routes return `403 { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" }` when the admin has MFA enabled and no fresh step-up (< 300 s): `PATCH /api/users/:id`, `DELETE /api/users/:id`, `PUT /api/admin/settings`, `POST /api/change-requests/:id/approve`, `reject`, `push`.

### Signed audit checkpoint addendum (2026-12-19)

- `GET /api/audit/verify` adds `checkpoint`: `{ configured, ok, verified, anchored, count, latest?, chainAheadBy?, reason?, detail? }`. Existing chain fields (`ok`, `length`, `firstSeq`, `headSeq`, `headHash`, or failure reason) remain.
- `POST /api/audit/checkpoint` (admin): verifies chain and existing checkpoints, records audit action `audit.checkpoint`, appends a signed checkpoint for the current head. Returns `200 { ok, appended, count, checkpoint, chain }`; `503 { error: "Audit anchor key is not configured" }`; `409 { error: "Audit chain verification failed", code: "AUDIT_CHAIN_INVALID", reason }`; `409 { error: "Audit checkpoint verification failed", code: "AUDIT_CHECKPOINT_INVALID", reason }`.
- Env: `AETHER_AUDIT_ANCHOR_KEY` (falls back to `AETHER_ENCRYPTION_KEY`), `AETHER_AUDIT_ANCHOR_FILE` (default `<AETHER_DATA_DIR>/audit-checkpoints.json`).

### Signed approval addendum (2026-12-19)

- `POST /api/change-requests/:id/approve` adds `approval.changeRequestId`, `approval.expiresAt` (default `approvedAt + 24h`, `AETHER_APPROVAL_TTL_MS` override with 60s minimum), `approval.signatureAlgorithm` (`HMAC-SHA256` or `null`) and `approval.signature` (hex MAC or `null`). Signing key order: `AETHER_APPROVAL_SIGNING_KEY`, `AETHER_AUDIT_ANCHOR_KEY`, `AETHER_ENCRYPTION_KEY`.
- `POST /api/change-requests/:id/push` adds `409 { error: "Change approval has expired", code: "APPROVAL_EXPIRED" }` and `409 { error: "Approval signature is invalid", code: "APPROVAL_SIGNATURE_INVALID" }`; existing binding errors unchanged. `change.approve` audit detail adds `approvalExpiresAt` and `approvalSigned`.

### Health endpoint addendum (2026-12-19)

- `GET /health/live` (not under `/api`): `200 { ok: true, status: "ok", uptimeSeconds, timestamp }`.
- `GET /health/ready`: evaluates `storage_writable` (required), `audit_chain` (required), `audit_anchor` (required when `AETHER_AUDIT_ANCHOR_KEY`/fallback key configured, otherwise optional `configured:false`), `mfa_vault` (required in multi-user when admin MFA is required, otherwise optional). Returns `200` when ready or `503` when not ready with `{ ok, status: "ready"|"not_ready", timestamp, checks? }`.
- Access: when `AETHER_HEALTH_TOKEN` is set, both endpoints require `X-Aether-Health-Token` or `Authorization: Bearer` and return `401 { error: "authentication required" }` otherwise; token-authorized calls receive full `checks`. Without a token, unauthenticated callers receive only `{ ok, status, timestamp }`; authenticated admins receive full `checks`.

### Emergency control addendum (2026-12-19)

- `GET /api/emergency/status` (admin): persisted flags/timestamps plus `acp`, `activeSessions`, `suspendedUsers`.
- `POST /api/emergency/stop-agents`, `stop-runtimes`, `freeze-workspace`, `disable-github-push`, `disable-ai`, `suspend-user` (`{ userId }`), `revoke-sessions` (optional `{ userId }`), `lockdown`, `recover` (`{ confirmation: "RECOVER" }`): admin-only, idempotent, step-up required when admin MFA is active, covered by admin MFA guard. Flag gates return `423` with codes `WORKSPACE_FROZEN`, `GITHUB_PUSH_DISABLED`, `AI_ACCESS_DISABLED`, `LOCKDOWN_ACTIVE`. Errors: `400 Valid userId is required`, `404 user not found`, `400 You cannot suspend your own account`, `409` last-admin guard, `400 Invalid confirmation`.

## v0.2 validation approval binding API additions (2026-12-19)

- `POST /api/change-requests/:id/approve`: verifies snapshot diff hash and stored validation report hash; on failure returns `409` with `"Change request snapshot integrity check failed"` or `"Validation report integrity check failed"`. Success response adds `approval: { approvedBy, approvedByUsername, approvedAt, diffHash, validationReportHash }`; audit `change.approve` detail adds `diffHash` and `validationReportHash`. Existing fields (`status`, `reviewedBy`, `reviewedAt`, `reviewComment`) stay.
- `POST /api/change-requests/:id/push`: also validates report hash and approval binding; mismatched binding returns `409 { error: "Approval is no longer valid for this change request" }`. Existing snapshot checks and push response shape stay.

## v0.2 Argon2id password hashing update (2026-12-19)

- No endpoint or payload shape changed. New passwords are stored as `argon2id$m=19456,t=2,p=1$<salt>$<tag>` when Node provides `crypto.argon2Sync`; legacy `scrypt$` hashes still verify. Successful login with a legacy scrypt hash transparently upgrades the stored hash and records audit `auth.password.rehash` / security event `auth.password.rehashed`.
- Operator env `AETHER_PASSWORD_HASHING=auto|argon2id|scrypt`; invalid values fail boot. User-facing responses remain unchanged (no hash exposure).

## v0.2 audit verification API addition (2026-12-19)

- `GET /api/audit/verify` (admin only; admin MFA enforcement applies) returns `{ ok: true, length, firstSeq, headSeq, headHash }` or `{ ok: false, length, brokenAt, entryId, reason, detail }`. Reasons: `invalid_entry`, `invalid_sequence`, `invalid_hash`, `invalid_prev_hash`, `hash_mismatch`, `prev_hash_mismatch`, `sequence_gap`. Non-admin `403`, unauthenticated `401`.
- Existing `GET /api/audit` entries add `seq`, `prevHash` and `hash` fields; existing filters and response shape stay an array.
