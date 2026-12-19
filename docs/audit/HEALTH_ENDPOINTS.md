# Liveness and Readiness Endpoints

## Purpose

Operational probes distinguish a live process (`/health/live`) from one that can serve safely (`/health/ready`). Readiness uses real state only: data directory writability, audit chain verification, signed audit anchor status when configured, and MFA vault configuration when admin MFA is required in multi-user mode.

## Endpoints

### `GET /health/live`

Always `200` while the HTTP server responds:

```json
{ "ok": true, "status": "ok", "uptimeSeconds": 123, "timestamp": 1766000000000 }
```

No filesystem checks or authentication are performed beyond optional health-token gating.

### `GET /health/ready`

Builds checks:

- `storage_writable` (required): `fs.access` with `W_OK` on `AETHER_DATA_DIR`.
- `audit_chain` (required): `verifyAuditChain(auditLog)`; failures include `reason`.
- `audit_anchor` (required when a signing key is configured): verifies signed checkpoints; when no key is configured it is optional and `configured: false`.
- `mfa_vault` (required when multi-user plus admin MFA policy is active): checks `secretVault.isConfigured()`; otherwise optional with `configured` boolean.

Response `200` when all required checks pass, otherwise `503`:

```json
{
  "ok": true,
  "status": "ready",
  "timestamp": 1766000000000,
  "checks": [
    { "id": "storage_writable", "required": true, "ok": true },
    { "id": "audit_chain", "required": true, "ok": true },
    { "id": "audit_anchor", "required": false, "ok": true, "configured": false },
    { "id": "mfa_vault", "required": false, "ok": true, "configured": true }
  ]
}
```

## Access control

- `AETHER_HEALTH_TOKEN` set: both endpoints require matching `X-Aether-Health-Token` header or `Authorization: Bearer <token>` (constant-time compare). Missing/invalid returns `401 { error: "authentication required" }`. Authorized calls receive full readiness checks even without a user session.
- No token configured: unauthenticated callers receive only `{ ok, status, timestamp }` (no checks); authenticated admins receive full checks. The `/api/health` endpoint remains unchanged.

## Tests

- `tests/test-v02-health.mjs`: 4/4
  1. Helper unit tests: liveness, readiness aggregation with required/optional checks, minimal summary, writable directory success/failure.
  2. Public minimal readiness plus admin detailed checks.
  3. Tampered audit chain after restart yields `503 not_ready` publicly and `audit_chain.ok=false` for admin details.
  4. `AETHER_HEALTH_TOKEN` gating via header/Bearer and full checks output.

## Limits / remaining work

- Readiness does not probe external GitHub API, AI provider, or container runtime availability; those remain optional integrations and are reported elsewhere (`/api/runtime/status`, `/api/github/status`, derived system metrics).
- No Kubernetes/Docker HEALTHCHECK examples are shipped here (deployment files remain host-systemd/nginx oriented).
- Public unauthenticated readiness still reveals up/down state (minimal summary); set `AETHER_HEALTH_TOKEN` or restrict at the reverse proxy for stricter deployments.
- No caching; each readiness call re-verifies the local audit chain and anchor file (bounded by audit retention of 5000 entries).
