import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-emergency-ui-"));
const PORT = Number(process.env.AETHER_V02_EMERGENCY_UI_PORT || 8821);
const CDP_PORT = Number(process.env.AETHER_V02_EMERGENCY_UI_CDP || 9367);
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
  const tabClicked = await browser.evaluate(`document.querySelector("#admin-tab-emergency").click(); true`);
  assert.equal(tabClicked, true);
  await browser.waitFor(
    `!document.querySelector("#admin-panel-emergency").classList.contains("hidden") && document.querySelector("#emergency-status").textContent.includes("Lockdown: deaktiv")`,
    10000,
    "emergency panel loads"
  );

  await browser.evaluate(`document.querySelector('[data-emergency-action="freeze-workspace"]').click(); true`);
  await browser.waitFor(
    `document.querySelector("#emergency-status").textContent.includes("İş sahəsi: dondurulub")`,
    15000,
    "freeze workspace button updates status"
  );
  const freezeState = await apiReq("/api/emergency/status");
  assert.equal(freezeState.status, 200);
  assert.equal(freezeState.data.workspaceFrozen, true);

  await browser.evaluate(`
    document.querySelector("#emergency-recover-confirm").value = "RECOVER";
    document.querySelector("#emergency-recover-btn").click();
    true;
  `);
  await browser.waitFor(
    `document.querySelector("#emergency-status").textContent.includes("İş sahəsi: açıq") && document.querySelector("#emergency-recover-confirm").value === ""`,
    15000,
    "recover restores flags"
  );
  const recoveredState = await apiReq("/api/emergency/status");
  assert.equal(recoveredState.status, 200);
  assert.equal(recoveredState.data.workspaceFrozen, false);
  assert.deepEqual(browser.errors, [], "no browser errors expected");

  console.log("emergency ui: 1 check passed");
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
