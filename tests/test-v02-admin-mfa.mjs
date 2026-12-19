import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  isAdminMfaBlocked,
  isAdminMfaGuardedRequest,
  isAdminMfaRequired,
} from "../src/auth/admin-mfa.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-admin-mfa-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_ADMIN_MFA_PORT || 8814);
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

function startServer(port, dataDir, envExtra = {}) {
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
    ...envExtra,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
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

let server = null;
try {
  await test("admin MFA policy defaults to production and honors explicit override", async () => {
    assert.equal(isAdminMfaRequired({}), false);
    assert.equal(isAdminMfaRequired({ AETHER_REQUIRE_ADMIN_MFA: "1" }), true);
    assert.equal(isAdminMfaRequired({ NODE_ENV: "production" }), true);
    assert.equal(isAdminMfaRequired({ AETHER_PRODUCTION: "yes" }), true);
    assert.equal(isAdminMfaRequired({ NODE_ENV: "production", AETHER_REQUIRE_ADMIN_MFA: "0" }), false);
    assert.equal(isAdminMfaRequired({ NODE_ENV: "production", AETHER_REQUIRE_ADMIN_MFA: "off" }), false);
    const adminNoMfa = { role: "admin", mfaEnabled: false };
    const adminMfa = { role: "admin", mfaEnabled: true };
    const dev = { role: "developer", mfaEnabled: false };
    assert.equal(isAdminMfaBlocked(adminNoMfa, { AETHER_REQUIRE_ADMIN_MFA: "1" }), true);
    assert.equal(isAdminMfaBlocked(adminMfa, { AETHER_REQUIRE_ADMIN_MFA: "1" }), false);
    assert.equal(isAdminMfaBlocked(dev, { AETHER_REQUIRE_ADMIN_MFA: "1" }), false);
    assert.equal(isAdminMfaBlocked(adminNoMfa, { AETHER_REQUIRE_ADMIN_MFA: "1" }, { multiUser: false }), false);
  });

  await test("admin MFA guard covers privileged endpoints and leaves normal workspace routes open", async () => {
    const guarded = [
      ["GET", "/api/users"],
      ["POST", "/api/users"],
      ["GET", "/api/audit"],
      ["GET", "/api/admin/settings"],
      ["GET", "/api/security/events"],
      ["GET", "/api/security/sessions"],
      ["GET", "/api/emergency/status"],
      ["POST", "/api/emergency/lockdown"],
      ["GET", "/api/system/metrics"],
      ["GET", "/api/github/status"],
      ["GET", "/api/runtime/status"],
      ["GET", "/api/usage"],
      ["POST", "/api/projects"],
      ["DELETE", "/api/projects/p1"],
      ["PUT", "/api/projects/p1/permissions"],
      ["POST", "/api/tasks"],
      ["DELETE", "/api/tasks/t1"],
      ["POST", "/api/change-requests/c1/approve"],
      ["POST", "/api/change-requests/c1/push"],
    ];
    for (const [method, p] of guarded) assert.equal(isAdminMfaGuardedRequest(method, p), true, `${method} ${p}`);
    const open = [
      ["GET", "/api/projects"],
      ["GET", "/api/tasks"],
      ["GET", "/api/usage/me"],
      ["GET", "/api/workspace/files"],
      ["GET", "/api/notifications"],
      ["GET", "/api/change-requests"],
      ["POST", "/api/auth/mfa/enable"],
    ];
    for (const [method, p] of open) assert.equal(isAdminMfaGuardedRequest(method, p), false, `${method} ${p}`);
  });

  await test("admin without MFA is blocked from privileged routes until MFA is enabled", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const dataDir = path.join(TMP, "data");
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const admin = jar();
    const setup = await req(base, admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setup.status, 200);
    const status = await req(base, admin, "GET", "/api/auth/status");
    assert.equal(status.status, 200);
    assert.equal(status.data.adminMfaRequired, true);
    assert.equal(status.data.user.mfaEnabled, false);
    for (const [method, p] of [
      ["GET", "/api/users"],
      ["GET", "/api/audit"],
      ["GET", "/api/admin/settings"],
      ["GET", "/api/security/events"],
      ["GET", "/api/system/metrics"],
      ["POST", "/api/projects"],
      ["POST", "/api/tasks"],
    ]) {
      const r = await req(base, admin, method, p, method === "POST" ? {} : undefined);
      assert.equal(r.status, 403, `${method} ${p} => ${r.status} ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, "Admin MFA is required");
      assert.equal(r.data.code, "ADMIN_MFA_REQUIRED");
    }
    const projects = await req(base, admin, "GET", "/api/projects");
    assert.equal(projects.status, 200);
    const mfaSetup = await req(base, admin, "POST", "/api/auth/mfa/setup", {});
    assert.equal(mfaSetup.status, 200);
    const enabled = await req(base, admin, "POST", "/api/auth/mfa/enable", {
      secret: mfaSetup.data.secret,
      code: totpAt(mfaSetup.data.secret, currentStep()),
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    const users = await req(base, admin, "GET", "/api/users");
    assert.equal(users.status, 200);
    assert.ok(Array.isArray(users.data) && users.data.length === 1);
    const audit = await req(base, admin, "GET", "/api/audit");
    assert.equal(audit.status, 200);
    const settings = await req(base, admin, "GET", "/api/admin/settings");
    assert.equal(settings.status, 200);
    const createDev = await req(base, admin, "POST", "/api/users", {
      username: "dev",
      password: "DevPass12345!",
      role: "developer",
    });
    assert.equal(createDev.status, 201, JSON.stringify(createDev.data));
    const dev = jar();
    const loginDev = await req(base, dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass12345!" });
    assert.equal(loginDev.status, 200);
    const devStatus = await req(base, dev, "GET", "/api/auth/status");
    assert.equal(devStatus.status, 200);
    assert.equal(devStatus.data.adminMfaRequired, true);
    assert.equal(devStatus.data.user.mfaEnabled, false);
    const devUsers = await req(base, dev, "GET", "/api/users");
    assert.equal(devUsers.status, 403);
    assert.equal(devUsers.data.error, "admin required");
    const devProjects = await req(base, dev, "GET", "/api/projects");
    assert.equal(devProjects.status, 200);
  });

  console.log(`\nadmin-mfa: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
