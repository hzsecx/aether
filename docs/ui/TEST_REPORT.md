# Frontend Test Report (QA finalized)

Date: 2026-12-18
Worker: QA (Option C)
Status: **QA verified - all executed suites green; explicit gaps listed below**

> **Azerbaijani localization update (2026-12-18):** The UI is now fully Azerbaijani. The local browser suites were adapted to the Azerbaijani labels and re-run isolated against the final product (optionc-ui 50/50, e2e-multiuser 23/23, multiuser-e2e 24/24, legacy-smoke-isolated 7/7, ui-smoke 19/19; non-UI: terminal-runtime 9/9, optionc-api 28/28, multiuser-api 41/41, deploy-modes 11/11). See `docs/ui/LOCALIZATION_AZ.md` for new localization suites (`tests/test-localization-az.mjs` 7/7, `data/test-az-ui.mjs` 38/38), visible-English audit, and intentionally untranslated runtime content. Historical bullets below use the pre-localization English labels.
>
> **Inspector cleanup follow-up (2026-12-18):** Removed the redundant Jcode commands panel from the right inspector; runtime slash commands remain available in the composer `/` menu and command palette. Re-verified: localization-az 7/7, az-ui 38/38, optionc-ui 50/50, clean browser console.

## Test environment

- Windows x86_64, Node v24.18.0, headless Chrome driven through `data/cdp-helper.mjs` (CDP) with absolute profile paths under isolated temp dirs.
- All tests used isolated `AETHER_DATA_DIR` / repos / workspaces / user workspaces under `data/test-tmp-*` and isolated ports (e.g. server `8781`, mock GitHub `8891`, CDP `9362`/`9363`; legacy isolated smoke `8781`/`9361`; other suites use their own script ports `8792`/`8795`/`8896`/`8897`/`9346`/`9355`). The live multi-user dev server on `127.0.0.1:8787` and production `data/` files were not used and not modified.
- Suites were run sequentially with short waits between them; temporary dirs were removed and no test server/browser/passive listener processes were left behind (verified with `netstat` on the test ports).

## 1. Existing suites (exact results)

All suites below were re-run after the QA fixes in Section 3 and exited `0`.

| Command | Result | Notes |
|---|---|---|
| `node tests/test-terminal-runtime.mjs` | **9/9 passed** | Sandbox runtime unit tests (mocked CLI for available path; disabled/missing/limits/timeout/output cap honest). |
| `node data/test-multiuser-api.mjs` | **41/41 passed** | Auth/setup/CSRF/projects/permissions/workspace/diff/submit/approve/push/conflict/reject/audit/isolation. |
| `node data/test-deploy-modes.mjs` | **11/11 passed** | Legacy mode, bootstrap admin, secure cookie, login rate limit, static IDs. |
| `node data/test-optionc-api.mjs` | **28/28 passed** | Security headers/CSP, settings, tasks, notifications/SSE targeting, security/MFA, usage/budget, system metrics, workspace file ACL, GitHub status/branches/pulls/App token, webhook signature/merge, audit filters, terminal disabled path, legacy new endpoints. |
| `node data/test-legacy-smoke-isolated.mjs` | **7/7 checks, PASS** | Runs existing `data/smoke-legacy-ui.mjs` against a fresh isolated legacy-mode server (runner added in QA; never uses 8787). Checks legacy auth hidden, old controls, sessions rendered (1), projects section hidden, theme toggle, workspace modal open, no console errors. |
| `node data/ui-smoke.mjs` | **19/19 passed** | Legacy local mode smoke: auth hidden, sessions, theme toggle, workspace modal, all new views honest render, settings modal, palette Ctrl+K/Esc, all 9 admin tabs, security tab honest, mobile 390 no overflow, no console errors. |
| `node data/e2e-multiuser.mjs` | **23/23 passed** | Legacy required-ID browser E2E (setup, users, project, permission, workspace, changes, submit, approve, push, mock GitHub, audit, no console errors). |
| `node data/test-multiuser-e2e.mjs` | **24/24 passed** | Multi-user required-ID browser E2E (validation, auth, session reload, admin tabs, dev gating, unauthorized submit rejection, permission flow, review/push, mock GitHub, audit, no console errors). |
| `node data/test-optionc-ui.mjs` | **50/50 passed**, 38 screenshots | New comprehensive Option C browser E2E (two isolated browser profiles: admin + developer). Report JSON: `data/test-reports/optionc-ui.json`. |

