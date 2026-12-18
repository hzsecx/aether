# Aether workspace API contract

Feature: open a local folder or clone a GitHub repo, then start a Jcode session in that folder.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `AETHER_WORKSPACES_DIR` | `~/jcode-workspaces` | Default parent folder for cloned repos |
| `AETHER_WORKSPACE_ROOTS` | unset | Optional comma-separated allow-list of folders; when set, folder browser and open/clone targets must stay inside one of these roots |
| `GITHUB_TOKEN` | unset | Optional token for private repos / higher GitHub API limits |

Important host fact: `git.exe` hangs on this machine (`git --version` never returns). GitHub cloning must NOT depend on `git`. Download the repository zip from `https://codeload.github.com/<owner>/<repo>/zip/HEAD` (or `/zip/refs/heads/<branch>`) and extract it in pure Node (`zlib.inflateRawSync`; support stored + deflate entries, reject zip-slip paths). `git` may be used only as an optional fallback with a short timeout if desired, never as the primary path.

## Server endpoints (`server.mjs`)

All errors are JSON `{ "error": "message" }` with an appropriate 4xx/5xx status unless noted.

### `GET /api/workspaces`

Returns:

```json
{
  "workspace": "<AETHER_CWD / project root>",
  "workspacesDir": "<absolute default clone parent>",
  "home": "<absolute home dir>",
  "roots": [{ "name": "Home", "path": "C:\\Users\\user" }],
  "recent": [{ "path": "C:\\...", "name": "repo", "lastOpenedAt": 1797590000000 }]
}
```

