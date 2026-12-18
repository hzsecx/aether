# Frontend Security Review

Scope: `public/index.html`, `public/app.js`, `public/styles/*` (Option C frontend). Server-side authorization remains authoritative in `server.mjs`.

## Controls implemented in the frontend

### Output encoding / XSS
- Every dynamic value interpolated into `innerHTML` in new code (overview, files, changes view, tasks, usage, terminal, notifications, admin security/github/system/settings, palette, search, settings, session list, tool cards, diff viewer) passes through `escapeHtml` (which escapes `& < > " '`) or an attribute-safe helper before insertion.
- Markdown rendering is local and escapes raw text first; only a fixed allowlist of tags/attributes is emitted. Tool names, inputs, outputs, paths, session titles, project names, usernames and file contents are never inserted as raw HTML.
- File contents in the editor are inserted into a `<textarea>` via escaped text content; diff lines are escaped per line.
- URLs placed in `href` come from server-provided project/PR links or API paths. External links use `target="_blank" rel="noopener noreferrer"`. No `javascript:`/`data:` URL construction from user input.
- No inline event handler attributes (`onclick=...`) in the new HTML; all behavior is attached via `addEventListener` / delegation.

### DOM / code injection
- No `eval`, `new Function`, dynamic `<script>` creation, or `document.write`.
- No `innerHTML` assignment of untrusted raw strings; where legacy code builds HTML, the same `escapeHtml` helpers are used and were already audited as escaped at baseline.
- Template literals only contain escaped values; `data-*` attributes rendered from ids/paths are escaped and only read back as strings.

### Secrets and storage
- No tokens, passwords, MFA secrets, or session identifiers are written to localStorage, sessionStorage or the DOM.
- MFA setup shows the secret and otpauth URI only in the Settings modal for the authenticated user during setup; cancel clears the pending secret.
- localStorage is limited to non-sensitive UI preferences: theme, accent, density, layout sizes, reduce motion, notification preference, pinned sessions, local session title overrides, transcript drafts. Drafts are user-authored text and are cleared when sending/logging out as implemented.
- Authentication relies on the server's HttpOnly session cookie; the client does not store bearer tokens.
- `window.__aetherLoggedOut` guards SSE reconnection after logout so events do not reopen an authenticated stream implicitly.

### Authorization handling
- Admin navigation/controls are hidden for non-admin users, but the UI treats the server as the enforcement point for every privileged call (`/api/users`, `/api/audit`, `/api/admin/settings`, `/api/security/*`, `/api/system/metrics`, `/api/projects` permissions, `/api/change-requests` review/push, `/api/tasks` admin fields).
- Non-admin task updates send only `{status}`; admin-only fields are rendered disabled for non-admins. Editing project permissions is in the admin-only modal. If a non-admin attempts a forbidden request, the UI renders the server's error and does not fake success.
- File editor disables Save/Delete when the API reports `writable: false` and handles 403 responses with explicit messages. Client-side glob checks in the Changes modal are informative only; the server remains authoritative (E2E confirms server rejects unauthorized paths).
- Terminal input is only rendered when `GET /api/runtime/status` returns `terminal.available === true`; otherwise an honest disabled state is shown with the server's reason. Execution always goes through `POST /api/projects/:id/terminal/exec`; no client-side shell emulation.
- GitHub tab is read-only; no merge/reopen controls exist because no API supports them.

### Error handling and information disclosure
- Error messages shown to users are generic server messages or client-authored guidance; no stack traces, internal file paths (beyond user's own workspace path that is already exposed by the workspace API), cookies, or tokens are rendered.
- API error bodies are not dumped verbatim into the DOM except for message strings returned by the server's standardized error responses.
- 401 triggers the auth flow; 403/404/429/402 have specific user-facing handling (e.g., 429 `retryAfter` on login, 402 budget exceeded in chat).

### Supply chain / CSP surface
- Zero runtime dependencies, no CDNs, no external fonts or icons, no remote scripts. Everything is served same-origin from `public/`.
- No `unsafe-eval` requirement from the frontend. Inline styles are used for dynamic sizes (widths/heights) and some layout attributes; if the server sets a strict CSP, `style-src 'self' 'unsafe-inline'` would be required unless inline style attributes are later replaced with classes/CSSOM. No `unsafe-inline` script usage.
- Reload/navigation guards: `beforeunload` warns only when the Files editor has unsaved changes.

## Verified by tests

- `data/test-multiuser-e2e.mjs`: 24/24 passed; includes server-side enforcement checks, "submit outside allowed paths is rejected in UI", permission-gated developer UI, and no unexpected browser console errors.
- `data/ui-smoke.mjs`: 19/19 passed; no console errors; legacy direct-access mode and new views render; terminal honestly disabled when runtime unavailable; no horizontal overflow on mobile.
- `data/test-optionc-api.mjs`: 28/28 passed; covers security headers/CSP on API and static responses, webhook signature rejection (bad signature 401, ping 200, signed merge update), timestamp/replay-protected TOTP, session revocation invalidating cookies, workspace path traversal/`.git`/ACL (403) and size limit (413), rate-limit throttling, and admin-only gates.
- `data/test-optionc-ui.mjs` (QA): 50/50 passed with 0 unexpected console errors in both admin and developer browsers. Includes: locked file has Save/Delete disabled and direct write rejected 403, binary/too-large states with no editor, MFA replay rejection at disable, session revoke from Security UI causes revoked developer to return to auth screen with `/api/state` 401, signed webhook merge updates CR state + owner notification, terminal disabled UI has no input and exec returns 503, and palette/search actions ran real theme/view/project changes.
- QA fixed a server-side filter mismatch in `/api/security/events` (`type` now matches prefixes used by the Security UI, preserving exact-type results); see `docs/ui/TEST_REPORT.md`.

## Residual risks / recommendations

1. **Client-side escaping diligence**: future code must keep using `escapeHtml` on every interpolation into `innerHTML`. Consider migrating to DOM APIs/`textContent` for the most security-sensitive tables if the codebase grows.
2. **CSP**: the server now sets the contract Content-Security-Policy on all responses (`default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src 'self'`, `frame-ancestors 'none'`, etc., no `unsafe-eval`); verified by `data/test-optionc-api.mjs` and by the UI E2E running with 0 console/CSP errors. Inline `style` attributes for dynamic geometry require `style-src 'unsafe-inline'`; a nonce/hash + CSSOM refactor would allow removing it. No inline scripts or event-handler attributes are used.
3. **Draft/title local storage**: transcript drafts and local session titles live in localStorage for usability; on shared machines they are readable by other users of the same browser profile. Logout clears drafts implemented in `resetFeatureState`/logout path; document this for shared-device deployments.
4. **Clipboard actions** use the async Clipboard API and fall back to the legacy path where available; copy buttons only copy text the user can already see.
5. **No client-side rate limiting** for repeated refresh clicks; the server is responsible for rate limits (auth 429 handling is implemented). Admin refresh buttons are user-triggered only.
6. **Notification deep links** are parsed by prefix; unknown links fall back to opening the notifications view rather than navigating to arbitrary URLs.
7. **Third-party scanner**: an automated SAST/dependency scan and a CSP/ZAP penetration pass were not run by QA; there are no new runtime dependencies to scan. QA coverage is functional/API-level only. QA also did not verify real GitHub credentials/App token issuance against GitHub (mock only), real PostgreSQL/container execution, or real screen-reader access.
