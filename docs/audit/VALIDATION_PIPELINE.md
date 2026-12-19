# Aether v0.2 change validation pipeline (FAZ 05)

Status: **preflight only**. The zero-dependency preflight runs on change request submit and blocks failing checks. Static analysis, dependency scanning, unit/integration tests and build verification are reported as `skipped` because the isolated validation container runner is not implemented on this host.

Artifacts:

- `src/validation/preflight.mjs`: deterministic preflight engine and report hash.
- `server.mjs` change request submit integration.
- `tests/test-v02-validation-pipeline.mjs`: 4 checks (unit and API integration).

## Pipeline steps implemented

| Check id | Behavior | Blocking |
| --- | --- | --- |
| `snapshot_integrity` | Rejects unsafe/absolute/traversal/duplicate paths, malformed base64 values, empty snapshots and snapshot hash mismatch | Yes |
| `base_commit` | Verifies workspace base SHA against project base SHA; missing base is `skipped`, divergence is `warning` | No |
| `path_permission` | Fails when `diff.unauthorized` lists paths outside the user permission | Yes |
| `file_size` | Enforces 5 MiB per new file and 25 MiB total new content (overridable for tests/library use) | Yes |
| `protected_files` | Warns when `.github/workflows/`, `deploy/`, `Dockerfile`, `docker-compose*.yml`, `.env*`, `package.json` or `package-lock.json` change | No (warning) |
| `secret_scanning` | Scans added/modified text content for high-confidence secrets: private key blocks, AWS keys, GitHub/Slack/OpenAI/Google tokens; findings report path, line and rule id only, never the secret value | Yes |
| `static_analysis` | `skipped`: no zero-dependency static analyzer configured (Semgrep/ESLint are not bundled) | No |
| `dependency_analysis` | `skipped`: no dependency scanner configured (OSV/Trivy are not bundled) | No |
| `unit_tests`, `integration_tests`, `build_verification` | `skipped`: isolated validation container runner is not implemented | No |
| `review_readiness` | `passed` when no blocking check failed, otherwise `failed` | Derived |

Report shape (`meta.validation` on change requests and returned in the submit response):

```json
{
  "version": 1,
  "generatedAt": 1700000000000,
  "status": "passed",
  "ready": true,
  "blockingFailures": [],
  "summary": { "passed": 7, "failed": 0, "warning": 0, "skipped": 5 },
  "checks": [{ "id": "secret_scanning", "title": "Secret scanning", "status": "passed", "detail": "..." }],
  "reportHash": "sha256(canonical report without reportHash)"
}
```

When a blocking check fails, submit returns `422 { error: "Validation failed", code: "VALIDATION_FAILED", validation: <report> }`, writes an audit entry `change.validation_failed` (blocking check ids and report hash only), and does not create a change request or write a snapshot. Clean submissions return `201` with `validation` in the metadata and record `validation`/`validationReportHash` in the `change.submit` audit detail.

## UI display

- Admin review detail (`renderChangeDetail`) and the Changes view detail render `renderValidationSummary(validation)`: localized overall ready/blocked badge, passed/failed/warning/skipped counts, short report hash, and a collapsible list of checks with Azerbaijani labels and status badges. Secret findings list path, line and localized rule name only (no secret values). Raw server check details are intentionally not shown to keep the interface Azerbaijani; the full report remains available via API (`validation` on change requests).

## Design decisions

1. **Report hash and approval binding.** The report hash covers the report contents and is stored with the change request and audit entry. Approval verifies the snapshot diff hash and validation report hash, then records `cr.approval` including `changeRequestId`, `expiresAt` and (when a signing key is configured) `HMAC-SHA256` signature; `docs/audit/APPROVAL_SIGNING.md` documents the payload and keys. Push verifies snapshot hash, report hash, approval binding, expiry and signature before uploading; mismatches/expiry/invalid signature return `409` with codes `APPROVAL_EXPIRED` / `APPROVAL_SIGNATURE_INVALID` where applicable. Approvals remain mutable JSON fields even though edits are detectable.
2. **No secret echo.** Findings never contain the matched value; only path, line number, rule id and title. Static secret scanning is best-effort and cannot prove absence of secrets.
3. **Warnings do not block.** Protected file changes and stale workspace base commits are surfaced for reviewer attention rather than silently rejected, preserving existing approval workflows.
4. **Honest skipped checks.** Execution-dependent checks are explicit `skipped` entries with reasons; they are not reported as passed.
5. **Deterministic report.** With a fixed timestamp and inputs the report hash is stable; real submissions use server time.

## Remaining FAZ 05 work

- Run static analysis, dependency analysis, unit/integration tests and build inside an isolated, resource-limited validation container with no production credentials; use pinned Gitleaks/Semgrep/Trivy/OSV tools only after image and network policy work.
- Make approvals append-only with reviewer history and bind pushed commit and PR metadata to the approval record (signed + expiring HMAC approvals are implemented; see `APPROVAL_SIGNING.md`).
- Add a dedicated validation report endpoint/audit artifact if external consumers need full raw details outside the change request payload.
- Store validation reports as durable artifacts and include verification status in review/push flow; conflict management and revalidation after sync.
- Execute the pipeline on a Linux host with container runtime; live execution cannot be verified on this Windows host without Docker/Podman.
