import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-mfa-vault-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_MFA_PORT || 8808);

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
    if (first.startsWith("aether_session=")) {
      who.cookie = first.endsWith("aether_session=") ? "" : first;
    }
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
  const dataDir = path.join(TMP, "data");
  const base = `http://127.0.0.1:${PORT}`;
  server = startServer(PORT, dataDir, {
    AETHER_MULTI_USER: "1",
    AETHER_ENCRYPTION_KEY: KEY,
  });
  if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));

  const admin = jar();
  const usersFile = path.join(dataDir, "users.json");
  let secret = null;

  await test("MFA enable stores an authenticated encrypted secret, not the TOTP secret", async () => {
    const setupAdmin = await req(base, admin, "POST", "/api/auth/setup", {
      username: "admin",
      password: "AdminPass123!",
    });
    assert.equal(setupAdmin.status, 200);
    const mfaSetup = await req(base, admin, "POST", "/api/auth/mfa/setup", {});
    assert.equal(mfaSetup.status, 200);
    secret = mfaSetup.data.secret;
    assert.ok(/^[A-Z2-7]{16,}$/.test(secret));
    const enabled = await req(base, admin, "POST", "/api/auth/mfa/enable", {
      secret,
      code: totpAt(secret, currentStep()),
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    const stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.equal(stored.mfaEnabled, true);
    assert.ok(stored.mfaSecret.startsWith("aeg1:v1:"));
    assert.ok(!stored.mfaSecret.includes(secret));
    assert.ok(stored.mfaSecret.length > secret.length + 30);
  });

  await test("encrypted MFA secret still supports challenge login", async () => {
    const login = await req(base, jar(), "POST", "/api/auth/login", {
      username: "admin",
      password: "AdminPass123!",
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.mfaRequired, true);
    const mfa = await req(base, jar(), "POST", "/api/auth/login/mfa", {
      challengeToken: login.data.challengeToken,
      code: totpAt(secret, currentStep() + 1),
    });
    assert.equal(mfa.status, 200, JSON.stringify(mfa.data));
    assert.equal(mfa.data.user.username, "admin");
  });

  await test("legacy plaintext MFA secret is migrated at boot and still logs in", async () => {
    await stopServer(server);
    const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
    const adminUser = users.find((u) => u.username === "admin");
    adminUser.mfaSecret = secret;
    adminUser.mfaLastStep = 0;
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
    server = startServer(PORT, dataDir, {
      AETHER_MULTI_USER: "1",
      AETHER_ENCRYPTION_KEY: KEY,
    });
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not restart\n" + server.log.slice(-2000));
    const migrated = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.ok(migrated.mfaSecret.startsWith("aeg1:v1:"));
    assert.ok(!migrated.mfaSecret.includes(secret));
    const login = await req(base, jar(), "POST", "/api/auth/login", {
      username: "admin",
      password: "AdminPass123!",
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.mfaRequired, true);
    const mfa = await req(base, jar(), "POST", "/api/auth/login/mfa", {
      challengeToken: login.data.challengeToken,
      code: totpAt(secret, currentStep() + 1),
    });
    assert.equal(mfa.status, 200, JSON.stringify(mfa.data));
  });

  await test("production mode refuses MFA setup when no encryption key is configured", async () => {
    const port = PORT + 1;
    const prodBase = `http://127.0.0.1:${port}`;
    const prodServer = startServer(port, path.join(TMP, "prod-data"), {
      NODE_ENV: "production",
      AETHER_MULTI_USER: "",
      AETHER_ENCRYPTION_KEY: undefined,
      AETHER_ENCRYPTION_KEYS: undefined,
      AETHER_ENCRYPTION_KEY_FILE: undefined,
    });
    try {
      if (!(await waitFor(prodBase + "/api/health"))) throw new Error("production server did not start\n" + prodServer.log.slice(-2000));
      const legacyAdmin = jar();
      const setup = await req(prodBase, legacyAdmin, "POST", "/api/auth/mfa/setup", {});
      assert.equal(setup.status, 503);
      assert.equal(setup.data.error, "MFA secret encryption is not configured");
    } finally {
      await stopServer(prodServer);
    }
  });

  await test("production mode fails closed when an invalid encryption key is configured", async () => {
    const port = PORT + 2;
    const badServer = startServer(port, path.join(TMP, "bad-key-data"), {
      NODE_ENV: "production",
      AETHER_MULTI_USER: "",
      AETHER_ENCRYPTION_KEY: "not-a-valid-key",
    });
    try {
      const start = Date.now();
      while (badServer.child.exitCode === null && Date.now() - start < 15000) await sleep(100);
      assert.notEqual(badServer.child.exitCode, null, "server should exit on invalid encryption key");
      assert.match(badServer.log, /MFA secret encryption configuration is invalid/);
    } finally {
      await stopServer(badServer);
    }
  });

  console.log(`\nmfa-vault-api: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
