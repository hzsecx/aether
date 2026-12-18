# Jcode runtime notes

This page records what we verified on the development host and what the shared architecture analysis recommends. It is not a security audit.

## Verified on this host

- `jcode --version` reports `jcode v1.10.0 (78c18a2a7)`.
- Aether talks to Jcode through the Agent Client Protocol adapter: `jcode --no-update --no-selfdev acp -C <workspace>`.
- Useful Jcode 1.10 flags confirmed with `jcode acp --help` / `jcode serve --help`:
  - `--no-selfdev` disables auto-detection of the Jcode repository and self-dev mode.
  - `--tools <list>`, `--disabled-tools <list>`, `--tool-profile <full|minimal|none>` control the model toolset.
  - `--socket <path>` points the client at an isolated daemon socket instead of the shared one.
  - `--no-update` and `JCODE_NO_AUTO_UPDATE=1` avoid surprise updates.
- `JCODE_NO_TELEMETRY=1` is honored by Jcode; `jcode telemetry status` reports `Usage telemetry: disabled` and `Opt-out source: environment`.
- Jcode keeps provider credentials, config, session metadata and telemetry state under `JCODE_HOME` (default `~/.jcode`). On a VPS, point `JCODE_HOME` at a dedicated directory such as `/var/lib/aether/jcode`.

## Hardening applied in Aether

`startAcp()` in `server.mjs` now:

- passes `--no-selfdev` unless `AETHER_ALLOW_SELFDEV=1` is set.
- sets `JCODE_NO_TELEMETRY=1` unless `AETHER_JCODE_TELEMETRY=1` opts back in.
- strips `GITHUB_TOKEN` and `AETHER_ADMIN_PASSWORD` from the child environment so the agent cannot read Aether's secrets.
- keeps `JCODE_NO_AUTO_UPDATE=1` and `JCODE_ACP_PROFILE=extended` for the raw `_jcode/server_event` stream.

These defaults are safe for a company deployment where developers should not be able to use Jcode self-dev mode or send usage telemetry.

## What the shared analysis recommends

The shared Jcode analysis (Rust workspace, Tokio, Ratatui, MIT) highlights:

- Jcode is a strong agent engine and should not be rewritten. Aether stays the authorization, isolation, review and GitHub layer.
- Swarm coordinates agents but is **not** a user-isolation boundary.
- Giving Jcode a working directory does not confine its `bash` tool to that directory. The analysis reports a 120 s default command timeout, a 30,000-character output cap, and background commands that may run without a timeout.
- Self-dev mode can rebuild and run Jcode itself; it should not be exposed to normal users.
- The official SDK documents that launching an instance is not a security sandbox and recommends containers or VMs for untrusted code.
- Recommended future architecture: one isolated Jcode runtime per user (rootless Podman container or separate OS user with its own `JCODE_HOME`, socket and filesystem), plus cgroups, network policy, a secret broker and a central Git service.

## Current boundary and next step

Aether's multi-user layer enforces path ACL, per-user workspace copies, change requests, admin approval and audit at the API level. Jcode's `bash` tool still runs as the `aether` service user, so a developer could read anything that user can read. The next hardening step is per-developer runtime isolation:

1. One container or OS user per developer, each running its own Aether + `jcode acp` with a private `JCODE_HOME` and `--socket`.
2. Mount only that developer's workspace and the Jcode binary/config into the runtime.
3. Keep the GitHub token and provider credentials outside the developer runtime (secret broker or admin-only Aether instance).
4. Apply CPU, memory and disk quotas, and block outbound network except model and GitHub endpoints as needed.

The existing project, workspace and change-request IDs in the JSON store can be reused when moving to per-user runtimes.

## Other integration options

- **Jcode Harness API / API Bridge**: the shared analysis describes sockets at `~/.jcode/jcode-api.sock` and `~/.jcode/jcode.sock` with `JCODE_API_SOCKET` / `JCODE_SOCKET` overrides. Aether currently uses ACP instead, which already gives streaming updates, tool cards, config options and session control.
- **Official TypeScript SDK** (`@1jehuang/jcode-sdk`): offers `launch()` (new isolated instance/state dir/socket) and `connect()` (existing daemon). It is an alternative for a future per-user runtime; it was not installed or tested here (npm registry access was unavailable on this host during review).
