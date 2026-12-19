# Azerbaijani Localization (AZ)

The Aether web interface is localized to Azerbaijani (Latin script: `ə, ğ, ı, ö, ş, ü, ç`). Azerbaijani is the default and only shipped UI language.

## What was localized

- Shell: document language `<html lang="az">`, title `Aether · AI İnkişaf Platforması`, sidebar, top bar, status bar, mobile drawers, keyboard hints, command palette, global search, empty/loading/error states, toasts, confirms and dialogs.
- Authentication: first-run setup (`Aether-i qur`), sign-in (`Aether-ə daxil ol`), two-step MFA challenge/code step, password visibility labels, validation and error messages.
- Views: chat, overview, files/editor, changes/review, tasks, usage/budgets, terminal, notifications.
- Settings: appearance, layout, editor, notifications, keyboard shortcuts, account and MFA setup/disable panels.
- Administration: users, projects and permissions, code reviews, security center, system monitoring, audit logs, GitHub integration, usage, system settings.
- Dynamic labels: roles, task status/priority, change-request statuses, notification types, security event types/severity, audit actions, workspace access, terminal status/reasons, GitHub status messages, relative dates and date/time formatting (`az-AZ`).
- Server-generated notifications in `server.mjs`: task assignment, change request submitted/approved/rejected/pushed/failed, PR merged/closed, permission updates.
- Accessibility copy: `aria-label`, `title`, `placeholder`, `alt` attributes are localized alongside visible text. All 268 DOM IDs and legacy selectors are preserved.

## Architecture decisions

- API error JSON stays English in `server.mjs` for API-contract and test compatibility. `public/app.js` translates server errors at display time via the `SERVER_ERROR_AZ` dictionary (102 entries covering all 82 unique static backend error strings) plus dynamic prefix patterns in `translateServerError`. `err.status`, `err.data`, and `err.rawMessage` remain unchanged for logic.
- Internal values are never translated: enum values (`admin`, `developer`, `in_progress`, `approved`, `workspace.file.write`, etc.), routes, storage keys, theme/accent IDs, command names, and DOM attributes stay stable.
- Azerbaijani date/time formatting uses `toLocaleTimeString`/`toLocaleDateString`/`toLocaleString` with `"az-AZ"`.

## Intentionally untranslated content

- Brand/technical terms: Aether, Jcode, GitHub, Git, MCP, AI, API, URL, PR, SSH, TOTP/MFA, Node, CPU, GPU, Docker, Podman, systemd, nginx, Markdown, JSON, SSE, HTTP, model names and slash command names.
- Accepted Azerbaijani loanwords used in UI labels: `Audit` (audit logs), `Status` (status column), `Pull request`, `Sandbox`, `Admin` (role/option), `Token`.
- Runtime content: Jcode slash-command and skill descriptions shown on demand in the composer `/` menu and command palette (`/...` entries) remain in their upstream language, like other session/provider content. Built-in UI copy and command-palette labels are Azerbaijani.
- The right inspector no longer renders a Jcode commands panel (`#command-list` and `.cmd-row` removed). The list was redundant there; runtime `available_commands_update` messages still update session state for the composer slash menu and command palette.
- Raw audit detail payloads (`.audit-detail`, UUIDs plus JSON) and filesystem paths remain as stored technical data.
- Unknown upstream errors (provider/GitHub responses not in the error map) may surface as-is.

## Verification

Run from the repo root:

```bat
node tests\test-localization-az.mjs
node data\test-az-ui.mjs
```

Results on this host (2026-12-18):

- `tests/test-localization-az.mjs`: **7/7 passed**: `lang="az"`, localized title/placeholders/labels, no legacy English labels, unique preserved IDs, localized server notifications, English API error contract retained, syntax checks, 82/82 backend error mapping coverage (102 entries), `az-AZ` locale wiring. Added in v0.2: `MFA secret encryption is not configured` -> `MFA sirrinin şifrələnməsi konfiqurasiya edilməyib`.
- `data/test-az-ui.mjs`: **38/38 passed**: isolated multi-user server plus mock GitHub, fresh setup, admin setup, chat shell, 8 views, 9 admin tabs, 6 settings tabs, MFA setup panel, command palette theme labels (`Mövzu: Gecə yarısı`) and Escape close, global search view result labels (`Fayllar`) and empty state, sign-out/sign-in, wrong-password error in Azerbaijani (`Yanlış istifadəçi adı və ya şifrə`), clean browser console, and a visible English-text audit across every screen. It produces 25 screenshots under `data/ui-screens/az-*.png` and a JSON report at `data/test-reports/az-ui.json`.
- The visible-English audit excludes runtime slash command/skill entries, raw `.audit-detail` JSON, filesystem paths, and the accepted technical terms/loanwords listed above.
- QA adapted the local browser suites to the Azerbaijani labels and re-ran them isolated against the final product: `data/test-optionc-ui.mjs` **50/50**, `data/e2e-multiuser.mjs` **23/23**, `data/test-multiuser-e2e.mjs` **24/24**, `data/test-legacy-smoke-isolated.mjs` **7/7**, `data/ui-smoke.mjs` **19/19**. Non-UI regressions: `tests/test-terminal-runtime.mjs` **9/9**, `data/test-optionc-api.mjs` **28/28**, `data/test-multiuser-api.mjs` **41/41**, `data/test-deploy-modes.mjs` **11/11**. All passed; one transient legacy-smoke cleanup EPERM race passed on immediate rerun. Only local `data/` test expectations changed; product files were untouched by QA.
- Inspector cleanup follow-up: after removing the redundant commands panel, reran `tests/test-localization-az.mjs` **7/7** (now also guards against leftover `commandList`/`commandCount` bindings), `data/test-az-ui.mjs` **38/38** (clean console, refreshed `az-*.png` screenshots) and `data/test-optionc-ui.mjs` **50/50**.

## Files changed

- `public/index.html`: static UI copy, attributes, `<html lang="az">`, title; removed redundant right-inspector commands panel.
- `public/app.js`: display strings, error mapping and translators, display-label mappers, `az-AZ` date/time locale, localized command-palette admin entries; removed the inspector commands renderer while keeping runtime command state for the composer slash menu and palette.
- `server.mjs`: notification title/body strings only; API error strings and routes unchanged.
- `docs/ui/UI_UX_CHANGELOG.md`: localization entry.
- `tests/test-localization-az.mjs`: persistent static regression test.
