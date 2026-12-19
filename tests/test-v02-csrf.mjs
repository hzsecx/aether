import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCsrfPolicy, isCsrfStrictConfigured } from "../src/security/csrf.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-csrf-"));
const PORT = Number(process.env.AETHER_V02_CSRF_PORT || 8814);
const BASE = `http://127.0.0.1:${PORT}`;
const EVIL = "https://evil.example";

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
  await test("CSRF policy unit behavior for strict and non-strict modes", async () => {
    const dev = createCsrfPolicy({ multiUser: true, strict: false, production: false });
    assert.equal(dev.evaluate({ method: "POST", headers: { host: "app.test" } }).allowed, true);
    assert.equal(dev.evaluate({ method: "GET", headers: {} }).allowed, true);
    assert.equal(
      dev.evaluate({ method: "POST", headers: { host: "app.test", origin: "https://app.test" } }).allowed,
      true,
    );
    assert.equal(
      dev.evaluate({ method: "POST", headers: { host: "app.test", origin: "https://evil.example" } }).allowed,
      false,
    );
    assert.equal(
      dev.evaluate({ method: "POST", headers: { host: "app.test", "sec-fetch-site": "cross-site" } }).allowed,
      false,
    );
    const strict = createCsrfPolicy({ multiUser: true, strict: false, production: true });
    assert.equal(strict.strict, true);
    assert.equal(strict.evaluate({ method: "POST", headers: { host: "app.test" } }).allowed, false);
    assert.equal(
      strict.evaluate({ method: "POST", headers: { host: "app.test", "sec-fetch-site": "same-origin" } }).allowed,
      true,
    );
    assert.equal(
      strict.evaluate({ method: "POST", headers: { host: "app.test", referer: "https://app.test/chat" } }).allowed,
      true,
    );
    assert.equal(
      strict.evaluate({ method: "POST", headers: { host: "app.test", referer: "https://evil.example/x" } }).allowed,
      false,
    );
    assert.equal(
      strict.evaluate({ method: "POST", headers: { host: "app.test", "x-forwarded-host": "public.test", origin: "https://public.test" } }).allowed,
      true,
    );
    const legacy = createCsrfPolicy({ multiUser: false, strict: true, production: true });
    assert.equal(legacy.evaluate({ method: "POST", headers: {} }).allowed, true);
    assert.equal(isCsrfStrictConfigured({ AETHER_CSRF_STRICT: "1" }), true);
    assert.equal(isCsrfStrictConfigured({ AETHER_CSRF_STRICT: "no" }), false);
    assert.equal(isCsrfStrictConfigured({}), false);
  });

  server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      AETHER_MULTI_USER: "1",
      AETHER_CSRF_STRICT: "1",
      AETHER_DATA_DIR: path.join(TMP, "data"),
      AETHER_REPOS_DIR: path.join(TMP, "repos"),
      AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
      AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
      AETHER_TERMINAL_RUNTIME: "disabled",
      GITHUB_TOKEN: "",
      GITHUB_WEBHOOK_SECRET: "",
      PORT: String(PORT),
      HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d.toString()));
  server.stderr.on("data", (d) => (log += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + log.slice(-2000));

  const admin = jar();

  await test("strict CSRF requires same-origin evidence for cookie-authenticated mutations", async () => {
    const setup = await req(
      admin,
      "POST",
      "/api/auth/setup",
      { username: "admin", password: "AdminPass123!" },
      { origin: BASE },
    );
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const noEvidence = await req(admin, "POST", "/api/users", {
      username: "devblocked",
      password: "DevPass1234!",
      role: "developer",
    });
    assert.equal(noEvidence.status, 403);
    assert.equal(noEvidence.data.error, "invalid origin");
    const crossOrigin = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devcross", password: "DevPass1234!", role: "developer" },
      { origin: EVIL },
    );
    assert.equal(crossOrigin.status, 403);
    const crossFetch = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devfetch", password: "DevPass1234!", role: "developer" },
      { "sec-fetch-site": "cross-site" },
    );
    assert.equal(crossFetch.status, 403);
    const badReferer = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devref", password: "DevPass1234!", role: "developer" },
      { referer: EVIL + "/page" },
    );
    assert.equal(badReferer.status, 403);
    const sameOrigin = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devok", password: "DevPass1234!", role: "developer" },
      { origin: BASE },
    );
    assert.ok([200, 201].includes(sameOrigin.status), JSON.stringify(sameOrigin.data));
    const sameFetch = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devfetchok", password: "DevPass1234!", role: "developer" },
      { "sec-fetch-site": "same-origin" },
    );
    assert.ok([200, 201].includes(sameFetch.status), JSON.stringify(sameFetch.data));
    const sameReferer = await req(
      admin,
      "POST",
      "/api/users",
      { username: "devrefok", password: "DevPass1234!", role: "developer" },
      { referer: BASE + "/chat" },
    );
    assert.ok([200, 201].includes(sameReferer.status), JSON.stringify(sameReferer.data));
  });

  await test("strict CSRF keeps safe methods, login with same-origin Referer and webhook exempt", async () => {
    assert.equal((await req(null, "GET", "/api/health")).status, 200);
    const noEvidenceLogin = await req(null, "POST", "/api/auth/login", {
      username: "devok",
      password: "DevPass1234!",
    });
    assert.equal(noEvidenceLogin.status, 403);
    const login = await req(
      jar(),
      "POST",
      "/api/auth/login",
      { username: "devok", password: "DevPass1234!" },
      { referer: BASE + "/" },
    );
    assert.equal(login.status, 200);
    assert.equal(login.data.user.username, "devok");
    const webhook = await req(null, "POST", "/api/github/webhook", { ping: true });
    assert.equal(webhook.status, 503);
    assert.equal(webhook.data.error, "webhook secret is not configured");
  });

  console.log(`\ncsrf: ${passed} checks passed`);
} finally {
  try {
    server?.kill();
  } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
