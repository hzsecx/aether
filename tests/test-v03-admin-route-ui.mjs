import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-admin-route-ui-"));
const PORT = Number(process.env.AETHER_V03_ADMIN_ROUTE_PORT || 8788);
const CDP_PORT = Number(process.env.AETHER_V03_ADMIN_ROUTE_CDP || 9380);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const dir of ["data", "repos", "ws", "user-ws"]) fs.mkdirSync(path.join(TMP, dir), { recursive: true });
const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    AETHER_MULTI_USER: "0",
    AETHER_SKIP_ACP_BOOT: "1",
    AETHER_DATA_DIR: path.join(TMP, "data"),
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_CWD: path.join(TMP, "ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (data) => (serverLog += data.toString()));
server.stderr.on("data", (data) => (serverLog += data.toString()));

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

let browser = null;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(BASE + "/health/live");
      if (response.ok) { ready = true; break; }
    } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error("server did not start\n" + serverLog.slice(-2000));

  browser = await launchBrowser({
    port: CDP_PORT,
    profile: path.join(TMP, "chrome"),
    width: 1440,
    height: 900,
  });

  const state = () => browser.evaluate(`(() => ({
    path: window.location.pathname,
    modalHidden: document.getElementById('admin-modal')?.classList.contains('hidden'),
    activeTab: (document.querySelector('#admin-modal .modal-tab.active')?.id || '').replace(/^admin-tab-/, '') || null,
    projectsVisible: !document.getElementById('admin-panel-projects')?.classList.contains('hidden'),
    usageVisible: !document.getElementById('admin-panel-usage')?.classList.contains('hidden'),
    breadcrumb: document.getElementById('admin-breadcrumb-current')?.textContent || '',
    title: document.title,
  }))()`);
  const click = (selector) => browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);

  // Deep link straight into a routed admin section.
  await browser.navigate(BASE + "/admin/projects");
  await browser.waitFor(
    `location.pathname === '/admin/projects' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-projects')?.classList.contains('hidden')`,
    20000,
    "deep-linked projects admin route",
  );
  let current = await state();
  check("deep link opens Admin Center on the matching section", !current.modalHidden && current.activeTab === "projects" && current.projectsVisible, JSON.stringify(current));
  check("deep link updates breadcrumb and page title", current.breadcrumb === "Layihələr" && /Layihələr/.test(current.title), JSON.stringify(current));

  // Tab clicks update the URL through the router.
  await click("#admin-tab-usage");
  await browser.waitFor(
    `location.pathname === '/admin/usage' && !document.getElementById('admin-panel-usage')?.classList.contains('hidden')`,
    15000,
    "usage route after tab click",
  );
  current = await state();
  check("clicking an admin tab pushes its canonical URL", current.path === "/admin/usage" && current.breadcrumb === "İstifadə", JSON.stringify(current));

  // Browser Back restores the previous route and admin section.
  await browser.evaluate(`history.back()`);
  await browser.waitFor(
    `location.pathname === '/admin/projects' && !document.getElementById('admin-panel-projects')?.classList.contains('hidden')`,
    10000,
    "back navigation to projects route",
  );
  current = await state();
  check("browser Back restores the previous Admin Center route", !current.modalHidden && current.activeTab === "projects" && current.breadcrumb === "Layihələr", JSON.stringify(current));

  // Browser Forward reopens the later route.
  await browser.evaluate(`history.forward()`);
  await browser.waitFor(
    `location.pathname === '/admin/usage' && !document.getElementById('admin-panel-usage')?.classList.contains('hidden')`,
    10000,
    "forward navigation to usage route",
  );
  current = await state();
  check("browser Forward restores the later Admin Center route", !current.modalHidden && current.activeTab === "usage" && current.breadcrumb === "İstifadə", JSON.stringify(current));

  // Closing the modal returns to the app route and Back reopens the admin section.
  await click("#admin-close");
  await browser.waitFor(
    `location.pathname === '/' && document.getElementById('admin-modal')?.classList.contains('hidden')`,
    8000,
    "close returns to app route",
  );
  current = await state();
  check("closing Admin Center returns to the app URL", current.path === "/" && current.modalHidden && current.title === "Aether", JSON.stringify(current));
  await browser.evaluate(`history.back()`);
  await browser.waitFor(
    `location.pathname === '/admin/usage' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-usage')?.classList.contains('hidden')`,
    10000,
    "back after close reopens admin route",
  );
  current = await state();
  check("browser Back after close reopens the Admin Center section", !current.modalHidden && current.activeTab === "usage", JSON.stringify(current));

  // Nested project route maps to projects until detail pages exist.
  await browser.navigate(BASE + "/admin/projects/demo/permissions");
  await browser.waitFor(
    `location.pathname === '/admin/projects/demo/permissions' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-projects')?.classList.contains('hidden')`,
    20000,
    "nested project admin route",
  );
  current = await state();
  check("nested project URL preserves its path and opens projects section", !current.modalHidden && current.activeTab === "projects" && current.path === "/admin/projects/demo/permissions", JSON.stringify(current));
} catch (err) {
  failures.push(err.message);
  console.error("ERROR", err.message);
  if (serverLog) console.error(serverLog.slice(-2000));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await sleep(150);
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* Windows may keep a Chrome lock briefly; temp directory is outside the repo */
  }
}

console.log(`\nadmin-route-ui: ${passed} checks passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
