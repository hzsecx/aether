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

`public/app.js` still contains the rest of the application and remains large.
Future phases will continue extracting modules incrementally with regression
tests after each step.

## Planned modules from the v0.3 plan

The plan lists layout, router, API client, auth state, GitHub connections,
pickers, invitations, permission tree, user management, admin center, command
policy/palette, model picker, workspace launcher, notification center, composer
and runtime status modules. Only `layout-controller` is implemented so far.

## Rules kept

- Azerbaijani remains the default UI language.
- Existing IDs and API contracts stay intact unless explicitly extended.
- Layout state is not inferred from CSS or scattered DOM classes.
- Browser verification uses isolated temp data and never touches production
  data or port 8787.
- No secrets are stored in browser storage or added to frontend modules.
