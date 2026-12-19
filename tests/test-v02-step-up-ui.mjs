import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-step-up-ui-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_STEP_UP_UI_PORT || 8816);
const CDP_PORT = Number(process.env.AETHER_V02_STEP_UP_UI_CDP || 9365);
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

let cookieHeader = "";
let adminCookieValue = "";
async function apiReq(p, method = "GET", body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookieHeader) headers.cookie = cookieHeader;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  for (const c of res.headers.getSetCookie?.() || []) {
    const first = c.split(";")[0];
    if (first.startsWith("aether_session=")) {
      cookieHeader = first;
      adminCookieValue = first.slice("aether_session=".length);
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

function startServer() {
  const env = {
    ...process.env,
    AETHER_DATA_DIR: path.join(TMP, "data"),
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_MULTI_USER: "1",
    AETHER_ENCRYPTION_KEY: KEY,
    AETHER_REQUIRE_ADMIN_MFA: "1",
    PORT: String(PORT),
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

let server = null;
let browser = null;
try {
  server = startServer();
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));

  const setup = await apiReq("/api/auth/setup", "POST", { username: "admin", password: "AdminPass123!" });
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  assert.ok(adminCookieValue, "setup must issue a session cookie");
  const mfaSetup = await apiReq("/api/auth/mfa/setup", "POST", {});
  assert.equal(mfaSetup.status, 200, JSON.stringify(mfaSetup.data));
  const secret = mfaSetup.data.secret;
  const enableStep = currentStep();
  const enabled = await apiReq("/api/auth/mfa/enable", "POST", { secret, code: totpAt(secret, enableStep) });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  const dev = await apiReq("/api/users", "POST", { username: "dev", password: "DevPass12345!", role: "developer" });
  assert.equal(dev.status, 201, JSON.stringify(dev.data));
  const devId = dev.data.id;

  browser = await launchBrowser({
    port: CDP_PORT,
    profile: path.join(TMP, "profile"),
    width: 1440,
    height: 900,
  });
  await browser.send("Network.enable");
  const cookieResult = await browser.send("Network.setCookie", {
    name: "aether_session",
    value: adminCookieValue,
    url: BASE,
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
  });
  assert.ok(cookieResult.success !== false, "session cookie must be set");
  await browser.navigate(BASE);
  await browser.waitFor(
    `document.querySelector("#admin-btn") && !document.querySelector("#admin-btn").classList.contains("hidden")`,
    20000,
    "admin button visible"
  );
  await browser.evaluate(`document.querySelector("#admin-btn").click(); true`);
  await browser.waitFor(
    `!document.querySelector("#admin-modal").classList.contains("hidden") && !!document.querySelector("#admin-tab-users")`,
    15000,
    "admin center visible"
  );
  await browser.evaluate(`document.querySelector("#admin-tab-users").click(); true`);
  await browser.waitFor(
    `!document.querySelector("#admin-panel-users").classList.contains("hidden") && !!document.querySelector('[data-user-id="${devId}"] [data-user-action="role"]')`,
    15000,
    "admin users row"
  );
  await browser.evaluate(`document.querySelector('[data-user-id="${devId}"] [data-user-action="role"]').click(); true`);
  await browser.waitFor(`!document.querySelector("#stepup-modal").classList.contains("hidden")`, 10000, "step-up modal opens");

  const modalText = await browser.evaluate(`document.querySelector("#stepup-modal").textContent`);
  assert.ok(modalText.includes("Təkrar doğrulama"), "modal title must be localized");
  await browser.evaluate(`
    document.querySelector("#stepup-password").value = "AdminPass123!";
    document.querySelector("#stepup-code").value = "000000";
    document.querySelector("#stepup-submit").click();
    true;
  `);
  await browser.waitFor(
    `!document.querySelector("#stepup-error").classList.contains("hidden") && document.querySelector("#stepup-error").textContent.includes("Yanlış şifrə və ya kod")`,
    10000,
    "localized step-up error"
  );
  assert.ok(
    await browser.evaluate(`!document.querySelector("#stepup-modal").classList.contains("hidden")`),
    "modal must stay open after failed step-up"
  );

  await browser.evaluate(`
    document.querySelector("#stepup-password").value = "AdminPass123!";
    document.querySelector("#stepup-code").value = ${JSON.stringify(totpAt(secret, enableStep + 1))};
    document.querySelector("#stepup-submit").click();
    true;
  `);
  await browser.waitFor(`document.querySelector("#stepup-modal").classList.contains("hidden")`, 15000, "step-up modal closes");
  await browser.waitFor(
    `!!document.querySelector('[data-user-id="${devId}"]') && document.querySelector('[data-user-id="${devId}"]').textContent.includes("Tərtibatçı et")`,
    15000,
    "role action retried after step-up"
  );
  const users = await apiReq("/api/users", "GET");
  assert.equal(users.status, 200);
  assert.equal(users.data.find((u) => u.id === devId)?.role, "admin");
  assert.deepEqual(browser.errors, [], "no browser errors expected");

  console.log("step-up ui: 1 check passed");
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
