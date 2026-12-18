# Aether multi-user (VPS) logic contract

Goal: add a zero-dependency multi-user logic layer to the existing Aether gateway/UI so it runs on a Linux VPS behind Nginx, with accounts, roles, projects, path ACL, per-user workspaces, change requests, admin approval, GitHub API push and audit.

## Mode switch

- `AETHER_MULTI_USER=1` (also accept `true`/`on`/`yes`) enables auth, ownership and project logic.
- Default (unset / `0`): legacy single-user mode, exactly today's behavior (useful for local dev and existing tests). In legacy mode the API treats every request as an admin pseudo-user `{ id: "local", username: "local", role: "admin" }` and auth endpoints are no-ops.
- `AETHER_DATA_DIR` default `<project>/data` (existing `DATA_DIR`). All JSON state lives there.
- `AETHER_REPOS_DIR` default `<DATA_DIR>/repos`: base snapshots per project.
- `AETHER_USER_WORKSPACES_DIR` default `<AETHER_WORKSPACES_DIR or ~/jcode-workspaces>/users`: per-user workspace copies.
- `AETHER_ADMIN_USER` default `admin`, `AETHER_ADMIN_PASSWORD` optional bootstrap admin. If multi-user is enabled and no users exist and no password env is set, expose first-run setup (`needsSetup: true`). Never allow public registration after the first admin exists.
- `AETHER_COOKIE_SECURE=1` forces `Secure` cookies; also set Secure automatically when `x-forwarded-proto: https`.
- `GITHUB_API_BASE` default `https://api.github.com` (tests use a mock). `GITHUB_TOKEN` used for GitHub API calls and codeload auth. `GITHUB_CODELOAD_BASE` default `https://codeload.github.com`, used for snapshot zips as `${GITHUB_CODELOAD_BASE}/{owner}/{repo}/zip/{ref}` (tests use a mock).
- `HOST` default `127.0.0.1` (bind address), `PORT` default `8787`.

## Storage (JSON, atomic writes)

Write every file via temp + rename. Create directories lazily.

- `DATA_DIR/users.json`: `[{id, username, passwordHash, role:"admin"|"developer", active:true, createdAt, updatedAt}]`
  - `passwordHash`: `scrypt$<saltHex>$<hashHex>` using `crypto.scryptSync(password, salt, 64)`. Password min length 10.
- `DATA_DIR/web-sessions.json`: `[{tokenHash, userId, createdAt, lastSeenAt, expiresAt}]` (store SHA-256 of the cookie token, never the raw token). Idle timeout 30 min, absolute 12 h.
- `DATA_DIR/projects.json`: `[{id, name, repoUrl, owner, repo, defaultBranch, baseSha, baseDir, createdBy, createdAt, updatedAt}]`
- `DATA_DIR/permissions.json`: `[{projectId, userId, paths: string[], createdAt, updatedAt}]` (no entry = no access; paths [] = read/open but cannot submit changes; admin always full access)
- `DATA_DIR/user-workspaces.json`: `[{id, projectId, userId, dir, baseSha, baselineFile, createdAt, updatedAt}]` (baseline manifest at `DATA_DIR/workspaces-meta/<workspaceId>.json`: `{baseSha, files:{relPath:{sha256,size}}}`). Do not reuse `DATA_DIR/workspaces.json`: that file already holds the legacy recent-workspaces list.
- `DATA_DIR/change-requests.json`: metadata list `[{id, projectId, userId, username, message, status, baseSha, diffHash, files:[{path,status,additions,deletions,binary}], additions, deletions, comment, reviewComment, pushed:{branch,commitSha,prUrl,pushedAt}|null, pushError, createdAt, updatedAt, reviewedBy, reviewedAt}]`
- `DATA_DIR/change-requests/<id>.json`: immutable snapshot `{id, files:[{path,status,oldBase64,newBase64,additions,deletions,binary}]}`
- `DATA_DIR/audit.json`: `[{id, at, actorId, actorUsername, action, projectId, targetId, detail, ip}]` (cap 5000, newest first)
- Existing `DATA_DIR/sessions.json` entries gain optional `ownerId`, `projectId`, `workspaceId`. When multi-user boots and an admin exists, ownerless legacy sessions are assigned to the first admin.

## Auth and roles

