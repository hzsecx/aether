import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  computeSnapshotHash,
  computeValidationReportHash,
  runValidationPreflight,
  verifyValidationReportHash,
} from "../src/validation/preflight.mjs";
import { verifyApprovalSignature } from "../src/validation/approval-signature.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-validation-"));
const PORT = Number(process.env.AETHER_V02_VALIDATION_PORT || 8816);
const MOCK_PORT = Number(process.env.AETHER_V02_VALIDATION_MOCK_PORT || 8899);
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(150);
  }
  return false;
}
function jar() {
  return { cookie: "" };
}
async function req(who, method, p, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  for (const c of res.headers.getSetCookie?.() || []) {
    const first = c.split(";")[0];
    if (first.startsWith("aether_session=")) who.cookie = first.endsWith("aether_session=") ? "" : first;
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

let mock = null;
let server = null;
try {
  await test("clean snapshot preflight passes with honest skipped checks and report hash", async () => {
    const file = {
      path: "src/app.js",
      status: "modified",
      oldBase64: Buffer.from("old\n").toString("base64"),
      newBase64: Buffer.from("new\n").toString("base64"),
      binary: false,
    };
    const hash = computeSnapshotHash([file]);
    const report = runValidationPreflight({
      files: [file],
      expectedDiffHash: hash,
      baseSha: "abcdef1234567890",
      projectBaseSha: "abcdef1234567890",
      now: 1700000000000,
    });
    assert.equal(report.status, "passed");
    assert.equal(report.ready, true);
    assert.ok(report.reportHash && /^[0-9a-f]{64}$/.test(report.reportHash));
    const check = (id) => report.checks.find((c) => c.id === id);
    assert.equal(check("snapshot_integrity").status, "passed");
    assert.equal(check("base_commit").status, "passed");
    assert.equal(check("path_permission").status, "passed");
    assert.equal(check("file_size").status, "passed");
    assert.equal(check("protected_files").status, "passed");
    assert.equal(check("secret_scanning").status, "passed");
    for (const id of ["static_analysis", "dependency_analysis", "unit_tests", "integration_tests", "build_verification"]) {
      assert.equal(check(id).status, "skipped", id);
    }
    assert.equal(check("review_readiness").status, "passed");
    assert.deepEqual(report.blockingFailures, []);
    assert.equal(report.summary.failed, 0);
    const again = runValidationPreflight({
      files: [file],
      expectedDiffHash: hash,
      baseSha: "abcdef1234567890",
      projectBaseSha: "abcdef1234567890",
      now: 1700000000000,
    });
    assert.equal(again.reportHash, report.reportHash);
    assert.equal(computeValidationReportHash(report), report.reportHash);
    assert.equal(verifyValidationReportHash(report), true);
    assert.equal(verifyValidationReportHash({ ...report, ready: false }), false);
    assert.equal(verifyValidationReportHash(null), false);
  });

  await test("secret scanning blocks high-confidence secrets without echoing values", async () => {
    const aws = "AKIA" + "ABCDEFGHIJKLMNOP";
    const github = "ghp_" + "a".repeat(36);
    const file = {
      path: "src/leak.js",
      status: "added",
      oldBase64: "",
      newBase64: Buffer.from(`const a = "${aws}";\nconst b = "${github}";\n-----BEGIN RSA PRIVATE KEY-----\nabc\n`).toString("base64"),
      binary: false,
    };
    const report = runValidationPreflight({ files: [file], now: 1700000000000 });
    assert.equal(report.ready, false);
    assert.equal(report.status, "failed");
    assert.ok(report.blockingFailures.includes("secret_scanning"));
    const scan = report.checks.find((c) => c.id === "secret_scanning");
    assert.equal(scan.status, "failed");
    assert.ok(scan.findings.some((f) => f.rule === "aws_access_key"));
    assert.ok(scan.findings.some((f) => f.rule === "github_token"));
    assert.ok(scan.findings.some((f) => f.rule === "private_key"));
    assert.ok(!JSON.stringify(report).includes(aws));
    assert.ok(!JSON.stringify(report).includes(github));
    assert.equal(report.checks.find((c) => c.id === "review_readiness").status, "failed");
  });

  await test("integrity, permission, size and base checks flag problems", async () => {
    const file = { path: "../etc/passwd", status: "added", oldBase64: "", newBase64: Buffer.from("x").toString("base64") };
    const bad = runValidationPreflight({
      files: [file, { ...file }],
      expectedDiffHash: "not-the-hash",
      unauthorizedPaths: ["docs/secret.md"],
      maxFileBytes: 0,
      maxTotalBytes: 0,
      baseSha: "aaa",
      projectBaseSha: "bbb",
      now: 1,
    });
    const check = (id) => bad.checks.find((c) => c.id === id);
    assert.equal(check("snapshot_integrity").status, "failed");
    assert.match(check("snapshot_integrity").detail, /unsafe path/);
    assert.equal(check("path_permission").status, "failed");
    assert.equal(check("file_size").status, "failed");
    assert.equal(check("base_commit").status, "warning");
    assert.equal(bad.ready, false);
    const noBase = runValidationPreflight({
      files: [{ path: ".github/workflows/ci.yml", status: "added", oldBase64: "", newBase64: Buffer.from("name: ci\n").toString("base64") }],
      now: 2,
    });
    assert.equal(noBase.checks.find((c) => c.id === "base_commit").status, "skipped");
    assert.equal(noBase.checks.find((c) => c.id === "protected_files").status, "warning");
    assert.equal(noBase.ready, true);
    assert.equal(noBase.status, "passed");
    const badBase64 = runValidationPreflight({
      files: [{ path: "src/a.js", status: "added", oldBase64: "", newBase64: "!!!not-base64!!!" }],
      now: 3,
    });
    assert.equal(badBase64.checks.find((c) => c.id === "snapshot_integrity").status, "failed");
  });

  await test("API submit blocks secret-containing changes and stores report on clean submissions", async () => {
    mock = spawn(process.execPath, [path.join(ROOT, "data", "mock-github.mjs")], {
      cwd: ROOT,
      env: { ...process.env, MOCK_GITHUB_PORT: String(MOCK_PORT) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
      cwd: ROOT,
      env: {
        ...process.env,
        AETHER_MULTI_USER: "1",
        AETHER_DATA_DIR: path.join(TMP, "data"),
        AETHER_REPOS_DIR: path.join(TMP, "repos"),
        AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
        AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
        AETHER_TERMINAL_RUNTIME: "disabled",
        PORT: String(PORT),
        HOST: "127.0.0.1",
        GITHUB_API_BASE: MOCK,
        GITHUB_CODELOAD_BASE: MOCK,
        GITHUB_TOKEN: "mock-token",
        AETHER_APPROVAL_SIGNING_KEY: "approval-test-key",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    server.stdout.on("data", (d) => (logs += d.toString()));
    server.stderr.on("data", (d) => (logs += d.toString()));
    if (!(await waitFor(MOCK + "/__mock/health"))) throw new Error("mock github did not start");
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + logs.slice(-2000));

    const admin = jar();
    const dev = jar();
    assert.equal((await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" })).status, 200);
    const created = await req(admin, "POST", "/api/users", { username: "dev", password: "DevPass12345!", role: "developer" });
    assert.equal(created.status, 201);
    assert.equal((await req(dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass12345!" })).status, 200);
    const project = await req(admin, "POST", "/api/projects", { repoUrl: "acme/demo" });
    assert.equal(project.status, 201, JSON.stringify(project.data));
    const projectId = project.data.id;
    const perm = await req(admin, "PUT", `/api/projects/${projectId}/permissions`, {
      userId: created.data.id,
      paths: ["src/**", "deploy/**"],
    });
    assert.equal(perm.status, 200);
    const ws = await req(dev, "POST", `/api/projects/${projectId}/workspace`, {});
    assert.equal(ws.status, 200);
    const wsPath = ws.data.workspace.path;

    fs.mkdirSync(path.join(wsPath, "src"), { recursive: true });
    const aws = "AKIA" + "ABCDEFGHIJKLMNOP";
    fs.writeFileSync(path.join(wsPath, "src", "leak.js"), `export const key = "${aws}";\n`, "utf8");
    const blocked = await req(dev, "POST", `/api/projects/${projectId}/submit`, { message: "leak" });
    assert.equal(blocked.status, 422, JSON.stringify(blocked.data));
    assert.equal(blocked.data.error, "Validation failed");
    assert.equal(blocked.data.code, "VALIDATION_FAILED");
    assert.equal(blocked.data.validation.ready, false);
    assert.ok(blocked.data.validation.blockingFailures.includes("secret_scanning"));
    assert.ok(!JSON.stringify(blocked.data).includes(aws));
    const listAfterBlock = await req(dev, "GET", "/api/change-requests");
    assert.equal(listAfterBlock.status, 200);
    assert.equal(listAfterBlock.data.length, 0);

    fs.rmSync(path.join(wsPath, "src", "leak.js"));
    fs.writeFileSync(path.join(wsPath, "src", "feature.js"), "export const feature = true;\n", "utf8");
    const clean = await req(dev, "POST", `/api/projects/${projectId}/submit`, { message: "clean feature" });
    assert.equal(clean.status, 201, JSON.stringify(clean.data));
    assert.equal(clean.data.validation.status, "passed");
    assert.equal(clean.data.validation.ready, true);
    assert.ok(/^[0-9a-f]{64}$/.test(clean.data.validation.reportHash));
    const skipped = clean.data.validation.checks.filter((c) => c.status === "skipped").map((c) => c.id);
    assert.ok(skipped.includes("unit_tests") && skipped.includes("build_verification"));
    const detail = await req(dev, "GET", `/api/change-requests/${clean.data.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.validation.reportHash, clean.data.validation.reportHash);
    const approved = await req(admin, "POST", `/api/change-requests/${clean.data.id}/approve`, { comment: "ok" });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.approval.approvedByUsername, "admin");
    assert.equal(approved.data.approval.diffHash, clean.data.diffHash);
    assert.equal(approved.data.approval.validationReportHash, clean.data.validation.reportHash);
    assert.ok(Number.isFinite(approved.data.approval.approvedAt));
    assert.ok(approved.data.approval.expiresAt > approved.data.approval.approvedAt);
    assert.equal(approved.data.approval.signatureAlgorithm, "HMAC-SHA256");
    assert.match(approved.data.approval.signature, /^[0-9a-f]{64}$/);
    assert.equal(verifyApprovalSignature(approved.data.approval, clean.data.id, "approval-test-key"), true);
    const approveAudit = await req(admin, "GET", "/api/audit?action=change.approve");
    assert.equal(approveAudit.status, 200);
    assert.ok(approveAudit.data.some((e) => e.action === "change.approve" && e.detail?.validationReportHash === clean.data.validation.reportHash));
    const pushed = await req(admin, "POST", `/api/change-requests/${clean.data.id}/push`, {});
    assert.equal(pushed.status, 200, JSON.stringify(pushed.data));
    assert.equal(pushed.data.status, "pushed");

    fs.mkdirSync(path.join(wsPath, "deploy"), { recursive: true });
    fs.writeFileSync(path.join(wsPath, "deploy", "app.yml"), "name: demo\n", "utf8");
    const protectedSubmit = await req(dev, "POST", `/api/projects/${projectId}/submit`, { message: "deploy config" });
    assert.equal(protectedSubmit.status, 201, JSON.stringify(protectedSubmit.data));
    const protectedCheck = protectedSubmit.data.validation.checks.find((c) => c.id === "protected_files");
    assert.equal(protectedCheck.status, "warning");
    assert.equal(protectedSubmit.data.validation.ready, true);
    const audit = await req(admin, "GET", "/api/audit?q=change.validation_failed");
    assert.equal(audit.status, 200);
    assert.ok(Array.isArray(audit.data) && audit.data.some((e) => e.action === "change.validation_failed"));
  });

  console.log(`\nvalidation-pipeline: ${passed} checks passed`);
} finally {
  try { server?.kill(); } catch {}
  try { mock?.kill(); } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
