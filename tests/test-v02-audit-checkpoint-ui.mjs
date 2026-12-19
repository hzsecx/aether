import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { launchBrowser } from "../data/cdp-helper.mjs";
import { readAuditCheckpoints } from "../src/audit/audit-checkpoints.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-audit-cp-ui-"));
const KEY = "anchor-ui-test-key-0123456789abcdef";
const PORT = Number(process.env.AETHER_V02_AUDIT_CP_UI_PORT || 8818);
const CDP_PORT = Number(process.env.AETHER_V02_AUDIT_CP_UI_CDP || 9366);
const BASE = `http://127.0.0.1:${PORT}`;
const ANCHOR_FILE = path.join(TMP, "anchor", "checkpoints.json");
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
    AETHER_AUDIT_ANCHOR_KEY: KEY,
    AETHER_AUDIT_ANCHOR_FILE: ANCHOR_FILE,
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
  await browser.waitFor(`!document.querySelector("#admin-modal").classList.contains("hidden")`, 10000, "admin modal");
  await browser.evaluate(`document.querySelector("#admin-tab-audit").click(); true`);
  await browser.waitFor(
    `!document.querySelector("#admin-panel-audit").classList.contains("hidden") && !!document.querySelector("#admin-audit-checkpoint-btn")`,
    10000,
    "audit panel visible"
  );

  await browser.evaluate(`document.querySelector("#admin-audit-verify-btn").click(); true`);
  await browser.waitFor(
    `document.querySelector("#admin-audit-verify-status").textContent.includes("anchor yaradılmayıb")`,
    10000,
    "verify shows unanchored state"
  );

  await browser.evaluate(`document.querySelector("#admin-audit-checkpoint-btn").click(); true`);
  await browser.waitFor(
    `document.querySelector("#admin-audit-verify-status").textContent.includes("Anchor yaradıldı")`,
    15000,
    "checkpoint created via UI"
  );
  const anchorState = readAuditCheckpoints(ANCHOR_FILE);
  assert.equal(anchorState.ok, true);
  assert.equal(anchorState.checkpoints.length, 1);

  await browser.evaluate(`document.querySelector("#admin-audit-verify-btn").click(); true`);
  await browser.waitFor(
    `document.querySelector("#admin-audit-verify-status").textContent.includes("anchor seq") && !document.querySelector("#admin-audit-verify-status").classList.contains("error")`,
    10000,
    "verify shows anchored status"
  );
  const statusText = await browser.evaluate(`document.querySelector("#admin-audit-verify-status").textContent`);
  assert.ok(statusText.includes("Zəncir doğrudur"));
  assert.ok(statusText.includes(`seq ${anchorState.checkpoints[0].seq}`));
  assert.deepEqual(browser.errors, [], "no browser errors expected");

  console.log("audit checkpoint ui: 1 check passed");
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
