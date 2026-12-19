// Zero-dependency JSON to PostgreSQL migration exporter for Aether (FAZ 03).
// Produces idempotent INSERT ... ON CONFLICT DO NOTHING statements wrapped in
// a transaction. It does not connect to PostgreSQL; execution requires a live
// database and psql (or another SQL runner) on the target host.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SCHEMA = path.join(ROOT, "deploy", "postgres", "schema.sql");

function cleanString(value) {
  return String(value ?? "").replace(/\u0000/g, "");
}

export function sqlString(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${cleanString(value).replace(/'/g, "''")}'`;
}

export function sqlBool(value) {
  return value === true ? "TRUE" : "FALSE";
}

export function sqlNumber(value) {
  if (value === null || value === undefined || value === "") return "NULL";
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : "NULL";
}

export function sqlInt(value) {
  if (value === null || value === undefined || value === "") return "NULL";
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.trunc(n)) : "NULL";
}

export function sqlJson(value) {
  if (value === undefined) return "NULL";
  const normalized = value === null ? null : value;
  return `${sqlString(JSON.stringify(normalized))}::jsonb`;
}

export function sqlArray(value) {
  if (!Array.isArray(value) || value.length === 0) return "'{}'::text[]";
  return `ARRAY[${value.map((item) => sqlString(item)).join(", ")}]::text[]`;
}

export function sqlTimestamp(value) {
  if (value === null || value === undefined || value === "") return "NULL";
  let ms = null;
  if (typeof value === "number" && Number.isFinite(value)) ms = value;
  else if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) ms = parsed;
  }
  if (ms === null) return "NULL";
  return `to_timestamp(${Math.trunc(ms)} / 1000.0)`;
}

function readJsonFile(file, fallback, warnings) {
  if (!fs.existsSync(file)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed == null ? fallback : parsed;
  } catch (error) {
    throw new Error(`Postgres export: invalid JSON in ${file}: ${error.message}`);
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function enumValue(value, allowed, fallback, table, warnings) {
  if (allowed.includes(value)) return value;
  warnings.push(`${table}: invalid enum value ${JSON.stringify(value)}, using ${fallback}`);
  return fallback;
}

function insertStatement(table, columns, rows, conflictTarget) {
  if (!rows.length) return "";
  const values = rows
    .map((row) => `  (${row.map((v) => (v === undefined ? "NULL" : v)).join(", ")})`)
    .join(",\n");
  return `INSERT INTO ${table} (${columns.join(", ")})\nVALUES\n${values}\nON CONFLICT (${conflictTarget}) DO NOTHING;\n`;
}

function rowTime(row, fields) {
  for (const field of fields) {
    if (row && row[field] !== undefined) return row[field];
  }
  return null;
}

export function exportPostgresMigration({ dataDir, includeSchema = false } = {}) {
  if (!dataDir) throw new Error("Postgres export: dataDir is required");
  const dir = path.resolve(dataDir);
  const warnings = [];
  const counts = {};
  const statements = [];

  const users = asArray(readJsonFile(path.join(dir, "users.json"), [], warnings));
  const userRows = [];
  for (const row of users) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("users: skipped row without id");
      continue;
    }
    userRows.push([
      sqlString(row.id),
      sqlString(row.username ?? ""),
      sqlString(row.passwordHash ?? ""),
      sqlString(enumValue(row.role, ["admin", "developer"], "developer", "users", warnings)),
      sqlBool(row.active !== false),
      sqlBool(row.mfaEnabled === true),
      row.mfaSecret ? sqlString(row.mfaSecret) : "NULL",
      sqlInt(row.mfaLastStep ?? 0),
      sqlInt(row.aiMonthlyTokenLimit),
      sqlNumber(row.aiMonthlyCostLimit),
      sqlTimestamp(row.lastLoginAt),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.users = userRows.length;
  statements.push(
    insertStatement(
      "users",
      [
        "id",
        "username",
        "password_hash",
        "role",
        "active",
        "mfa_enabled",
        "mfa_secret_encrypted",
        "mfa_last_step",
        "ai_monthly_token_limit",
        "ai_monthly_cost_limit",
        "last_login_at",
        "created_at",
        "updated_at",
        "raw",
      ],
      userRows,
      "id",
    ),
  );

  const projects = asArray(readJsonFile(path.join(dir, "projects.json"), [], warnings));
  const projectRows = [];
  for (const row of projects) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("projects: skipped row without id");
      continue;
    }
    projectRows.push([
      sqlString(row.id),
      sqlString(row.name ?? row.repo ?? row.id),
      sqlString(row.repoUrl ?? ""),
      sqlString(row.owner ?? ""),
      sqlString(row.repo ?? ""),
      sqlString(row.defaultBranch ?? row.branch ?? "main"),
      sqlString(row.baseSha ?? ""),
      sqlString(row.baseDir ?? ""),
      row.createdBy ? sqlString(row.createdBy) : "NULL",
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.projects = projectRows.length;
  statements.push(
    insertStatement(
      "projects",
      [
        "id",
        "name",
        "repo_url",
        "owner",
        "repo",
        "default_branch",
        "base_sha",
        "base_dir",
        "created_by",
        "created_at",
        "updated_at",
        "raw",
      ],
      projectRows,
      "id",
    ),
  );

  const webSessions = asArray(readJsonFile(path.join(dir, "web-sessions.json"), [], warnings));
  const sessionRows = [];
  for (const row of webSessions) {
    if (!row || typeof row !== "object" || !row.id || !row.userId || !row.tokenHash) {
      warnings.push("web_sessions: skipped row without id/userId/tokenHash");
      continue;
    }
    sessionRows.push([
      sqlString(row.id),
      sqlString(row.tokenHash),
      sqlString(row.userId),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.lastSeenAt),
      sqlTimestamp(row.expiresAt),
      row.ip ? sqlString(row.ip) : "NULL",
      row.userAgent ? sqlString(row.userAgent) : "NULL",
      sqlJson(row),
    ]);
  }
  counts.web_sessions = sessionRows.length;
  statements.push(
    insertStatement(
      "web_sessions",
      ["id", "token_hash", "user_id", "created_at", "last_seen_at", "expires_at", "ip", "user_agent", "raw"],
      sessionRows,
      "id",
    ),
  );

  const permissions = asArray(readJsonFile(path.join(dir, "permissions.json"), [], warnings));
  const permissionRows = [];
  for (const row of permissions) {
    if (!row || typeof row !== "object" || !row.projectId || !row.userId) {
      warnings.push("permissions: skipped row without projectId/userId");
      continue;
    }
    permissionRows.push([
      sqlString(row.projectId),
      sqlString(row.userId),
      sqlArray(Array.isArray(row.paths) ? row.paths : []),
      sqlArray(Array.isArray(row.denyPaths) ? row.denyPaths : []),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.permissions = permissionRows.length;
  statements.push(
    insertStatement(
      "permissions",
      ["project_id", "user_id", "paths", "deny_paths", "created_at", "updated_at", "raw"],
      permissionRows,
      "project_id, user_id",
    ),
  );

  const workspaces = asArray(readJsonFile(path.join(dir, "user-workspaces.json"), [], warnings));
  const workspaceRows = [];
  for (const row of workspaces) {
    if (!row || typeof row !== "object" || !row.id || !row.projectId || !row.userId) {
      warnings.push("user_workspaces: skipped row without id/projectId/userId");
      continue;
    }
    workspaceRows.push([
      sqlString(row.id),
      sqlString(row.projectId),
      sqlString(row.userId),
      sqlString(row.dir ?? ""),
      row.baseSha ? sqlString(row.baseSha) : "NULL",
      row.baselineFile ? sqlString(row.baselineFile) : "NULL",
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.user_workspaces = workspaceRows.length;
  statements.push(
    insertStatement(
      "user_workspaces",
      ["id", "project_id", "user_id", "dir", "base_sha", "baseline_file", "created_at", "updated_at", "raw"],
      workspaceRows,
      "id",
    ),
  );

  const changeRequests = asArray(readJsonFile(path.join(dir, "change-requests.json"), [], warnings));
  const changeRows = [];
  for (const row of changeRequests) {
    if (!row || typeof row !== "object" || !row.id || !row.projectId || !row.userId) {
      warnings.push("change_requests: skipped row without id/projectId/userId");
      continue;
    }
    changeRows.push([
      sqlString(row.id),
      sqlString(row.projectId),
      sqlString(row.userId),
      row.username ? sqlString(row.username) : "NULL",
      row.message === undefined || row.message === null ? "NULL" : sqlString(row.message),
      sqlString(
        enumValue(row.status, ["pending", "approved", "rejected", "pushed"], "pending", "change_requests", warnings),
      ),
      row.baseSha ? sqlString(row.baseSha) : "NULL",
      row.diffHash ? sqlString(row.diffHash) : "NULL",
      sqlJson(Array.isArray(row.files) ? row.files : []),
      sqlInt(row.additions ?? 0),
      sqlInt(row.deletions ?? 0),
      row.comment === undefined || row.comment === null ? "NULL" : sqlString(row.comment),
      row.reviewComment === undefined || row.reviewComment === null ? "NULL" : sqlString(row.reviewComment),
      row.reviewedBy ? sqlString(row.reviewedBy) : "NULL",
      sqlTimestamp(row.reviewedAt),
      row.pushed === undefined ? "NULL" : sqlJson(row.pushed),
      row.pushError ? sqlString(row.pushError) : "NULL",
      row.prState ? sqlString(row.prState) : "NULL",
      sqlBool(row.prMerged === true),
      sqlInt(row.prNumber),
      sqlTimestamp(row.prUpdatedAt),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.change_requests = changeRows.length;
  statements.push(
    insertStatement(
      "change_requests",
      [
        "id",
        "project_id",
        "user_id",
        "username",
        "message",
        "status",
        "base_sha",
        "diff_hash",
        "files",
        "additions",
        "deletions",
        "comment",
        "review_comment",
        "reviewed_by",
        "reviewed_at",
        "pushed",
        "push_error",
        "pr_state",
        "pr_merged",
        "pr_number",
        "pr_updated_at",
        "created_at",
        "updated_at",
        "raw",
      ],
      changeRows,
      "id",
    ),
  );

  const tasks = asArray(readJsonFile(path.join(dir, "tasks.json"), [], warnings));
  const taskRows = [];
  for (const row of tasks) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("tasks: skipped row without id");
      continue;
    }
    taskRows.push([
      sqlString(row.id),
      sqlString(row.title ?? ""),
      row.description === undefined || row.description === null ? "NULL" : sqlString(row.description),
      row.projectId ? sqlString(row.projectId) : "NULL",
      row.assigneeId ? sqlString(row.assigneeId) : "NULL",
      row.createdBy ? sqlString(row.createdBy) : "NULL",
      sqlString(
        enumValue(
          row.status,
          ["backlog", "todo", "in_progress", "review", "done", "cancelled"],
          "backlog",
          "tasks",
          warnings,
        ),
      ),
      sqlString(
        enumValue(row.priority, ["low", "medium", "high", "urgent"], "medium", "tasks", warnings),
      ),
      row.dueDate === undefined || row.dueDate === null ? "NULL" : sqlString(row.dueDate),
      sqlArray(Array.isArray(row.labels) ? row.labels : []),
      sqlInt(row.aiTokenBudget),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlTimestamp(row.completedAt),
      sqlJson(row),
    ]);
  }
  counts.tasks = taskRows.length;
  statements.push(
    insertStatement(
      "tasks",
      [
        "id",
        "title",
        "description",
        "project_id",
        "assignee_id",
        "created_by",
        "status",
        "priority",
        "due_date",
        "labels",
        "ai_token_budget",
        "created_at",
        "updated_at",
        "completed_at",
        "raw",
      ],
      taskRows,
      "id",
    ),
  );

  const notifications = asArray(readJsonFile(path.join(dir, "notifications.json"), [], warnings));
  const notificationRows = [];
  for (const row of notifications) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("notifications: skipped row without id");
      continue;
    }
    notificationRows.push([
      sqlString(row.id),
      row.userId ? sqlString(row.userId) : "NULL",
      sqlString(row.type ?? "notice"),
      sqlString(row.title ?? ""),
      sqlString(row.body ?? ""),
      sqlString(enumValue(row.level, ["info", "success", "warning", "error"], "info", "notifications", warnings)),
      row.link === undefined || row.link === null ? "NULL" : sqlString(row.link),
      sqlBool(row.read === true),
      sqlTimestamp(row.createdAt),
      row.meta === undefined ? "NULL" : sqlJson(row.meta),
      sqlJson(row),
    ]);
  }
  counts.notifications = notificationRows.length;
  statements.push(
    insertStatement(
      "notifications",
      ["id", "user_id", "type", "title", "body", "level", "link", "read", "created_at", "meta", "raw"],
      notificationRows,
      "id",
    ),
  );

  const audit = asArray(readJsonFile(path.join(dir, "audit.json"), [], warnings));
  const auditRows = [];
  for (const row of audit) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("audit_log: skipped row without id");
      continue;
    }
    auditRows.push([
      sqlString(row.id),
      sqlTimestamp(rowTime(row, ["at", "createdAt", "updatedAt"]) ?? 0),
      row.actorId ? sqlString(row.actorId) : "NULL",
      row.actorUsername ? sqlString(row.actorUsername) : "NULL",
      sqlString(row.action ?? "unknown"),
      row.projectId ? sqlString(row.projectId) : "NULL",
      row.targetId ? sqlString(row.targetId) : "NULL",
      row.detail === undefined ? "NULL" : sqlJson(row.detail),
      row.ip ? sqlString(row.ip) : "NULL",
      sqlJson(row),
    ]);
  }
  counts.audit_log = auditRows.length;
  statements.push(
    insertStatement(
      "audit_log",
      ["id", "at", "actor_id", "actor_username", "action", "project_id", "target_id", "detail", "ip", "raw"],
      auditRows,
      "id",
    ),
  );

  const securityEvents = asArray(readJsonFile(path.join(dir, "security-events.json"), [], warnings));
  const securityRows = [];
  for (const row of securityEvents) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("security_events: skipped row without id");
      continue;
    }
    securityRows.push([
      sqlString(row.id),
      sqlTimestamp(rowTime(row, ["at", "createdAt"]) ?? 0),
      sqlString(row.type ?? "unknown"),
      sqlString(row.severity ?? "info"),
      row.userId ? sqlString(row.userId) : "NULL",
      row.username ? sqlString(row.username) : "NULL",
      row.ip ? sqlString(row.ip) : "NULL",
      row.userAgent ? sqlString(row.userAgent) : "NULL",
      row.detail === undefined ? "NULL" : sqlJson(row.detail),
      sqlJson(row),
    ]);
  }
  counts.security_events = securityRows.length;
  statements.push(
    insertStatement(
      "security_events",
      ["id", "at", "type", "severity", "user_id", "username", "ip", "user_agent", "detail", "raw"],
      securityRows,
      "id",
    ),
  );

  const usageFile = readJsonFile(path.join(dir, "usage.json"), { records: [] }, warnings);
  const usageRecords = Array.isArray(usageFile) ? usageFile : asArray(usageFile.records);
  const usageRows = [];
  for (const row of usageRecords) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("usage_records: skipped row without id");
      continue;
    }
    usageRows.push([
      sqlString(row.id),
      sqlTimestamp(rowTime(row, ["at", "createdAt"]) ?? 0),
      row.userId ? sqlString(row.userId) : "NULL",
      row.sessionId ? sqlString(row.sessionId) : "NULL",
      row.model ? sqlString(row.model) : "NULL",
      sqlInt(row.inputTokens ?? 0),
      sqlInt(row.outputTokens ?? 0),
      sqlInt(row.cachedReadTokens ?? 0),
      sqlInt(row.cachedWriteTokens ?? 0),
      sqlInt(row.elapsedMs ?? 0),
      sqlNumber(row.costUsd),
      row.ref ? sqlString(row.ref) : "NULL",
      sqlJson(row),
    ]);
  }
  counts.usage_records = usageRows.length;
  statements.push(
    insertStatement(
      "usage_records",
      [
        "id",
        "at",
        "user_id",
        "session_id",
        "model",
        "input_tokens",
        "output_tokens",
        "cached_read_tokens",
        "cached_write_tokens",
        "elapsed_ms",
        "cost_usd",
        "ref",
        "raw",
      ],
      usageRows,
      "id",
    ),
  );

  const sessionsMeta = asArray(readJsonFile(path.join(dir, "sessions.json"), [], warnings));
  const sessionMetaRows = [];
  for (const row of sessionsMeta) {
    if (!row || typeof row !== "object" || !row.id) {
      warnings.push("session_meta: skipped row without id");
      continue;
    }
    sessionMetaRows.push([
      sqlString(row.id),
      row.title ? sqlString(row.title) : "NULL",
      row.cwd ? sqlString(row.cwd) : "NULL",
      row.ownerId ? sqlString(row.ownerId) : "NULL",
      row.projectId ? sqlString(row.projectId) : "NULL",
      row.jcodeHome ? sqlString(row.jcodeHome) : "NULL",
      sqlInt(row.contextSize),
      sqlTimestamp(row.createdAt),
      sqlTimestamp(row.updatedAt),
      sqlJson(row),
    ]);
  }
  counts.session_meta = sessionMetaRows.length;
  statements.push(
    insertStatement(
      "session_meta",
      ["id", "title", "cwd", "owner_id", "project_id", "jcode_home", "context_size", "created_at", "updated_at", "raw"],
      sessionMetaRows,
      "id",
    ),
  );

  const deliveries = asArray(readJsonFile(path.join(dir, "webhook-deliveries.json"), [], warnings));
  const deliveryRows = [];
  for (const row of deliveries) {
    if (!row || typeof row !== "object" || !row.id) continue;
    deliveryRows.push([
      sqlString(row.id),
      row.event ? sqlString(row.event) : "NULL",
      sqlTimestamp(row.at ?? row.deliveredAt ?? Date.now()),
    ]);
  }
  counts.webhook_deliveries = deliveryRows.length;
  statements.push(
    insertStatement(
      "webhook_deliveries",
      ["id", "event", "delivered_at"],
      deliveryRows,
      "id",
    ),
  );

  const settingsStore = readJsonFile(path.join(dir, "settings.json"), { byUser: {}, system: {} }, warnings);
  const userSettingsRows = [];
  if (settingsStore && typeof settingsStore === "object" && settingsStore.byUser && typeof settingsStore.byUser === "object") {
    for (const [userId, data] of Object.entries(settingsStore.byUser)) {
      userSettingsRows.push([sqlString(userId), sqlJson(data ?? {}), "NULL"]);
    }
  }
  counts.user_settings = userSettingsRows.length;
  statements.push(
    insertStatement("user_settings", ["user_id", "data", "updated_at"], userSettingsRows, "user_id"),
  );

  const system = settingsStore && typeof settingsStore === "object" ? settingsStore.system : null;
  const systemRows = [];
  if (system && typeof system === "object") {
    systemRows.push([
      "1",
      sqlString(system.announcement ?? ""),
      sqlString(system.defaultTheme ?? "aether-dark"),
      sqlTimestamp(system.updatedAt),
    ]);
  }
  counts.system_settings = systemRows.length;
  statements.push(
    insertStatement(
      "system_settings",
      ["id", "announcement", "default_theme", "updated_at"],
      systemRows,
      "id",
    ),
  );

  const recentWorkspaces = asArray(readJsonFile(path.join(dir, "workspaces.json"), [], warnings));
  const recentRows = [];
  for (const row of recentWorkspaces) {
    if (typeof row === "string" && row.trim()) {
      recentRows.push([sqlString(row), sqlJson({ path: row }), "NULL"]);
    } else if (row && typeof row === "object" && typeof row.path === "string" && row.path.trim()) {
      recentRows.push([sqlString(row.path), sqlJson(row), sqlTimestamp(row.lastOpenedAt)]);
    }
  }
  counts.recent_workspaces = recentRows.length;
  statements.push(
    insertStatement(
      "recent_workspaces",
      ["path", "data", "last_opened_at"],
      recentRows,
      "path",
    ),
  );

  const schemaSql = includeSchema ? fs.readFileSync(DEFAULT_SCHEMA, "utf8") : "";
  const body = statements.filter(Boolean).join("\n");
  const header = [
    "-- Aether PostgreSQL migration export",
    `-- Source: ${dir}`,
    "-- Idempotent: INSERT ... ON CONFLICT DO NOTHING",
    "",
  ].join("\n");
  const transaction = `BEGIN;\nSET LOCAL statement_timeout = '60s';\n\n${body}\nCOMMIT;\n`;
  const sql = includeSchema ? `${schemaSql.trimEnd()}\n\n${header}${transaction}` : `${header}${transaction}`;
  return { sql, counts, warnings };
}

function parseArgs(argv) {
  const options = { dataDir: path.join(ROOT, "data"), out: null, includeSchema: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--data") options.dataDir = argv[++i];
    else if (arg === "--out") options.out = argv[++i];
    else if (arg === "--with-schema") options.includeSchema = true;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node tools/postgres-export.mjs [--data <dir>] [--out <file.sql>] [--with-schema]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = exportPostgresMigration({
    dataDir: options.dataDir,
    includeSchema: options.includeSchema,
  });
  if (options.out) {
    fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
    fs.writeFileSync(options.out, result.sql, { mode: 0o600 });
  } else {
    process.stdout.write(result.sql);
  }
  const summary = {
    dataDir: path.resolve(options.dataDir),
    out: options.out ? path.resolve(options.out) : null,
    counts: result.counts,
    warnings: result.warnings,
  };
  console.error(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(`Postgres export failed: ${error.message}`);
    process.exit(1);
  }
}
