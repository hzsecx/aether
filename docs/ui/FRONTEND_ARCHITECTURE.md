# Aether Frontend Architecture (Option C)

## Files

```
public/
  index.html          app shell, views, modals, auth, inspector, status bar
  style.css           legacy base component stylesheet (unchanged structure, rethemed via CSS variables)
  app.js              single native ES module (no build step, no dependencies)
  styles/
    tokens.css        design tokens + 7 themes + accents
    base.css          resets, typography, focus, utilities, tables, badges, skeletons, states
    layout.css        grid shell, top bar, sidebar, status bar, resize handles, responsive
    components.css    chat, reasoning, tool cards, composer, inspector, modals, auth, diff, palette
    views.css         overview, files/editor, changes, tasks, usage, notifications, settings, terminal, admin views
```

Load order in `index.html`: `/style.css` -> tokens -> base -> layout -> components -> views. No external fonts, icons, scripts, CDNs or network requests other than the Aether API itself. No inline event handlers.

## Runtime model

- `boot()` runs once on module load: resolves UI refs, applies stored theme/accent, wires legacy listeners, then `initFeatureUi()` wires new surfaces, then `bootSession()` decides legacy local mode vs multi-user auth screen.
- `startApp()` after auth loads projects, sessions, notifications, settings, change-request summary, state snapshot and connects the SSE stream (`/api/events`).
- Views are plain sections (`#view-chat`, `#view-overview`, `#view-files`, `#view-changes`, `#view-tasks`, `#view-usage`, `#view-terminal`, `#view-notifications`) toggled by `switchView(name)`; each lazy-loads its data on first entry and refreshes on relevant SSE events.
- Rendering is direct DOM: template strings built from escaped data for new views; chat uses incremental message-element reuse (`syncMessages`) so streaming does not rebuild the transcript.

## State

| Area | Where | Persistence |
|---|---|---|
| Chat transcript / ACP events | module-level `messages`, `activePrompt`, `plans`, `subagents` | in-memory; sessions owned by server |
| Sessions list, pins, local title overrides | `sessions`, `readPins/writePins` | server for sessions, localStorage for pins/titles (no rename API exists) |
| Drafts | `sessionDrafts` + localStorage key | per-session draft survives reload |
| Settings/preferences | `settingsState.data` | `GET/PUT /api/settings`, mirrored to localStorage for first paint |
| Theme/accent | `<html data-theme data-accent>` + localStorage | mirrored to `/api/settings` |
| Notifications | `notifState` | server API + SSE |
| Files | `filesState` (dir cache, tabs, active tab) | in-memory; workspace files live on disk via API |
| Tasks | `tasksState` | server API |
| Usage | `usageState` | server API |
| Changes view | `changesViewState`, `changesViewDetail` | server API |
| Admin tables | `adminUiState` pagination/filter/sort + per-tab loaders | in-memory |
| Terminal | `terminalState` (status, entries, history) | in-memory only; no server-side command history API |
| Overview | `overviewState` | refetched per entry/refresh |

## API usage (frontend contract)

Existing: `/api/health`, `/api/auth/status`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/login/mfa`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/mfa/setup|enable|disable`, `/api/users*`, `/api/projects*`, `/api/change-requests*`, `/api/audit`, `/api/sessions*`, `/api/workspaces*`, `/api/fs/list`, `/api/state`, `/api/events` (SSE).

Option C endpoints used defensively (404/5xx -> honest unavailable state, never fake data):
`/api/settings` (GET/PUT), `/api/notifications` (GET, read, read-all), `/api/notifications/:id/read`, `/api/notifications/read-all`, `/api/projects/:id/workspace/files?path=`, `/api/projects/:id/workspace/file` (GET/PUT/DELETE), `/api/projects/:id/workspace/file/revert`, `/api/tasks` (GET/POST), `/api/tasks/:id` (PATCH/DELETE), `/api/usage/me?month=`, `/api/usage?month=`, `/api/runtime/status`, `/api/projects/:id/terminal/exec`, `/api/security/events`, `/api/security/sessions`, `/api/security/sessions/:id` (DELETE), `/api/github/status`, `/api/projects/:id/branches`, `/api/projects/:id/pulls`, `/api/system/metrics`, `/api/admin/settings` (GET/PUT).

Authorization is never inferred client-side: admin nav is hidden for non-admins, but every privileged request relies on server 401/403 and renders the server error. Non-admin task edits send only `{status}`.

## SSE and reconnection

- `EventSource("/api/events")` handles legacy event types plus `notification`, `change_request_updated`, `task_updated`.
- On error/close the client retries with bounded exponential backoff (1s, 2s, 4s, 8s, 15s) unless logged out (`window.__aetherLoggedOut`).
- Notification handler updates list/badge, shows toast, optional desktop notification only when user enabled it and permission granted. Notification navigation links are mapped to views/actions by prefix.

## Modals and focus

A single focus-trap stack (`trapFocusKeydown`) handles Tab cycling and focus restoration for all modal overlays (workspace, changes, admin, settings, palette). Escape closes palette -> settings -> search in priority order, plus legacy modals wire their own Escape/close.

## Security model in rendering

- All data interpolation goes through `escapeHtml` (or attribute-safe escaping) before `innerHTML`; no untrusted HTML is injected. Markdown is rendered by the local renderer that escapes first and only emits a fixed set of tags/attributes.
- URLs inserted into `href`/`src` are limited to server-provided API/asset paths or `http(s)` external PR links with `rel="noopener noreferrer"`.
- No `eval`, `new Function`, dynamic script injection, or inline handler attributes.
- No secrets in client storage; cookies remain HttpOnly as issued by the server. localStorage holds only non-sensitive UI state.
- All write actions are explicit user gestures with confirmations for destructive operations (delete file/task, revert, revoke session).

## Known limitations / honest gaps

1. **No `@` file mention in chat composer**: no file-search API exists for the composer; not implemented rather than faked. File navigation is in the Files view.
2. **Session rename is local-only**: no server rename endpoint exists; overrides are stored in localStorage and labelled as local in the UI.
3. **Editor is a textarea with gutter**: no LSP, syntax highlighting, or multi-cursor; intentionally dependency-free and honest.
4. **Terminal is gated by server runtime**: when `terminal.available` is false, only status/reason is shown, no input and no host shell.
5. **GitHub tab is read-only**: branches and PRs are displayed; merge/reopen buttons are deliberately absent because no API supports them.
6. **Security events are audit-derived signals**, not a SIEM; UI labels failed logins as authentication failures rather than attacks.
7. **No offline/background sync**: data is refetched on view entry, SSE events and explicit refresh; there is no service worker.
8. **`@media` print styles** are limited to legacy rules; a dedicated print layout was not in scope.
9. **Legacy `style.css` remains loaded** as the base layer for existing components; new visual values live in `public/styles/`. A future full migration could fold the base rules into the token layer.
10. **E2E tests target required legacy IDs**; new surfaces are covered by `data/ui-smoke.mjs` and screenshots rather than a full Playwright-equivalent suite for every new interaction.
