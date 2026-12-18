# Aether Frontend Audit (Option C baseline + post-redesign state)

Date: 2026-12-18

## 1. Pre-redesign baseline

The original frontend was three files with no build step and zero runtime dependencies:

- `public/index.html` (421 lines): single chat-focused screen, sidebar with projects/sessions, inspector, auth card, workspace/changes/admin modals.
- `public/style.css` (2,683 lines): light-first bespoke CSS with `data-theme="light|dark"` and four accents (`aurora`, `ember`, `mint`, `rose`).
- `public/app.js` (3,558 lines): vanilla ES module. ACP event reducer, incremental streaming renderer (`syncMessages`/`scheduleSync`), Markdown renderer (escaped, no external library), multi-user auth/projects/changes/admin logic, SSE client, workspace local-folder/clone flows.

Working behavior at baseline: login/setup (multi-user) or direct access (legacy `local` admin), project list, session create/switch/fork/delete/attach, streaming chat with reasoning/tool cards/plan/subagents/commands, model/effort controls, context ring, changes modal (diff + submit), admin modal (Users, Projects, Permissions, Changes review, Audit), workspace modal (local folder + GitHub clone streaming progress), `Ctrl+K` composer focus, `Ctrl+N` new session.

Backend endpoints at baseline: `/api/auth/*`, `/api/users`, `/api/projects*`, `/api/change-requests*`, `/api/audit`, `/api/sessions*`, `/api/events` (SSE), `/api/workspaces*`, `/api/fs/list`, `/api/state`.

## 2. Key problems found

1. **Visual identity**: light warm-paper theme was the default, inconsistent with the approved dark-first premium developer-tool direction. Only light/dark + 4 accents existed, no semantic token layer.
2. **Information architecture**: no global top bar, no view navigation, no overview, files/editor, tasks, usage, notifications, terminal, settings, security, system or GitHub surfaces. Admin was one wide modal with list-style rows.
3. **Chat UX**: no message metadata/actions, no jump-to-latest control, no draft persistence, no streaming activity state, tool cards had minimal status context and no copy/duration, reasoning panels auto-collapsed well but lacked visual hierarchy.
4. **Session sidebar**: no grouping, search, pin, rename, fork/export actions per row, or active-agent indicators beyond a small dot.
5. **Auth**: no show/hide password, no MFA two-step login, no announcement surface, no client-side field validation feedback for setup.
6. **Changes/review**: unified diff had no line numbers or +/- markers (color-only), no file filter, no collapse, no pagination/search in admin lists, no PR state display.
7. **Tables/lists**: admin users/projects/changes/audit were plain lists with no search/filter/sort/pagination. Audit used a fixed 200 limit with no server filter params.
8. **Accessibility**: no skip link, no focus trap/restore for dialogs, limited ARIA labeling on icon buttons, keyboard navigation not documented centrally.
9. **Responsive**: fixed 3-column grid; no mobile drawers, risk of horizontal overflow at narrow widths.
10. **Performance**: streaming rendering was already incremental, but Markdown full re-render throttle was 60ms, scroll auto-stick ignored user reading position, and there was no view-level lazy loading because there were no views.
11. **Security**: Markdown escaping existed; tool output was escaped; no inline script handlers; localStorage held only theme/accent/thoughts. Needed explicit audit after adding new surfaces.

## 3. Test compatibility constraints discovered

`data/test-multiuser-e2e.mjs`, `data/e2e-multiuser.mjs`, and `data/smoke-legacy-ui.mjs` depend on these IDs/behaviors (all preserved):

- Auth: `#auth-screen`, `#auth-title` (exact "Set up Aether" / "Sign in to Aether"), `#auth-submit` (contains "Create admin account"), `#auth-confirm-row`, `#auth-confirm`, `#auth-username`, `#auth-password`, `#auth-error`, setup weak-password and mismatch errors.
- Shell: `#current-user` format `username · role`, `#user-footer`, `#admin-btn`, `#logout-btn`, `#open-workspace`, `#workspace-label` (exact workspace path text), `#conn-text` contains "connected", `#projects-section` hidden class in legacy mode, `#project-list .project-item`, `#session-list .session-item[.active]`, `#new-session`, `#theme-toggle` changes `data-theme`, `#workspace-modal` open/close.
- Changes: `#changes-btn`, `#changes-modal`, `#changes-files .change-file`, `#changes-summary` includes "N files changed" and "Outside your allowed paths", `#changes-diff`, `#submit-message`, `#submit-btn`, `#submit-status` text.
- Admin: `#admin-modal`, tabs `users/projects/changes/audit`, `#admin-users .admin-row`, `#new-user-*`, `#admin-projects .admin-row`, `#new-project-*`, `#permission-project/user/paths/save/list`, `#permission-user option` starts with username, `#admin-changes [data-change-id]`, `#change-detail`, `#change-review-comment`, `#change-approve-btn`, `#change-push-btn`, `#change-action-status`, `#admin-audit .audit-row`.

All preserved; new elements were added alongside, never renamed or removed.

## 4. Improvements delivered

- Dark-first design system with 7 themes, accent palettes, token layer, focus rings, spacing scale, reduced-motion support.
- App shell: 48px top bar, navigation sidebar, per-view main area, inspector, status bar, resizable sidebar/inspector (persisted via `/api/settings`), mobile drawers.
- New views: Overview (role-aware real data), Files/Editor (workspace file APIs, tree, tabs, save/revert/delete, binary/too-large states, unsaved guard), Changes & Reviews (list/detail + improved diff), Tasks board/list (admin CRUD, assignee status), Usage (real token totals, bars, limits, optional admin team table), Terminal (sandboxed runtime status gated, honest disabled state), Notifications (API + SSE), extended Admin tabs (Security, GitHub, Usage, System, System Settings).
- Auth: two-step TOTP login, show/hide password, announcement, validation, inline errors.
- Command palette (`Ctrl+K`) with real actions, fuzzy search, keyboard nav, recents; composer focus remapped to `Alt+K` and documented in Settings.
- Global search over authorized real data (projects, sessions, change requests, tasks; users only for admins).
- Settings modal with server-persisted preferences and MFA setup/enable/disable.
- Accessibility: landmarks, skip link, focus trap/restore, labels, aria-expanded/pressed/current, Escape handling, live regions, non-color-only diff markers.
- Honest error/loading/empty/unavailable states for every new API-backed section; no mock data, no fake metrics, no dead controls.

Remaining honest gaps are documented in `UI_UX_CHANGELOG.md`, `FRONTEND_ARCHITECTURE.md`, and `TEST_REPORT.md`.
