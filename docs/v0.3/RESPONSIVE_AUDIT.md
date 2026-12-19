# Responsive layout audit (FAZ 01)

Tooling: headless Chrome driven through the project's CDP helper, with an
isolated temp server and temp data directories. The test is excluded from the
default CI runner because it depends on the local browser helper.

Command:

```bash
node tests/test-v03-layout-ui.mjs
```

Result: 31 checks passed, 0 failed.

## Tested viewports

- 2560x1440
- 1920x1080
- 1440x900
- 1366x768
- 1280x800
- 1024x768
- 768x1024
- 390x844

## Tested combinations

- Expanded sidebar plus expanded inspector.
- Collapsed sidebar (compact 52px rail) plus inspector.
- Rail plus hidden inspector.
- Expanded sidebar plus hidden inspector.
- Focus mode, including when rail preference was stored.
- 50 rapid sidebar toggle cycles.
- Mobile sidebar drawer open and close.
- Mobile inspector drawer open.

## Assertions

- Main content width stays greater than zero.
- Inspector stays in its right column on desktop.
- Composer remains inside the viewport and keeps usable width.
- No horizontal document overflow.
- Draft prompt text survives repeated layout toggles.
- Mobile sidebar opens inside the viewport and closes below the left edge.
- Mobile inspector opens as a fixed overlay within viewport bounds.
- Focus mode gives main content the full viewport width.

## Limitations

- This is Chromium only. Firefox and Safari were not run.
- Screenshots are written to `data/v03-screens/`, which is local ignored state
  and not committed. Captured after-fix screens: desktop expanded, desktop
  rail, desktop without inspector, mobile drawer, mobile inspector.
- A pre-fix screenshot was not captured; the pre-fix defect is recorded as
  measured browser output in `UI_BUG_FIX_REPORT.md`.
- Real message scrolling and SSE continuity across toggles are covered by
  design (layout controller only mutates classes) but not yet browser-tested
  with a live ACP session.
