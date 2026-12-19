# Signed Audit Checkpoints (Anchor)

## Purpose

Audit checkpoints anchor the current head of the hash-chained audit log with an HMAC-SHA256 signature stored in a separate file. They detect rollback/truncation and partial history rewrites that keep a valid local chain, as long as the anchor file and key are protected independently from the audit log.

## Configuration

- `AETHER_AUDIT_ANCHOR_KEY`: HMAC key for checkpoint signatures. When unset, `AETHER_ENCRYPTION_KEY` is used as a fallback; when neither is set, checkpoints are disabled and the system reports `checkpoint.configured = false`.
- `AETHER_AUDIT_ANCHOR_FILE`: checkpoint file path. Defaults to `<AETHER_DATA_DIR>/audit-checkpoints.json`. Point it to a separate volume/path to protect it from data-directory deletion or tampering.
- No environment variable is required to enable verification if the fallback key exists.

## Checkpoint format

Each record is signed over a canonical payload:

```json
{
  "v": 1,
  "seq": 12,
  "headHash": "<64-hex audit hash at seq>",
  "length": 12,
  "at": 1766000000000,
  "mac": "<64-hex HMAC-SHA256>"
}
```

The file stores `{ "version": 1, "checkpoints": [...] }` and keeps at most 1000 records (oldest dropped first).

## Verification behavior

`verifyAuditCheckpoints` returns a structured status included in `GET /api/audit/verify` under `checkpoint`:

- `configured`: whether a signing key is available.
- `ok`, `anchored`, `count`, `verified`: anchor status.
- `latest`: latest signed checkpoint metadata.
- `chainAheadBy`: number of newer audit entries after the latest checkpoint.
- Failure reasons: `checkpoint_file_invalid`, `checkpoint_mac_invalid`, `checkpoint_sequence_invalid`, `audit_chain_invalid`, `chain_rollback`, `checkpoint_entry_missing`, `checkpoint_head_mismatch`.

At boot, after audit chain migration/verification, the server verifies checkpoints against the loaded log. If verification fails it logs a warning and never rewrites the anchor file. If no checkpoint exists and the chain has entries, the server creates the first checkpoint. This is repeated only at boot unless an admin explicitly creates one.

## API

- `GET /api/audit/verify` (admin): existing chain verification response plus `checkpoint`.
- `POST /api/audit/checkpoint` (admin): verifies the chain and existing checkpoints, records audit action `audit.checkpoint`, then appends a signed checkpoint for the current head. Returns `{ ok, appended, count, checkpoint, chain }`. Errors: `503 { error: "Audit anchor key is not configured" }` when no key, `409 { error: "Audit checkpoint verification failed", code: "AUDIT_CHECKPOINT_INVALID", reason }` on chain/checkpoint mismatch, `409 { error: "Audit chain verification failed", code: "AUDIT_CHAIN_INVALID", reason }` when the chain is invalid.

## UI

- Admin Audit toolbar adds `#admin-audit-checkpoint-btn` ("Anchor yarat") and extends `#admin-audit-verify-status` with anchor status/reasons via `auditAnchorReasonLabel`.

## Tests

- `tests/test-v02-audit-checkpoints.mjs`: 3/3
  1. Key resolution, deterministic MAC, key mismatch, tampered MAC, sequence invalid, rollback, head mismatch, idempotent append, missing file handling.
  2. API creates/verifies a signed anchor file outside the data directory; audit action recorded.
  3. Truncated log after restart reports `chain_rollback`, rejects new checkpoint with `409 AUDIT_CHECKPOINT_INVALID`, leaves the anchor file unchanged; tampered anchor MAC reports `checkpoint_mac_invalid`.
- Browser `tests/test-v02-audit-checkpoint-ui.mjs`: 1/1 (Admin Audit verify unanchored state, create anchor, verify anchored status; no browser errors).
- Regressions: `tests/test-localization-az.mjs` 7/7 (112 map entries), `tests/test-v02-audit-chain.mjs` 3/3, `data/test-optionc-api.mjs` 28/28, `data/test-optionc-ui.mjs` 50/50.

## Limits / remaining work

- HMAC uses a shared key; a host attacker who obtains `AETHER_AUDIT_ANCHOR_KEY` (or the fallback encryption key) can forge checkpoints. True external anchoring (remote log sink, transparency log, separate credential) is still required.
- Deleting the anchor file before boot is not detectable locally: with no checkpoints present, the server creates a new first checkpoint. The anchor file must live on a protected/separate path for rollback protection.
- Checkpoints are not created automatically after every audit entry; new entries after the latest checkpoint show as `chainAheadBy` until an admin runs `POST /api/audit/checkpoint` or the server restarts.
- Retention trimming can eventually remove the entry referenced by the latest checkpoint if no new checkpoint is created; that produces `checkpoint_entry_missing`.
- No UI auto-refresh or badge when anchor verification fails at boot; only warning logs and on-demand verify status.
