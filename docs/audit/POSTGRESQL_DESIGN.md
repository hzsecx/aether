# Aether v0.2 PostgreSQL schema and migration design (FAZ 03)

Status: schema and JSON exporter implemented, **not executed against PostgreSQL**. This host has no PostgreSQL server or `psql`, and the Aether runtime still uses JSON files under `AETHER_DATA_DIR`.

Artifacts:

- `deploy/postgres/schema.sql`: target schema for v0.2.
- `deploy/postgres/README.md`: operator runbook and rollback checklist.
- `tools/postgres-export.mjs`: zero-dependency JSON to SQL exporter.
- `tests/test-v02-postgres-export.mjs`: 5 checks (SQL helpers, mapping/counts, schema inclusion, warnings, CLI output).

## Design decisions

1. **Text identities.** The application uses UUID strings, but legacy mode also stores `local` and tests may use non-UUID fixture ids. Text primary keys preserve exact identity values during migration; a later migration can cast to `uuid` after validation.
2. **Timestamps.** JSON epoch milliseconds become `timestamptz` via `to_timestamp(ms / 1000.0)`. Missing or non-finite timestamps become `NULL`; `audit_log.at` and `security_events.at` are required and default to the epoch if missing.
3. **Raw fidelity column.** Every domain table keeps a `raw jsonb` copy of the source document alongside typed columns. This lets the migration finish before every historical extra field is modeled, and allows verification against the original JSON. New writes should use typed columns; `raw` is not a substitute for schema evolution.
4. **Idempotent export.** The exporter emits `INSERT ... ON CONFLICT (key) DO NOTHING` inside one transaction, so rerunning migration does not duplicate rows. It is a one-way cutover helper, not a dual-write sync mechanism.
5. **Secrets stay encrypted.** `users.mfa_secret_encrypted` stores the `aeg1:` AES-256-GCM envelope from `src/auth/secret-vault.mjs`; raw TOTP secrets never appear in the SQL export. Password hashes are scrypt strings. The SQL export itself contains credential material and must be written with mode `600` and deleted after migration.
6. **No extension dependency.** No `pgcrypto`, `uuid-ossp` or citext extension is required. Case-insensitive uniqueness uses `lower(...)` indexes.
7. **JSON file that are not migrated.** Jcode transcripts and sessions live under `JCODE_HOME` (and per-workspace runtime homes) and remain external. Change request snapshot patch files under `change-requests/` and workspace baseline manifests under `workspaces-meta/` remain file artifacts for now. `projects.baseDir`, `user_workspaces.baseline_file` and `user_workspaces.dir` keep host paths.

## JSON to table mapping

| JSON file | Table | Primary/conflict key | Notes |
| --- | --- | --- | --- |
| `users.json` | `users` | `id` | Unique `lower(username)` index; MFA envelope and limits typed; `raw` retained |
| `web-sessions.json` | `web_sessions` | `id` | Unique `token_hash`; FK `user_id` cascade |
| `projects.json` | `projects` | `id` | Unique `lower(owner), lower(repo)`; base SHA/dir columns |
| `permissions.json` | `permissions` | `(project_id, user_id)` | `paths` and `deny_paths` are `text[]`; FKs cascade |
| `user-workspaces.json` | `user_workspaces` | `id` | Unique `(project_id, user_id)`; workspace dir and baseline file as text |
| `change-requests.json` | `change_requests` | `id` | Status check constraint; `files` and `pushed` jsonb; PR state columns |
| `tasks.json` | `tasks` | `id` | Status and priority check constraints; labels `text[]` |
| `notifications.json` | `notifications` | `id` | User index on `(user_id, created_at DESC)` |
| `audit.json` | `audit_log` | `id` | Time/action/project indexes; hash chain not implemented |
| `security-events.json` | `security_events` | `id` | Time/type indexes |
| `usage.json` (`records`) | `usage_records` | `id` | Unique partial index on `ref`; cost nullable numeric |
| `sessions.json` | `session_meta` | `id` | Session metadata only; transcripts stay in Jcode homes |
| `webhook-deliveries.json` | `webhook_deliveries` | `id` | Delivery TTL cleanup uses `delivered_at` index |
| `settings.json` (`byUser`) | `user_settings` | `user_id` | Settings document in `data jsonb` |
| `settings.json` (`system`) | `system_settings` | `id` (always 1) | Announcement, default theme, updated time |
| `workspaces.json` | `recent_workspaces` | `path` | Recent workspace list |

## Export usage

```bash
# Write migration SQL (mode 600) and print row counts/warnings to stderr
node tools/postgres-export.mjs --data /var/lib/aether/data --out /root/aether-migration.sql

# Include the schema in one file for a fresh database
node tools/postgres-export.mjs --data /var/lib/aether/data --with-schema --out /root/aether-full.sql
```

The exporter skips rows without required ids, normalizes invalid enum values to safe defaults with warnings, and fails on malformed JSON instead of producing partial silent SQL.

## Target PostgreSQL migration runbook

1. Put Aether in maintenance mode (stop the server) so JSON files do not change during export; uncontrolled dual write is prohibited.
2. Back up `AETHER_DATA_DIR`, `AETHER_REPOS_DIR`, `AETHER_WORKSPACES_DIR`, `AETHER_USER_WORKSPACES_DIR` and the Jcode homes. Keep the backup until verification completes.
3. Create an empty PostgreSQL database with a dedicated least-privilege role and apply `deploy/postgres/schema.sql` (`psql -v ON_ERROR_STOP=1 -f deploy/postgres/schema.sql`).
4. Run the exporter to a mode `600` SQL file and inspect the row count JSON plus warnings.
5. Apply the migration SQL in a transaction (`psql -v ON_ERROR_STOP=1 -f migration.sql`). Re-running is safe because every insert uses `ON CONFLICT DO NOTHING`.
6. Verify counts per table against the exporter summary and the source JSON lengths. Compare key aggregates: user count, project count, permission count, change request status counts, usage totals per user/month, audit/security event counts.
7. Run read-only SQL smoke checks for foreign-key orphans and required enums. Keep the original JSON backups.
8. **Runtime cutover is not implemented yet.** The server still reads and writes JSON files. Switching `server.mjs` to PostgreSQL requires a storage adapter and a PostgreSQL client strategy compatible with the zero-dependency rule (this is an open design decision; Node has no built-in PostgreSQL driver). Do not point production writes at PostgreSQL until the adapter and cutover test exist.
9. Rollback during migration: drop and recreate the database, or leave the untouched JSON data dir in place and restart the current server. No production rollback has been tested against PostgreSQL because the database was unavailable on this host.

## Verification executed on this host

- `tests/test-v02-postgres-export.mjs`: 5/5 passed using temporary JSON fixtures and the CLI.
- Not executed: `psql`, schema application, actual inserts/constraints/indexes, count comparison against real data, rollback, or runtime reads from PostgreSQL. PostgreSQL is not installed on this Windows host.

## Remaining FAZ 03 work

- Live PostgreSQL migration dry run on a Linux host with `psql`; record actual row counts and constraint results.
- Storage adapter in the server with connection pooling, transactions and migration-aware reads/writes; decide the zero-dependency vs driver tradeoff explicitly.
- Move audit/security retention and hash chaining into database-friendly append-only design.
- Store change request snapshots and workspace baselines in object storage or PostgreSQL large objects; replace host path references.
- Multi-instance locking, SSE/event fanout and per-instance dedup (webhook deliveries, budget reservations, replay history) using PostgreSQL.
- Pin PostgreSQL minor version, TLS settings, backup/PITR procedure and access network rules in `deploy/`.