- Cookie name `aether_session` (HttpOnly, SameSite=Lax, Path=/). Token = 32 random bytes base64url; store SHA-256 hash. Expire after 30 min idle or 12 h absolute. Rotate on login.
- `role`: `admin` or `developer`. Admin: everything. Developer: own sessions, own workspace/change requests, read projects they have permission for.
- Login rate limit: 10 failed attempts per IP+username per 5 minutes -> 429 `{error, retryAfter}`.
- Mutating `/api/*` requests: if an `Origin` header is present, require its host to match the request host (or `x-forwarded-host`); otherwise 403. Missing Origin (curl/tests) allowed.
- Endpoints:
  - `GET /api/health` public -> `{ok:true, multiUser:boolean}`.
  - `GET /api/auth/status` -> `{multiUser, authenticated, needsSetup, user:{id,username,role}|null}`.
  - `POST /api/auth/setup` `{username,password}` -> allowed only when multi-user and zero users; creates admin, logs in (sets cookie), returns `{user}`. 409 if already set up.
  - `POST /api/auth/login` `{username,password}` -> `{user}` + cookie; 401 on bad creds; 403 inactive.
  - `POST /api/auth/logout` -> clears cookie, `{ok:true}`.
  - `GET /api/users` admin -> `[{id,username,role,active,createdAt,updatedAt}]`.
  - `POST /api/users` admin `{username,password,role}` -> 201 user; 409 duplicate username; 400 weak password.
  - `PATCH /api/users/:id` admin `{role?,active?,password?}` -> updated user; cannot demote/deactivate the last active admin (409).
  - `DELETE /api/users/:id` admin -> remove user + web sessions + permissions; cannot delete self/last admin (409).
  - `GET /api/audit` admin, optional `?limit=200` (max 1000) -> audit entries newest first.
- All `/api/*` except health/auth-status/setup/login require authentication in multi-user mode (401 `{error:"authentication required"}`).
- `/api/events` (SSE) requires auth in multi-user mode; store the authenticated user with each SSE client and filter events by session ownership (admin receives all; events without `sessionId` go to everyone authenticated).

## Projects, permissions, workspaces

- Repo URL parsing: accept `owner/repo`, `https://github.com/owner/repo(.git)`, `git@github.com:owner/repo.git` (reuse/extend existing parser). GitHub API: `GET /repos/{owner}/{repo}` for `default_branch`; `GET /repos/{owner}/{repo}/commits/{branch}` for `sha`. Download snapshot zip from codeload (`${GITHUB_CODELOAD_BASE}/{owner}/{repo}/zip/{sha}` or `/zip/HEAD` if sha missing; default base `https://codeload.github.com`) and extract with the existing pure-Node zip extractor into `<AETHER_REPOS_DIR>/<projectId>/base`. `baseSha` = resolved commit sha (or null if API unavailable; then use `HEAD` and resolve at push).
- Endpoints:
  - `GET /api/projects` -> for admin all projects; for developer only projects with a permission entry. Each: `{id,name,repoUrl,owner,repo,defaultBranch,baseSha,createdAt,updatedAt,allowedPaths,workspace:{exists,path?,baseSha?,updatedAt?}}`.
  - `POST /api/projects` admin `{name?, repoUrl, defaultBranch?}` -> create project, fetch metadata, snapshot download, return project (201). 400 invalid URL; 409 if same owner/repo already exists.
  - `DELETE /api/projects/:id` admin -> remove project, permissions, workspaces, change requests (and base dir). 200.
  - `POST /api/projects/:id/sync` admin -> re-fetch remote branch sha + new base snapshot, update `baseSha`; return project.
  - `GET /api/projects/:id/permissions` admin -> `[{userId,username,paths,updatedAt}]`.
  - `PUT /api/projects/:id/permissions` admin `{userId, paths:[...]}` -> upsert; validate paths (relative, no `..`, no absolute; globs `*`, `**`, `?` allowed). 200.
  - `DELETE /api/projects/:id/permissions/:userId` admin -> remove access.
  - `POST /api/projects/:id/workspace` (auth, project access) -> ensure per-user workspace copy from base snapshot if missing (copy dir + build baseline manifest); return `{project, workspace:{id,path,baseSha,createdAt,updatedAt}, allowedPaths}`.
  - `GET /api/projects/:id/workspace` (auth, project access) -> same but `workspace: null` if not created yet; includes `changes` summary when exists.
  - `POST /api/projects/:id/sessions` (auth, project access) -> ensure workspace, create ACP session with `cwd = workspace.path`, meta `ownerId = user.id, projectId, workspaceId`, return same shape as `POST /api/sessions` plus `workspace`. Only developer/admin owner can use it.
  - `GET /api/projects/:id/workspace/diff` (auth, project access) -> compare workspace files against baseline manifest; return `{files:[{path,status:"added"|"modified"|"deleted",additions,deletions,binary,patch}], summary:{files,additions,deletions}, unauthorized:[paths not matching user's allowedPaths]}`. Ignore dirs: `.git`, `node_modules`, `.next`, `dist`, `build`, `__pycache__`, `.venv`, `venv`. Binary if NUL byte or >1 MB; patch = unified-style text diff for text files (simple LCS line diff is fine).
  - `POST /api/projects/:id/submit` (auth, project access) `{message}` -> require `message` (or default), require at least one changed file (400 `No changes to submit`), reject if any changed path is outside the user's allowedPaths (403 `{error, unauthorizedPaths}`), require user has a permission entry (admin bypass). Snapshot old (from base snapshot dir) and new (workspace) content into `change-requests/<id>.json`; compute `diffHash` = sha256 of sorted JSON `{path,status,sha256(old),sha256(new)}`; append metadata to `change-requests.json` with status `pending`; audit `change.submit`; return 201 metadata.
  - `GET /api/change-requests` -> admin sees all, developer only own. Optional `?status=pending`.
  - `GET /api/change-requests/:id` -> admin or owner; returns metadata + `files:[{path,status,additions,deletions,binary,patch}]` computed from the immutable snapshot (do not read workspace/base at review time).
  - `POST /api/change-requests/:id/reject` admin `{comment?}` -> allowed from `pending` or `approved`; updated change request metadata; status `rejected`, `reviewComment`, reviewer; audit.
  - `POST /api/change-requests/:id/approve` admin `{comment?}` -> only from `pending`; status `approved`; returns updated metadata; audit. Does not push yet.
  - `POST /api/change-requests/:id/push` admin -> only from `approved` or `push_failed`; requires `GITHUB_TOKEN` (400 if missing). Performs GitHub API push (below). On success returns updated metadata with status `pushed`, stores `pushed:{branch,commitSha,prUrl,pushedAt}`, clears `pushError`, audit `change.push`. On failure status `push_failed`, stores `pushError`, audit `change.push_failed`, return 502 `{error, changeRequest}`. Conflict returns 409 `{error, conflicts}` and leaves status `approved`.
