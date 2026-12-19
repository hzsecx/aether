import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRouter, matchPath, normalizePath, parseQuery } from "../public/router.js";
import { ADMIN_PAGES, ADMIN_PAGE_META, ADMIN_TABS, adminPathForTab, adminTabFromPath, resolveAdminRoute } from "../public/admin-routes.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;

function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

check("path normalization strips query, hash, duplicate and trailing slashes", () => {
  assert.equal(normalizePath(""), "/");
  assert.equal(normalizePath("/admin/users/?tab=roles#top"), "/admin/users");
  assert.equal(normalizePath("admin//projects///"), "/admin/projects");
  assert.equal(normalizePath("https://aether.example/admin/usage?x=1"), "/admin/usage");
  assert.deepEqual(parseQuery("/admin/users?q=dev&role=developer"), { q: "dev", role: "developer" });
});

check("route matching handles static, parameter and wildcard paths", () => {
  assert.deepEqual(matchPath("/admin/projects/:id", "/admin/projects/abc")?.params, { id: "abc" });
  assert.equal(matchPath("/admin/users", "/admin/users/extra"), null);
  assert.equal(matchPath("/admin/projects/:id", "/admin/projects")?.params, undefined);
  const wildcard = matchPath("/admin/*", "/admin/users/123");
  assert.equal(wildcard?.params["*"], "users/123");
  assert.equal(matchPath("*", "/anything")?.rest, "/anything");
});

