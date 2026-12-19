import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { buildLiveness, buildReadiness, checkWritableDir, summarizeReadiness } from "../src/runtime/health.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-health-"));
const PORT = Number(process.env.AETHER_V02_HEALTH_PORT || 8819);
const BASE = `http://127.0.0.1:${PORT}`;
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
async function req(who, method, p, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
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

function startServer(envExtra = {}) {
  const env = {
    ...process.env,
    AETHER_DATA_DIR: path.join(TMP, "data"),
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_MULTI_USER: "1",
    PORT: String(PORT),
    HOST: "127.0.0.1",
    GITHUB_TOKEN: "",
    ...envExtra,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === "") delete env[k];
  }
  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { child, log: "" };
  child.stdout.on("data", (d) => (state.log += d.toString()));
  child.stderr.on("data", (d) => (state.log += d.toString()));
  return state;
}
async function stopServer(state) {
  if (!state?.child || state.child.exitCode !== null) return;
  state.child.kill();
  const start = Date.now();
  while (state.child.exitCode === null && Date.now() - start < 5000) await sleep(50);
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

const dataDir = path.join(TMP, "data");
let server = null;
try {
  await test("health helpers build liveness, readiness aggregation, summary and writable checks", async () => {
    const live = buildLiveness({ now: 1234, uptimeSeconds: 42 });
    assert.deepEqual(live, { ok: true, status: "ok", uptimeSeconds: 42, timestamp: 1234 });
    const ready = buildReadiness(
      [
        { id: "storage", required: true, ok: true },
        { id: "optional", required: false, ok: false },
      ],
      5000
    );
    assert.equal(ready.ok, true);
    assert.equal(ready.status, "ready");
    assert.equal(ready.timestamp, 5000);
    assert.equal(ready.checks.length, 2);
    const failed = buildReadiness([{ id: "storage", required: true, ok: false }], 6000);
    assert.equal(failed.ok, false);
    assert.equal(failed.status, "not_ready");
    assert.deepEqual(summarizeReadiness(failed), { ok: false, status: "not_ready", timestamp: 6000 });
    assert.equal(summarizeReadiness(ready).checks, undefined);
    const writable = checkWritableDir(TMP);
    assert.equal(writable.ok, true);
    const fakeFs = {
      constants: { W_OK: 2 },
      accessSync() {
        throw new Error("EACCES");
      },
    };
    const unwritable = checkWritableDir("/nonexistent", fakeFs);
    assert.equal(unwritable.ok, false);
    assert.match(unwritable.detail, /not writable/);
  });

  await test("liveness/readiness are public minimal summaries and detailed for admins", async () => {
    server = startServer({ AETHER_HEALTH_TOKEN: undefined });
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const live = await req(null, "GET", "/health/live");
    assert.equal(live.status, 200, JSON.stringify(live.data));
    assert.equal(live.data.ok, true);
    assert.equal(live.data.status, "ok");
    assert.ok(Number.isFinite(live.data.uptimeSeconds));
    assert.ok(Number.isFinite(live.data.timestamp));

    const publicReady = await req(null, "GET", "/health/ready");
    assert.equal(publicReady.status, 200, JSON.stringify(publicReady.data));
    assert.equal(publicReady.data.ok, true);
    assert.equal(publicReady.data.status, "ready");
    assert.equal(publicReady.data.checks, undefined);

    const admin = jar();
    const setup = await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const detailed = await req(admin, "GET", "/health/ready");
    assert.equal(detailed.status, 200, JSON.stringify(detailed.data));
    assert.ok(Array.isArray(detailed.data.checks));
    const byId = Object.fromEntries(detailed.data.checks.map((c) => [c.id, c]));
    assert.equal(byId.storage_writable.ok, true);
    assert.equal(byId.audit_chain.ok, true);
    assert.equal(byId.audit_anchor.required, false);
    assert.equal(byId.audit_anchor.ok, true);
    assert.equal(byId.mfa_vault.required, false);
  });

  await test("readiness returns 503 with audit_chain failure after audit tampering", async () => {
    await stopServer(server);
    const auditFile = path.join(dataDir, "audit.json");
    const entries = JSON.parse(fs.readFileSync(auditFile, "utf8"));
    assert.ok(entries.length >= 1);
    entries[0].action = "tampered.action";
    fs.writeFileSync(auditFile, JSON.stringify(entries, null, 2));
    server = startServer({ AETHER_HEALTH_TOKEN: undefined });
    if (!(await waitFor(BASE + "/health/live"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const publicReady = await req(null, "GET", "/health/ready");
    assert.equal(publicReady.status, 503, JSON.stringify(publicReady.data));
    assert.equal(publicReady.data.ok, false);
    assert.equal(publicReady.data.status, "not_ready");
    assert.equal(publicReady.data.checks, undefined);
    const admin = jar();
    const login = await req(admin, "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const detailed = await req(admin, "GET", "/health/ready");
    assert.equal(detailed.status, 503, JSON.stringify(detailed.data));
    const chainCheck = detailed.data.checks.find((c) => c.id === "audit_chain");
    assert.equal(chainCheck.ok, false);
    assert.ok(chainCheck.reason);
  });

  await test("AETHER_HEALTH_TOKEN gates endpoints using header or bearer and reveals checks", async () => {
    await stopServer(server);
    const key = crypto.randomBytes(32).toString("base64");
    server = startServer({
      AETHER_HEALTH_TOKEN: "health-secret-token",
      AETHER_ENCRYPTION_KEY: key,
      AETHER_DATA_DIR: path.join(TMP, "data2"),
    });
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const noToken = await fetch(BASE + "/health/live");
    assert.equal(noToken.status, 401);
    assert.equal((await noToken.json()).error, "authentication required");
    const wrong = await fetch(BASE + "/health/live", { headers: { "x-aether-health-token": "wrong" } });
    assert.equal(wrong.status, 401);
    const withHeader = await fetch(BASE + "/health/live", { headers: { "x-aether-health-token": "health-secret-token" } });
    assert.equal(withHeader.status, 200);
    const withBearer = await fetch(BASE + "/health/ready", { headers: { authorization: "Bearer health-secret-token" } });
    assert.equal(withBearer.status, 200);
    const ready = await withBearer.json();
    assert.equal(ready.ok, true);
    assert.ok(Array.isArray(ready.checks));
    const ids = ready.checks.map((c) => c.id);
    assert.deepEqual(ids, ["storage_writable", "audit_chain", "audit_anchor", "mfa_vault"]);
    const noTokenReady = await fetch(BASE + "/health/ready");
    assert.equal(noTokenReady.status, 401);
  });

  console.log(`\nhealth-endpoints: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