No failures remain in any executed suite.

## 2. New Option C browser E2E coverage (`data/test-optionc-ui.mjs`)

Run: `node data/test-optionc-ui.mjs` (isolated server 8781 + mock GitHub 8891 + CDP 9362/9363; server restarted once on the same isolated data dir to load seeded usage). Result: **50/50 passed**, 38 screenshots under `data/ui-screens/` prefixed `optionc-`.

Covered with real UI + API/disk cross-checks:

- **Setup / roles / overview / settings**: setup via UI; developer created via Users tab; mock GitHub project via Projects tab; `src/**` permission via Projects tab; admin overview real KPI counts (`Users 2`, `Projects 1`) and announcement; announcement shown on auth screen; role-gated developer UI (no admin/workspace controls).
- **Themes (7)**: each of `aether-dark`, `aether-light`, `midnight`, `graphite`, `emerald`, `nord`, `high-contrast` applied via UI select, verified `data-theme` + distinct computed `--bg` colors, one screenshot per theme at 1440x900; theme persisted via `/api/settings` after reload.
- **Appearance preferences**: accent `emerald`, density `compact`, font size `15` persisted through `/api/settings`, verified after reload (`data-accent`, `data-density`, computed `--font-ui: 15px`), then reset to defaults.
- **MFA via Settings UI**: setup secret + `otpauth://totp/Aether:dev?...issuer=Aether...`; enable with independently computed RFC 6238 code for step `-1`; logout; login shows two-step verification; wrong code rejected; current-step code accepted; Settings disable with previously used code rejected (replay protection; MFA still enabled), then next-step code `+1` + correct password disables MFA. Backend recorded `auth.mfa.enabled/disabled`, `auth.login.mfa_required/success/failed`.
- **Tasks + notifications**: empty state; admin creates two tasks via board UI assigned to developer + project (`task.assigned`); developer badge updates live via SSE (3 unread = 1 `permission.updated` + 2 `task.assigned`); mark one read decrements badge; mark all read clears; developer sees tasks, only status editable, status change saved, direct title PATCH rejected `403`; admin edits title/priority and deletes second task via UI; filter no-match empty state. Real counts verified from API.
- **Workspace Files/Editor**: file tree from `/workspace/files`; permission locks (`README.md`/`docs` RO badges, `writable:false`; `src/**` writable); open/edit/save allowed file verified via API and disk; `beforeunload` guarded while dirty; revert restores base snapshot; create new file via UI prompt, save (disk), delete via UI (disk gone, API 404); locked `docs/guide.md` readonly, Save/Delete disabled, direct PUT `403`, disk unchanged; NUL binary file shows "Binary file" no textarea; >1 MiB file shows too-large state, API `413`, no textarea; dirty tab close cancel keeps tab, confirm closes without writing.
- **Changes + review + GitHub**: diff viewer line-number gutters, `+`/`−` markers, hunk rows, file filter empty state, Collapse-all now collapses diff (fix in Section 3), re-select + submit change request; admin Reviews tab approves with comment, pushes via mock GitHub; branch `aether/dev/<crId>`, commit, PR URL and `prNumber` persisted and shown; mock received branch + PR; GitHub tab shows token auth status, webhook configured, branches (main + pushed) and open PR `#1` with link.
- **Webhook**: missing/invalid signature `401`, signed `ping` `200`, signed `pull_request` closed+merged `200`; CR updated `prState=closed`, `prMerged=true`, `prNumber`; owner notification `change.pr_merged`; developer Changes view shows merged badge + PR link; admin Reviews row shows merged badge.
- **Usage**: seeded `data/usage.json` (isolated) for dev (1650 total tokens, 1 request) and admin (700 tokens, 1 request); dev limit set to 200,000 via user API. Dev usage view renders real totals/limits via API, cost shown as `—` with "pricing not configured" and no `$` amount; no team table for developer. Admin usage view team table shows both rows and real per-user totals (`1.6k`/`700`, total 2350 requests 2) and no invented cost.
- **Admin Security/System/GitHub/Audit**: security events table contains real login/MFA events; text filter, server type filter (`auth.mfa` prefix) and row expand verified; active sessions includes current admin + developer; revoking developer session via UI removes it, logs `security.session.revoked`, and the developer browser returns to the auth screen on reload with `/api/state` `401`. System tab values match `/api/system/metrics` (host, node, platform, cores, memory %, disk path). Audit tab lists 31 rows including setup/user/project/permission/task/workspace/change/webhook/session actions; action-prefix filter (`workspace.`) and no-match search verified.
- **Terminal (disabled)**: status badge `disabled`, honest reason text, zero inputs/run buttons in terminal view, `POST /terminal/exec` returns `503` with the disabled-runtime message.
- **Keyboard / palette / search / modals**: Ctrl+K palette opens with focus in input, filters to theme commands, arrow navigation moves selection, Enter runs theme change and `Go to Overview`, Esc closes; `Alt+K` switches to chat and focuses `#prompt`; `Ctrl+Shift+F` focuses global search, filters real project result, Enter opens project, no-results state and Esc close; settings modal `role=dialog`/`aria-modal`, Tab/Shift+Tab trap inside, Escape closes and restores focus to trigger; notifications center + mark all read; all 8 sidebar views update active view + `aria-current`; workspace modal opens/closes.
- **Responsive**: 1920x1080, 1440x900, 1366x768, 1024x768, 768x1024, 390x844 x (overview, chat, files, tasks, usage) = 30 combinations, all `scrollWidth <= innerWidth` (0 overflow). Mobile drawer open/close and mobile inspector toggle verified; screenshots for each overview size plus mobile chat/files/tasks/usage/drawer.
- **Basic accessibility**: landmarks (`banner`, `main#main-content`, asides, footer, primary nav, skip link target); first keyboard Tab focuses `.skip-link` with visible solid 2px outline; 0 `.icon-btn` missing `aria-label`; 0 visible form controls missing an accessible name in the tested DOM; 5 dialogs have `role=dialog` + `aria-modal=true` + label; 9 admin tabs with `role=tab`/`aria-selected`.
- **Contrast (computed CSS tokens, all 7 themes)**: all text pairs >= 4.5:1; minimum measured body/secondary/muted contrast = **6.07:1** (Aether Light muted); minimum accent-on-bg = **4.89:1** (Nord); high-contrast: text 21.0, text-2 18.43, muted 14.45, accent 16.11. Full table in `data/test-reports/optionc-ui.json`.
- **Console errors**: 0 unexpected console errors/exceptions in both admin and developer browsers (expected negative HTTP status checks filtered: 401/403/404/413/503).
- **Chat view**: chat view active with composer enabled, `#messages` role `log`, session list populated (2 sessions), model select populated; no live prompt was sent. Live model/provider streaming is **unverified** (see gaps).

