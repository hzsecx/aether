# Frontend Performance Report

## Optimizations in the redesign

- **Zero new dependencies, no network fetches for fonts/icons/libraries.** All icons are inline SVG; CSS is plain files split by concern; JS is one native module. No build pipeline, no source maps, no hydration.
- **Token-driven theming**: switching themes/accent only changes CSS custom properties on `<html>`; no re-render and no stylesheet swap.
- **Lazy views**: Overview, Files, Changes, Tasks, Usage, Terminal and Notifications only call their APIs when first opened; terminal runtime status is checked on entry, not at boot. Admin tab loaders run only on tab activation (security events, GitHub status/branches/PRs, system metrics, admin settings, team usage).
- **Parallel fetches**: Overview, usage, admin security, GitHub tab and notifications use `Promise.allSettled` so independent requests do not serialize; each section degrades independently.
- **Bounded work**:
  - Overview fetches `/api/audit?limit=5`, `/api/security/events?limit=5`, `/api/usage/me`, `/api/change-requests`, `/api/tasks` once per entry (plus manual refresh/SSE invalidation), not polling loops.
  - Security events render at most 200 rows and expand details on click.
  - Diff rendering truncates after 2500 rows with an explicit notice.
  - Overview usage bars cap at 31 days.
  - Session list grouping and rendering are O(n) over already-loaded sessions.
- **Typing/debounce**: global search is debounced; settings saves are debounced; audit filter refetch is debounced (250ms); admin user/project/change filters render client-side without refetch.
- **Streaming**: JSONL/ACP events are reduced into per-message state and rendered incrementally (`syncMessages` reuses DOM nodes, `scheduleSync` throttles at ~60ms); assistant streaming does not rebuild the whole chat DOM. Autoscroll uses rAF-throttled updates and avoids layout thrash.
- **Editor**: line numbers are only regenerated when line count changes; gutter scroll sync is a single assignment; bytes/lines/cols status is cheap arithmetic.
- **EventSource reconnect** uses bounded exponential backoff (1s→15s) instead of a tight retry loop, avoiding request storms.
- **DOM size**: large tables are paginated (admin users 10/page, projects/changes 10/page, audit 25/page) rather than rendering unbounded lists.
- **No layout-shifting skeletons**: view skeletons reserve space; KPI/chart blocks use fixed-height bars.

## Observed measurements (local, isolated server, headless Chrome)

These are informal timings from the smoke run on a local Windows machine and are not a formal benchmark:

- Static assets (uncompressed, measured): `index.html` 59.2 KB, `app.js` 324.2 KB (~7.3k lines incl. Option C feature layer), `style.css` 51.1 KB, `styles/*.css` 102.4 KB combined; total 536.9 KB raw / 110.9 KB gzip (`zlib.gzipSync`). All served locally from the repository; HTTP caching/ETag controlled by `server.mjs`.
- Cold load to connected UI: within the first wait window (well under 2s locally; smoke waited up to 25s only as a safety margin).
- View switches (overview, tasks, usage, terminal, files, notifications): each rendered within the 0.6-1.5s waits used by `data/ui-smoke.mjs`; single API call latency dominated local response time.
- `data/test-multiuser-e2e.mjs` completed in ~6 seconds including multiple logins, project creation, change submission, approval, push and mock GitHub assertions.

## Budgets and recommendations for QA

- Suggested targets on the acceptance environment: initial HTML+CSS+JS transfer < 150KB gzip (current: 110.9KB gzip; raw is 537KB because assets are intentionally unminified), first interactive < 2s on LAN, view switch < 300ms with warm API.
- Measure with Chrome Performance/Lighthouse: LCP, CLS, long tasks during a long streaming reply, and memory growth over 50+ streaming sessions.
- Verify large data paths: 1000+ sessions in sidebar (rendering is direct; consider virtualization if it becomes a bottleneck), 10k-entry file tree (lazy per-directory loading mitigates), long diffs (2500-row guard), huge audit datasets (server pagination with limit up to 1000).
- Add automated bundle-size checks if the repo adopts a build step later.

## Known performance limitations

- No virtualized lists for sessions/admin rows; bounded only by pagination or natural data volume.
- Sidebar session list re-renders fully on grouping/search changes; acceptable for typical counts.
- No service worker/offline cache; every reload refetches from the local server.
- Chat transcript nodes are reused, not virtualized; extremely long sessions (thousands of messages) retain DOM nodes by design to preserve scroll/selection behavior. If this becomes an issue, chunked virtualization should be introduced carefully.
- No formal runtime benchmark or memory profile was captured in this pass (QA to run in acceptance environment).

## QA verification addendum (2026-12-18)

- QA did **not** run Lighthouse, Chrome Performance recordings, memory profiles, long-streaming benchmarks, or large-dataset stress tests (1000+ sessions, 10k-entry trees). The informal timings and asset sizes above remain frontend-pass observations and were not re-benchmarked by QA; treat them as indicative, not acceptance measurements.
- QA did run all functional/browser suites on an isolated Windows machine: `data/test-optionc-ui.mjs` (50 checks, two headless Chrome profiles, one isolated server restart, 38 screenshots) completed in roughly 50-80 seconds wall time depending on host load; `data/test-multiuser-e2e.mjs` ~6s; `data/ui-smoke.mjs` ~7s; `data/e2e-multiuser.mjs` ~2s. These include deliberate sleeps/waits and are not performance measurements.
- No horizontal-overflow regression was observed across 30 viewport/view combinations (1920/1440/1366/1024/768/390 x overview/chat/files/tasks/usage). Theme switching remained CSS-variable-only (no reload) in the E2E flow.
- QA found no re-render loop or runaway request behavior while exercising views/modals in headless Chrome; the test captured 0 unexpected console errors/exceptions in both browser profiles.
- Recommendation unchanged: run Lighthouse/memory/large-data profiling in the acceptance environment before making performance claims.
