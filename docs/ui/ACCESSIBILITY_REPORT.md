# Accessibility Report

This report covers the Option C frontend changes in `public/index.html`, `public/app.js`, and `public/styles/*`. It documents measures implemented and checks performed, including the honest limits of verification in this pass.

## Implemented measures

### Landmarks and structure
- Skip link (`Skip to content`) as the first focusable element, targeting the main region.
- Landmarks: top bar `<header>`, sidebar `<aside>` + `<nav aria-label="Primary">` / `"Administration"`, main content `<main id="main">`, inspector `<aside aria-label="Context inspector">`, status bar `<footer>`.
- Single `<h1>` per view; modal titles use `role="dialog" aria-modal="true" aria-labelledby`.
- Headings inside panels use `<h2>` so the outline is navigable.

### Keyboard
- Global: `Ctrl/Cmd+K` command palette, `Alt+K` focus composer, `Ctrl+N` new session, `Ctrl+Shift+F` global search, `Ctrl+S` save in Files view, `Escape` closes palette/settings/search/modals, `?` shortcut help where configured by legacy code.
- Palette and global search implement ARIA combobox/listbox keyboard behavior (Arrow Up/Down, Enter, Escape) with `aria-activedescendant`/selected state reflected on options.
- Tabs (`role="tablist"`, buttons with `aria-selected`/`tabindex`) in admin modal and editor tabs; roving activation via click/Enter.
- Editor: `Tab` inserts two spaces (prevented from trapping focus in the textarea); `Ctrl+S` saves; shift-tab still exits.
- Terminal input: Enter runs, Arrow Up/Down recalls history; input is rendered only when available.
- Focus trap and restoration for all overlays (`trapFocusKeydown`), including legacy modals wrapped by the shared stack.
- Destructive actions ask for confirmation and can be cancelled from the keyboard.

### Semantics and labels
- Every icon-only button has `aria-label` and `title`; toggles expose `aria-pressed` (theme/accent, show password, sidebar collapse) or `aria-expanded` (file tree folders, tool cards, notification/sidebar toggles).
- Session/project lists expose `aria-current`/`aria-selected` where applicable; nav items reflect active view.
- Form fields have explicit `<label for>` or `aria-label`; units/limits are in visible hints; errors are associated with `role="alert"` / `aria-live="polite"` status elements.
- Password field has an accessible show/hide toggle that updates its label and pressed state; `autocomplete` attributes preserved.
- Diff is not color-only: `+`/`−` markers and old/new line-number gutters are rendered, and hunk/meta lines are labelled (not dependent on color).
- Status changes (toast, connectivity pill, streaming activity, notifications count) are announced via polite live regions where appropriate; critical inline auth errors use `role="alert"`.
- Charts carry `role="img"` + descriptive `aria-label`; precise values are present in text/tables, not hover-only.

### Visual
- Focus-visible ring (2px accent outline + 2px offset) applied globally; never removed.
- Non-color-dependent status: badges include text labels; meters have numeric labels; diff markers explicit.
- `prefers-reduced-motion` and the Settings reduce-motion toggle collapse animations/transitions; no autoplaying/parallax motion.
- High-contrast theme (`data-theme="high-contrast"`) with near-white text, pure black backgrounds and stronger borders.
- Base font size adjustable 11-18px in Settings; density presets `comfortable`, `compact`, `spacious`.
- Scrollbars use theme variables; content does not rely on hover-only controls.

### Touch and responsive
- Mobile (<860px): sidebar becomes an off-canvas drawer with backdrop and close button; top bar exposes a menu button; inspector toggles as an overlay panel.
- At 390px viewport the smoke test confirms no horizontal document overflow (`scrollWidth == innerWidth`).
- Buttons/inputs meet a practical minimum target (~32px height), with `44px` comfortable mode where possible.

## Verification performed

- `data/ui-smoke.mjs` (isolated server, headless Chrome via CDP): no console errors; legacy auth/workspace/theme toggle work; all new views render; settings modal and palette open/close via keyboard; admin tabs present; no horizontal overflow at 390x844.
- `data/test-multiuser-e2e.mjs`: 24/24 passed including keyboard-driven auth/setup flows, changed summary text, admin tabs, permissions, review/push, and "no unexpected browser console errors".
- Manual inspection of screenshots under `data/ui-screens/` (overview, settings, palette, mobile).

## QA verification update (2026-12-18)

Added by QA on `data/test-optionc-ui.mjs` (50/50 passed, isolated admin + developer browsers):

- Landmarks verified in DOM: `header` banner, `main#main-content`, 2 `aside` regions, `footer.statusbar`, `nav[aria-label="Primary"]`, and `.skip-link` targeting `#main-content`.
- Keyboard: first `Tab` from a fresh page load (CDP `Input.dispatchKeyEvent`) focuses `.skip-link` and it shows a visible `outline: solid 2px` focus ring (not removed).
- Icon-only buttons: 0 `.icon-btn` elements missing `aria-label` in the tested DOM.
- Visible form controls in the tested views/modals: 0 missing an accessible name (`aria-label`, `aria-labelledby`, `label[for]`, wrapping label, or title). Hidden legacy/auth/palette-modal controls were not evaluated by this check.
- Dialogs: `admin-modal`, `changes-modal`, `settings-modal`, `workspace-modal`, `palette-overlay` all expose `role="dialog"`, `aria-modal="true"`, and a label; 9 admin tabs expose `role="tab"`/`aria-selected`.
- Settings modal focus trap: Tab from the last focusable moves inside the modal to the first; Shift+Tab from the first stays inside; Escape closes and restores focus to the trigger. Focus trap verified for Settings specifically (other overlays share `trapFocusKeydown`).
- Nav item active state sets `aria-current="page"` for all 8 main views.
- Contrast measured from computed CSS custom properties (`--bg`, `--text`, `--text-2`, `--muted`, `--accent`) across all 7 themes: minimum text/secondary/muted-on-bg ratio **6.07:1** (Aether Light muted); minimum accent-on-bg **4.89:1** (Nord); high-contrast theme text 21.0 / text-2 18.43 / muted 14.45 / accent 16.11. Full per-theme numbers are stored in `data/test-reports/optionc-ui.json`. This is token-level measurement, not per-component rendered background measurement (disabled states, overlays, gradients, status colors were not individually measured).
- Mobile 390x844: drawer open/close and inspector toggle work; no horizontal overflow on overview/chat/files/tasks/usage at 1920/1440/1366/1024/768/390 (30 combinations).
- Corrects the earlier statement that contrast was "not machine-measured": token contrast was machine-computed by QA; per-component and disabled-state contrast remain unmeasured.

Still not verified: automated axe-core/WAVE scan, real screen-reader (NVDA/VoiceOver) session, per-component contrast audit, cross-browser focus behavior, and legacy modal internals not surfaced during the E2E flow.

## Not verified / limitations

- No automated axe-core/WAVE scan or screen-reader session (NVDA/VoiceOver) was run in this pass; QA should add axe checks and manual keyboard-only walkthroughs against the acceptance environment.
- Some legacy modal internals (workspace clone form, existing admin form controls) keep their original markup with basic labels; a deeper audit should verify every legacy input label association.
- Dynamic `aria-live` announcements during high-frequency streaming are intentionally throttled by the streaming activity text; screen-reader verbosity has not been tuned empirically.
- Focus trap coverage depends on the list of selectors in `trapFocusKeydown`; if new overlays are added later they must be registered.
- Color contrast ratios are derived from the token definitions but not machine-measured per component in this pass; QA should run a contrast audit across all 7 themes.
