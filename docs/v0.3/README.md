# Aether v0.3 UX plan review

Source reviewed: shared ChatGPT conversation supplied by the project owner
("Aether - Modern Admin & Developer Experience v0.3"). This folder tracks
grounded implementation progress for that plan.

Branch: `aether-v0.3.0` created from `aether-v0.2.0`. `main` is untouched.

## Current status

FAZ 01 (UI bug audit and sidebar layout fix) is started and the verified P0
grid bug is fixed. FAZ 02 has started with `layout-controller`, `api-client`
and `command-policy` extraction. FAZ 03 has started with `router.js`,
`admin-routes.js`, a full-screen Admin Center workspace with its own sidebar,
overview, page headers, primary actions, route-backed section URLs, real
read-only user/project detail pages and a server SPA fallback for `/admin`
paths. Security event details no longer render `[object Object]`. The other
phases remain pending, except FAZ 04 and FAZ 06 have a shipped personal GitHub
OAuth and import wizard slice, documented in
[GITHUB_PERSONAL_CONNECT.md](./GITHUB_PERSONAL_CONNECT.md). No phase is marked
PASS. v0.3 is deployed to live at https://aether.129.121.102.62.sslip.io/
(branch `aether-v0.3.0`).

## Verified findings from the source review

- The P0 sidebar report is real. Before the fix, at 1440x900, collapsing the
  sidebar produced `.main-col` width 0 and moved `.inspector` to width 1128.
  The composer also shrank to 4px. This matched the plan's hypothesis about
  CSS Grid automatic placement when the sidebar was removed with `display:none`.
- `public/app.js` was 7979 lines and `server.mjs` 5958 lines on the reviewed
  tree, matching the plan's size warning.
- Personal GitHub account linking now exists as a FAZ 04/06 slice (personal
  OAuth, encrypted token storage, repository picker and four-step import
  wizard), see [GITHUB_PERSONAL_CONNECT.md](./GITHUB_PERSONAL_CONNECT.md).
  Invitation onboarding and the visual permission explorer do not exist yet in
  this tree. FAZ 03 provides a full-screen Admin Center application workspace
  with real overview data and route-backed section pages plus real user and
  project detail pages; pending teams/invitations/providers sections and the
  complete route inventory from the plan are still incomplete.
- Container isolation for ACP runtimes is already implemented in v0.2.0 and
  live verified on the production Linux host. Provider credentials are passed
  through the runtime env allowlist; there is still no central AI Gateway.
- The repository has zero npm dependencies and no CDN usage. Frameworks or UI
  libraries named in the plan should not be added without a separate decision
  and must not be loaded from CDNs.
- `public/style.css` still contains legacy layout rules that are superseded by
  `public/styles/layout.css`. They no longer control the active grid, but the
  duplicate cleanup belongs to FAZ 02.

## Phase map

| Phase | Status |
| --- | --- |
| FAZ 01 UI bug audit and sidebar layout | In progress, P0 fixed |
| FAZ 02 Shared components and frontend modularization | Started with layout controller extraction |
| FAZ 03 Admin Center and router | Started: full-screen Admin Center shell, real-data overview, page headers/primary actions, history router, 10 section routes, read-only user/project detail routes, pending route pages, structured security details and SPA deep-link fallback |
| FAZ 04 Personal GitHub connection | Started: personal OAuth connection slice shipped, see [GITHUB_PERSONAL_CONNECT.md](./GITHUB_PERSONAL_CONNECT.md) |
| FAZ 05 Organization GitHub App installation | Not started |
| FAZ 06 Visual repository import wizard | Started: four-step import wizard slice shipped, see [GITHUB_PERSONAL_CONNECT.md](./GITHUB_PERSONAL_CONNECT.md) |
| FAZ 07 Invitations and developer onboarding | Not started |
| FAZ 08 Visual permission explorer | Not started |
| FAZ 09 Project management and workspace launcher | Not started |
| FAZ 10 Command palette and runtime command policy | Not started |
| FAZ 11 Provider connections and model picker | Not started |
| FAZ 12 Chat composer, inspector and session sidebar | Not started |
| FAZ 13 Notification center and settings | Not started |
| FAZ 14 Responsive, accessibility and performance | Initial responsive layout test added |
| FAZ 15 Security review, browser E2E and final regression | Not started |

## GitHub personal connection test commands

```
node tests/test-v03-github-oauth.mjs
node tests/test-v03-github-picker.mjs
node tests/test-v03-github-connect-ui.mjs
node tests/test-v03-github-oauth-unconfigured.mjs
```
