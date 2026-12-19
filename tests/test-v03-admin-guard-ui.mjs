import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-admin-guard-ui-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V03_ADMIN_GUARD_UI_PORT || 8824);
const CDP_PORT = Number(process.env.AETHER_V03_ADMIN_GUARD_UI_CDP || 9372);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const dir of ["data", "repos", "ws", "user-ws"]) {
  fs.mkdirSync(path.join(TMP, dir), { recursive: true });
}

async function waitForServer(url, timeoutMs = 25000) {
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
    if (first.startsWith("aether_session=")) cookieHeader = first;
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
  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      AETHER_DATA_DIR: path.join(TMP, "data"),
      AETHER_REPOS_DIR: path.join(TMP, "repos"),
      AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
      AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
      AETHER_CWD: path.join(TMP, "ws"),
      AETHER_TERMINAL_RUNTIME: "disabled",
      AETHER_SKIP_ACP_BOOT: "1",
      AETHER_MULTI_USER: "1",
      AETHER_ENCRYPTION_KEY: KEY,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      GITHUB_TOKEN: "",
    },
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
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.error(`FAIL - ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const fillAuthForm = (username, password, confirm = "") =>
  `(() => {
    const set = (sel, value) => {
      const node = document.querySelector(sel);
      if (!node) return false;
      node.value = value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    };
    const ok = set("#auth-username", ${JSON.stringify(username)}) &&
      set("#auth-password", ${JSON.stringify(password)});
    if (${JSON.stringify(Boolean(confirm))}) set("#auth-confirm", ${JSON.stringify(confirm)});
    document.querySelector("#auth-submit")?.click();
    return ok;
  })()`;

let server = null;
let browser = null;
try {
  server = startServer();
  if (!(await waitForServer(BASE + "/api/health"))) {
    throw new Error("server did not start\n" + server.log.slice(-2000));
  }

  browser = await launchBrowser({
    port: CDP_PORT,
    profile: path.join(TMP, "profile"),
    width: 1440,
    height: 900,
  });

  // 1. Fresh server shows auth setup; create the initial admin through the UI.
  await browser.navigate(BASE);
  await browser.waitFor(
    `!document.querySelector("#auth-screen")?.classList.contains("hidden") && document.querySelector("#auth-title")?.textContent === "Aether-i qur" && !document.querySelector("#auth-confirm-row")?.classList.contains("hidden")`,
    20000,
    "auth setup screen",
  );
  check("fresh isolated server shows auth setup screen", true);

  await browser.evaluate(fillAuthForm("admin", "AdminPass123!", "AdminPass123!"));
  await browser.waitFor(
    `document.querySelector("#auth-screen")?.classList.contains("hidden") && !document.querySelector("#admin-btn")?.classList.contains("hidden") && !document.querySelector("#admin-nav")?.classList.contains("hidden") && document.querySelector("#auth-submit")?.disabled === false`,
    25000,
    "admin session after UI setup",
  );
  check("initial admin can be created through the UI", true);

  // Create developer through the real API as admin.
  const loginRes = await apiReq("/api/auth/login", "POST", { username: "admin", password: "AdminPass123!" });
  if (loginRes.status !== 200) {
    check("admin API login for developer creation succeeds", false, JSON.stringify(loginRes));
    throw new Error("admin API login failed");
  }
  const devRes = await apiReq("/api/users", "POST", {
    username: "developer",
    password: "DevPass12345!",
    role: "developer",
  });
  check(
    "developer user created through /api/users as admin",
    devRes.status === 201 && devRes.data?.role === "developer",
    JSON.stringify(devRes),
  );
  if (devRes.status !== 201) throw new Error("developer creation failed");

  // 2. Logout admin, login as developer in browser.
  await browser.evaluate(`document.querySelector("#logout-btn")?.click(); true`);
  await browser.waitFor(
    `!document.querySelector("#auth-screen")?.classList.contains("hidden") && document.querySelector("#auth-title")?.textContent === "Aether-ə daxil ol"`,
    15000,
    "auth screen after admin logout",
  );
  await browser.evaluate(fillAuthForm("developer", "DevPass12345!"));
  await browser.waitFor(
    `document.querySelector("#auth-screen")?.classList.contains("hidden") && document.querySelector("#app-shell") && getComputedStyle(document.querySelector("#app-shell")).display !== "none" && window.__aetherLoggedOut === false && document.querySelector("#auth-submit")?.disabled === false`,
    25000,
    "developer app shell",
  );

  const devControls = await browser.evaluate(`(() => {
    const hidden = (sel) => {
      const n = document.querySelector(sel);
      if (!n) return true;
      const cs = getComputedStyle(n);
      return n.classList.contains("hidden") || cs.display === "none" || cs.visibility === "hidden";
    };
    return {
      adminBtnHidden: hidden("#admin-btn"),
      adminNavHidden: hidden("#admin-nav"),
      path: location.pathname,
      user: document.querySelector("#current-user")?.textContent || "",
    };
  })()`);
  check(
    "developer does not see #admin-btn or #admin-nav",
    devControls.adminBtnHidden && devControls.adminNavHidden,
    JSON.stringify(devControls),
  );

  const errorsBeforeRedirect = browser.errors.length;
  await browser.navigate(BASE + "/admin/users");
  await browser.waitFor(
    `location.pathname === "/" && document.getElementById("admin-modal")?.classList.contains("hidden") && (() => {
      const toast = document.getElementById("toast");
      return Boolean(toast) && !toast.classList.contains("hidden") && /admin icazəsi/i.test(toast.textContent || "");
    })()`,
    20000,
    "developer denied admin route redirect and toast",
  );

  const denied = await browser.evaluate(`(() => {
    const hidden = (sel) => {
      const n = document.querySelector(sel);
      if (!n) return true;
      const cs = getComputedStyle(n);
      return n.classList.contains("hidden") || cs.display === "none" || cs.visibility === "hidden";
    };
    const shell = document.querySelector("#app-shell");
    const toast = document.getElementById("toast");
    return {
      path: location.pathname,
      toastText: toast?.textContent || "",
      toastVisible: Boolean(toast) && !toast.classList.contains("hidden"),
      modalHidden: document.getElementById("admin-modal")?.classList.contains("hidden") ?? true,
      panelHidden: document.getElementById("admin-panel-users")?.classList.contains("hidden") ?? true,
      adminBtnHidden: hidden("#admin-btn"),
      adminNavHidden: hidden("#admin-nav"),
      shellVisible: Boolean(shell) && getComputedStyle(shell).display !== "none" && shell.getBoundingClientRect().width > 0,
    };
  })()`);

  check(
    "developer deep link to /admin/users redirects to / with permission-denied toast",
    denied.path === "/" && denied.toastVisible && /admin icazəsi/i.test(denied.toastText) && denied.modalHidden && denied.panelHidden,
    JSON.stringify(denied),
  );
  check(
    "developer admin controls remain hidden after denied redirect",
    denied.adminBtnHidden && denied.adminNavHidden,
    JSON.stringify(denied),
  );
  check("developer retains visible app shell after redirect", denied.shellVisible, JSON.stringify({ shellVisible: denied.shellVisible }));
  const redirectErrors = browser.errors.slice(errorsBeforeRedirect);
  check("denied redirect produces no console errors", redirectErrors.length === 0, JSON.stringify(redirectErrors));

  // 4. Logout developer, login back as admin, deep link to /admin/users.
  await browser.evaluate(`document.querySelector("#logout-btn")?.click(); true`);
  await browser.waitFor(
    `!document.querySelector("#auth-screen")?.classList.contains("hidden") && document.querySelector("#auth-title")?.textContent === "Aether-ə daxil ol"`,
    15000,
    "auth screen after developer logout",
  );
  await browser.evaluate(fillAuthForm("admin", "AdminPass123!"));
  await browser.waitFor(
    `document.querySelector("#auth-screen")?.classList.contains("hidden") && !document.querySelector("#admin-btn")?.classList.contains("hidden") && window.__aetherLoggedOut === false && document.querySelector("#auth-submit")?.disabled === false`,
    25000,
    "admin session after re-login",
  );

  await browser.navigate(BASE + "/admin/users");
  await browser.waitFor(
    `location.pathname === "/admin/users" && !document.getElementById("admin-modal")?.classList.contains("hidden") && !document.getElementById("admin-panel-users")?.classList.contains("hidden") && document.getElementById("admin-breadcrumb-current")?.textContent === "İstifadəçilər"`,
    20000,
    "admin deep link opens users panel",
  );
  const adminRoute = await browser.evaluate(`(() => ({
    path: location.pathname,
    modalHidden: document.getElementById("admin-modal")?.classList.contains("hidden") ?? true,
    usersPanelHidden: document.getElementById("admin-panel-users")?.classList.contains("hidden") ?? true,
    breadcrumb: document.getElementById("admin-breadcrumb-current")?.textContent || "",
    adminBtnHidden: document.getElementById("admin-btn")?.classList.contains("hidden") ?? true,
    adminNavHidden: document.getElementById("admin-nav")?.classList.contains("hidden") ?? true,
  }))()`);
  check(
    "admin deep link opens Admin Center users panel with correct URL and breadcrumb",
    adminRoute.path === "/admin/users" && !adminRoute.modalHidden && !adminRoute.usersPanelHidden && adminRoute.breadcrumb === "İstifadəçilər",
    JSON.stringify(adminRoute),
  );
  check(
    "admin controls are visible again for admin",
    !adminRoute.adminBtnHidden && !adminRoute.adminNavHidden,
    JSON.stringify(adminRoute),
  );

  // Reload the same URL and verify the admin route survives and reopens.
  await browser.evaluate(`window.__adminGuardReloadMarker = true; true`);
  await browser.send("Page.reload", { ignoreCache: true });
  await browser.waitFor(
    `typeof window.__adminGuardReloadMarker === "undefined" && location.pathname === "/admin/users" && !document.getElementById("admin-modal")?.classList.contains("hidden") && !document.getElementById("admin-panel-users")?.classList.contains("hidden") && document.getElementById("admin-breadcrumb-current")?.textContent === "İstifadəçilər"`,
    25000,
    "admin route survives reload",
  );
  const reloaded = await browser.evaluate(`(() => ({
    path: location.pathname,
    modalHidden: document.getElementById("admin-modal")?.classList.contains("hidden") ?? true,
    usersPanelHidden: document.getElementById("admin-panel-users")?.classList.contains("hidden") ?? true,
    breadcrumb: document.getElementById("admin-breadcrumb-current")?.textContent || "",
  }))()`);
  check(
    "Admin Center reopened on /admin/users after reload",
    reloaded.path === "/admin/users" && !reloaded.modalHidden && !reloaded.usersPanelHidden && reloaded.breadcrumb === "İstifadəçilər",
    JSON.stringify(reloaded),
  );
} catch (err) {
  failures.push(err.message);
  console.error("ERROR", err.message);
  if (server?.log) console.error(server.log.slice(-2000));
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopServer(server);
  await sleep(300);
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* Windows may keep a Chrome lock briefly; temp directory is outside the repo */
  }
}

console.log(`\nadmin-guard-ui: ${passed} checks passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
