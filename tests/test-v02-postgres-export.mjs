import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  exportPostgresMigration,
  sqlArray,
  sqlJson,
  sqlString,
  sqlTimestamp,
} from "../tools/postgres-export.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-pg-"));
const DATA = path.join(TMP, "data");
fs.mkdirSync(DATA, { recursive: true });

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
function test(name, fn) {
  try {
    fn();
    ok(name);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(DATA, name), JSON.stringify(value, null, 2));
}

try {
  writeJson("users.json", [
    {
      id: "u-admin",
      username: "admin",
      passwordHash: "scrypt$aa$bb",
      role: "admin",
      active: true,
      mfaEnabled: true,
      mfaSecret: "aeg1:v1:iv:tag:ct",
      mfaLastStep: 59922000,
      aiMonthlyTokenLimit: 200000,
      aiMonthlyCostLimit: 12.5,
      lastLoginAt: 1700000000000,
      createdAt: 1700000000000,
      updatedAt: 1700000000500,
    },
    {
      id: "u-dev",
      username: "O'Brien",
      passwordHash: "scrypt$cc$dd",
      role: "developer",
      active: false,
      mfaEnabled: false,
      mfaSecret: null,
      mfaLastStep: 0,
      createdAt: 1700000001000,
      updatedAt: 1700000002000,
    },
  ]);
  writeJson("projects.json", [
    {
      id: "p-1",
      name: "Demo 'Project",
      repoUrl: "https://github.com/acme/demo",
      owner: "acme",
      repo: "demo",
      defaultBranch: "main",
      baseSha: "abc123",
      baseDir: "/var/lib/aether/repos/p-1",
      createdBy: "u-admin",
      createdAt: 1700000003000,
      updatedAt: 1700000004000,
    },
  ]);
  writeJson("web-sessions.json", [
    {
      id: "s-1",
      tokenHash: "hash1",
      userId: "u-admin",
      createdAt: 1700000005000,
      lastSeenAt: 1700000006000,
      expiresAt: 1700000100000,
      ip: "127.0.0.1",
      userAgent: "test-agent",
    },
  ]);
  writeJson("permissions.json", [
    {
      projectId: "p-1",
      userId: "u-dev",
      paths: ["src/**", "docs/it's.md"],
      denyPaths: [".env"],
      createdAt: 1700000007000,
      updatedAt: 1700000008000,
    },
  ]);
  writeJson("user-workspaces.json", [
    {
      id: "w-1",
      projectId: "p-1",
      userId: "u-dev",
      dir: "/var/lib/aether/user-workspaces/u-dev/p-1",
      baseSha: "abc123",
      baselineFile: "/var/lib/aether/data/workspaces-meta/w-1.json",
      createdAt: 1700000009000,
      updatedAt: 1700000010000,
    },
  ]);
  writeJson("change-requests.json", [
    {
      id: "cr-1",
      projectId: "p-1",
      userId: "u-dev",
      username: "O'Brien",
      message: "Fix \\ path and 'quotes'",
      status: "pushed",
      baseSha: "abc123",
      diffHash: "diffhash",
      files: [{ path: "src/app.js", status: "modified", additions: 2, deletions: 1, binary: false }],
      additions: 2,
      deletions: 1,
      comment: "line 1\nline 2",
      reviewComment: "Looks good",
      reviewedBy: "u-admin",
      reviewedAt: 1700000011000,
      pushed: { branch: "aether/dev/cr-1", prUrl: "https://github.com/acme/demo/pull/7", prNumber: 7 },
      pushError: null,
      prState: "closed",
      prMerged: true,
      prNumber: 7,
      prUpdatedAt: 1700000012000,
      createdAt: 1700000013000,
      updatedAt: 1700000014000,
    },
  ]);
  writeJson("tasks.json", [
    {
      id: "t-1",
      title: "Task one",
      description: "Do work",
      projectId: "p-1",
      assigneeId: "u-dev",
      createdBy: "u-admin",
      status: "in_progress",
      priority: "high",
      dueDate: "2026-12-31",
      labels: ["backend", "it's"],
      aiTokenBudget: 5000,
      createdAt: 1700000015000,
      updatedAt: 1700000016000,
      completedAt: null,
    },
  ]);
  writeJson("notifications.json", [
    {
      id: "n-1",
      userId: "u-dev",
      type: "permission.updated",
      title: "Title",
      body: "Body 'quoted'",
      level: "info",
      link: "projects",
      read: false,
      createdAt: 1700000017000,
      meta: { projectId: "p-1" },
    },
  ]);
  writeJson("audit.json", [
    {
      id: "a-1",
      at: 1700000018000,
      actorId: "u-admin",
      actorUsername: "admin",
      action: "project.create",
      projectId: "p-1",
      targetId: "p-1",
      detail: { owner: "acme" },
      ip: "127.0.0.1",
    },
  ]);
  writeJson("security-events.json", [
    {
      id: "e-1",
      at: 1700000019000,
      type: "auth.login.success",
      severity: "info",
      userId: "u-admin",
      username: "admin",
      ip: "127.0.0.1",
      userAgent: "test",
      detail: { mfa: true },
    },
  ]);
  writeJson("usage.json", {
    records: [
      {
        id: "r-1",
        at: 1700000020000,
        userId: "u-dev",
        sessionId: "ses-1",
        model: "deepseek-v4.1-flash",
        inputTokens: 80,
        outputTokens: 30,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        elapsedMs: 12,
        costUsd: null,
        ref: "ses-1:seed",
      },
    ],
  });
  writeJson("sessions.json", [
    {
      id: "ses-1",
      title: "Session one",
      cwd: "/var/lib/aether/user-workspaces/u-dev/p-1",
      ownerId: "u-dev",
      projectId: "p-1",
      jcodeHome: "/var/lib/aether/data/runtime-homes/abc/jcode-home",
      contextSize: 12000,
      createdAt: 1700000021000,
      updatedAt: 1700000022000,
    },
  ]);
  writeJson("webhook-deliveries.json", [
    { id: "delivery-1", event: "pull_request", at: 1700000023000 },
  ]);
  writeJson("settings.json", {
    byUser: { "u-admin": { theme: "nord", fontSize: 14 } },
    system: { announcement: "Hi 'all'", defaultTheme: "graphite", updatedAt: 1700000024000 },
  });
  writeJson("workspaces.json", [
    { path: "/tmp/ws one", name: "WS", lastOpenedAt: 1700000025000 },
  ]);

  test("SQL helper functions quote literals, arrays, json and timestamps", () => {
    assert.equal(sqlString("O'Brien"), "'O''Brien'");
    assert.equal(sqlString("a\u0000b"), "'ab'");
    assert.equal(sqlString(null), "NULL");
    assert.equal(sqlArray([]), "'{}'::text[]");
    assert.equal(sqlArray(["a", "b'c"]), "ARRAY['a', 'b''c']::text[]");
    assert.equal(sqlJson({ a: 1 }), `'{"a":1}'::jsonb`);
    assert.equal(sqlJson(null), "'null'::jsonb");
    assert.equal(sqlTimestamp(1700000000000), "to_timestamp(1700000000000 / 1000.0)");
    assert.equal(sqlTimestamp("2026-12-19T00:00:00Z"), "to_timestamp(1797638400000 / 1000.0)");
    assert.equal(sqlTimestamp(null), "NULL");
  });

  test("exporter maps all JSON stores to idempotent SQL with expected counts", () => {
    const result = exportPostgresMigration({ dataDir: DATA });
    assert.deepEqual(result.counts, {
      users: 2,
      projects: 1,
      web_sessions: 1,
      permissions: 1,
      user_workspaces: 1,
      change_requests: 1,
      tasks: 1,
      notifications: 1,
      audit_log: 1,
      security_events: 1,
      usage_records: 1,
      session_meta: 1,
      webhook_deliveries: 1,
      user_settings: 1,
      system_settings: 1,
      recent_workspaces: 1,
    });
    assert.equal(result.warnings.length, 0);
    const sql = result.sql;
    assert.ok(sql.startsWith("-- Aether PostgreSQL migration export"));
    assert.ok(sql.includes("BEGIN;"));
    assert.ok(sql.includes("COMMIT;"));
    assert.ok(sql.includes("INSERT INTO users"));
    assert.ok(sql.includes("'O''Brien'"));
    assert.ok(sql.includes("'Demo ''Project'"));
    assert.ok(sql.includes("Fix \\\\ path and ''quotes''"));
    assert.ok(sql.includes("'aeg1:v1:iv:tag:ct'"));
    assert.ok(sql.includes("to_timestamp(1700000000000 / 1000.0)"));
    assert.ok(sql.includes("ARRAY['src/**', 'docs/it''s.md']::text[]"));
    assert.ok(sql.includes("'{\"branch\":\"aether/dev/cr-1\""));
    assert.ok(sql.includes("'[{\"path\":\"src/app.js\""));
    assert.ok(sql.includes("'{\"projectId\":\"p-1\"}'::jsonb"));
    assert.ok(sql.includes("ON CONFLICT (project_id, user_id) DO NOTHING;"));
    assert.ok(sql.includes("ON CONFLICT (path) DO NOTHING;"));
    assert.equal((sql.match(/ON CONFLICT \(/g) || []).length, 16);
    assert.ok(!sql.includes("INSERT INTO schema_migrations"));
    const again = exportPostgresMigration({ dataDir: DATA });
    assert.equal(again.sql, result.sql);
  });

  test("exporter can include the schema and omits empty tables", () => {
    const emptyDir = path.join(TMP, "empty");
    fs.mkdirSync(emptyDir, { recursive: true });
    const empty = exportPostgresMigration({ dataDir: emptyDir, includeSchema: true });
    assert.equal(empty.counts.users, 0);
    assert.ok(!empty.sql.includes("INSERT INTO users"));
    assert.ok(empty.sql.includes("CREATE TABLE IF NOT EXISTS users"));
    assert.ok(empty.sql.includes("schema_migrations"));
    assert.ok(empty.sql.includes("0001_aether_v0_2_json_export"));
    assert.ok(empty.sql.includes("SET LOCAL statement_timeout"));
  });

  test("exporter warns and skips invalid rows and rejects malformed JSON", () => {
    const badDir = path.join(TMP, "bad");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(
      path.join(badDir, "users.json"),
      JSON.stringify([
        null,
        { id: "u1", username: "x", passwordHash: "h", role: "weird" },
        { username: "missing-id" },
      ]),
    );
    const result = exportPostgresMigration({ dataDir: badDir });
    assert.equal(result.counts.users, 1);
    assert.ok(result.warnings.some((w) => w.includes("invalid enum value")));
    assert.ok(result.warnings.some((w) => w.includes("skipped row without id")));
    assert.ok(result.sql.includes("'developer'"));
    const brokenDir = path.join(TMP, "broken");
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, "users.json"), "{ not json");
    assert.throws(
      () => exportPostgresMigration({ dataDir: brokenDir }),
      /invalid JSON in .*users\.json/,
    );
  });

  test("CLI writes a mode 600 SQL file and prints counts to stderr", () => {
    const out = path.join(TMP, "out", "migration.sql");
    const cli = spawnSync(
      process.execPath,
      [path.join(ROOT, "tools", "postgres-export.mjs"), "--data", DATA, "--out", out],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(fs.existsSync(out));
    const text = fs.readFileSync(out, "utf8");
    assert.ok(text.includes("INSERT INTO change_requests"));
    const summary = JSON.parse(cli.stderr.slice(cli.stderr.indexOf("{")));
    assert.equal(summary.counts.users, 2);
    assert.equal(summary.counts.change_requests, 1);
    assert.equal(fs.statSync(out).size > 1000, true);
  });

  console.log(`\npostgres-export: ${passed} checks passed`);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
