import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { argon2idAvailable } from "../src/auth/passwords.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-password-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_PASSWORD_PORT || 8818);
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

let server = null;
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

try {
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
      AETHER_ENCRYPTION_KEY: KEY,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      GITHUB_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", (d) => (logs += d.toString()));
  server.stderr.on("data", (d) => (logs += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + logs.slice(-2000));

  const first = jar();
  const second = jar();
  const OLD_PASSWORD = "AdminPass123!";
  const NEW_PASSWORD = "NewAdminPass456!";

  await test("password change rejects unauthenticated, wrong current password, weak and unchanged passwords", async () => {
    assert.equal((await req(jar(), "POST", "/api/auth/password", { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD })).status, 401);
    assert.equal((await req(first, "POST", "/api/auth/setup", { username: "admin", password: OLD_PASSWORD })).status, 200);
    assert.equal((await req(second, "POST", "/api/auth/login", { username: "admin", password: OLD_PASSWORD })).status, 200);
    const wrong = await req(first, "POST", "/api/auth/password", { currentPassword: "WrongPassword!", newPassword: NEW_PASSWORD });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.data.error, "Invalid password");
    const weak = await req(first, "POST", "/api/auth/password", { currentPassword: OLD_PASSWORD, newPassword: "short" });
    assert.equal(weak.status, 400);
    assert.equal(weak.data.error, "Password must be at least 10 characters");
    const same = await req(first, "POST", "/api/auth/password", { currentPassword: OLD_PASSWORD, newPassword: OLD_PASSWORD });
    assert.equal(same.status, 400);
    assert.equal(same.data.error, "New password must differ from current password");
    const still = await req(first, "GET", "/api/auth/status");
    assert.equal(still.data.authenticated, true);
    const secondStill = await req(second, "GET", "/api/auth/status");
    assert.equal(secondStill.data.authenticated, true);
  });

  await test("successful change rotates current session, revokes other sessions and updates login password", async () => {
    const oldFirstCookie = first.cookie;
    const oldSecondCookie = second.cookie;
    const changed = await req(first, "POST", "/api/auth/password", { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.equal(changed.data.rotated, true);
    assert.equal(changed.data.user.username, "admin");
    assert.notEqual(first.cookie, oldFirstCookie);

    const rotatedStatus = await req(first, "GET", "/api/auth/status");
    assert.equal(rotatedStatus.data.authenticated, true);
    const projects = await req(first, "GET", "/api/projects");
    assert.equal(projects.status, 200);

    const staleFirst = await req({ cookie: oldFirstCookie }, "GET", "/api/projects");
    assert.equal(staleFirst.status, 401);
    const staleSecond = await req({ cookie: oldSecondCookie }, "GET", "/api/projects");
    assert.equal(staleSecond.status, 401);

    const oldLogin = await req(jar(), "POST", "/api/auth/login", { username: "admin", password: OLD_PASSWORD });
    assert.equal(oldLogin.status, 401);
    const newLogin = await req(jar(), "POST", "/api/auth/login", { username: "admin", password: NEW_PASSWORD });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.data.user.username, "admin");

    const stored = JSON.parse(fs.readFileSync(path.join(TMP, "data", "users.json"), "utf8")).find((u) => u.username === "admin");
    assert.ok(!stored.passwordHash.includes(NEW_PASSWORD));
    assert.ok(stored.passwordHash.startsWith(argon2idAvailable() ? "argon2id$m=19456,t=2,p=1$" : "scrypt$"));
    const audit = await req(first, "GET", "/api/audit?action=auth.password.change");
    assert.equal(audit.status, 200);
    assert.ok(Array.isArray(audit.data) && audit.data.some((e) => e.action === "auth.password.change" && e.detail?.sessionsRevoked === true));
    const events = await req(first, "GET", "/api/security/events?type=auth.password.changed");
    assert.equal(events.status, 200);
    assert.ok(JSON.stringify(events.data).includes("auth.password.changed"));
  });

  await test("repeated wrong current password attempts are rate limited", async () => {
    const who = jar();
    const login = await req(who, "POST", "/api/auth/login", { username: "admin", password: NEW_PASSWORD });
    assert.equal(login.status, 200);
    for (let i = 0; i < 10; i++) {
      const wrong = await req(who, "POST", "/api/auth/password", {
        currentPassword: `WrongPassword${i}!`,
        newPassword: "AnotherPass789!",
      });
      assert.equal(wrong.status, 401, `attempt ${i + 1}: ${JSON.stringify(wrong.data)}`);
    }
    const limited = await req(who, "POST", "/api/auth/password", {
      currentPassword: NEW_PASSWORD,
      newPassword: "AnotherPass789!",
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.data.error, "Too many failed login attempts");
    assert.ok(Number(limited.data.retryAfter) > 0);
  });

  console.log(`\npassword-change: ${passed} checks passed`);
} finally {
  try { server?.kill(); } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
