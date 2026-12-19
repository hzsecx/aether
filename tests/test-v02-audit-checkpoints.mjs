import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { appendAuditEntry, verifyAuditChain } from "../src/audit/audit-chain.mjs";
import {
  appendAuditCheckpoint,
  computeCheckpointMac,
  createAuditCheckpoint,
  readAuditCheckpoints,
  resolveAuditAnchorKey,
  verifyAuditCheckpoints,
  verifyCheckpointMac,
} from "../src/audit/audit-checkpoints.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-audit-checkpoints-"));
const KEY = "anchor-test-key-0123456789abcdef";
const PORT = Number(process.env.AETHER_V02_AUDIT_CP_PORT || 8817);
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

function startServer(port, dataDir, anchorFile) {
  const env = {
    ...process.env,
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_MULTI_USER: "1",
    AETHER_AUDIT_ANCHOR_KEY: KEY,
    AETHER_AUDIT_ANCHOR_FILE: anchorFile,
    PORT: String(port),
    HOST: "127.0.0.1",
    GITHUB_TOKEN: "",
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
let dataDir = "";
let anchorFile = "";
const admin = jar();
try {
  await test("checkpoint module resolves keys, signs deterministically, and verifies tamper reasons", async () => {
    assert.equal(resolveAuditAnchorKey({}), null);
    assert.equal(resolveAuditAnchorKey({ AETHER_ENCRYPTION_KEY: "enc" }), "enc");
    assert.equal(resolveAuditAnchorKey({ AETHER_ENCRYPTION_KEY: "enc", AETHER_AUDIT_ANCHOR_KEY: " anchor-key " }), "anchor-key");

    const entries = [];
    for (let i = 0; i < 4; i++) {
      appendAuditEntry(entries, { id: `e${i}`, at: 1000 + i, actorUsername: "admin", action: "test.action", detail: { i } });
    }
    const chain = verifyAuditChain(entries);
    assert.equal(chain.ok, true);
    const checkpoint = createAuditCheckpoint(chain, KEY, 5000);
    assert.ok(checkpoint && checkpoint.seq === 4 && checkpoint.headHash === chain.headHash);
    assert.equal(verifyCheckpointMac(checkpoint, KEY), true);
    assert.equal(verifyCheckpointMac(checkpoint, "other-key"), false);
    assert.equal(computeCheckpointMac(checkpoint, KEY), checkpoint.mac);

    const valid = verifyAuditCheckpoints({
      checkpointsState: { ok: true, checkpoints: [checkpoint] },
      chain,
      entries,
      key: KEY,
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.anchored, true);
    assert.equal(valid.chainAheadBy, 0);

    const tampered = { ...checkpoint, headHash: "f".repeat(64), mac: computeCheckpointMac({ ...checkpoint, headHash: "f".repeat(64) }, KEY) };
    const mismatch = verifyAuditCheckpoints({
      checkpointsState: { ok: true, checkpoints: [{ ...checkpoint, headHash: "f".repeat(64) }] },
      chain,
      entries,
      key: KEY,
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, "checkpoint_mac_invalid");
    assert.equal(verifyCheckpointMac(tampered, "other-key"), false);

    const badSeq = verifyAuditCheckpoints({
      checkpointsState: { ok: true, checkpoints: [checkpoint, { ...checkpoint, at: 6000, mac: computeCheckpointMac({ ...checkpoint, at: 6000 }, KEY) }] },
      chain,
      entries,
      key: KEY,
    });
    assert.equal(badSeq.ok, false);
    assert.equal(badSeq.reason, "checkpoint_sequence_invalid");

    const rolledBack = verifyAuditCheckpoints({
      checkpointsState: { ok: true, checkpoints: [checkpoint] },
      chain: verifyAuditChain(entries.slice(2)),
      entries: entries.slice(2),
      key: KEY,
    });
    assert.equal(rolledBack.ok, false);
    assert.equal(rolledBack.reason, "chain_rollback");

    const headMismatchEntries = [...entries];
    headMismatchEntries[0] = { ...headMismatchEntries[0], hash: "a".repeat(64) };
    const headMismatch = verifyAuditCheckpoints({
      checkpointsState: { ok: true, checkpoints: [checkpoint] },
      chain: { ok: true, length: 4, firstSeq: 1, headSeq: 4, headHash: headMismatchEntries[0].hash },
      entries: headMismatchEntries,
      key: KEY,
    });
    assert.equal(headMismatch.ok, false);
    assert.equal(headMismatch.reason, "checkpoint_head_mismatch");

    const file = path.join(TMP, "unit-anchor.json");
    const first = appendAuditCheckpoint(file, chain, KEY, 7000);
    assert.equal(first.ok, true);
    assert.equal(first.appended, true);
    const second = appendAuditCheckpoint(file, chain, KEY, 8000);
    assert.equal(second.ok, true);
    assert.equal(second.appended, false);
    const state = readAuditCheckpoints(file);
    assert.equal(state.ok, true);
    assert.equal(state.checkpoints.length, 1);
    assert.equal(readAuditCheckpoints(path.join(TMP, "missing.json")).ok, true);
  });

  await test("API creates and verifies signed anchor checkpoints outside the data directory", async () => {
    dataDir = path.join(TMP, "data");
    anchorFile = path.join(TMP, "anchor", "checkpoints.json");
    server = startServer(PORT, dataDir, anchorFile);
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const setup = await req(base(), admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const before = await req(base(), admin, "GET", "/api/audit/verify");
    assert.equal(before.status, 200, JSON.stringify(before.data));
    assert.equal(before.data.ok, true);
    assert.equal(before.data.checkpoint.configured, true);
    assert.equal(before.data.checkpoint.anchored, false);
    assert.equal(fs.existsSync(anchorFile), false);

    const created = await req(base(), admin, "POST", "/api/audit/checkpoint", {});
    assert.equal(created.status, 200, JSON.stringify(created.data));
    assert.equal(created.data.ok, true);
    assert.equal(created.data.appended, true);
    assert.ok(fs.existsSync(path.join(TMP, "anchor")) && fs.existsSync(anchorFile));
    assert.equal(fs.existsSync(path.join(dataDir, "audit-checkpoints.json")), false);
    const anchorState = readAuditCheckpoints(anchorFile);
    assert.equal(anchorState.ok, true);
    assert.equal(anchorState.checkpoints.length, 1);
    assert.equal(anchorState.checkpoints[0].seq, created.data.checkpoint.seq);

    const after = await req(base(), admin, "GET", "/api/audit/verify");
    assert.equal(after.status, 200, JSON.stringify(after.data));
    assert.equal(after.data.ok, true);
    assert.equal(after.data.checkpoint.ok, true);
    assert.equal(after.data.checkpoint.anchored, true);
    assert.equal(after.data.checkpoint.latest.seq, created.data.checkpoint.seq);
    assert.equal(after.data.checkpoint.chainAheadBy, 0);
    const audit = await req(base(), admin, "GET", "/api/audit?limit=50");
    assert.equal(audit.status, 200);
    assert.ok(audit.data.some((entry) => entry.action === "audit.checkpoint"));
  });

  await test("rollback is detected after restart and invalid anchor is never overwritten", async () => {
    await stopServer(server);
    const auditFile = path.join(dataDir, "audit.json");
    const entries = JSON.parse(fs.readFileSync(auditFile, "utf8"));
    assert.ok(entries.length >= 2);
    const truncated = entries.slice(1);
    fs.writeFileSync(auditFile, JSON.stringify(truncated, null, 2));
    server = startServer(PORT, dataDir, anchorFile);
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const verify = await req(base(), admin, "GET", "/api/audit/verify");
    assert.equal(verify.status, 200, JSON.stringify(verify.data));
    assert.equal(verify.data.ok, true);
    assert.equal(verify.data.checkpoint.ok, false);
    assert.equal(verify.data.checkpoint.reason, "chain_rollback");
    const beforeAnchor = fs.readFileSync(anchorFile, "utf8");
    const rejected = await req(base(), admin, "POST", "/api/audit/checkpoint", {});
    assert.equal(rejected.status, 409, JSON.stringify(rejected.data));
    assert.equal(rejected.data.code, "AUDIT_CHECKPOINT_INVALID");
    assert.equal(fs.readFileSync(anchorFile, "utf8"), beforeAnchor);
    assert.ok(server.log.includes("audit checkpoint verification failed at boot"));

    await stopServer(server);
    const anchor = JSON.parse(fs.readFileSync(anchorFile, "utf8"));
    anchor.checkpoints[0].mac = "0".repeat(64);
    fs.writeFileSync(anchorFile, JSON.stringify(anchor, null, 2));
    server = startServer(PORT, dataDir, anchorFile);
    if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const verify2 = await req(base(), admin, "GET", "/api/audit/verify");
    assert.equal(verify2.status, 200, JSON.stringify(verify2.data));
    assert.equal(verify2.data.checkpoint.ok, false);
    assert.equal(verify2.data.checkpoint.reason, "checkpoint_mac_invalid");
  });

  console.log(`\naudit-checkpoints: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}

function base() {
  return `http://127.0.0.1:${PORT}`;
}
