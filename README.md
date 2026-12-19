# Aether

A custom, self-contained web UI for the [Jcode](https://github.com/1jehuang/jcode) coding agent. It keeps Jcode's agent runtime, providers, tools and sessions untouched and replaces only the interface.

```
Browser (public/)  <-- HTTP + SSE -->  Aether gateway (server.mjs)  <-- ACP / JSON-RPC over stdio -->  jcode acp
```

## Why ACP?

Jcode ships an [Agent Client Protocol](https://agentclientprotocol.com) adapter (`jcode acp`). It is cross-platform (including Windows, where the harness API bridge is Unix-only), versioned, and already exposes everything a rich client needs:

- streaming assistant text and reasoning chunks
- tool calls with input, status and output
- plan updates
- model and reasoning-effort config options
- context usage updates
- available commands and skills
- session create/load/fork/close and cancellation

Aether uses that as its backend boundary. It never imports Jcode internals and never forks the monorepo.

## Features

- **Azerbaijani interface**: the complete web UI is localized to Azerbaijani (Latin script), including setup/login/MFA, all views, admin panels, settings, dynamic labels, date/time formatting, server notifications and client-side translation of backend errors. See `docs/ui/LOCALIZATION_AZ.md`.
- **Enterprise workspace UI (Option C)**: dark-first 7-theme design system (`aether-dark`, light, midnight, graphite, emerald, nord, high-contrast), 48px top bar, navigation sidebar, resizable panels, responsive drawers and mobile layouts, keyboard-accessible modals and reduced-motion support.
- **Overview, files, editor and terminal console**: real-data dashboard, ACL-aware workspace file tree, text editor with line numbers (save/revert/delete), diff-aware changes view, and an optional sandboxed command console. The console runs one-off Docker/Podman commands with only the workspace mounted, no network by default, read-only workspace by default and CPU/memory/PID/time limits; it never opens a host shell and is disabled unless `AETHER_TERMINAL_RUNTIME` is configured.
- **Tasks, usage and budgets**: kanban/list task board with assignment notifications, admin CRUD and assignee status updates; real token usage tracking from Jcode transcripts, estimated cost only when `AETHER_MODEL_PRICES` is configured, and monthly token/cost budgets enforced before prompts.
- **Security and MFA**: TOTP two-step login (RFC 6238, replay-protected), one-time recovery codes shown once at activation, accepted at the challenge step and regenerable from Settings with password plus current TOTP code, self-service password change with session rotation and other-session revocation, authenticator setup/disable from Settings, optional/production-default admin MFA enforcement for privileged endpoints, security events, active web-session list with revoke, and admin MFA reset.
- **GitHub App integration**: optional RS256 GitHub App installation tokens (PAT still supported), branch and pull-request listings, and signed pull-request webhooks that update change-request PR state and notify owners.
- **Notifications, settings and command palette**: SSE live notifications with unread badge and mark-read, server-persisted per-user appearance/layout settings, global search over authorized data, and a `Ctrl/Cmd+K` command palette.
- **Multi-user layer (VPS-ready)**: accounts, admin/developer roles, projects, path-level write ACL, per-user workspace copies, change requests with preflight validation (snapshot integrity, size limits, protected paths, secret scanning, report hash) and diff review, admin-approved GitHub push via REST API (branch + PR), and a hash-chained audit trail with admin verification. Disabled by default; enable with `AETHER_MULTI_USER=1`. See `docs/multiuser-api.md` and `deploy/README.md`.
- Session sidebar: create, switch, attach by session id, forget from the local index
- **Workspaces**: open any local folder or clone a GitHub repository into a new session, with a folder browser, recent workspaces, live clone progress and "reveal in file manager"
- **Jcode-native history**: loaded sessions render from Jcode's own transcript (`~/.jcode/sessions/<id>.json`) with tool calls and tool results grouped exactly like the TUI, plus inline images and last-turn token usage. Reasoning blocks follow Jcode's `display.reasoning_display` setting: `current` (default here) keeps reasoning live-only and hides it on reload, `full` renders every historical block.
- Streaming chat with Markdown, code blocks and copy buttons
- Collapsible reasoning blocks: open while thinking, auto-collapse when done, show duration when Jcode reports it
- Live tool cards (pending / running / completed / failed) with input and output
- Notice cards for background tasks, compaction, turn stops and provider guardrails
- Agents panel: live subagent roster from Jcode's `subagent_update` stream
- Inspector: model picker, reasoning effort, context ring, last-turn token usage
- One-click **DeepSeek · OpenCode Go** preset (`deepseek-v4.1-flash`), also the default for new sessions
- Live plan/todo list
- Slash command palette fed by the runtime's `available_commands_update`
- Stop button and Escape to cancel a turn
- Fork session, export transcript as Markdown
- Seven themes plus accent palettes; preferences are persisted to `localStorage` and synchronized to `/api/settings` when signed in
- Keyboard shortcuts: `Ctrl/Cmd+K` command palette, `Alt+K` focus composer, `Ctrl/Cmd+N` new session, `Escape` close/cancel

The gateway launches `jcode acp` with `JCODE_ACP_PROFILE=extended` and advertises the `subagents` and `session.notices` client capabilities. That unlocks Jcode's raw `_jcode/server_event` stream (provider retries with rollback, compaction, token usage, reasoning completion, swarm status) in addition to standard ACP updates.

## Run

Requirements: Node 20+ and `jcode` on `PATH` (or set `JCODE_BINARY`). On Node.js 24.18+ (verified) new password hashes use built-in Argon2id (`crypto.argon2Sync`); older Node runtimes fall back to scrypt unless `AETHER_PASSWORD_HASHING=argon2id` is set to fail closed.

```bash
cd /d C:\Users\user\jcode-alt-ui
node server.mjs
# open http://127.0.0.1:8787
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Local HTTP port (binds 127.0.0.1) |
| `AETHER_CWD` | project directory | Workspace passed to `jcode acp -C` and new sessions |
| `JCODE_BINARY` | `jcode` | Path to the Jcode executable |
| `AETHER_DEFAULT_MODEL` | `deepseek-v4.1-flash` | Model selected for new sessions; set empty to keep the daemon default |
| `JCODE_ACP_PROFILE` | `extended` | ACP profile passed to `jcode acp` (`standard`, `extended`, `full`) |
| `JCODE_HOME` | `~/.jcode` | Jcode data directory used to read session transcripts and images |
| `AETHER_WORKSPACES_DIR` | `~/jcode-workspaces` | Default parent folder for cloned GitHub repositories |
| `AETHER_WORKSPACE_ROOTS` | unset | Optional comma-separated allow-list of folders for the workspace browser and open/clone targets |
| `GITHUB_TOKEN` | unset | Optional GitHub token for private repositories and higher API limits |
| `AETHER_SHOW_HISTORY_REASONING` | unset | Set to `1` to force historical reasoning blocks into loaded sessions regardless of `display.reasoning_display` |
| `AETHER_DEBUG` | unset | Forward `jcode acp` stderr to the terminal |
| `AETHER_MULTI_USER` | unset | Set to `1` to enable accounts, roles, projects, ACL, per-user workspaces and change review |
| `HOST` | `127.0.0.1` | Bind address for the HTTP server |
| `AETHER_DATA_DIR` | `./data` | State directory (users, web sessions, projects, permissions, change requests, audit, session index) |
| `AETHER_REPOS_DIR` | `<AETHER_DATA_DIR>/repos` | Base snapshots per project |
| `AETHER_USER_WORKSPACES_DIR` | `<AETHER_WORKSPACES_DIR>/users` | Per-user workspace copies |
| `AETHER_ADMIN_USER` / `AETHER_ADMIN_PASSWORD` | `admin` / unset | Bootstrap admin created on boot when no users exist; if password is unset the UI shows first-run setup |
| `AETHER_COOKIE_SECURE` | unset | Set to `1` to force `Secure` session cookies (also automatic behind `X-Forwarded-Proto: https`) |
| `GITHUB_API_BASE` / `GITHUB_CODELOAD_BASE` | GitHub defaults | Override GitHub REST and snapshot zip hosts (tests/proxies) |
| `AETHER_ALLOW_SELFDEV` | unset | Set to `1` to allow Jcode self-dev mode; by default Aether passes `--no-selfdev` |
| `AETHER_JCODE_TELEMETRY` | unset | Set to `1` to keep Jcode telemetry enabled; by default Aether sets `JCODE_NO_TELEMETRY=1` |
| `AETHER_MODEL_PRICES` | unset | JSON prices in USD per 1M tokens per model; usage cost is `null` when unset (never invented) |
| `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_PRIVATE_KEY_PATH` | unset | Optional GitHub App auth for installation tokens instead of a long-lived PAT |
| `GITHUB_WEBHOOK_SECRET` | unset | HMAC secret for `POST /api/github/webhook`; webhook returns 503 until configured |
| `AETHER_TERMINAL_RUNTIME` | `disabled` | `disabled`, `auto`, `docker` or `podman` for the optional sandboxed terminal console |
| `AETHER_TERMINAL_IMAGE`, `AETHER_TERMINAL_WRITABLE`, `AETHER_TERMINAL_NETWORK`, `AETHER_TERMINAL_MEMORY_MB`, `AETHER_TERMINAL_CPUS`, `AETHER_TERMINAL_PIDS`, `AETHER_TERMINAL_TIMEOUT_MS`, `AETHER_TERMINAL_OUTPUT_BYTES` | image `node:22-bookworm-slim`, read-only workspace, network `none`, 256 MB, 0.5 CPU, 128 PIDs, 30 s, 256 KB | Terminal container sandbox limits; `AETHER_TERMINAL_WRITABLE=1` opts into a writable workspace mount (bypasses per-path write ACL inside that user's container) |

## Multi-user / VPS mode

Default mode stays single-user and unauthenticated. To run the multi-user logic layer locally:

```bash
cd /d C:\Users\user\jcode-alt-ui
set AETHER_MULTI_USER=1
set AETHER_ADMIN_USER=admin
set AETHER_ADMIN_PASSWORD=replace-with-a-long-password
set GITHUB_TOKEN=ghp_your_token
node server.mjs
# open http://127.0.0.1:8787
```

On a Linux VPS behind Nginx + HTTPS, follow `deploy/README.md` (`deploy/aether.service`, `deploy/nginx-aether.conf`, `deploy/aether.env.example`).

Flow: admin creates users and projects (`owner/repo`), grants folder globs such as `src/auth/**`; a developer opens a project to get a private workspace copy, edits through Jcode, submits a change request, and the admin reviews the immutable diff and approves it. Only then can the admin push, which creates branch `aether/<user>/<cr-id>` and a pull request through the GitHub REST API. No `git` binary is used.

Path ACL and review are enforced by the Aether API. Jcode's `bash` tool still runs as the Aether service user; hard OS isolation (one container/OS user per developer) is a separate infrastructure step. See `docs/platforms.md` and `docs/jcode-notes.md` for the reference platforms, verified Jcode flags and what Aether borrows.

## Files

- `server.mjs` - HTTP gateway, JSON-RPC client for `jcode acp`, SSE fan-out, session index in `data/sessions.json`
- `terminal-runtime.mjs` - optional Docker/Podman sandboxed command-console runtime (unit-tested, zero dependencies)
- `public/index.html` - layout
- `public/style.css` - visual system and themes
- `public/styles/` - token, base, layout, component and view CSS layers
- `public/app.js` - ACP event reducer, Markdown renderer, UI state and interactions
- `deploy/` - VPS systemd unit, Nginx config, env example and install guide
- `docs/ui/` - frontend audit, design system, architecture, changelog, accessibility, performance, security and test reports
- `docs/ui-ux-plan.md` and `docs/ui-ux-enterprise-contract.md` - approved redesign plan and backend/frontend integration contract
- `docs/backend-optionc-implementation.md` - Option C backend endpoint and verification report
- `tests/test-terminal-runtime.mjs` - zero-dependency terminal runtime unit tests (`node tests/test-terminal-runtime.mjs`)
- `docs/workspace-api.md` - workspace endpoints, clone stream format and UI element contract
- `docs/multiuser-api.md` - multi-user storage, auth, ACL, change request, GitHub push and UI contract
- `docs/platforms.md` - reference platforms and Aether's differentiators
- `docs/jcode-notes.md` - verified Jcode 1.10 runtime notes, hardening flags and isolation guidance
- `docs/enterprise-gap.md` - 24-section enterprise plan vs what is implemented now
- `deploy/` - systemd unit, Nginx config, env example and VPS install guide

## Notes

- Aether drives the user's Jcode daemon, so sessions created here are visible to Jcode and vice versa. The sidebar index (`data/sessions.json`) is only Aether's local list; forgetting a session does not delete the Jcode transcript.
- History comes from the Jcode session JSON (the same source the TUI uses), so reloaded sessions keep tool cards, tool output, images and token usage, and reasoning according to `display.reasoning_display` (Jcode's `current` mode hides persisted reasoning, `full` shows it). ACP's plain-text `session/load` replay is only a fallback when no session file exists yet.
- Provider authentication stays with Jcode (`jcode login`, `jcode auth status`). Aether only renders whatever the runtime reports, including provider errors.
- GitHub clones download the repository zip from codeload.github.com and extract it in Node, so they do not depend on a local `git` install. Private repositories need `GITHUB_TOKEN`; branch names and `owner/repo` or full GitHub URLs are accepted.
- Jcode is MIT licensed. Aether keeps the Jcode name only as a factual integration reference.
- Multi-user state is JSON under `AETHER_DATA_DIR` with atomic writes; back up that directory. See `deploy/README.md`.
