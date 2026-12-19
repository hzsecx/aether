# PostgreSQL migration runbook (FAZ 03 draft)

This directory holds the target schema. The runtime has **not** been switched to PostgreSQL, and the migration was **not** executed on this Windows host (no PostgreSQL/psql available).

Files:

- `schema.sql`: tables, constraints and indexes. Safe to re-apply (`CREATE ... IF NOT EXISTS`).
- `../tools/postgres-export.mjs`: converts `AETHER_DATA_DIR` JSON files into idempotent SQL inserts.

## Steps on a Linux host with PostgreSQL

```bash
# 1. Stop Aether so JSON files stop changing. Back up all data and Jcode homes first.
sudo systemctl stop aether
sudo tar -C /var/lib/aether -czf /root/aether-backup-$(date +%F).tgz .

# 2. Create database and least-privilege role (example).
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE aether LOGIN PASSWORD 'replace-with-strong-password';
CREATE DATABASE aether OWNER aether;
SQL

# 3. Apply schema.
psql "postgresql://aether@/aether?host=/var/run/postgresql" -v ON_ERROR_STOP=1 \
  -f deploy/postgres/schema.sql

# 4. Export JSON to SQL (mode 600; contains password hashes and encrypted MFA secrets).
node tools/postgres-export.mjs --data /var/lib/aether/data --out /root/aether-migration.sql

# 5. Apply inserts in a transaction. Re-running is safe (ON CONFLICT DO NOTHING).
psql "postgresql://aether@/aether?host=/var/run/postgresql" -v ON_ERROR_STOP=1 \
  -f /root/aether-migration.sql

# 6. Verify counts against the exporter summary and smoke-check reads.
psql "postgresql://aether@/aether?host=/var/run/postgresql" -c \
  "SELECT 'users' t, count(*) FROM users UNION ALL SELECT 'projects', count(*) FROM projects UNION ALL SELECT 'change_requests', count(*) FROM change_requests;"
```

## Verification checklist

- Compare table counts with the JSON summary printed by `node tools/postgres-export.mjs`.
- Check `change_requests.status` and `tasks.status/priority` distributions.
- Check usage totals per user/month against `GET /api/usage` values from the JSON backup.
- Check: `SELECT count(*) FROM permissions WHERE project_id NOT IN (SELECT id FROM projects);` should be 0.

## Rollback

- Before runtime cutover, discard the database and keep using the untouched JSON data directory.
- After migration, keep `/root/aether-backup-*.tgz` and the Jcode homes until the new store is verified.
- Runtime cutover (server storage adapter) is not implemented; do not run both JSON and PostgreSQL writes in production.

Delete `/root/aether-migration.sql` after verification because it contains credential material.
