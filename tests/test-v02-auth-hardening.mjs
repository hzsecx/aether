import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-auth-"));
const PORT = Number(process.env.AETHER_V02_AUTH_PORT || 8802);
const BASE = `http://127.0.0.1:${PORT}`;
const SETUP_TOKEN = "v02-bootstrap-setup-token";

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
async function req(who, method, p, body, headersExtra = {}) {
  const headers = { ...headersExtra };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (who) {
    for (const c of setCookie) {
      const first = c.split(";")[0];
      if (first.startsWith("aether_session=")) {
        who.cookie = first.endsWith("aether_session=") ? "" : first;
      }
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

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

let server = null;
let serverLog = "";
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
      AETHER_SETUP_TOKEN: SETUP_TOKEN,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      GITHUB_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => (serverLog += d.toString()));
  server.stderr.on("data", (d) => (serverLog += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + serverLog.slice(-2000));

  const admin = jar();
  const dev = jar();
  let devId = null;

  await test("first-run setup requires the configured bootstrap token", async () => {
    const noToken = await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(noToken.status, 403);
    const badToken = await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" }, {
      "x-aether-setup-token": "wrong-token",
    });
    assert.equal(badToken.status, 403);
    const wrongBody = await req(admin, "POST", "/api/auth/setup", {
      username: "admin",
      password: "AdminPass123!",
      setupToken: "wrong-body-token",
    });
    assert.equal(wrongBody.status, 403);
    const good = await req(admin, "POST", "/api/auth/setup", {
      username: "admin",
      password: "AdminPass123!",
      setupToken: SETUP_TOKEN,
    });
    assert.equal(good.status, 200);
    assert.ok(admin.cookie.startsWith("aether_session="));
  });

  await test("oversized JSON bodies are rejected with 413", async () => {
    const big = JSON.stringify({ username: "x", password: "y", padding: "a".repeat(2 * 1024 * 1024 + 100) });
    const res = await fetch(BASE + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    });
    assert.equal(res.status, 413);
    const data = await res.json();
    assert.equal(data.error, "request body too large");
  });

  await test("admin password reset revokes the target user's sessions", async () => {
    const created = await req(admin, "POST", "/api/users", {
      username: "dev",
      password: "DevPass1234!",
      role: "developer",
    });
    assert.equal(created.status, 201);
    devId = created.data.id;
    const login = await req(dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass1234!" });
    assert.equal(login.status, 200);
    assert.equal((await req(dev, "GET", "/api/state")).status, 200);
    const changed = await req(admin, "PATCH", `/api/users/${devId}`, { password: "NewDevPass1234!" });
    assert.equal(changed.status, 200);
    assert.equal((await req(dev, "GET", "/api/state")).status, 401);
    assert.equal((await req(dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass1234!" })).status, 401);
    assert.equal((await req(dev, "POST", "/api/auth/login", { username: "dev", password: "NewDevPass1234!" })).status, 200);
    assert.equal((await req(dev, "GET", "/api/state")).status, 200);
  });

  await test("admin MFA reset revokes the target user's sessions", async () => {
    const login = await req(dev, "POST", "/api/auth/login", { username: "dev", password: "NewDevPass1234!" });
    assert.equal(login.status, 200);
    assert.equal((await req(dev, "GET", "/api/state")).status, 200);
    const reset = await req(admin, "PATCH", `/api/users/${devId}`, { resetMfa: true });
    assert.equal(reset.status, 200);
    assert.equal((await req(dev, "GET", "/api/state")).status, 401);
  });

  console.log(`\nauth-hardening: ${passed} checks passed`);
} finally {
  try { server?.kill(); } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
