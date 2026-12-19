# UI bug fix report (FAZ 01)

## Summary

Fixed the P0 sidebar collapse regression that zeroed the main column and moved
the inspector into the main area. Extracted shell layout state into a central
vanilla ES module and added regression coverage.

## Before measurement (isolated headless Chrome, 1440x900)

| Region | x | width |
| --- | --- | --- |
| Sidebar (expanded) | 0 | 264 |
| Main (expanded) | 264 | 864 |
| Inspector (expanded) | 1128 | 312 |
| Sidebar (after collapse) | 0 | 0 (display none) |
| Main (after collapse) | 0 | 0 |
| Inspector (after collapse) | 0 | 1128 |
| Composer (after collapse) | 31 | 4 |

## After measurement (same viewport)

| Region | x | width |
| --- | --- | --- |
| Sidebar (expanded) | 0 | 264 |
| Main (expanded) | 264 | 864 |
| Inspector (expanded) | 1128 | 312 |
| Sidebar rail (after collapse) | 0 | 52 |
| Main (after collapse) | 52 | 1076 |
| Inspector (after collapse) | 1128 | 312 |
| Composer (after collapse) | 161 | 858 |

## Files changed

- `public/layout-controller.js`: new central layout state controller.
- `public/app.js`: imports the controller and routes sidebar, inspector, focus
  mode, mobile drawers and width changes through it.
- `public/styles/layout.css`: explicit grid areas, compact 52px rail,
  sidebar-hidden mode, focus mode precedence, aligned tablet breakpoint areas.
- `tests/test-v03-layout.mjs`: unit and static regression checks.
- `tests/test-v03-layout-ui.mjs`: headless browser responsive checks.

## Verification run

- `node tests/test-v03-layout.mjs`: 7 checks passed.
- `node tests/test-v03-layout-ui.mjs`: 31 checks passed.
- `node data/test-optionc-ui.mjs`: 50/50 UI checks passed.
- `node tests/test-localization-az.mjs`: 7 checks passed.
- `node --check public/app.js` and `node --check public/layout-controller.js`:
  passed.

## Honest gaps

- Full UI bug audit, user flow audit and design review are not complete.
- Legacy layout duplicates in `public/style.css` are still present but no
  longer active because `layout.css` overrides them.
- Live ACP session scroll and SSE continuity during toggles are not yet tested.
- This is not a phase PASS and no v0.3 phase is marked complete.