## 3. Defects found and fixed during QA

All fixes were minimal, test-backed, and followed by full re-runs of all suites above.

1. **Changes modal "Collapse" did not collapse the diff** (`public/app.js`)
   - Cause: collapse handler cleared `changesSelectedPath` and called `renderChanges()`, which immediately auto-selected the first file again.
   - Fix: added `changesCollapsed` state; collapse sets it, auto-select skips while collapsed, file click/open resets it.
   - Verification: `data/test-optionc-ui.mjs` asserts collapse leaves 0 active files and shows `Select a file to view its diff.`; re-select restores diff. Related existing suites remain green.
2. **Security events type filter mismatch between UI and server** (`server.mjs`)
   - Cause: UI filter options are prefixes (`auth.mfa`, `auth.login`, `workspace.`, `security.session`, `change.`, `permission.`) and the UI filters with `startsWith`, but the server compared `e.type === typeFilter`, so grouped filters returned empty lists.
   - Fix: server `/api/security/events` `type` filter now uses `String(e.type || "").startsWith(typeFilter)`. Exact filters still behave identically for exact types; `data/test-optionc-api.mjs` remains 28/28.
   - Verification: E2E type filter `auth.mfa` returns only `auth.mfa.*` events.
3. **Global search always listed all Views/Settings ahead of matching data** (`public/app.js`)
   - Cause: `collectSearchResults` pushed every view and Settings unconditionally for any query, so searching a project name and pressing Enter opened "Chat" instead of the project.
   - Fix: Views/Settings results are now filtered by the query like other groups.
   - Verification: E2E search `Demo` returns the real project first and Enter opens/activates Demo Project; no-results and Escape still work.

No fake data, fake controls, or scope removal was introduced. QA suites used isolated data directories and ports only; they did not target the live server on 8787 or write production `data/*.json`, `data/sessions.json`, or generated docs other than this report set.

