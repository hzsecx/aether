import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-layout-ui-"));
const SCREENS = path.join(ROOT, "data", "v03-screens");
fs.mkdirSync(SCREENS, { recursive: true });
const PORT = Number(process.env.AETHER_V03_LAYOUT_UI_PORT || 8784);
const CDP_PORT = Number(process.env.AETHER_V03_LAYOUT_UI_CDP || 9379);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const d of ["data", "repos", "ws", "user-ws"]) fs.mkdirSync(path.join(TMP, d), { recursive: true });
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
server.stdout.on("data", (d) => (serverLog += d.toString()));
server.stderr.on("data", (d) => (serverLog += d.toString()));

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
      const r = await fetch(BASE + "/health/live");
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error("server did not start\n" + serverLog.slice(-2000));

  browser = await launchBrowser({ port: CDP_PORT, profile: path.join(TMP, "chrome"), width: 1440, height: 900 });
  await browser.navigate(BASE + "/");
  await browser.waitFor(
    `document.querySelector('#app-shell') && getComputedStyle(document.querySelector('.main-col')).display !== 'none'`,
    20000,
    "app shell",
  );
  await browser.waitFor(`document.querySelector('#sidebar-toggle') && document.querySelector('#panel-toggle')`, 15000, "layout buttons");
  await browser.sleep(900);

  const measure = () =>
    browser.evaluate(`(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), display: cs.display, opacity: cs.opacity, visibility: cs.visibility };
      };
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        bodyClass: document.body.className,
        app: rect('#app-shell'),
        sidebar: rect('.sidebar'),
        main: rect('.main-col'),
        inspector: rect('.inspector'),
        composer: rect('.composer') || rect('#prompt'),
        promptValue: document.querySelector('#prompt')?.value ?? null,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        brandText: getComputedStyle(document.querySelector('.sidebar .brand-text')).display,
        inspectorClass: document.querySelector('.inspector')?.className || '',
      };
    })()`);

  const click = (sel) => browser.evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`);
  const screenshot = async (name) => browser.screenshot(path.join(SCREENS, name));

  // 1. Expanded desktop baseline.
  const expanded = await measure();
  check("desktop expanded keeps main content wide and composer in view", expanded.main.w > 500 && expanded.sidebar.w === 264 && expanded.inspector.w === 312, JSON.stringify(expanded));
  check("desktop expanded has no horizontal overflow", expanded.overflowX <= 0, String(expanded.overflowX));
  await screenshot("01-desktop-expanded.png");

  // Draft must survive 50 sidebar toggles and layout changes.
  await browser.evaluate(`(() => { const p = document.querySelector('#prompt'); p.value = 'layihə testi draft'; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click("#sidebar-toggle");
  await browser.sleep(120);
  const rail = await measure();
  check("collapsed sidebar becomes a compact icon rail", rail.sidebar.w === 52 && rail.sidebar.display === "flex" && rail.brandText === "none", JSON.stringify(rail));
  check("collapsed sidebar never zeroes main content", rail.main.w >= 1000 && rail.main.x === 52, JSON.stringify(rail));
  check("inspector stays in its own column when sidebar collapses", rail.inspector.x === rail.viewport.w - 312 && rail.inspector.w === 312, JSON.stringify(rail));
  check("composer remains visible in rail mode", rail.composer && rail.composer.w > 400 && rail.composer.x >= 52, JSON.stringify(rail.composer));
  await screenshot("02-desktop-rail.png");

  // Inspector hidden + rail + expanded combinations.
  await click("#panel-toggle");
  await browser.sleep(120);
  const railNoInspector = await measure();
  check("rail with inspector hidden expands main safely", railNoInspector.inspector.display === "none" && railNoInspector.main.w === railNoInspector.viewport.w - 52, JSON.stringify(railNoInspector));
  await click("#sidebar-toggle");
  await browser.sleep(120);
  const expandedNoInspector = await measure();
  check("expanded with inspector hidden expands main safely", expandedNoInspector.inspector.display === "none" && expandedNoInspector.main.w === expandedNoInspector.viewport.w - 264, JSON.stringify(expandedNoInspector));
  await screenshot("03-desktop-no-inspector.png");
  await click("#panel-toggle");
  await browser.sleep(120);

  // Focus mode combinations.
  await click("#chat-fullscreen-btn");
  await browser.sleep(120);
  const focus = await measure();
  check("focus mode gives main the full viewport", focus.sidebar.display === "none" && focus.inspector.display === "none" && focus.main.w === focus.viewport.w, JSON.stringify(focus));
  await click("#sidebar-toggle");
  await browser.sleep(120);
  const focusRail = await measure();
  check("focus mode remains full width with rail preference", focusRail.main.w === focusRail.viewport.w && focusRail.bodyClass.includes("distraction-free"), JSON.stringify(focusRail));
  await click("#chat-fullscreen-btn");
  await browser.sleep(120);

  // Ensure expanded before 50 toggles (focus test changed sidebar to rail).
  let state = await measure();
  if (state.bodyClass.includes("sidebar-collapsed")) {
    await click("#sidebar-toggle");
    await browser.sleep(100);
  }
  let zeroWidth = false;
  let overflow = false;
  let lostComposer = false;
  for (let i = 0; i < 50; i++) {
    await click("#sidebar-toggle");
    const m = await measure();
    if (!(m.main.w > 0)) zeroWidth = true;
    if (m.overflowX > 0) overflow = true;
    if (!m.composer || m.composer.w < 10 || m.composer.x < 0 || m.composer.x + m.composer.w > m.viewport.w + 1) lostComposer = true;
  }
  state = await measure();
  if (state.bodyClass.includes("sidebar-collapsed")) {
    await click("#sidebar-toggle");
    await browser.sleep(80);
  }
  check("50 sidebar toggles never produce zero-width main", !zeroWidth);
  check("50 sidebar toggles never create horizontal overflow", !overflow);
  check("50 sidebar toggles keep composer inside viewport", !lostComposer);
  check("draft prompt survives repeated layout toggles", (await measure()).promptValue === "layihə testi draft");

  // Responsive matrix.
  const viewports = [
    [2560, 1440],
    [1920, 1080],
    [1440, 900],
    [1366, 768],
    [1280, 800],
    [1024, 768],
    [768, 1024],
    [390, 844],
  ];
  for (const [w, h] of viewports) {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 860 });
    await browser.sleep(280);
    // Normalize to expanded + inspector visible.
    if ((await measure()).bodyClass.includes("sidebar-collapsed")) await click("#sidebar-toggle");
    if ((await measure()).bodyClass.includes("panel-hidden")) await click("#panel-toggle");
    await browser.sleep(80);
    const wide = await measure();
    check(`${w}x${h} expanded main is positive and no overflow`, wide.main.w > 0 && wide.overflowX <= 0 && wide.main.x >= 0 && wide.main.x + wide.main.w <= w + 1, JSON.stringify(wide));
    if (w > 860) {
      await click("#sidebar-toggle");
      await browser.sleep(100);
      const compact = await measure();
      check(`${w}x${h} rail keeps main positive`, compact.main.w > 0 && compact.sidebar.w === 52 && compact.inspector.display !== "none", JSON.stringify(compact));
      await click("#sidebar-toggle");
      await browser.sleep(80);
    }
  }

  // Mobile drawer interaction.
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.sleep(300);
  if ((await measure()).bodyClass.includes("panel-hidden")) await click("#panel-toggle");
  await click("#mobile-menu-btn");
  await browser.sleep(220);
  const drawer = await measure();
  check("mobile menu opens sidebar drawer inside viewport", drawer.sidebar.x >= 0 && drawer.sidebar.w <= 390 && drawer.sidebar.w > 200 && drawer.bodyClass.includes("sidebar-open"), JSON.stringify(drawer));
  await screenshot("04-mobile-drawer.png");
  await click("#mobile-close-sidebar");
  await browser.sleep(220);
  const closed = await measure();
  check("mobile sidebar drawer closes", !closed.bodyClass.includes("sidebar-open") && closed.sidebar.x < 0, JSON.stringify(closed));
  await click("#mobile-inspector-btn");
  await browser.sleep(220);
  const mobInspector = await measure();
  check("mobile inspector opens as off-column drawer", mobInspector.inspectorClass.includes("open") && mobInspector.inspector.x >= 0 && mobInspector.inspector.x + mobInspector.inspector.w <= 391, JSON.stringify(mobInspector));
  await screenshot("05-mobile-inspector.png");
  await click("#mobile-inspector-btn");
  await browser.sleep(180);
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
console.log(`\nlayout-ui: ${passed} checks passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