`recent` is stored in `data/workspaces.json` (max 8, deduped by resolved path, newest first) and updated by `/api/workspaces/open` and `/api/workspaces/clone` (or by session creation with a cwd). `roots` contains home, the project workspace, `workspacesDir`, and on Windows each existing drive letter (`C:\`, `D:\`, ...).

### `GET /api/fs/list?path=<absolute folder>`

- Missing/empty `path` defaults to the user's home directory.
- Expands a leading `~` to home.
- Returns `200`:

```json
{
  "path": "C:\\Users\\user",
  "parent": "C:\\Users",
  "roots": [{ "name": "Home", "path": "C:\\Users\\user" }],
  "isGitRepo": false,
  "dirs": [{ "name": "Desktop", "path": "C:\\Users\\user\\Desktop", "hidden": false }]
}
```

- `parent` is `null` at a drive root / filesystem root.
- `dirs` lists directories only, sorted: non-hidden first, then case-insensitive name. Unreadable entries are skipped, never fatal.
- Missing folder -> `404`. Path is a file or not a directory -> `400`. Outside `AETHER_WORKSPACE_ROOTS` when configured -> `403`.
- `isGitRepo` is true when `.git` exists in the folder.

### `POST /api/workspaces/open`

Body: `{ "path": "C:\\Users\\user\\project" }` (required string; `~` expanded).

Validates the folder exists and is a directory, then creates a Jcode session with that `cwd` (same flow as `POST /api/sessions`, including the DeepSeek preferred model and model-option cache), records the folder in `recent`, and returns:

```json
{
  "sessionId": "session_...",
  "configOptions": [],
  "models": null,
  "meta": { "id": "session_...", "title": "Session ...", "cwd": "C:\\Users\\user\\project" },
  "workspace": "C:\\Users\\user\\project"
}
```

Missing folder -> `404`; not a directory / empty path -> `400`; outside allowed roots -> `403`.

### `POST /api/sessions`

Keep the existing behavior and response shape. When `body.cwd` is present, validate it the same way as `/api/workspaces/open` (must be an existing directory) and use it as the session `cwd`. Record it in `recent`. Invalid `cwd` -> `400`/`404`, outside allowed roots -> `403`.

### `POST /api/workspaces/clone`

Body: `{ "repo": "owner/repo" | "https://github.com/owner/repo" | "git@github.com:owner/repo.git", "branch": "optional", "parentDir": "optional absolute folder" }`.

- `repo` must resolve to a GitHub `owner/repo` (only `github.com` / `www.github.com` hosts or bare `owner/repo`; reject other hosts and shell metacharacters).
- `parentDir` defaults to `workspacesDir`. It must exist and be a directory (otherwise `400`/`404`; outside allowed roots -> `403`).
- Target folder is `<parentDir>/<repo-name>` with the repo name sanitized (`[A-Za-z0-9._-]`, no leading dot, fallback `repo`).
- If the target already exists and is non-empty, respond `409` JSON `{ "error": "Folder already exists: <target>", "existing": true, "cwd": "<target>" }` before starting the stream.
- Otherwise respond `200` with `content-type: application/x-ndjson; charset=utf-8`, `cache-control: no-store`, and stream one JSON object per line:
  - `{ "type": "start", "repo": "owner/repo", "branch": "HEAD", "target": "<abs>" }`
  - `{ "type": "progress", "phase": "download", "received": 123456, "total": 789000 | null }` (throttled, roughly every 200 ms or 1 MB)
  - `{ "type": "progress", "phase": "extract", "current": 12, "total": 100 }` (optional, throttled)
  - `{ "type": "done", "cwd": "<abs target>", "repo": "owner/repo", "branch": "resolved branch or HEAD", "files": 42 }`
  - `{ "type": "error", "error": "message" }` on failure after the stream started.
- Download URL: `https://codeload.github.com/<owner>/<repo>/zip/HEAD` when no branch, otherwise `https://codeload.github.com/<owner>/<repo>/zip/refs/heads/<encodeURIComponent(branch)>`. Add `user-agent: Aether` and `authorization: Bearer <GITHUB_TOKEN>` when the env var is set. Follow redirects (`fetch` default).
- Extract into a temporary sibling folder, strip the single top-level `<repo>-<branch>/` wrapper, then move into place. Clean up temp and any partial target on failure. Reject zip entries containing `..` or absolute paths. Cap download size at ~256 MB with a clear error.
- Record the cloned folder in `recent` on success.
- Do not create a session here; the client calls `/api/workspaces/open` with the returned `cwd` after `done`.

### `POST /api/workspaces/reveal`

Body: `{ "path": "C:\\..." }` (file or directory).

Opens the OS file manager (`explorer.exe` on Windows, `/select,` for files; `open` / `xdg-open` elsewhere) detached and returns `{ "ok": true }`. Missing path -> `404`, invalid -> `400`. Never throw if the file manager exits nonzero.

## Client requirements (`public/index.html`, `public/style.css`, `public/app.js`)

Required element IDs so QA can drive the UI:

- `#open-workspace` sidebar button (label "Open workspace", next to New session)
- `#workspace-modal` modal overlay (hidden by default), close via Escape, backdrop click, and `#workspace-close`
- Tabs: `#workspace-tab-local`, `#workspace-tab-clone`
- Local tab: `#workspace-roots` (root shortcuts), `#workspace-path` (current path / editable input with Enter to navigate), `#workspace-up` (parent), `#workspace-dirs` (clickable folder rows), `#workspace-open-btn` (open current folder)
- Clone tab: `#workspace-repo`, `#workspace-branch`, `#workspace-parent` (show destination parent; allow choosing it via the local browser), `#workspace-clone-btn`, `#workspace-clone-progress` (status text/progress)
- Recent list: `#workspace-recent` (present in both tabs or above them)
- Sidebar `#workspace-label` shows the active session's `cwd` (fall back to global workspace) and clicking it opens the workspace modal
- Add a reveal button, e.g. `#reveal-workspace` near the workspace label, calling `POST /api/workspaces/reveal` with the active session cwd
- Opening/cloning must create the session, add it to the sidebar, make it active, close the modal, and toast success/failure. While cloning, disable `#workspace-clone-btn` and show progress from the NDJSON stream.
- Existing behavior must keep working: New session (`#new-session`), Ctrl+N, theme/accent persistence, inspector, session switching, live streaming.
- Styling must use the existing theme CSS variables and support light/dark themes. No external libraries.
