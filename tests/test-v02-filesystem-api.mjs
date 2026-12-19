import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-fs-api-"));
const PORT = Number(process.env.AETHER_V02_TEST_PORT || 8801);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(TMP, "data");
const REPOS_DIR = path.join(TMP, "repos");
const USER_WORKSPACES_DIR = path.join(TMP, "user-ws");
const WORKSPACES_DIR = path.join(TMP, "ws");
const PROJECT_ID = "v02-acl-project";
const BASE_DIR = path.join(REPOS_DIR, PROJECT_ID, "base");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(BASE_DIR, "src", "lib"), { recursive: true });
fs.mkdirSync(path.join(BASE_DIR, "docs"), { recursive: true });
const baseFiles = {
  "README.md": "readme\n",
  ".env": "SECRET=should-not-copy\n",
  ".env.example": "SECRET=example\n",
  "src/app.js": "export const app = 1;\n",
  "src/lib/util.js": "export const secret = true;\n",
  "docs/guide.md": "private docs\n",
};
for (const [rel, content] of Object.entries(baseFiles)) {
  fs.mkdirSync(path.dirname(path.join(BASE_DIR, rel)), { recursive: true });
  fs.writeFileSync(path.join(BASE_DIR, rel), content);
}
const now = Date.now();
fs.writeFileSync(
  path.join(DATA_DIR, "projects.json"),
  JSON.stringify([
    {
      id: PROJECT_ID,
      name: "ACL Project",
      repoUrl: "acme/acl-demo",
      owner: "acme",
      repo: "acl-demo",
      defaultBranch: "main",
      baseSha: "test-base-sha",
      baseDir: BASE_DIR,
      createdBy: "local",
      createdAt: now,
      updatedAt: now,
    },
  ]),
);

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
function jar() {
  return { cookie: "" };
}
async function req(who, method, p, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (who) {
    for (const c of setCookie) {
      const first = c.split(";")[0];
      if (first.startsWith("aether_session=")) {
        who.cookie = first.endsWith("aether_session=") ? "" : first;
      }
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

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

let server = null;
let serverLog = "";
try {
  server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      AETHER_MULTI_USER: "1",
      AETHER_DATA_DIR: DATA_DIR,
      AETHER_REPOS_DIR: REPOS_DIR,
      AETHER_WORKSPACES_DIR: WORKSPACES_DIR,
      AETHER_USER_WORKSPACES_DIR: USER_WORKSPACES_DIR,
      AETHER_TERMINAL_RUNTIME: "disabled",
      PORT: String(PORT),
      HOST: "127.0.0.1",
      GITHUB_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => (serverLog += d.toString()));
  server.stderr.on("data", (d) => (serverLog += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + serverLog.slice(-2000));

  const admin = jar();
  const dev = jar();
  let devId = null;
  let workspacePath = null;

  await test("setup admin, developer and ACL with denyPaths", async () => {
    const setup = await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setup.status, 200);
    const created = await req(admin, "POST", "/api/users", {
      username: "dev",
      password: "DevPass1234!",
      role: "developer",
    });
    assert.equal(created.status, 201);
    devId = created.data.id;
    const login = await req(dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass1234!" });
    assert.equal(login.status, 200);
    const perm = await req(admin, "PUT", `/api/projects/${PROJECT_ID}/permissions`, {
      userId: devId,
      paths: ["src/**"],
      denyPaths: ["src/lib/**", "docs/guide.md"],
    });
    assert.equal(perm.status, 200);
    assert.deepEqual(perm.data.denyPaths, ["src/lib/**", "docs/guide.md"]);
    const listed = await req(admin, "GET", `/api/projects/${PROJECT_ID}/permissions`);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.data[0].denyPaths, ["src/lib/**", "docs/guide.md"]);
  });

  await test("invalid and non-array denyPaths are rejected", async () => {
    const bad = await req(admin, "PUT", `/api/projects/${PROJECT_ID}/permissions`, {
      userId: devId,
      paths: ["src/**"],
      denyPaths: ["../secret"],
    });
    assert.equal(bad.status, 400);
    const notArray = await req(admin, "PUT", `/api/projects/${PROJECT_ID}/permissions`, {
      userId: devId,
      paths: ["src/**"],
      denyPaths: "src/lib/**",
    });
    assert.equal(notArray.status, 400);
    const still = await req(admin, "GET", `/api/projects/${PROJECT_ID}/permissions`);
    assert.deepEqual(still.data[0].denyPaths, ["src/lib/**", "docs/guide.md"]);
  });

  await test("workspace materialization excludes denied and protected files", async () => {
    const ws = await req(dev, "POST", `/api/projects/${PROJECT_ID}/workspace`, {});
    assert.equal(ws.status, 200);
    workspacePath = ws.data.workspace.path;
    assert.ok(fs.existsSync(path.join(workspacePath, "src", "app.js")));
    assert.ok(fs.existsSync(path.join(workspacePath, ".env.example")));
    assert.ok(!fs.existsSync(path.join(workspacePath, "src", "lib", "util.js")));
    assert.ok(!fs.existsSync(path.join(workspacePath, "docs", "guide.md")));
    assert.ok(!fs.existsSync(path.join(workspacePath, ".env")));
  });

  await test("file listing hides denied files and directories", async () => {
    const root = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/files`);
    assert.equal(root.status, 200);
    const names = root.data.entries.map((e) => e.name);
    assert.ok(names.includes("src"));
    assert.ok(names.includes("docs"));
    assert.ok(names.includes(".env.example"));
    assert.ok(!names.includes(".env"));
    const src = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/files?path=src`);
    assert.equal(src.status, 200);
    const srcNames = src.data.entries.map((e) => e.name);
    assert.deepEqual(srcNames, ["app.js"]);
    const docs = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/files?path=docs`);
    assert.equal(docs.status, 200);
    assert.deepEqual(docs.data.entries, []);
  });

  await test("file read/write obeys READ_ONLY, READ_WRITE, deny and protected rules", async () => {
    for (const rel of ["src/lib/util.js", "docs/guide.md", ".env"]) {
      const read = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/file?path=${encodeURIComponent(rel)}`);
      assert.equal(read.status, 403, `read ${rel}`);
      const write = await req(dev, "PUT", `/api/projects/${PROJECT_ID}/workspace/file`, { path: rel, content: "x" });
      assert.equal(write.status, 403, `write ${rel}`);
    }
    const writable = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/file?path=src/app.js`);
    assert.equal(writable.status, 200);
    assert.equal(writable.data.writable, true);
    const readOnly = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/file?path=README.md`);
    assert.equal(readOnly.status, 200);
    assert.equal(readOnly.data.writable, false);
    const deniedWrite = await req(dev, "PUT", `/api/projects/${PROJECT_ID}/workspace/file`, {
      path: "README.md",
      content: "changed\n",
    });
    assert.equal(deniedWrite.status, 403);
    const allowedWrite = await req(dev, "PUT", `/api/projects/${PROJECT_ID}/workspace/file`, {
      path: "src/app.js",
      content: "export const app = 2;\n",
    });
    assert.equal(allowedWrite.status, 200);
    const diff = await req(dev, "GET", `/api/projects/${PROJECT_ID}/workspace/diff`);
    assert.equal(diff.status, 200);
    assert.deepEqual(diff.data.files.map((f) => f.path), ["src/app.js"]);
    assert.deepEqual(diff.data.unauthorized, []);
  });

  await test("protected files stay denied for admin", async () => {
    const ws = await req(admin, "POST", `/api/projects/${PROJECT_ID}/workspace`, {});
    assert.equal(ws.status, 200);
    const envRead = await req(admin, "GET", `/api/projects/${PROJECT_ID}/workspace/file?path=.env`);
    assert.equal(envRead.status, 403);
    const envWrite = await req(admin, "PUT", `/api/projects/${PROJECT_ID}/workspace/file`, {
      path: ".env",
      content: "SECRET=no\n",
    });
    assert.equal(envWrite.status, 403);
    const exampleRead = await req(admin, "GET", `/api/projects/${PROJECT_ID}/workspace/file?path=.env.example`);
    assert.equal(exampleRead.status, 200);
    assert.equal(exampleRead.data.writable, true);
  });

  await test("runtime status exposes runtime isolation policy", async () => {
    const status = await req(admin, "GET", "/api/runtime/status");
    assert.equal(status.status, 200);
    assert.equal(status.data.runtimeIsolation.isolation, "process");
    assert.equal(status.data.runtimeIsolation.secureForProduction, false);
  });

  await test("multi-user project sessions use isolated ACP runtimes and JCODE_HOME", async () => {
    const devSession = await req(dev, "POST", `/api/projects/${PROJECT_ID}/sessions`, {});
    assert.equal(devSession.status, 200, JSON.stringify(devSession.data));
    assert.ok(devSession.data.sessionId);
    assert.ok(devSession.data.meta?.jcodeHome);
    assert.ok(devSession.data.meta.jcodeHome.startsWith(path.join(DATA_DIR, "runtime-homes")));
    assert.ok(fs.existsSync(devSession.data.meta.jcodeHome));
    const adminWorkspace = await req(admin, "POST", `/api/projects/${PROJECT_ID}/workspace`, {});
    assert.equal(adminWorkspace.status, 200);
    const adminSession = await req(admin, "POST", `/api/projects/${PROJECT_ID}/sessions`, {});
    assert.equal(adminSession.status, 200, JSON.stringify(adminSession.data));
    assert.ok(adminSession.data.meta?.jcodeHome);
    assert.notEqual(adminSession.data.meta.jcodeHome, devSession.data.meta.jcodeHome);
    const status = await req(admin, "GET", "/api/runtime/status");
    assert.equal(status.status, 200);
    assert.ok(status.data.acp.counts.isolated >= 2);
    assert.ok(status.data.acp.counts.alive >= 3, "shared + two isolated runtimes expected");
  });

  await test("production multi-user boot fails closed without container isolation", async () => {
    const proc = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        AETHER_MULTI_USER: "1",
        AETHER_DATA_DIR: path.join(TMP, "prod-data"),
        AETHER_REPOS_DIR: path.join(TMP, "prod-repos"),
        AETHER_WORKSPACES_DIR: path.join(TMP, "prod-ws"),
        AETHER_USER_WORKSPACES_DIR: path.join(TMP, "prod-user-ws"),
        PORT: String(PORT + 1),
        HOST: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    proc.stdout.on("data", (d) => (log += d.toString()));
    proc.stderr.on("data", (d) => (log += d.toString()));
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        resolve("timeout");
      }, 10000);
      proc.on("exit", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
    assert.notEqual(code, 0, "production server must not start without container isolation");
    assert.match(log, /container isolation/i);
  });

  console.log(`\nfilesystem-api: ${passed} checks passed`);
} finally {
  try { server?.kill(); } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
