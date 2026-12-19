# UI bug inventory (FAZ 01 initial)

## UIB-001 Sidebar collapse zeroes main content (P0, fixed)

- Screen: main chat shell at desktop width.
- Files: `public/styles/layout.css`, `public/app.js`.
- Reproduction: open the app in a 1440x900 viewport and click
  `#sidebar-toggle`. Collapse and expand repeatedly.
- Expected: main content keeps the remaining width, inspector stays on the
  right, composer stays inside the viewport.
- Actual before fix: `body.sidebar-collapsed .sidebar { display:none }` removed
  the first grid item while `.main-col` and `.inspector` relied on automatic
  placement. `.main-col` landed in the zero-width first column and the
  inspector took the `1fr` column. Measured at 1440x900: main width 0,
  inspector width 1128, composer width 4.
- Root cause: implicit grid placement plus conflicting explicit columns. The
  old CSS also had a second layout definition in `public/style.css`.
- Fix: explicit `grid-template-areas` for sidebar, main and inspector; each
  shell region has an explicit `grid-area`; collapsed sidebar becomes a 52px
  compact icon rail instead of `display:none`; focus mode and hidden mode keep
  a valid one-column area. Layout classes are now managed by
  `public/layout-controller.js`.
- Regression tests: `tests/test-v03-layout.mjs` and
  `tests/test-v03-layout-ui.mjs`.

## UIB-002 Scattered layout state mutations (P1, fixed for shell controls)

- Files: `public/app.js`.
- Before: sidebar collapse, inspector visibility, focus mode, mobile drawer and
  resize widths were mutated in several unrelated handlers, and sidebar
  collapse state was not tracked centrally.
- Fix: `createLayoutController()` owns sidebar mode, inspector state, focus
  mode, mobile drawers, active view and stored widths. Palette commands,
  topbar buttons and resize handlers call controller methods.
- Remaining: settings forms and admin screens still live in the monolithic
  `app.js`; component extraction continues in FAZ 02.

## UIB-003 Legacy stylesheet duplicates layout definitions (P1, functional impact neutralized)

- Files: `public/style.css`, `public/styles/layout.css`.
- `style.css` still defines `.app`, `.sidebar` and breakpoint rules that
  historically conflicted with `layout.css`. Because `layout.css` loads after
  it and now owns explicit grid areas, the active grid is no longer affected.
- Remaining: remove or scope dead legacy layout rules during FAZ 02 without
  changing the visual design.

## UIB-004 Manual repository, branch and glob configuration (P1, open)

- Screen: Admin modal, Projects tab.
- Files: `public/index.html` (`#new-project-repo`, `#permission-paths`),
  `public/app.js`.
- Actual: admin types `owner/repo` or a GitHub URL and writes glob paths in a
  textarea. No repository picker, branch selector or visual permission tree
  exists yet.
- Planned phases: FAZ 06 and FAZ 08.

## UIB-005 Admin management is a large modal (P1, open)

- Screen: Admin modal with ten tabs.
- Files: `public/index.html`, `public/app.js`.
- Actual: users, projects, reviews, audit, security, GitHub, usage, system,
  settings and emergency controls are tab panels inside `#admin-modal`. There
  is no URL router or deep linkable admin page yet.
- Planned phase: FAZ 03.

## UIB-006 Personal GitHub connection absent (P1, open)

- Files: `server.mjs`, `public/index.html`, `public/app.js`.
- Actual: GitHub integration is configured through server environment
  (`GITHUB_TOKEN` or GitHub App credentials). There is no per-user OAuth or
  GitHub App user authorization flow and no connected account state in user
  settings.
- Planned phase: FAZ 04.

## UIB-007 Runtime slash command list still technical (P1, partially fixed)

- Files: `public/app.js`, `server.mjs`.
- Actual before fix: the old inspector command panel was removed in v0.2.0,
  but all runtime slash commands were still surfaced through the command
  menu / palette.
- Fix: `public/command-policy.js` hides visual-replacement commands and hides
  advanced/admin-only commands from developers. Admins keep advanced runtime
  diagnostics in a separate palette group.
- Remaining: verify the real Jcode command inventory, add visual replacement
  screens, and make backend/runtime rejection independent of UI visibility.
- Planned phases: FAZ 10 and FAZ 11.

## UIB-008 Compact rail hides session list (P2, open)

- Screen: desktop collapsed sidebar.
- Actual: the compact rail preserves main navigation icons and new session /
  open workspace icon buttons, but the session list and project list are
  hidden. Expanding via the topbar toggle restores them.
- Remaining: add a direct Sessions control in the rail in FAZ 12.

## Areas not yet audited

The remaining buttons, admin forms, modals, files editor, terminal view and
settings rows have not all been screenshot-audited. The plan's full
`USER_FLOW_AUDIT.md` and `DESIGN_REVIEW.md` should be filled only with observed
results, not assumptions.
