import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-step-up-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_STEP_UP_PORT || 8815);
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

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function totpAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[19] & 0xf;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(6, "0");
}
const currentStep = () => Math.floor(Date.now() / 30000);
let lastTotpStep = 0;
let totpSecret = "";
function nextTotpCode() {
  const nowStep = currentStep();
  const step = Math.max(nowStep, lastTotpStep + 1);
  lastTotpStep = step;
  return totpAt(totpSecret, step);
}

function startServer(port, dataDir) {
  const env = {
    ...process.env,
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_MULTI_USER: "1",
    AETHER_ENCRYPTION_KEY: KEY,
    AETHER_REQUIRE_ADMIN_MFA: "1",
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
const base = `http://127.0.0.1:${PORT}`;
const admin = jar();
let devId = "";
let recoveryCodes = [];

try {
  await test("step-up is required for sensitive admin actions when admin MFA is enabled", async () => {
    const dataDir = path.join(TMP, "data");
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const setup = await req(base, admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const mfaSetup = await req(base, admin, "POST", "/api/auth/mfa/setup", {});
    assert.equal(mfaSetup.status, 200, JSON.stringify(mfaSetup.data));
    totpSecret = mfaSetup.data.secret;
    lastTotpStep = currentStep() - 1;
    const enabled = await req(base, admin, "POST", "/api/auth/mfa/enable", {
      secret: totpSecret,
      code: nextTotpCode(),
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    assert.ok(Array.isArray(enabled.data.recoveryCodes) && enabled.data.recoveryCodes.length === 10);
    recoveryCodes = enabled.data.recoveryCodes;
    const devCreate = await req(base, admin, "POST", "/api/users", {
      username: "dev",
      password: "DevPass12345!",
      role: "developer",
    });
    assert.equal(devCreate.status, 201, JSON.stringify(devCreate.data));
    devId = devCreate.data.id;

    const blockedPatch = await req(base, admin, "PATCH", `/api/users/${devId}`, { role: "admin" });
    assert.equal(blockedPatch.status, 403, JSON.stringify(blockedPatch.data));
    assert.equal(blockedPatch.data.code, "STEP_UP_REQUIRED");
    assert.equal(blockedPatch.data.error, "Step-up authentication required");
    const blockedDelete = await req(base, admin, "DELETE", `/api/users/${devId}`);
    assert.equal(blockedDelete.status, 403);
    assert.equal(blockedDelete.data.code, "STEP_UP_REQUIRED");
    const blockedSettings = await req(base, admin, "PUT", "/api/admin/settings", {});
    assert.equal(blockedSettings.status, 403);
    assert.equal(blockedSettings.data.code, "STEP_UP_REQUIRED");
    const blockedEmergency = await req(base, admin, "POST", "/api/emergency/disable-ai", {});
    assert.equal(blockedEmergency.status, 403, JSON.stringify(blockedEmergency.data));
    assert.equal(blockedEmergency.data.code, "STEP_UP_REQUIRED");
    const listUsers = await req(base, admin, "GET", "/api/users");
    assert.equal(listUsers.status, 200);
    const status = await req(base, admin, "GET", "/api/auth/status");
    assert.equal(status.status, 200);
    assert.equal(status.data.user.mfaEnabled, true);
  });

  await test("step-up verifies password and TOTP, rejects bad input, and unlocks sensitive actions", async () => {
    const wrongPassword = await req(base, admin, "POST", "/api/auth/step-up", {
      password: "WrongPass123!",
      code: "000000",
    });
    assert.equal(wrongPassword.status, 401, JSON.stringify(wrongPassword.data));
    assert.equal(wrongPassword.data.error, "Invalid password or code");
    const wrongCode = await req(base, admin, "POST", "/api/auth/step-up", {
      password: "AdminPass123!",
      code: "000000",
    });
    assert.equal(wrongCode.status, 401, JSON.stringify(wrongCode.data));
    const stillBlocked = await req(base, admin, "PATCH", `/api/users/${devId}`, { role: "admin" });
    assert.equal(stillBlocked.status, 403);
    assert.equal(stillBlocked.data.code, "STEP_UP_REQUIRED");

    const okStepUp = await req(base, admin, "POST", "/api/auth/step-up", {
      password: "AdminPass123!",
      code: nextTotpCode(),
    });
    assert.equal(okStepUp.status, 200, JSON.stringify(okStepUp.data));
    assert.equal(okStepUp.data.ok, true);
    assert.equal(okStepUp.data.expiresInSeconds, 300);
    const patch = await req(base, admin, "PATCH", `/api/users/${devId}`, { role: "admin" });
    assert.equal(patch.status, 200, JSON.stringify(patch.data));
    assert.equal(patch.data.role, "admin");

    const audit = await req(base, admin, "GET", "/api/audit");
    assert.equal(audit.status, 200);
    assert.ok(audit.data.some((entry) => entry.action === "auth.step_up"));
    const events = await req(base, admin, "GET", "/api/security/events");
    assert.equal(events.status, 200);
    const list = Array.isArray(events.data) ? events.data : events.data.events;
    assert.ok(list.some((event) => event.type === "auth.step_up.success"));
    assert.ok(list.some((event) => event.type === "auth.step_up_failed"));
  });

  await test("step-up accepts a recovery code once and rejects reuse", async () => {
    const createAdmin2 = await req(base, admin, "POST", "/api/users", {
      username: "admin2",
      password: "AdminTwoPass123!",
      role: "admin",
    });
    assert.equal(createAdmin2.status, 201, JSON.stringify(createAdmin2.data));
    const second = jar();
    const login = await req(base, second, "POST", "/api/auth/login", { username: "admin2", password: "AdminTwoPass123!" });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const setup2 = await req(base, second, "POST", "/api/auth/mfa/setup", {});
    assert.equal(setup2.status, 200, JSON.stringify(setup2.data));
    const secret2 = setup2.data.secret;
    const enabled2 = await req(base, second, "POST", "/api/auth/mfa/enable", {
      secret: secret2,
      code: totpAt(secret2, currentStep()),
    });
    assert.equal(enabled2.status, 200, JSON.stringify(enabled2.data));
    recoveryCodes = enabled2.data.recoveryCodes;
    assert.ok(Array.isArray(recoveryCodes) && recoveryCodes.length === 10);
    const blocked = await req(base, second, "PATCH", `/api/users/${devId}`, { role: "developer" });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, "STEP_UP_REQUIRED");

    const used = recoveryCodes[0];
    const recoveryStepUp = await req(base, second, "POST", "/api/auth/step-up", {
      password: "AdminPass123!",
      code: used,
    });
    assert.equal(recoveryStepUp.status, 401, JSON.stringify(recoveryStepUp.data));
    const recoveryOk = await req(base, second, "POST", "/api/auth/step-up", {
      password: "AdminTwoPass123!",
      code: used,
    });
    assert.equal(recoveryOk.status, 200, JSON.stringify(recoveryOk.data));
    const patch = await req(base, second, "PATCH", `/api/users/${devId}`, { role: "developer" });
    assert.equal(patch.status, 200, JSON.stringify(patch.data));
    const reuse = await req(base, second, "POST", "/api/auth/step-up", {
      password: "AdminTwoPass123!",
      code: used,
    });
    assert.equal(reuse.status, 401, JSON.stringify(reuse.data));
    assert.equal(reuse.data.error, "Invalid password or code");
  });

  console.log(`\nstep-up: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