- Path ACL matching: normalize `/` separators, strip leading `./` and `/`; reject `..` segments. Pattern with no `*`/`?` matches the exact path or any path under it (`pattern + "/"`). `**` matches across `/`, `*` matches within a segment, `?` one non-slash char. Admin always allowed. A permission entry with `paths: []` allows opening workspace but no path is writable, so submit of any change is 403.
- Workspace copy: `fs.cpSync(baseDir, workspaceDir, {recursive:true})`; baseline manifest stores sha256 + size for every file. On submit/diff, scan workspace excluding ignored dirs and compare. Never expose the server base snapshot path to developers.

## GitHub push via REST API (no git binary)

Use `GITHUB_API_BASE` + `GITHUB_TOKEN` with headers `Authorization: Bearer`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: Aether`. Never use `git` (it hangs on the dev host).

1. Resolve remote head: `GET /repos/{owner}/{repo}/git/ref/heads/{defaultBranch}` -> `headSha`.
2. Conflict check: if `cr.baseSha` is set and `headSha !== cr.baseSha`, call `GET /repos/{owner}/{repo}/compare/{cr.baseSha}...{headSha}`; if any remote-changed filename intersects the CR files, return 409 `{error:"Conflict with newer commits", conflicts:[...]}` and leave CR `approved`. If compare fails, return 409 with the API message.
3. Get head commit: `GET /repos/{owner}/{repo}/git/commits/{headSha}` -> `tree.sha`.
4. Create blobs for added/modified files: `POST /repos/{owner}/{repo}/git/blobs` `{content: base64, encoding:"base64"}` -> sha. Deleted files use `sha: null` in the tree.
5. Create tree: `POST /repos/{owner}/{repo}/git/trees` `{base_tree: treeSha, tree:[{path, mode:"100644", type:"blob", sha}]}`.
6. Create commit: `POST /repos/{owner}/{repo}/git/commits` `{message, tree: newTreeSha, parents:[headSha]}` -> commitSha.
7. Branch name: `aether/<sanitized-username>/<cr.id>` (only `[A-Za-z0-9._-]`, max 200 chars). Check `GET /git/ref/heads/{branch}`; 404 -> `POST /git/refs` `{ref:"refs/heads/"+branch, sha: commitSha}`; exists -> `PATCH /git/refs/heads/{branch}` `{sha: commitSha, force:false}`.
8. PR: `POST /repos/{owner}/{repo}/pulls` `{title: message.slice(0,120) || "Aether change "+cr.id, head: branch, base: defaultBranch, body: "Created by Aether change request "+cr.id+" for "+username}`. If 422 "already exists", look up `GET /repos/{owner}/{repo}/pulls?head={owner}:{branch}&state=open` and use its `html_url`. Store PR url.
9. Return `{branch, commitSha, prUrl}`. Errors: include GitHub `message` in `pushError`.

## Session ownership (existing endpoints)

In multi-user mode:
- `GET /api/state` -> `{multiUser:true, user, workspace: WORKSPACE, ready, agentInfo, sessions: filtered}`. Admin sees all sessions; developer sees only `meta.ownerId === user.id`. Include `projects`? UI fetches `/api/projects` separately.
- `POST /api/sessions`: admin -> existing behavior (optional cwd/projectId). Developer -> requires `projectId` (or use `/api/projects/:id/sessions`), ignores/rejects arbitrary cwd with 403.
- All `/api/sessions/:id/*` (`history`, `load`, `prompt`, `cancel`, `config`, `fork`, `close`, `image`, `DELETE`): require `canAccessSession(user, id)` = admin or `meta.ownerId === user.id`; otherwise 404 `{error:"session not found"}` (do not reveal existence). Legacy sessions without ownerId are admin-only.
- `POST /api/sessions` and project session creation set `ownerId`, `projectId`, `workspaceId` in meta.
- `GET /api/sessions/:id/history` and image: same access check.
- Admin-only in multi-user: `/api/fs/list`, `/api/workspaces/open`, `/api/workspaces/clone`, `/api/workspaces/reveal`, `/api/workspaces` (can still return admin workspace info), `/api/sessions` with explicit cwd.
- Existing workspace endpoints keep working for admin; developers use projects/workspaces.
- SSE filtering: each client records `{res, user}`; broadcast({sessionId}) only to admin clients or clients whose user.id === owner of sessionId. Broadcasts without sessionId go to all authenticated clients.
- Audit actions for auth, users, projects, permissions, workspace create, session create (project), change submit/approve/reject/push.

## Frontend requirements (`public/index.html`, `public/style.css`, `public/app.js`)

Keep existing UI and IDs working. Add:

- **Auth screen** overlay (`#auth-screen`) shown when multi-user and not authenticated. Setup mode title/button text differs. Required IDs: `#auth-title`, `#auth-username`, `#auth-password`, `#auth-submit`, `#auth-error`, optional `#auth-confirm` in setup mode. On success boot the app as the returned user. `GET /api/auth/status` drives this.
- **User footer**: `#current-user` shows username + role, `#logout-btn` logs out. Admin sees `#admin-btn`.
- **Admin panel** modal (`#admin-modal`) with tabs/panels: `#admin-tab-users`, `#admin-tab-projects`, `#admin-tab-changes`, `#admin-tab-audit`, `#admin-close`, containers `#admin-users`, `#admin-projects`, `#admin-changes`, `#admin-audit`.
  - Users: list with role/active, create form (`#new-user-username`, `#new-user-password`, `#new-user-role`, `#new-user-btn`), activate/deactivate, role change, reset password (can use prompt or inline inputs), delete.
  - Projects: list with repo/default branch/baseSha, create form (`#new-project-name`, `#new-project-repo`, `#new-project-btn`), sync button, delete, and per-user permission editor (`#permission-user` select, `#permission-paths` textarea comma/newline separated globs, `#permission-save` button) showing existing permissions.
  - Change requests: list with status/user/project/files; clicking loads detail (`#change-detail`) with files/patches, review comment input (`#change-review-comment`), buttons `#change-approve-btn`, `#change-reject-btn`, `#change-push-btn`, and shows push result/PR link/errors.
  - Audit: list recent entries (`#admin-audit`).
- **Projects for everyone**: sidebar section `#project-list` (rows `[data-project-id]`) listing accessible projects. Clicking a project opens/creates a session in its workspace via `POST /api/projects/:id/sessions` (or if project has an active session, switch to it), sets `activeProjectId`, updates `#workspace-label` to workspace path. Developer `#new-session` creates a new session in the active project (`POST /api/projects/:id/sessions`); if no project selected, show toast asking to choose a project. Admin can still use `#new-session` legacy and `#open-workspace` modal.
- **Changes panel**: button `#changes-btn` (visible when active project) opens modal `#changes-modal` with `#changes-close`, file list `#changes-files`, diff `#changes-diff`, summary `#changes-summary`, message input `#submit-message`, submit button `#submit-btn`, status `#submit-status`. Fetch `GET /api/projects/:id/workspace/diff`; show unauthorized warning if any; submit posts to `/api/projects/:id/submit`; show result/error. Also refresh after agent turns if panel open (optional).
- Admin also sees changes panel for own workspace if project selected; change requests reviewed in admin panel.
- Developer must not see admin-only controls (`#admin-btn` hidden; `#open-workspace` hidden/disabled for non-admin; local folder browser only admin). Theme/accent/inspector/streaming must keep working.
- All new fetch calls rely on same-origin cookies; no tokens in localStorage.
- Theme variables only, light/dark compatible, no external libraries.

## Deploy (self-owned)

- `deploy/aether.service`, `deploy/aether.env.example`, `deploy/nginx-aether.conf`, `deploy/README.md` documenting Linux VPS install (Node 20+, jcode binary, systemd, Nginx HTTPS, env `AETHER_MULTI_USER=1`, `AETHER_DATA_DIR=/var/lib/aether`, `GITHUB_TOKEN`, backups). Server binds 127.0.0.1 by default.
