# Aether v0.2 audit hash chain (FAZ 04)

Status: hash chaining implemented for the local JSON audit log. No external anchor, signing or durable append-only sink yet.

Artifacts:

- `src/audit/audit-chain.mjs`: `stableStringify`, `computeAuditHash`, `appendAuditEntry`, `verifyAuditChain`, `migrateAuditChain`, `AUDIT_GENESIS_HASH`.
- `server.mjs`: boot migration, chained `auditAction`, admin `GET /api/audit/verify`.
- `tests/test-v02-audit-chain.mjs`: 3 checks (unit, API, tamper-on-restart).

## Chain format

Each audit entry (newest-first in `data/audit.json`) stores:

```json
{
  "id": "uuid",
  "seq": 42,
  "at": 1700000000000,
  "actorId": "...",
  "actorUsername": "...",
  "action": "change.push",
  "projectId": "...",
  "targetId": "...",
  "detail": {},
  "ip": "127.0.0.1",
  "prevHash": "<sha256 of previous entry>",
  "hash": "<sha256 of canonical entry payload + prevHash>"
}
```

`hash = sha256(stableStringify({ seq, id, at, actorId, actorUsername, action, projectId, targetId, detail, ip, prevHash }))`. Object keys are sorted recursively so detail key order does not affect the hash.

## Verification

`GET /api/audit/verify` (admin only; admin MFA gate applies) returns:

- `{ ok: true, length, firstSeq, headSeq, headHash }` when the retained chain is contiguous and hashes match.
- `{ ok: false, length, brokenAt, entryId, reason, detail }` with reasons `invalid_entry`, `invalid_sequence`, `invalid_hash`, `invalid_prev_hash`, `hash_mismatch`, `prev_hash_mismatch` or `sequence_gap`.

Boot behavior: legacy audit logs without `seq`/`prevHash`/`hash` are migrated once and saved. If any entry already has chain fields, the chain is verified but never rewritten; a failed verification logs a warning and the admin endpoint reports the break. The server does not silently repair or truncate a tampered chain.

## Retention and limitations

- Audit retention trims the oldest entries at `AUDIT_LIMIT` (5000). The oldest retained entry keeps its `prevHash` pointing to the trimmed entry, so verification validates contiguity/hashes for the retained window and does not require `firstSeq === 1` or genesis prevHash. Prefix truncation by an attacker is therefore not directly detectable from the local file alone.
- Signed head checkpoints (`src/audit/audit-checkpoints.mjs`, `docs/audit/AUDIT_ANCHOR_CHECKPOINTS.md`) now anchor the head with HMAC-SHA256 in a separate file. This detects rollback and partial rewrites when the anchor file and key are protected independently; offline remote anchoring, per-entry signatures and write-once storage are still absent.
- `/api/audit` responses include `seq`, `prevHash`, `hash`; existing fields and filters are unchanged.
- The Audit tab has a `Zənciri yoxla` button and local status text showing either chain-valid details (records, seq range, head hash prefix) or the localized failure reason and entry id.
- Boot warning goes to stderr/console log only; it is not surfaced as a security event (adding an audit/security event during a broken chain would mutate the audited log).

## Remaining work

- Ship checkpoints to an off-host sink or transparency log (local signed checkpoints exist; deletion of the local anchor file before boot is not detectable).
- Sign entries or use append-only storage (PostgreSQL/object storage) with retention policy; move chain verification into database triggers/constraints.
- Add an operational alert/notification on boot verification failure (the UI button currently verifies on demand).
- Unify with security events/SSE audit trail and test tamper detection for trimmed prefixes with an external anchor.
