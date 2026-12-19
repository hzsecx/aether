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
    activeTab: (document.querySelector('#admin-modal .admin-nav-item.active')?.id || '').replace(/^admin-tab-/, '') || null,
    projectsVisible: !document.getElementById('admin-panel-projects')?.classList.contains('hidden'),
    usageVisible: !document.getElementById('admin-panel-usage')?.classList.contains('hidden'),
    projectDetailVisible: !document.getElementById('admin-panel-project-detail')?.classList.contains('hidden'),
    userDetailVisible: !document.getElementById('admin-panel-user-detail')?.classList.contains('hidden'),
    breadcrumb: document.getElementById('admin-breadcrumb-current')?.textContent || '',
    heading: document.getElementById('admin-modal-title')?.textContent || '',
    subtitle: document.getElementById('admin-page-subtitle')?.textContent || '',
    primary: document.getElementById('admin-primary-action')?.textContent || '',
    primaryAction: document.getElementById('admin-primary-action')?.dataset.adminPrimary || '',
    bodyClass: document.body.classList.contains('admin-open'),
    title: document.title,
    shell: (() => {
      const rect = (sel) => {
        const n = document.querySelector(sel);
        if (!n) return null;
        const r = n.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      };
      return { sidebar: rect('.admin-sidebar'), workspace: rect('.admin-workspace'), content: rect('.admin-content'), overflowX: document.documentElement.scrollWidth - window.innerWidth };
    })(),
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
  check("Admin Center is a full application shell with its own sidebar and topbar", current.bodyClass && current.shell.sidebar.w === 248 && current.shell.workspace.x === 248 && current.shell.workspace.h >= 800 && current.heading === "Layihələr", JSON.stringify(current.shell));
  check("page header shows subtitle and primary action for the active section", /Layihələri/.test(current.subtitle) && current.primary === "Yeni layihə" && current.primaryAction === "focus-new-project", JSON.stringify(current));
  await click("#admin-primary-action");
  await browser.sleep(120);
  const focused = await browser.evaluate(`document.activeElement?.id`);
  check("section primary action focuses the new project form", focused === "new-project-name", String(focused));

  // Tab clicks update the URL through the router.
  await click("#admin-tab-usage");
  await browser.waitFor(
    `location.pathname === '/admin/usage' && !document.getElementById('admin-panel-usage')?.classList.contains('hidden')`,
    15000,
    "usage route after tab click",
  );
  current = await state();
  check("clicking an admin tab pushes its canonical URL", current.path === "/admin/usage" && current.breadcrumb === "İstifadə", JSON.stringify(current));
  check("clicking a section updates heading and primary action", current.heading === "İstifadə" && current.primary === "Yenilə" && current.primaryAction === "refresh-usage", JSON.stringify(current));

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

  // Nested project route opens the real project detail page; missing IDs stay honest.
  await browser.navigate(BASE + "/admin/projects/demo/permissions");
  await browser.waitFor(
    `location.pathname === '/admin/projects/demo/permissions' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-project-detail')?.classList.contains('hidden') && /tapılmadı/.test(document.getElementById('admin-project-detail')?.textContent || '')`,
    20000,
    "nested project admin route",
  );
  current = await state();
  check("nested project URL opens detail page and reports missing project honestly", !current.modalHidden && current.projectDetailVisible && current.path === "/admin/projects/demo/permissions" && current.heading === "Layihə tapılmadı" && current.primaryAction === "goto-projects", JSON.stringify(current));

  await browser.navigate(BASE + "/admin/users/missing-user-id");
  await browser.waitFor(
    `location.pathname === '/admin/users/missing-user-id' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-user-detail')?.classList.contains('hidden') && /tapılmadı/.test(document.getElementById('admin-user-detail')?.textContent || '')`,
    20000,
    "missing user detail route",
  );
  current = await state();
  check("user detail URL reports missing user honestly and keeps path", !current.modalHidden && current.userDetailVisible && current.path === "/admin/users/missing-user-id" && current.heading === "İstifadəçi tapılmadı" && current.primaryAction === "goto-users", JSON.stringify(current));

  // Admin overview uses real API-backed counts and quick links.
  await browser.navigate(BASE + "/admin");
  await browser.waitFor(
    `location.pathname === '/admin' && !document.getElementById('admin-modal')?.classList.contains('hidden') && document.querySelectorAll('#admin-overview .kpi').length === 4`,
    20000,
    "admin overview route",
  );
  current = await state();
  const overview = await browser.evaluate(`(() => ({
    kpis: [...document.querySelectorAll('#admin-overview .kpi')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()),
    quick: document.querySelectorAll('#admin-overview [data-admin-route]').length,
    content: Boolean(document.querySelector('#admin-overview .admin-overview-content')),
  }))()`);
  check("overview page renders four real-data KPI cards and route links", current.activeTab === "overview" && current.heading === "İcmal" && current.primaryAction === "goto-changes" && overview.kpis.length === 4 && overview.quick >= 5 && overview.content, JSON.stringify({ current, overview }));
  await click('#admin-overview [data-admin-route="users"]');
  await browser.waitFor(
    `location.pathname === '/admin/users' && !document.getElementById('admin-panel-users')?.classList.contains('hidden')`,
    15000,
    "overview quick link routes to users",
  );
  current = await state();
  check("overview quick link navigates to its Admin Center section", current.activeTab === "users" && current.breadcrumb === "İstifadəçilər", JSON.stringify(current));

  // Planned plan routes render an honest pending page instead of fake data.
  await browser.navigate(BASE + "/admin/invitations");
  await browser.waitFor(
    `location.pathname === '/admin/invitations' && !document.getElementById('admin-panel-pending')?.classList.contains('hidden') && /hazırlanmayıb/.test(document.getElementById('admin-pending')?.textContent || '')`,
    20000,
    "pending admin route",
  );
  current = await state();
  check("planned admin route shows honest pending page and preserves URL", current.path === "/admin/invitations" && current.activeTab === null && current.heading === "Dəvətlər" && current.primaryAction === "goto-users" && current.breadcrumb === "Dəvətlər", JSON.stringify(current));

  // Mobile Admin Center stays inside the viewport with horizontal nav scrolling.
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.navigate(BASE + "/admin/projects");
  await browser.waitFor(
    `location.pathname === '/admin/projects' && !document.getElementById('admin-modal')?.classList.contains('hidden') && !document.getElementById('admin-panel-projects')?.classList.contains('hidden')`,
    20000,
    "mobile admin projects route",
  );
  await browser.sleep(200);
  const mobile = await browser.evaluate(`(() => {
    const rect = (sel) => {
      const n = document.querySelector(sel);
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const side = document.querySelector('.admin-sidebar');
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      sidebar: rect('.admin-sidebar'),
      workspace: rect('.admin-workspace'),
      topbar: rect('.admin-topbar'),
      content: rect('.admin-content'),
      navScroll: side ? side.scrollWidth >= side.clientWidth : false,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      topbarOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  check("mobile Admin Center uses a single-column shell without document overflow", mobile.overflowX <= 0 && mobile.sidebar.x === 0 && mobile.sidebar.w === 390 && mobile.sidebar.h < 180 && mobile.workspace.y >= mobile.sidebar.h - 2 && mobile.workspace.w === 390, JSON.stringify(mobile));
  check("mobile Admin Center topbar and content remain inside viewport", mobile.topbar.x >= 0 && mobile.topbar.x + mobile.topbar.w <= 391 && mobile.content.x >= 0 && mobile.content.x + mobile.content.w <= 391 && !mobile.topbarOverflow, JSON.stringify(mobile));
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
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