check("router pushes, replaces and resolves popstate navigation", () => {
  const listeners = new Map();
  const calls = [];
  const history = {
    pushed: [],
    replaced: [],
    pushState(_state, _title, url) { this.pushed.push(url); },
    replaceState(_state, _title, url) { this.replaced.push(url); },
  };
  const win = {
    history,
    location: { pathname: "/admin/users" },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const router = createRouter({
    win,
    routes: [{ name: "admin", path: "/admin/*" }, { name: "admin-root", path: "/admin" }],
    fallback: { name: "app", path: "*" },
    onRoute: (route) => calls.push(`${route.name}:${route.path}`),
  });
  const initial = router.start();
  assert.equal(initial.name, "admin");
  assert.equal(initial.params["*"], "users");
  router.navigate("/admin/projects?tab=members");
  assert.equal(history.pushed[0], "/admin/projects");
  assert.equal(router.getCurrent().params["*"], "projects");
  router.replace("/");
  assert.equal(history.replaced[0], "/");
  win.location.pathname = "/admin/changes";
  listeners.get("popstate")();
  assert.equal(calls.at(-1), "admin:/admin/changes");
  assert.equal(router.getCurrent().params["*"], "changes");
  router.stop();
  assert.equal(listeners.has("popstate"), false);
});

check("admin route helpers map all ten tabs and canonical URLs", () => {
  assert.equal(ADMIN_TABS.length, 10);
  assert.equal(ADMIN_PAGES.length, 14);
  for (const tab of ADMIN_TABS) {
    assert.equal(adminTabFromPath(adminPathForTab(tab)), tab);
  }
  assert.equal(adminTabFromPath("/admin"), "overview");
  assert.equal(adminPathForTab("overview"), "/admin");
  assert.equal(adminTabFromPath("/admin/reviews"), "changes");
  assert.equal(adminTabFromPath("/admin/integrations/github"), "github");
  assert.equal(adminTabFromPath("/admin/runtimes"), "system");
  assert.equal(adminTabFromPath("/admin/unknown"), null);
  assert.equal(adminPathForTab("pending"), "/admin");
  const pending = resolveAdminRoute("/admin/teams");
  assert.equal(pending.tab, "pending");
  assert.equal(pending.pending, true);
  assert.equal(pending.title, "Komandalar");
  assert.equal(resolveAdminRoute("/admin/invitations").pending, true);
  assert.equal(resolveAdminRoute("/admin/providers").pending, true);
  const nested = resolveAdminRoute("/admin/projects/abc/permissions");
  assert.equal(nested.tab, "project-detail");
  assert.equal(nested.nested, true);
  assert.deepEqual(nested.params, { id: "abc", section: "permissions" });
  assert.deepEqual(nested.resource, { kind: "project", id: "abc", section: "permissions" });
  assert.equal(resolveAdminRoute("/admin/projects/abc").tab, "project-detail");
  assert.equal(resolveAdminRoute("/admin/projects/abc/members").tab, "project-detail");
  const userDetail = resolveAdminRoute("/admin/users/user-123");
  assert.equal(userDetail.tab, "user-detail");
  assert.deepEqual(userDetail.params, { id: "user-123" });
  assert.equal(userDetail.primary.action, "goto-users");
  for (const page of ADMIN_PAGES) {
    const meta = ADMIN_PAGE_META[page];
    assert.ok(meta.title && meta.subtitle && meta.primary?.label && meta.primary?.action, page);
  }
});

check("admin modal integrates router, breadcrumbs and history-backed tab changes", () => {
  const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  assert.match(app, /import \{ createRouter \} from "\.\/router\.js";/);
  assert.match(app, /import \{ ADMIN_PAGES, ADMIN_PAGE_META, adminPathForTab, resolveAdminRoute \} from "\.\/admin-routes\.js";/);
  assert.match(app, /onRoute: \(route\) => handleAppRoute\(route\)/);
  assert.match(app, /function applyAdminRoute\(route\)/);
  assert.match(app, /appRouter\.navigate\(adminPathForTab\(adminTab\)\)/);
  assert.match(app, /appRouter\.start\(\)/);
  assert.match(app, /admin-breadcrumb-current/);
  assert.doesNotMatch(app, /const tabs = \["users"/);
  assert.match(app, /async function loadAdminOverview\(\)/);
  assert.match(app, /async function runAdminPrimaryAction\(\)/);
  assert.match(app, /async function loadAdminUserDetail\(\)/);
  assert.match(app, /async function loadAdminProjectDetail\(\)/);
  assert.match(app, /eventDetailText\(e\)/);
  assert.match(app, /formatStructuredDetail\(e\.detail\)/);
  assert.doesNotMatch(app, /escapeHtml\(e\.detail \|\|/);
  const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
  assert.match(html, /id="admin-tab-overview"/);
  assert.match(html, /id="admin-panel-overview"/);
  assert.match(html, /id="admin-primary-action"/);
  assert.match(html, /id="admin-page-subtitle"/);
  assert.match(html, /class="admin-shell"/);
  assert.match(html, /class="admin-sidebar"/);
  assert.match(html, /id="admin-panel-user-detail"/);
  assert.match(html, /id="admin-panel-project-detail"/);
});

await checkAsync("server serves SPA HTML for admin deep links while keeping API and asset 404s", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-router-"));
  for (const dir of ["data", "repos", "ws", "user-ws"]) fs.mkdirSync(path.join(tmp, dir), { recursive: true });
  const port = Number(process.env.AETHER_V03_ROUTER_PORT || 8786);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      AETHER_MULTI_USER: "0",
      AETHER_SKIP_ACP_BOOT: "1",
      AETHER_DATA_DIR: path.join(tmp, "data"),
      AETHER_REPOS_DIR: path.join(tmp, "repos"),
      AETHER_WORKSPACES_DIR: path.join(tmp, "ws"),
      AETHER_USER_WORKSPACES_DIR: path.join(tmp, "user-ws"),
      AETHER_CWD: path.join(tmp, "ws"),
      AETHER_TERMINAL_RUNTIME: "disabled",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk.toString()));
  child.stderr.on("data", (chunk) => (log += chunk.toString()));
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        const response = await fetch(base + "/health/live");
        if (response.ok) { ready = true; break; }
      } catch {}
      await sleep(100);
    }
    assert.ok(ready, `server did not start: ${log.slice(-1000)}`);

    for (const route of ["/admin", "/admin/users", "/admin/projects/demo/permissions"]) {
      const response = await fetch(base + route, { headers: { accept: "text/html" } });
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get("content-type") || "", /text\/html/, route);
      assert.match(await response.text(), /id="admin-breadcrumb"/, route);
    }

    const asset = await fetch(base + "/admin/users/logo.png");
    assert.equal(asset.status, 404);
    assert.doesNotMatch(await asset.text(), /id="admin-breadcrumb"/);

    const api = await fetch(base + "/api/does-not-exist");
    assert.equal(api.status, 404);
    assert.match(api.headers.get("content-type") || "", /json/);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nrouter: ${passed} checks passed`);
