# Admin Center routing (FAZ 03 slice)

## Implemented

- `public/router.js`: zero-dependency history router with path normalization,
  `:param` and wildcard matching, query parsing, push/replace navigation and
  `popstate` handling.
- `public/admin-routes.js`: route table for the ten Admin Center tabs:
  `users`, `projects`, `changes`, `audit`, `security`, `github`, `usage`,
  `system`, `settings`, `emergency`.
- Direct URLs such as `/admin/projects` and `/admin/usage` open the existing
  Admin Center modal on the matching section.
- Tab clicks push canonical section URLs. Browser Back/Forward switches the
  open section. Closing the modal returns to `/`; Back reopens it.
- Compatibility aliases: `/admin/reviews` maps to `changes`,
  `/admin/integrations` and `/admin/integrations/github` map to `github`,
  `/admin/runtimes` and `/admin/workspaces` map to `system`.
- Nested paths such as `/admin/projects/demo/permissions` and
  `/admin/users/123` preserve the URL and open the closest existing section.
  Detail content for these nested resources is not implemented yet.
- The breadcrumb shows `Aether Admin Center / <section>` and the document
  title updates per section.
- `server.mjs` serves `public/index.html` for GET-like `/admin` route paths
  without an asset extension. API 404s and missing static assets keep their
  existing responses. Invitation URLs are not routed until that workflow
  exists.

## Verification

- `tests/test-v03-router.mjs`: 6 checks. Covers normalization, matching,
  router history/popstate, admin route aliases, app integration and server
  SPA fallback.
- `tests/test-v03-admin-route-ui.mjs`: 8 browser checks at 1440x900. Covers
  deep links, tab URL updates, Back/Forward, close/reopen and nested project
  URLs. Uses isolated temp data and separate ports.

## Remaining FAZ 03 work

- The Admin Center is still rendered inside the existing `#admin-modal`
  overlay with preserved IDs and ten tab panels. It has not been split into
  full routed pages with independent data loading and section-specific
  barrels yet.
- Unimplemented plan routes (for example teams, invitations, providers,
  per-user detail and project member/permission detail pages) are not routed
  to fake screens. Only paths with a real existing section mapping resolve.
- Route access is a UI guard only. Admin API authorization remains the
  server-side boundary; non-admin users deep-linking to an admin URL are
  redirected to `/` by the client and toast a permission message.
- No phase is marked PASS yet.
