import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  AUDIT_GENESIS_HASH,
  appendAuditEntry,
  computeAuditHash,
  migrateAuditChain,
  stableStringify,
  verifyAuditChain,
} from "../src/audit/audit-chain.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-audit-chain-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_AUDIT_CHAIN_PORT || 8822);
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
async function req(base, who, method, p, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(base + p, {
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
function startServer(port, dataDir, envExtra = {}) {
  const env = {
    ...process.env,
    AETHER_MULTI_USER: "1",
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_ENCRYPTION_KEY: KEY,
    PORT: String(port),
    HOST: "127.0.0.1",
    GITHUB_TOKEN: "",
    ...envExtra,
  };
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

let server = null;
try {
  await test("audit chain module migrates legacy entries, appends and detects tampering", async () => {
    assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } }), stableStringify({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }));
    const legacy = [
      { id: "new", at: 2, actorId: "u", actorUsername: "admin", action: "second", projectId: null, targetId: null, detail: { b: 1, a: 2 }, ip: "127.0.0.1" },
      { id: "old", at: 1, actorId: "u", actorUsername: "admin", action: "first", projectId: "p", targetId: "t", detail: null, ip: "127.0.0.1" },
    ];
    const migrated = migrateAuditChain(legacy);
    assert.equal(migrated.changed, true);
    assert.equal(migrated.ok, true);
    assert.equal(legacy[1].seq, 1);
    assert.equal(legacy[1].prevHash, AUDIT_GENESIS_HASH);
    assert.equal(legacy[0].seq, 2);
    assert.equal(legacy[0].prevHash, legacy[1].hash);
    assert.match(legacy[0].hash, /^[0-9a-f]{64}$/);
    assert.equal(migrateAuditChain(legacy).changed, false);
    const added = appendAuditEntry(legacy, { id: "third", at: 3, actorId: "u", actorUsername: "admin", action: "third", projectId: null, targetId: null, detail: { x: 1 }, ip: null });
    assert.equal(added.seq, 3);
    assert.equal(added.prevHash, legacy[1].hash);
    assert.equal(verifyAuditChain(legacy).ok, true);

    const tampered = JSON.parse(JSON.stringify(legacy));
    tampered[1].detail = { x: 2 };
    const bad = verifyAuditChain(tampered);
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "hash_mismatch");
    assert.equal(bad.entryId, "new");

    const relinked = JSON.parse(JSON.stringify(legacy));
    relinked[0].prevHash = "a".repeat(64);
    relinked[0].hash = computeAuditHash(relinked[0], relinked[0].prevHash);
    assert.equal(verifyAuditChain(relinked).ok, false);
    assert.equal(verifyAuditChain(relinked).reason, "prev_hash_mismatch");

    const trimmed = legacy.slice(0, 2);
    const trimmedVerify = verifyAuditChain(trimmed);
    assert.equal(trimmedVerify.ok, true);
    assert.equal(trimmedVerify.firstSeq, 2);
  });

  await test("API migrates legacy audit log, chains new actions and exposes admin verify endpoint", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const dataDir = path.join(TMP, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    const auditFile = path.join(dataDir, "audit.json");
    fs.writeFileSync(
      auditFile,
      JSON.stringify([
        { id: "legacy-new", at: 200, actorId: "local", actorUsername: "local", action: "workspace.open", projectId: null, targetId: null, detail: null, ip: "127.0.0.1" },
        { id: "legacy-old", at: 100, actorId: "local", actorUsername: "local", action: "session.create", projectId: null, targetId: "s1", detail: { a: 1 }, ip: "127.0.0.1" },
      ]),
    );
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const migrated = JSON.parse(fs.readFileSync(auditFile, "utf8"));
    assert.equal(migrated.length, 2);
    assert.equal(migrated[1].seq, 1);
    assert.equal(migrated[0].seq, 2);
    assert.match(migrated[0].hash, /^[0-9a-f]{64}$/);

    const admin = jar();
    assert.equal((await req(base, admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" })).status, 200);
    const createDev = await req(base, admin, "POST", "/api/users", { username: "dev", password: "DevPass12345!", role: "developer" });
    assert.equal(createDev.status, 201);
    const dev = jar();
    assert.equal((await req(base, dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass12345!" })).status, 200);

    const audit = await req(base, admin, "GET", "/api/audit?limit=1000");
    assert.equal(audit.status, 200);
    assert.ok(audit.data.length >= 5);
    for (const entry of audit.data) {
      assert.ok(Number.isInteger(entry.seq) && entry.seq >= 1);
      assert.match(entry.hash, /^[0-9a-f]{64}$/);
      assert.match(entry.prevHash, /^[0-9a-f]{64}$/);
    }
    const seqs = audit.data.map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => b - a));
    const verified = await req(base, admin, "GET", "/api/audit/verify");
    assert.equal(verified.status, 200);
    assert.equal(verified.data.ok, true);
    assert.equal(verified.data.length, audit.data.length);
    assert.equal(verified.data.headSeq, audit.data[0].seq);
    assert.equal(verified.data.headHash, audit.data[0].hash);
    const devVerify = await req(base, dev, "GET", "/api/audit/verify");
    assert.equal(devVerify.status, 403);
    const unauth = await req(base, null, "GET", "/api/audit/verify");
    assert.equal(unauth.status, 401);
  });

  await test("tampered audit file is detected after restart and not silently rewritten", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const dataDir = path.join(TMP, "data");
    const auditFile = path.join(dataDir, "audit.json");
    await stopServer(server);
    const entries = JSON.parse(fs.readFileSync(auditFile, "utf8"));
    const target = entries.find((e) => e.action === "auth.setup");
    assert.ok(target, "auth.setup audit entry missing");
    target.detail = { username: "tampered" };
    fs.writeFileSync(auditFile, JSON.stringify(entries, null, 2));
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not restart\n" + server.log.slice(-2000));
    assert.match(server.log, /audit hash chain verification failed at boot/i);
    const admin = jar();
    const login = await req(base, admin, "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login.status, 200);
    const verified = await req(base, admin, "GET", "/api/audit/verify");
    assert.equal(verified.status, 200);
    assert.equal(verified.data.ok, false);
    assert.equal(verified.data.reason, "hash_mismatch");
    const after = JSON.parse(fs.readFileSync(auditFile, "utf8"));
    const stillTampered = after.find((e) => e.id === target.id);
    assert.equal(stillTampered.detail.username, "tampered");
  });

  console.log(`\naudit-chain: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
