# Aether UI/UX Changelog (Option C)

## Azerbaijani localization

- Localized the UI into Azerbaijani (Latin script) across `public/index.html` and `public/app.js`: navigation, views, modals, forms, tooltips/ARIA labels, placeholders, toasts, empty/error states, admin panels, status/role/priority labels, and date/time formatting (`az-AZ`).
- Server-sourced notification titles and bodies in `server.mjs` are localized; server API error strings remain English for API/test compatibility and are translated in the browser at display time via `SERVER_ERROR_AZ` and fallback patterns.
- API contracts, identifiers, routes, storage keys, DOM ids, and logic values are unchanged.
- See [LOCALIZATION_AZ.md](LOCALIZATION_AZ.md) for scope, intentionally untranslated runtime content, verification counts and screenshots.

## Inspector cleanup

- Removed the redundant Jcode commands list from the right inspector (`#command-list` / `.cmd-row` panel and `renderCommandsPanel`). Runtime slash commands remain available on demand through the composer `/` menu and the command palette; `available_commands_update` still updates session state.

## Shell and navigation

- New app shell: 48px top bar (sidebar/menu, brand, project + active session crumb, branch chip from real project data, global search, connection pill, running-agent count, theme selector, notifications button with unread badge, palette button, user chip, mobile inspector toggle).
- Left sidebar: primary navigation (Chat, Overview, Files, Changes, Tasks, Usage, Terminal, Notifications, Settings), role-gated Administration group (Administration, Users, Projects & Permissions, Code Reviews with pending count, Security Center, System Monitoring, Audit Logs, GitHub Integration), projects list and sessions list (legacy IDs preserved), workspace label, connection state, user footer/admin/logout.
- Resizable sidebar (180-420px) and inspector (220-560px) via drag handles; widths persisted through `PUT /api/settings`.
- Collapsible sidebar, hide inspector, distraction-free chat mode (hides chrome), responsive mobile drawers (sidebar, inspector) with backdrop.
- Status bar: connection, workspace path, session id, shortcuts entry.

## Design system

- 7 themes (`aether-dark` default, `aether-light`, `midnight`, `graphite`, `emerald`, `nord`, `high-contrast`), accent palettes, token layer under `public/styles/`, focus rings, spacing/radius scales, reduced motion, high-contrast borders.
- Legacy `style.css` kept as base layer and rethemed via variables; no visual regressions to existing components.

## Auth

- Redesigned centered card with logo, announcement banner (public from `/api/auth/status.system`), username/password with show/hide toggle, setup mode (confirm password), client-side validation messages, secure inline error alert, loading state.
- Two-step MFA login: `POST /api/auth/login` returning `mfaRequired` switches the same form to a code step and posts `/api/auth/login/mfa` with `challengeToken`; back button resets the step. No cookie is assumed before MFA completes.
- Password manager compatibility preserved (`autocomplete="username"`, `current-password`, `new-password`).

## Chat, streaming, composer

- Assistant messages show Aether + model (when available) + timestamp + copy action; user messages remain compact bubbles with timestamps.
- Streaming activity is derived from real event state only: `thinking…`, `reading files…`, `editing files…`, `executing command…`, `searching…`, `running tool…`, `retrying…` (from retry notices), `writing…`, `working…`; cancelled/failed reflect real stop reasons. No fake progress percentages.
- Tool cards: per-kind icons (read/write/edit/delete/move/search/execute/git/mcp/skill/subagent), name, kind, status, duration measured from real event transitions, expandable input/output/error, copy buttons for input/output; output is always escaped.
- Reasoning panels remain lazily populated and persist open state; toggle pins.
- Auto-scroll sticks only when the reader is near the bottom (120px threshold; previously the same), a "Jump to latest" button appears when scrolled up, and scrolling is disabled by `prefers-reduced-motion` CSS.
- SSE reconnect: tracks consecutive errors and schedules exponential backoff reconnection (1s→15s cap) when the EventSource closes; connection UI shows connecting/offline honestly. New SSE events handled: `notification`, `change_request_updated`, `task_updated`.
- Composer: auto-growing textarea, model/effort selects, DeepSeek preset, context chip (from real usage), Stop/Send, draft persistence per session, `/` command menu, `Enter` send / `Shift+Enter` newline, `Alt+K` focus. `@` file references were not implemented because no file-search API exists in the chat composer scope; this is documented rather than faked.
- 402 budget-exceeded errors render a clear error card with reason and link hint to Usage.

## Sessions

- Grouped Today / Yesterday / Last 7 days / Older / Pinned, session search box, pin (localStorage), inline rename (local title override persisted in localStorage because no rename API exists - no fake server call), fork, export, forget (server delete).
- Active session highlight, running-agent dot, project label in row subtitle, session id suffix.

## Changes and reviews

- Changes modal: file filter, collapse control, file list with status letter badge + +/- counts, summary strings preserved, unauthorized paths warning preserved, submit flow unchanged (server authoritative).
- Diff viewer: unified diff with old/new line-number gutters, explicit `+`/`−` markers (not color-only), hunk/meta rows, truncation guard at 2500 rows, binary file state, per-file stats header.
- New Changes & Reviews view: filter/status, list of change requests (own for developers, all for admins), detail with review comment, pushed branch/commit/PR link, PR state/merged badges, per-file diff; admin shortcut to open in the review panel.
- Admin review panel: search/status filter/pagination, base commit, reviewer/timestamp metadata, review comment, PR state/merged display, approve/reject/push controls and conflict/error statuses preserved.

