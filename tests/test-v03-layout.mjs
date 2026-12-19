import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLayoutController, normalizeSidebarMode } from "../public/layout-controller.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

function makeElement() {
  const set = new Set();
  return {
    classList: {
      toggle(name, force) {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name);
        else set.delete(name);
        return next;
      },
      contains: (name) => set.has(name),
    },
    _classes: set,
  };
}

function makeHarness(initialStorage = {}, viewport = 1440) {
  const body = makeElement();
  const inspector = makeElement();
  const backdrop = makeElement();
  const styles = new Map();
  body.querySelector = (selector) => {
    if (selector === "#inspector") return inspector;
    if (selector === ".mobile-backdrop") return backdrop;
    return null;
  };
  const root = { style: { setProperty: (name, value) => styles.set(name, value) } };
  const storage = makeStorage(initialStorage);
  let width = viewport;
  const controller = createLayoutController({ body, root, storage, viewport: () => width });
  return {
    controller,
    body,
    inspector,
    backdrop,
    styles,
    storage,
    setViewport(value) {
      width = value;
    },
  };
}

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

check("defaults are expanded desktop with explicit sidebar and inspector sizes", () => {
  const h = makeHarness();
  const state = h.controller.getState();
  assert.equal(state.sidebarMode, "expanded");
  assert.equal(state.sidebarExpanded, true);
  assert.equal(state.inspectorHidden, false);
  assert.equal(state.viewportMode, "desktop");
  assert.equal(h.styles.get("--sidebar-w"), "264px");
  assert.equal(h.styles.get("--inspector-w"), "312px");
  assert.equal(h.body._classes.size, 0);
});

check("sidebar modes map to rail and hidden states without unsafe collapse", () => {
  const h = makeHarness();
  h.controller.toggleSidebarMode();
  assert.equal(h.controller.getState().sidebarMode, "rail");
  assert.equal(h.controller.getState().sidebarCollapsed, true);
  assert.equal(h.body._classes.has("sidebar-collapsed"), true);
  assert.equal(h.body._classes.has("sidebar-hidden"), false);
  assert.equal(h.storage.getItem("aether-sidebar-mode"), "rail");
  assert.equal(h.storage.getItem("aether-sidebar-collapsed"), "1");

  h.controller.setSidebarMode("hidden");
  assert.equal(h.controller.getState().sidebarHidden, true);
  assert.equal(h.body._classes.has("sidebar-hidden"), true);
  assert.equal(h.body._classes.has("sidebar-collapsed"), false);

  h.controller.setSidebarMode("expanded");
  assert.equal(h.controller.getState().sidebarExpanded, true);
  assert.equal(h.body._classes.size, 0);
  assert.equal(normalizeSidebarMode("collapsed"), "rail");
  assert.equal(normalizeSidebarMode("bogus"), "expanded");
});

check("legacy collapsed preference migrates to the compact rail", () => {
  const h = makeHarness({ "aether-sidebar-collapsed": "1", "aether-panel-hidden": "1" });
  const state = h.controller.getState();
  assert.equal(state.sidebarMode, "rail");
  assert.equal(state.sidebarCollapsed, true);
  assert.equal(state.inspectorCollapsed, true);
  assert.equal(h.body._classes.has("sidebar-collapsed"), true);
  assert.equal(h.body._classes.has("panel-hidden"), true);
});

check("inspector, focus mode and narrow mobile drawers stay synchronized", () => {
  const h = makeHarness({}, 1440);
  h.controller.toggleInspector();
  assert.equal(h.inspector._classes.size, 0);
  assert.equal(h.body._classes.has("panel-hidden"), true);
  assert.equal(h.storage.getItem("aether-panel-hidden"), "1");
  h.controller.toggleInspector();
  assert.equal(h.body._classes.has("panel-hidden"), false);

  h.controller.toggleFocusMode();
  assert.equal(h.body._classes.has("distraction-free"), true);
  assert.equal(h.controller.getState().focusMode, true);
  h.controller.setFocusMode(false);

  h.setViewport(390);
  assert.equal(h.controller.getState().viewportMode, "mobile");
  h.controller.openMobileSidebar();
  assert.equal(h.body._classes.has("sidebar-open"), true);
  assert.equal(h.backdrop._classes.has("show"), true);
  h.controller.toggleMobileInspector();
  assert.equal(h.inspector._classes.has("open"), true);

  h.setViewport(1440);
  h.controller.syncViewport();
  assert.equal(h.body._classes.has("sidebar-open"), false);
  assert.equal(h.backdrop._classes.has("show"), false);
  assert.equal(h.inspector._classes.has("open"), false);
});

check("width limits clamp and persist through the layout controller", () => {
  const h = makeHarness();
  h.controller.setWidth("sidebarWidth", 9999);
  assert.equal(h.controller.getState().sidebarWidth, 420);
  assert.equal(h.styles.get("--sidebar-w"), "420px");
  h.controller.setWidth("sidebarWidth", 10);
  assert.equal(h.controller.getState().sidebarWidth, 180);
  h.controller.setWidth("inspectorWidth", 2500);
  assert.equal(h.controller.getState().inspectorWidth, 560);
  assert.equal(h.styles.get("--inspector-w"), "560px");
  assert.equal(h.storage.getItem("aether-sidebar-width"), "180");
  h.controller.setActiveView("chat");
  assert.equal(h.controller.getState().activeView, "chat");
});

check("layout CSS uses explicit grid areas and keeps a compact rail instead of display none", () => {
  const css = fs.readFileSync(path.join(ROOT, "public", "styles", "layout.css"), "utf8");
  assert.match(css, /grid-template-areas:\s*"sidebar main inspector"/);
  assert.match(css, /\.sidebar\s*\{[^}]*grid-area:\s*sidebar/s);
  assert.match(css, /\.main-col\s*\{[^}]*grid-area:\s*main/s);
  assert.match(css, /\.inspector\s*\{[^}]*grid-area:\s*inspector/s);
  assert.match(css, /body\.sidebar-collapsed \.app\s*\{[^}]*var\(--sidebar-rail-w, 52px\)/s);
  assert.doesNotMatch(css, /body\.sidebar-collapsed \.sidebar\s*\{\s*display:\s*none/);
  assert.match(css, /body\.distraction-free\.sidebar-collapsed \.app/);
});

check("app.js routes layout mutations through the controller instead of scattered body classes", () => {
  const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  assert.match(app, /import \{ createLayoutController \} from "\.\/layout-controller\.js";/);
  assert.match(app, /layout\.toggleSidebarMode\(\)/);
  assert.match(app, /layout\.toggleInspector\(\)/);
  assert.match(app, /layout\.toggleFocusMode\(\)/);
  assert.doesNotMatch(app, /classList\.toggle\("sidebar-collapsed"\)/);
  assert.doesNotMatch(app, /classList\.toggle\("distraction-free"\)/);
  assert.doesNotMatch(app, /classList\.toggle\("panel-hidden"/);
});

console.log(`\nlayout-controller: ${passed} checks passed`);
