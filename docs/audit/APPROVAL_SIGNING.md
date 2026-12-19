# Signed and Expiring Change Approvals

## Purpose

Admin approval of a change request is now bound to an expiry timestamp and, when a signing key is configured, an HMAC-SHA256 signature. This prevents stale approvals from being used indefinitely, copied across change requests, or silently edited after approval.

## Approval record

On `POST /api/change-requests/:id/approve` the server records:

```json
{
  "changeRequestId": "<cr id>",
  "approvedBy": "<user id>",
  "approvedByUsername": "admin",
  "approvedAt": 1766000000000,
  "expiresAt": 1766086400000,
  "diffHash": "<snapshot diff hash>",
  "validationReportHash": "<report hash or null>",
  "signatureAlgorithm": "HMAC-SHA256",
  "signature": "<64-hex mac or null>"
}
```

The signature covers `{ v: 1, changeRequestId, approvedBy, approvedByUsername, approvedAt, expiresAt, diffHash, validationReportHash }` using canonical JSON (`stableStringify`). When no signing key is available, `signatureAlgorithm` and `signature` are `null` and push skips signature verification for backward compatibility.

## Configuration

- `AETHER_APPROVAL_SIGNING_KEY`: explicit HMAC key.
- Fallback order: `AETHER_AUDIT_ANCHOR_KEY`, then `AETHER_ENCRYPTION_KEY`.
- `AETHER_APPROVAL_TTL_MS`: approval lifetime in milliseconds; default 24 hours; values below 60 seconds or invalid values fall back to the default.

## Push verification

`POST /api/change-requests/:id/push` verifies, before calling GitHub:

1. Snapshot integrity and validation report hash (existing checks).
2. Approval binding (`diffHash` and `validationReportHash` match the change request).
3. Approval expiry (`now >= expiresAt` returns `409 { error: "Change approval has expired", code: "APPROVAL_EXPIRED" }`).
4. Approval signature when present (`409 { error: "Approval signature is invalid", code: "APPROVAL_SIGNATURE_INVALID" }` if the key is missing or the MAC does not verify).

The `change.approve` audit detail adds `approvalExpiresAt` and `approvalSigned`. UI error translations are in `SERVER_ERROR_AZ`.

## Tests

- `tests/test-v02-approval-signature.mjs`: 4/4 (TTL resolution/minimum, key precedence, signature binding/tamper cases, expiry boundary).
- `tests/test-v02-validation-pipeline.mjs`: 4/4; approval now asserts `expiresAt > approvedAt`, `HMAC-SHA256` algorithm, signature format and successful verification before push.
- `tests/test-localization-az.mjs`: 7/7 (95 static backend errors, 114 map entries).
- Regressions: `data/test-optionc-api.mjs` 28/28, `data/test-multiuser-api.mjs` 41/41, `data/test-optionc-ui.mjs` 50/50.

## Limits / remaining work

- HMAC is symmetric: any holder of the signing key can forge approvals. Asymmetric reviewer signatures or an append-only approval log are still absent.
- Approvals are still stored as mutable fields on the change request JSON; signature + expiry detect edits, but the record itself is not append-only.
- After approval expires or a push fails, there is no dedicated re-approval endpoint for `approved`/`push_failed` change requests; a new change request is required.
- Existing approvals created before this change have no `expiresAt`/`signature` and remain accepted for compatibility.
- No UI display of approval expiry/signature status yet.
