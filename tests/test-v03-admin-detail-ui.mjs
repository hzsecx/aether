import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-admin-detail-ui-"));
const PORT = Number(process.env.AETHER_V03_ADMIN_DETAIL_UI_PORT || 8826);
const CDP_PORT = Number(process.env.AETHER_V03_ADMIN_DETAIL_UI_CDP || 9374);
const BASE = `http://127.0.0.1:${PORT}`;
const SCREENS = path.join(ROOT, "data", "v03-screens");
fs.mkdirSync(SCREENS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const dir of ["data", "repos", "ws", "user-ws", "seed-workspace"]) {
  fs.mkdirSync(path.join(TMP, dir), { recursive: true });
}
const now = Date.now();
const dataDir = path.join(TMP, "data");
fs.writeFileSync(path.join(dataDir, "users.json"), JSON.stringify([
  {
    id: "dev-1",
    username: "dev",
    role: "developer",
    active: true,
    mfaEnabled: false,
    createdAt: now - 86400000,
    updatedAt: now - 3600000,
    lastLoginAt: now - 1800000,
    aiMonthlyTokenLimit: 200000,
    aiMonthlyCostLimit: null,
  },
]));
fs.writeFileSync(path.join(dataDir, "projects.json"), JSON.stringify([
  {
    id: "proj-1",
    name: "Demo Layihə",
    owner: "acme",
    repo: "demo",
    repoUrl: "https://github.com/acme/demo",
    defaultBranch: "main",
    baseSha: "abcdef1234567890abcdef1234567890abcdef12",
    createdAt: now - 172800000,
    updatedAt: now - 7200000,
  },
]));
fs.writeFileSync(path.join(dataDir, "permissions.json"), JSON.stringify([
  {
    projectId: "proj-1",
    userId: "dev-1",
    paths: ["src/**", "README.md"],
    denyPaths: ["src/secret/**"],
    createdAt: now - 86400000,
    updatedAt: now - 3600000,
  },
]));
fs.writeFileSync(path.join(dataDir, "user-workspaces.json"), JSON.stringify([
  {
    id: "ws-1",
    projectId: "proj-1",
    userId: "local",
    dir: path.join(TMP, "seed-workspace"),
    baseSha: "abcdef1234567890abcdef1234567890abcdef12",
    createdAt: now - 3600000,
    updatedAt: now - 1800000,
  },
]));
fs.writeFileSync(path.join(dataDir, "security-events.json"), JSON.stringify([
  {
    id: "ev-1",
    at: now - 600000,
    type: "auth.mfa",
    severity: "warning",
    username: "dev",
    ip: "127.0.0.1",
    userAgent: "aether-test",
    detail: { sessionId: "sess-abc", by: "admin" },
  },
]));