## 4. Screenshots (QA run, `data/ui-screens/`)

38 screenshots captured by `data/test-optionc-ui.mjs` (the QA runner removes its stale error screenshot from failed iterations):

- Auth/settings/themes: `optionc-auth-announcement.png`, `optionc-settings-appearance.png`, `optionc-settings-mfa-enabled.png`, `optionc-overview-theme-aether-dark.png`, `optionc-overview-theme-aether-light.png`, `optionc-overview-theme-midnight.png`, `optionc-overview-theme-graphite.png`, `optionc-overview-theme-emerald.png`, `optionc-overview-theme-nord.png`, `optionc-overview-theme-high-contrast.png`
- Tasks/notifications/chat: `optionc-tasks-admin.png`, `optionc-tasks-admin-edited.png`, `optionc-chat.png`
- Files/editor: `optionc-files-editor.png`, `optionc-files-locked.png`
- Changes/review/GitHub: `optionc-changes-modal-diff.png`, `optionc-changes-review-admin.png`, `optionc-changes-view-merged.png`, `optionc-admin-github.png`
- Usage/admin: `optionc-usage-developer.png`, `optionc-usage-admin.png`, `optionc-admin-security.png`, `optionc-admin-system.png`, `optionc-admin-audit.png`, `optionc-terminal-disabled.png`
- Palette/search: `optionc-palette.png`, `optionc-global-search.png`
- Responsive/mobile: `optionc-responsive-1920-overview.png`, `optionc-responsive-1440-overview.png`, `optionc-responsive-1366-overview.png`, `optionc-responsive-1024-overview.png`, `optionc-responsive-768-overview.png`, `optionc-responsive-390-overview.png`, `optionc-mobile-chat.png`, `optionc-mobile-files.png`, `optionc-mobile-tasks.png`, `optionc-mobile-usage.png`, `optionc-mobile-drawer.png`

Pre-existing smoke/baseline screenshots from earlier passes remain in the same folder (e.g. `00-baseline-login.png`, `01-overview-legacy.png`, `02-settings.png`, `03-palette.png`, `04-mobile.png`).

## 5. Explicit unverified gaps

These were **not** verified and are not claimed:

- **Live model/provider streaming**: no prompt was sent through the Jcode ACP process in the isolated environment; token/streaming output, tool cards, plan/subagent live events, and automatic transcript usage recording after a real prompt remain unverified. Chat view/session rendering was verified.
- **Real authenticator app**: TOTP was verified against an independently computed RFC 6238 (base32/HMAC-SHA1, 30s, 6 digits) implementation in the test, not with a physical app/device.
- **Real GitHub credentials / GitHub App / real webhook delivery**: push, branch/PR creation, branches/PR listing, and webhook handling were verified against the local mock (`data/mock-github.mjs`) and a locally signed webhook payload; no real GitHub App/PAT or real GitHub delivery was used.
- **Real Docker/Podman container execution**: terminal runtime is disabled in this environment; UI disabled state and `503` API path verified, plus mocked-CLI unit tests in `tests/test-terminal-runtime.mjs`; real container execution was not run.
- **Real screen reader and axe-core/WAVE**: no automated axe/WAVE scan and no NVDA/VoiceOver session was run; accessibility verification is limited to the checks listed in Section 2 and `docs/ui/ACCESSIBILITY_REPORT.md`.
- **Cross-browser**: Chrome (headless) only; Firefox/Safari/Edge and real touch devices were not tested.
- **Desktop browser notifications**: permission flow / OS notification delivery not exercised; preference persistence and in-app notifications were verified.
- **Budget-exceeded prompt UI (`402`)**: backend `402` path is covered by `data/test-optionc-api.mjs`; the UI handling of a live budget-exceeded prompt was not exercised because no real prompt was sent.

## 6. Reproduce

```
node --check public/app.js
node --check server.mjs
node tests/test-terminal-runtime.mjs
node data/test-multiuser-api.mjs
node data/test-deploy-modes.mjs
node data/test-optionc-api.mjs
node data/test-legacy-smoke-isolated.mjs
node data/ui-smoke.mjs
node data/e2e-multiuser.mjs
node data/test-multiuser-e2e.mjs
node data/test-optionc-ui.mjs
```

Each script creates and removes its own temp directories and kills the servers/browsers it spawns; run them sequentially to avoid port conflicts.
