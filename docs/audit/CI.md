# Continuous Integration (GitHub Actions)

## Workflow

`.github/workflows/ci.yml` runs on `push` to `main`, every `pull_request`, and `workflow_dispatch`.

- `permissions: { contents: read }` only.
- Actions are pinned to verified commit SHAs with version comments:
  - `actions/checkout` `11bd71901bbe5b1630ceea73d27597364c9af683` (`v4.2.2`), `persist-credentials: false`
  - `actions/setup-node` `49933ea5288caeca8642d1e84afbd3f7d6820020` (`v4.4.0`), Node.js 24
- Concurrency group cancels stale runs per ref; job timeout is 30 minutes.
- No secrets are exposed, pull request code runs only in the unprivileged standard job, and there is no deployment workflow yet.
- Steps: syntax check (`node --check` on `server.mjs` plus all `.js`/`.mjs` under `public/`, `src/`, `tests/`, `tools/`, `scripts/`), then `node scripts/run-ci-tests.mjs`.

## Test runner

`scripts/run-ci-tests.mjs` discovers top-level `tests/test-*.mjs` files (sorted), excludes `*-ui.mjs` browser suites unless `--include-ui` is passed, and runs each in a child process with `AETHER_CI=1` and a per-file timeout (`AETHER_CI_TEST_TIMEOUT_MS`, default 180000).

- When the `jcode` binary is unavailable (typical on GitHub-hosted Ubuntu runners), the runner sets `AETHER_SKIP_ACP_BOOT=1` for child tests and skips `tests/test-v02-filesystem-api.mjs` (which specifically asserts isolated real ACP session runtimes). Skipped files are reported in the summary and do not fail the run.
- When `jcode` is present, all 28 non-UI test files run normally.
- For local simulation: `set AETHER_CI_FORCE_NO_JCODE=1` (PowerShell/cmd equivalent) forces the no-jcode branch.

`server.mjs` adds `AETHER_SKIP_ACP_BOOT=1` test/CI-only boot handling: it skips `acpManager.bootDefault()`, logs that ACP boot was skipped, broadcasts the existing `ready` event with no agent info, and leaves `childReady=false`. It must not be used in production; API/workspace tests that do not need an ACP process still run.

## Local verification result

Running the exact no-jcode branch (`AETHER_CI_FORCE_NO_JCODE=1`) on the Windows development host passed:

- `CI tests: 27/27 files passed in 126.7s (1 skipped: test-v02-filesystem-api.mjs)`
- With `jcode` present on the host: `CI tests: 28/28 files passed in 132.0s`.
- Covered: localization, TOTP, RFC vectors, secret vault/MFA vault, CSRF, proxy trust, filesystem policy/API, runtime policy, container driver unit tests, ACP manager, audit chain/checkpoints, step-up, recovery codes, password hashing/change, admin MFA, health endpoints, emergency controls (2 files), approval signatures, validation pipeline, webhook dedup, SSE replay, SSE integrity, budget reservations, PostgreSQL export tool, terminal runtime, and auth hardening.
- Browser/UI suites (`*-ui.mjs`, `data/test-optionc-ui.mjs`) still require Chrome and a `jcode` binary; they are excluded from CI and were validated separately locally (50/50 optionc-ui, 1/1 step-up UI, 1/1 audit checkpoint UI, 1/1 emergency UI).

## Limits / remaining work

- `data/` tests are still not tracked/moved into `tests/`; CI only runs the tracked `tests/` suite. Migration of Option C browser tests and mock GitHub fixtures into tracked paths is pending.
- CI has no separate lint, static analysis, secret scanning, dependency scanning, container image scan, or build verification step (zero npm dependencies, no bundled scanner binaries); the validation preflight secret scanner is not run over the repository in CI yet.
- No `security.yml`, `browser-tests.yml`, `container-tests.yml`, `migration-tests.yml`, or `release.yml` workflows; browser tests need Chrome setup and a jcode install on Linux, container tests need Podman/Docker, PostgreSQL tests need a service container.
- `test-v02-filesystem-api.mjs` is skipped on runners without `jcode`; installing a pinned jcode binary in CI would enable it.
- Workflow YAML has been authored and its runner command tested locally, but the GitHub-hosted Ubuntu job itself was not executed from this Windows host.
- `AETHER_SKIP_ACP_BOOT` must stay test-only; production readiness (`/health/ready`) does not currently fail solely because ACP boot was skipped (it checks storage/audit/anchor/MFA vault), so misuse would be an explicit operator error.