const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    AETHER_MULTI_USER: "0",
    AETHER_SKIP_ACP_BOOT: "1",
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_CWD: path.join(TMP, "ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (chunk) => (serverLog += chunk.toString()));
server.stderr.on("data", (chunk) => (serverLog += chunk.toString()));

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
    await sleep(120);
  }
  if (!ready) throw new Error("server did not start\n" + serverLog.slice(-2000));

  browser = await launchBrowser({
    port: CDP_PORT,
    profile: path.join(TMP, "chrome"),
    width: 1440,
    height: 900,
  });
  const click = (selector) => browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);

  // 1. Real user detail page from seeded server data.
  await browser.navigate(BASE + "/admin/users/dev-1");
  await browser.waitFor(
    `location.pathname === '/admin/users/dev-1' && !document.getElementById('admin-panel-user-detail')?.classList.contains('hidden') && document.querySelectorAll('#admin-user-detail .kpi').length === 4 && document.querySelector('#admin-user-detail .admin-detail-content')`,
    20000,
    "real user detail page",
  );
  await browser.sleep(150);
  const userDetail = await browser.evaluate(`(() => ({
    heading: document.getElementById('admin-modal-title')?.textContent || '',
    breadcrumb: document.getElementById('admin-breadcrumb-current')?.textContent || '',
    primary: document.getElementById('admin-primary-action')?.textContent || '',
    text: document.getElementById('admin-user-detail')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    kpis: [...document.querySelectorAll('#admin-user-detail .kpi')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()),
    codes: [...document.querySelectorAll('#admin-user-detail .admin-detail-code')].map((n) => n.textContent),
    projectLink: Boolean(document.querySelector('#admin-user-detail [data-admin-path="/admin/projects/proj-1/permissions"]')),
  }))()`);
  check("user detail route renders real profile and heading", userDetail.heading === "dev" && userDetail.breadcrumb === "dev" && userDetail.primary === "İstifadəçilərə qayıt" && /Tərtibatçı/.test(userDetail.text) && /200\.0k/.test(userDetail.text), JSON.stringify(userDetail));
  check("user detail shows real permission project, path and deny rules", userDetail.projectLink && userDetail.codes.includes("src/**") && userDetail.codes.includes("README.md") && userDetail.codes.includes("src/secret/**") && /Demo Layihə/.test(userDetail.text), JSON.stringify(userDetail));
  await browser.screenshot(path.join(SCREENS, "admin-user-detail.png"));

  // Follow the user detail permission link into the real project permissions page.
  await click('#admin-user-detail [data-admin-path="/admin/projects/proj-1/permissions"]');
  await browser.waitFor(
    `location.pathname === '/admin/projects/proj-1/permissions' && !document.getElementById('admin-panel-project-detail')?.classList.contains('hidden') && /Demo Layihə/.test(document.getElementById('admin-modal-title')?.textContent || '') && /src\\/\\*\\*/.test(document.getElementById('admin-project-detail')?.textContent || '')`,
    15000,
    "project permissions detail page",
  );
  await browser.sleep(120);
  const permissions = await browser.evaluate(`(() => ({
    heading: document.getElementById('admin-modal-title')?.textContent || '',
    text: document.getElementById('admin-project-detail')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    activeNav: document.querySelector('#admin-project-detail .admin-detail-nav-item.active')?.textContent || '',
    codes: [...document.querySelectorAll('#admin-project-detail .admin-detail-code')].map((n) => n.textContent),
    userLink: Boolean(document.querySelector('#admin-project-detail [data-admin-path="/admin/users/dev-1"]')),
    readOnlyNote: /read-only/.test(document.getElementById('admin-project-detail')?.textContent || ''),
  }))()`);
  check("project permissions detail renders real member, paths and deny paths", permissions.heading === "Demo Layihə · İcazələr" && permissions.activeNav === "İcazələr" && /dev/.test(permissions.text) && permissions.codes.includes("src/**") && permissions.codes.includes("src/secret/**") && permissions.userLink, JSON.stringify(permissions));
  check("project permissions detail explains read-only scope and links to list editing", permissions.readOnlyNote && /Layihələr bölməsində redaktə et/.test(permissions.text), JSON.stringify(permissions));
  await browser.screenshot(path.join(SCREENS, "admin-project-permissions.png"));

  // Switch to project overview and members through in-page navigation.
  await click('#admin-project-detail .admin-detail-nav-item[data-admin-path="/admin/projects/proj-1"]');
  await browser.waitFor(
    `location.pathname === '/admin/projects/proj-1' && /Demo Layihə/.test(document.getElementById('admin-modal-title')?.textContent || '') && document.querySelectorAll('#admin-project-detail .kpi').length === 4`,
    15000,
    "project overview detail",
  );
  const overview = await browser.evaluate(`(() => ({
    heading: document.getElementById('admin-modal-title')?.textContent || '',
    breadcrumb: document.getElementById('admin-breadcrumb-current')?.textContent || '',
    text: document.getElementById('admin-project-detail')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    kpis: [...document.querySelectorAll('#admin-project-detail .kpi')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()),
    activeNav: document.querySelector('#admin-project-detail .admin-detail-nav-item.active')?.textContent || '',
  }))()`);
  check("project overview shows real repo metadata, workspace badge and KPIs", overview.heading === "Demo Layihə" && overview.breadcrumb === "Demo Layihə" && overview.activeNav === "Geniş baxış" && /acme\/demo/.test(overview.text) && /main/.test(overview.text) && /iş sahəsi hazır/.test(overview.text) && /abcdef123456/.test(overview.text) && /Demo Layihə/.test(overview.text), JSON.stringify(overview));
  check("project overview KPI strip reports real member and path counts", overview.kpis.length === 4 && overview.kpis[0].includes("1") && overview.kpis[1].includes("2") && overview.kpis[2].includes("1") && /hazır/.test(overview.kpis[3]), JSON.stringify(overview.kpis));

  // Members route directly via reload and navigate to user detail.
  await browser.navigate(BASE + "/admin/projects/proj-1/members");
  await browser.waitFor(
    `location.pathname === '/admin/projects/proj-1/members' && /Demo Layihə · Üzvlər/.test(document.getElementById('admin-modal-title')?.textContent || '') && document.querySelector('#admin-project-detail table tbody tr')`,
    20000,
    "project members route",
  );
  const members = await browser.evaluate(`(() => ({
    heading: document.getElementById('admin-modal-title')?.textContent || '',
    rowText: document.querySelector('#admin-project-detail table tbody tr')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    userLink: document.querySelector('#admin-project-detail [data-admin-path="/admin/users/dev-1"]')?.textContent || '',
    codes: [...document.querySelectorAll('#admin-project-detail table .admin-detail-code')].map((n) => n.textContent),
  }))()`);
  check("project members page lists real permission members and paths", members.heading === "Demo Layihə · Üzvlər" && /dev/.test(members.rowText) && /dev-1/.test(members.rowText) && members.codes.includes("src/**") && /İstifadəçiyə bax/.test(members.userLink), JSON.stringify(members));
  await click('#admin-project-detail [data-admin-path="/admin/users/dev-1"]');
  await browser.waitFor(
    `location.pathname === '/admin/users/dev-1' && /dev/.test(document.getElementById('admin-modal-title')?.textContent || '') && !document.getElementById('admin-panel-user-detail')?.classList.contains('hidden')`,
    15000,
    "member link back to user detail",
  );
  await browser.evaluate(`history.back()`);
  await browser.waitFor(
    `location.pathname === '/admin/projects/proj-1/members' && !document.getElementById('admin-panel-project-detail')?.classList.contains('hidden')`,
    10000,
    "back to project members",
  );
  check("project member to user detail round-trip uses history routes", true);

  // Security events with object details must never show [object Object].
  await browser.navigate(BASE + "/admin/security");
  await browser.waitFor(
    `location.pathname === '/admin/security' && !document.getElementById('admin-panel-security')?.classList.contains('hidden') && document.querySelector('#admin-security .sec-event')`,
    20000,
    "security events loaded",
  );
  await browser.sleep(120);
  const secCollapsed = await browser.evaluate(`(() => ({
    text: document.getElementById('admin-security')?.textContent || '',
    detail: document.querySelector('#admin-security .sec-event .truncate.muted')?.textContent || '',
  }))()`);
  check("security event list formats object detail as readable JSON", !secCollapsed.text.includes("[object Object]") && /"sessionId":"sess-abc"/.test(secCollapsed.detail), JSON.stringify(secCollapsed));
  await click("#admin-security .sec-event");
  await browser.waitFor(`/Hadisə ID/.test(document.getElementById('admin-security')?.textContent || '')`, 8000, "security detail expanded");
  const secExpanded = await browser.evaluate(`(() => ({
    text: document.getElementById('admin-security')?.textContent || '',
    kv: [...document.querySelectorAll('#admin-security .system-kv')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()),
  }))()`);
  check("expanded security detail renders structured object without [object Object]", !secExpanded.text.includes("[object Object]") && secExpanded.kv.some((row) => /Detal/.test(row) && /"by":"admin"/.test(row)), JSON.stringify(secExpanded));
  await browser.screenshot(path.join(SCREENS, "admin-security-detail.png"));

  // Mobile detail page stays inside the viewport.
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.navigate(BASE + "/admin/projects/proj-1/permissions");
  await browser.waitFor(
    `location.pathname === '/admin/projects/proj-1/permissions' && document.querySelector('#admin-project-detail .admin-detail-content')`,
    20000,
    "mobile project permissions detail",
  );
  await browser.sleep(150);
  const mobile = await browser.evaluate(`(() => {
    const content = document.querySelector('#admin-project-detail .admin-detail-content')?.getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      contentRight: content ? Math.round(content.right) : null,
      contentLeft: content ? Math.round(content.left) : null,
      width: content ? Math.round(content.width) : null,
    };
  })()`);
  check("mobile detail page has no document overflow", mobile.overflowX <= 0 && mobile.contentLeft >= 0 && mobile.contentRight <= 391 && mobile.width > 0, JSON.stringify(mobile));
  await browser.screenshot(path.join(SCREENS, "admin-project-detail-mobile.png"));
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

console.log(`\nadmin-detail-ui: ${passed} checks passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
