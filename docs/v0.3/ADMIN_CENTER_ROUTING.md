# Admin Center application shell and routing (FAZ 03 slice)

## Implemented

- `public/router.js`: zero-dependency history router with path normalization,
  `:param` and wildcard matching, query parsing, push/replace navigation and
  `popstate` handling.
- `public/admin-routes.js`: metadata for the overview page plus ten Admin
  Center sections: `users`, `projects`, `changes`, `audit`, `security`,
  `github`, `usage`, `system`, `settings`, `emergency`. Every page has a
  title, subtitle, path and primary action metadata.
- `#admin-modal` is now a full-screen Admin Center application workspace with
  its own brand, vertical sidebar navigation, active section state and
  workspace topbar. The main Aether app shell is not used for Admin Center
  navigation. Legacy element IDs are preserved for v0.2 browser tests.
- `/admin` renders the `İcmal` overview with real API-backed counts from
  `/api/users`, `/api/projects`, `/api/change-requests`, `/api/audit`,
  `/api/security/sessions` and `/api/system/metrics`. Missing APIs show an
  honest unavailable label, not invented values.
- `/admin/users/:id` renders a real read-only user detail page: profile,
  role/status/MFA, token and cost limits, monthly usage from `/api/usage`,
  and per-project path/deny permissions aggregated through
  `/api/projects/:id/permissions`. Missing users show an honest not-found
  state. User list rows include `Detallar` links to the route.
- `/admin/projects/:id`, `/admin/projects/:id/members` and
  `/admin/projects/:id/permissions` render real project detail pages with
  repo metadata, workspace readiness, member summaries and path/deny rule
  chips. Missing projects show an honest not-found state. Project list rows
  include `Detallar` links and detail subnavigation updates the URL through
  history navigation.
- Permission detail pages are read-only and link back to the existing
  Layihələr management form; they do not invent inline editing.
- Security event details format structured objects as compact JSON through
  `public/admin-detail.js` (`formatStructuredDetail`, `eventDetailText`),
  fixing the previous `[object Object]` output in collapsed and expanded
  security event views and in security search.
- Direct URLs such as `/admin/projects` and `/admin/usage` open the Admin
  Center workspace on the matching section.
- Section clicks push canonical section URLs. Browser Back/Forward switches
  the open section. Closing Admin Center returns to `/`; Back reopens it.
- Topbar primary action buttons are section-specific and wired to real
  behavior: focus new user/project fields, refresh sections, verify audit
  chain, save settings or navigate to a related section.
- Compatibility aliases: `/admin/reviews` maps to `changes`,
  `/admin/integrations` and `/admin/integrations/github` map to `github`,
  `/admin/runtimes` and `/admin/workspaces` map to `system`.
- Nested paths such as `/admin/projects/demo/permissions` and
  `/admin/users/123` preserve the URL and open the closest existing section.
  Detail content for these nested resources is not implemented yet.
- The breadcrumb shows `Aether Admin Center / <section>` and the document
  title updates per section.
- The Admin Center layout is responsive: below 860px the sidebar becomes a
  horizontal scrollable navigation bar above the workspace; `changes` view
  stacks to one column. Verified at 390x844 without document overflow.
- Planned routes `/admin/teams`, `/admin/invitations` and
  `/admin/providers` resolve to an honest pending page inside Admin Center
  instead of the main app shell or fake content.
- `server.mjs` serves `public/index.html` for GET-like `/admin` route paths
  without an asset extension. API 404s and missing static assets keep their
  existing responses. Top-level `/invite` URLs are not routed until that
  workflow exists.

## Verification

- `tests/test-v03-router.mjs`: 6 checks. Covers normalization, matching,
  router history/popstate, Admin Center page metadata, pending routes,
  detail route integration and server SPA fallback.
- `tests/test-v03-admin-detail.mjs`: 11 checks for detail route parsing,
  malformed encodings, structured detail/JSON/circular formatting and pure
  real-data user/project summaries.
- `tests/test-v03-admin-route-ui.mjs`: 18 browser checks at 1440x900 and
  390x844. Covers deep links, full application shell/sidebar dimensions,
  route-backed section switches, primary action behavior, overview KPI cards
  and quick links, pending route page, honest missing-resource states for
  detail URLs, Back/Forward, close/reopen and mobile shell overflow.
- `tests/test-v03-admin-detail-ui.mjs`: 11 seeded browser checks covering
  real user detail, project overview/members/permissions details, member to
  user route round-trips, structured security detail rendering without
  `[object Object]` and mobile detail overflow.
- `tests/test-v03-admin-guard-ui.mjs`: 11 multi-user browser checks covering
  setup, developer admin-control hiding, non-admin `/admin/users` redirect,
  admin deep links and route survival after reload.

## Remaining FAZ 03 work

- The Admin Center still uses the legacy `#admin-modal` container ID and
  `role="dialog" aria-modal="true"` for compatibility with existing browser
  tests while visually and behaviorally acting as a full-screen application
  workspace. Semantic ARIA migration belongs to the accessibility phase.
- Section panels remain in one HTML document with route-aware visibility.
  Independent per-page modules are still pending; detail pages are read-only
  and permission editing remains in the Layihələr section.
- Teams, invitations and provider pages are pending placeholders. Visual
  permission explorer, provider connections, GitHub connection pages and
  invitation onboarding remain separate later phases.
- Route access is a UI guard only. Admin API authorization remains the
  server-side boundary; non-admin users deep-linking to an admin URL are
  redirected to `/` by the client and toast a permission message.
- No phase is marked PASS yet.