## Admin (extended)

- Users: search, role/status filters, sortable columns (user/role/status/created), pagination, MFA badge, last login, limits display, role/active/password/reset MFA/delete actions, guarded last-admin behavior via server errors.
- Projects: filter, pagination, existing permissions editor with server-validated globs.
- Reviews: filters/pagination as above.
- Audit: server-side `action` and `q` filters, selectable limit 200/500/1000, pagination, client search/action prefix; existing rows keep `.audit-row`.
- Security Center: events with type/severity/text filters, expandable event detail (actor, IP, user agent, timestamp, detail, id), active sessions table with revoke; MFA status of current admin; honest unavailable state if endpoints are missing. Failed logins are labelled authentication failures, not attacks.
- GitHub Integration: status (configured, auth mode, API base, app/webhook capability, message), per-project branches and open PRs with external links and honest 502/error display. No merge/reopen buttons because no API exists.
- Usage: month picker, team totals, per-user token/cost/budget table, pricing-configured indicator.
- System: real host/CPU/memory/process/disk metrics with bars; no synthetic data. System Settings: announcement (max 280) + default theme persisted via `/api/admin/settings` with status feedback.

## Tasks (new view)

- Board with 6 real status columns (backlog, todo, in_progress, review, done, cancelled) and list view; search/project/status/assignee filters.
- Admin: create, edit all fields (title, description, project, assignee, status, priority, due date, labels, AI token budget), delete.
- Developer: sees own/created tasks from the API; can change status only when assigned (least-privilege PATCH sends only `{status}`).
- Error/loading/empty/unavailable states; server validation errors shown inline.

## Usage (new view)

- Own monthly usage via `/api/usage/me`: compact KPIs (input/output/cached read/write/total/requests), by-model horizontal bars, by-day bars, estimated cost only when `costUsd` is present, price-configuration notice when needed, monthly token/cost budget progress with exceeded warning. Admins also see team usage table.
- `402` budget-exceeded handled in chat composer.

## Notifications

- Top-bar bell with unread badge; dedicated view with unread styling, mark read, mark all read, retry; SSE `notification` events update list/badge and show a toast (and optional desktop notification when the user enabled it and granted browser permission).
- Link navigation for `changes`, `tasks`, `usage`, `review:<id>`, `overview`, `notifications`, `terminal`, `project:<id>`.
- Honest unavailable state if the API is missing.

## Command palette and global search

- `Ctrl/Cmd+K` opens the palette (previously focused the composer). Composer focus is now `Alt+K`; shortcut hints updated in composer hint, Settings, and palette.
- Palette: fuzzy search, categories (Actions, Layout, Admin, Navigate, Theme, Sessions, Projects, Slash Commands), recent commands, keyboard navigation, shortcut hints, admin-only visibility for admin commands.
- Global search (top bar, `Ctrl+Shift+F`): debounced, searches loaded real data (sessions, projects, change requests, tasks; users only for admins), grouped results, keyboard selection, empty state. No fake file search.

## Settings modal

- Sections: Appearance (theme/accent/density/font size/reduce motion), Layout (sidebar/inspector/bottom panel sizes), Editor (word wrap + honest editor scope note), Notifications (desktop permission), Keyboard Shortcuts, Account & Security (account info, logout, TOTP MFA setup with secret + otpauth URI + code, enable, disable with password + code).
- Persisted through `GET/PUT /api/settings` with debounced save; on server failure the UI explicitly says preferences are kept locally instead of pretending they saved.

## Files and editor (new view)

- Project selector, lazy file tree from `/api/projects/:id/workspace/files`, folder expand/collapse, filter, read-only lock indicators per entry, refresh, new file, copy-free path tooltips.
- Editor tabs with dirty dots and close confirmation; textarea editor with synchronized line-number gutter, tab insertion, read-only mode when `writable` is false, save (`Ctrl+S`), revert from base snapshot with explicit data-loss confirmation, delete with confirmation, unsaved-changes guard on close and `beforeunload`.
- Handles binary files, 413 too-large, 404, 403 permission errors with dedicated states. No language server/IntelliSense claims.

## Terminal (new view)

- Checks `GET /api/runtime/status`. If `terminal.available` is false, shows the honest reason/provider/workspace access and an input is never rendered.
- When available: project selector, container metadata (provider, image, network, workspace access, limits), command input with history (ArrowUp/Down), Run, output log with exit code/signal/timeout/truncation/duration, clear output. Calls `POST /api/projects/:id/terminal/exec` only. No host shell.

## Overview dashboard

- Developer: KPI strip (assigned projects, my change requests, assigned tasks, running agents, tokens this month), quick actions, continue session, change requests, AI usage bars, open tasks, review feedback, recent workspaces.
- Admin: users/projects/pending reviews/running agents/active tasks, system health (CPU/mem/disk/uptime), recent audit activity, security events, GitHub integration status.
- All data fetched from real APIs; each section independently degrades to an honest unavailable message if an endpoint errors.

## Documentation

- Added `docs/ui/FRONTEND_AUDIT.md`, `DESIGN_SYSTEM.md`, `UI_UX_CHANGELOG.md`, `FRONTEND_ARCHITECTURE.md`, `ACCESSIBILITY_REPORT.md`, `PERFORMANCE_REPORT.md`, `SECURITY_REVIEW.md`, and initial `TEST_REPORT.md` (QA to finalize).
