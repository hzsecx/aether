# Frontend architecture notes (v0.3 start)

## Current module state

The UI remains a zero-dependency vanilla ES module application. No framework,
CDN script or npm dependency was added.

First extracted module:

- `public/layout-controller.js`
  - `createLayoutController()`
  - Owns `sidebarMode` (`expanded`, `rail`, `hidden`), inspector visibility,
    focus mode, mobile sidebar/inspector drawers, active view, sidebar width,
    inspector width and viewport mode.
  - Persists layout preferences in local storage using prefixed keys.
  - Applies body classes and CSS custom properties in one place.
  - Exposes explicit methods instead of allowing handlers to mutate body
    classes directly.

Additional extracted modules:

- `public/api-client.js`
  - `createApiClient()`
  - Owns JSON fetch options, JSON parsing, normalized error objects
    (`status`, `data`, `rawMessage`) and single-retry step-up confirmation.
  - Error translation is injected by the app, preserving existing
    Azerbaijani mappings.
- `public/command-policy.js`
  - Classifies runtime slash commands as visual replacements, advanced,
    admin-only, unsupported or disabled.
  - Filters composer slash menu and palette entries by role.
  - This is a presentation policy only, not an authorization boundary.
- `public/router.js`
  - Framework-free path normalization, query parsing, route matching
    (`:param` and `*`), `history.pushState`/`replaceState` navigation and
    `popstate` handling.
  - `createRouter()` does not emit on programmatic navigation, so callers
    remain in control of UI updates and avoid duplicate route handlers.
- `public/admin-routes.js`
  - Metadata for the ten existing Admin Center sections.
  - Maps `/admin`, section paths, compatibility aliases and user/project
    detail paths to their Admin Center pages.
  - `resolveAdminRoute()` reports the tab, canonical path, title and nested
    params for URL-backed navigation.
- `public/admin-detail.js`
  - `parseAdminDetailRoute()` parses `/admin/users/:id` and
    `/admin/projects/:id[/members|/permissions]`.
  - `formatStructuredDetail()` and `eventDetailText()` turn structured
    security/audit details into readable compact JSON, including circular
    fallbacks, without `[object Object]`.
  - `userDetailView()` and `projectDetailView()` build pure real-data summaries
    for detail pages without inventing ownership or members.

`public/app.js` still contains the rest of the application and remains large.
Future phases will continue extracting modules incrementally with regression
tests after each step.

## Planned modules from the v0.3 plan

The plan lists layout, router, API client, auth state, GitHub connections,
pickers, invitations, permission tree, user management, admin center, command
policy/palette, model picker, workspace launcher, notification center, composer
and runtime status modules. `layout-controller`, `api-client`,
`command-policy`, `router`, `admin-routes` and `admin-detail` are implemented
so far.

## Rules kept

- Azerbaijani remains the default UI language.
- Existing IDs and API contracts stay intact unless explicitly extended.
- Layout state is not inferred from CSS or scattered DOM classes.
- Browser verification uses isolated temp data and never touches production
  data or port 8787.
- No secrets are stored in browser storage or added to frontend modules.
