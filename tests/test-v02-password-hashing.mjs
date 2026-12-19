import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  argon2idAvailable,
  dummyPasswordCheck,
  hashPassword,
  passwordHashNeedsUpgrade,
  resolvePasswordHashing,
  verifyPassword,
} from "../src/auth/passwords.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-pwhash-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_PWHASH_PORT || 8820);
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

function makeScryptHash(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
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
let extraServers = [];
try {
  await test("password module selects Argon2id when available, honors scrypt mode and validates env", async () => {
    const available = argon2idAvailable();
    const auto = resolvePasswordHashing({});
    assert.equal(auto.mode, available ? "argon2id" : "scrypt");
    assert.equal(resolvePasswordHashing({ AETHER_PASSWORD_HASHING: "auto" }).mode, available ? "argon2id" : "scrypt");
    assert.equal(resolvePasswordHashing({ AETHER_PASSWORD_HASHING: "scrypt" }).mode, "scrypt");
    assert.throws(() => resolvePasswordHashing({ AETHER_PASSWORD_HASHING: "md5" }), /AETHER_PASSWORD_HASHING/);
    const scryptHash = hashPassword("ScryptPass123!", { env: { AETHER_PASSWORD_HASHING: "scrypt" } });
    assert.ok(scryptHash.startsWith("scrypt$"));
    assert.equal(verifyPassword("ScryptPass123!", scryptHash), true);
    assert.equal(verifyPassword("WrongPass123!", scryptHash), false);
    assert.equal(passwordHashNeedsUpgrade(scryptHash, { env: { AETHER_PASSWORD_HASHING: "scrypt" } }), false);
    assert.equal(passwordHashNeedsUpgrade(scryptHash, { env: { AETHER_PASSWORD_HASHING: "auto" } }), available);
    assert.equal(verifyPassword("x", "unknown$aa$bb"), false);
    assert.equal(verifyPassword("x", null), false);
    assert.equal(dummyPasswordCheck("not-the-dummy-password"), false);
    if (available) {
      const argonHash = hashPassword("ArgonPass123!");
      assert.match(argonHash, /^argon2id\$m=19456,t=2,p=1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
      assert.ok(!argonHash.includes("ArgonPass123!"));
      assert.equal(verifyPassword("ArgonPass123!", argonHash), true);
      assert.equal(verifyPassword("ArgonPass124!", argonHash), false);
      assert.equal(passwordHashNeedsUpgrade(argonHash), false);
      const another = hashPassword("ArgonPass123!");
      assert.notEqual(another, argonHash);
      assert.equal(verifyPassword("ArgonPass123!", another), true);
    }
  });

  await test("new accounts store Argon2id hashes and legacy scrypt hashes upgrade on login", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const dataDir = path.join(TMP, "data");
    const usersFile = path.join(dataDir, "users.json");
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const admin = jar();
    const PASSWORD = "AdminPass123!";
    assert.equal((await req(base, admin, "POST", "/api/auth/setup", { username: "admin", password: PASSWORD })).status, 200);
    let stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    if (argon2idAvailable()) assert.ok(stored.passwordHash.startsWith("argon2id$m=19456,t=2,p=1$"), stored.passwordHash);
    else assert.ok(stored.passwordHash.startsWith("scrypt$"));
    assert.ok(!stored.passwordHash.includes(PASSWORD));

    await stopServer(server);
    const legacyHash = makeScryptHash(PASSWORD);
    const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
    const adminUser = users.find((u) => u.username === "admin");
    adminUser.passwordHash = legacyHash;
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not restart\n" + server.log.slice(-2000));
    const login = await req(base, jar(), "POST", "/api/auth/login", { username: "admin", password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    if (argon2idAvailable()) {
      assert.ok(stored.passwordHash.startsWith("argon2id$"), stored.passwordHash);
      const audit = await req(base, admin, "GET", "/api/audit?action=auth.password.rehash");
      assert.equal(audit.status, 200);
      assert.ok(Array.isArray(audit.data) && audit.data.some((e) => e.action === "auth.password.rehash" && e.detail?.algorithm === "argon2id"));
      const events = await req(base, admin, "GET", "/api/security/events?type=auth.password.rehashed");
      assert.equal(events.status, 200);
      assert.ok(JSON.stringify(events.data).includes("auth.password.rehashed"));
    } else {
      assert.equal(stored.passwordHash, legacyHash);
    }
    const login2 = await req(base, jar(), "POST", "/api/auth/login", { username: "admin", password: PASSWORD });
    assert.equal(login2.status, 200);
  });

  await test("AETHER_PASSWORD_HASHING=scrypt forces scrypt and invalid values fail boot", async () => {
    const port = PORT + 1;
    const scryptBase = `http://127.0.0.1:${port}`;
    const scryptServer = startServer(port, path.join(TMP, "scrypt-data"), { AETHER_PASSWORD_HASHING: "scrypt" });
    extraServers.push(scryptServer);
    if (!(await waitFor(scryptBase + "/api/health"))) throw new Error("scrypt server did not start\n" + scryptServer.log.slice(-2000));
    const who = jar();
    assert.equal((await req(scryptBase, who, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" })).status, 200);
    const stored = JSON.parse(fs.readFileSync(path.join(TMP, "scrypt-data", "users.json"), "utf8")).find((u) => u.username === "admin");
    assert.ok(stored.passwordHash.startsWith("scrypt$"));
    await stopServer(scryptServer);

    const badServer = startServer(PORT + 2, path.join(TMP, "bad-data"), { AETHER_PASSWORD_HASHING: "md5" });
    extraServers.push(badServer);
    const start = Date.now();
    while (badServer.child.exitCode === null && Date.now() - start < 15000) await sleep(100);
    assert.notEqual(badServer.child.exitCode, null, "invalid password hashing mode should fail boot");
    assert.match(badServer.log, /AETHER_PASSWORD_HASHING must be auto, argon2id or scrypt/);
  });

  console.log(`\npassword-hashing: ${passed} checks passed`);
} finally {
  await stopServer(server);
  for (const s of extraServers) await stopServer(s);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
