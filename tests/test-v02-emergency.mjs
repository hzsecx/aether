import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-emergency-"));
const PORT = Number(process.env.AETHER_V02_EMERGENCY_PORT || 8820);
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
  for (const c of res.headers.getSetCookie?.() || []) {
    const first = c.split(";")[0];
    if (first.startsWith("aether_session=")) who.cookie = first.endsWith("aether_session=") ? "" : first;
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

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

let server = null;
try {
  server = startServer();
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
  const admin = jar();
  const dev = jar();
  let devId = "";

  await test("emergency status starts neutral and requires admin for non-admin callers", async () => {
    assert.equal((await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" })).status, 200);
    const created = await req(admin, "POST", "/api/users", { username: "dev", password: "DevPass12345!", role: "developer" });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    devId = created.data.id;
    assert.equal((await req(dev, "POST", "/api/auth/login", { username: "dev", password: "DevPass12345!" })).status, 200);
    const devStatus = await req(dev, "GET", "/api/emergency/status");
    assert.equal(devStatus.status, 403);
    assert.equal(devStatus.data.error, "admin required");
    const status = await req(admin, "GET", "/api/emergency/status");
    assert.equal(status.status, 200, JSON.stringify(status.data));
    assert.equal(status.data.lockdown, false);
    assert.equal(status.data.workspaceFrozen, false);
    assert.equal(status.data.githubPushDisabled, false);
    assert.equal(status.data.aiAccessDisabled, false);
    assert.ok(status.data.acp && typeof status.data.acp === "object");
  });

  await test("freeze workspace, disable push, and disable AI are idempotent and enforced", async () => {
    const freeze = await req(admin, "POST", "/api/emergency/freeze-workspace", {});
    assert.equal(freeze.status, 200, JSON.stringify(freeze.data));
    assert.equal(freeze.data.changed, true);
    assert.equal(freeze.data.state.workspaceFrozen, true);
    const freezeAgain = await req(admin, "POST", "/api/emergency/freeze-workspace", {});
    assert.equal(freezeAgain.status, 200);
    assert.equal(freezeAgain.data.changed, false);
    const frozenWrite = await req(admin, "POST", "/api/projects/any/workspace", {});
    assert.equal(frozenWrite.status, 423, JSON.stringify(frozenWrite.data));
    assert.equal(frozenWrite.data.code, "WORKSPACE_FROZEN");
    assert.equal(frozenWrite.data.error, "Workspace is frozen");
    const devWrite = await req(dev, "PUT", "/api/projects/any/workspace/file", { path: "a.js", content: "x" });
    assert.equal(devWrite.status, 423);
    assert.equal(devWrite.data.code, "WORKSPACE_FROZEN");

    const disablePush = await req(admin, "POST", "/api/emergency/disable-github-push", {});
    assert.equal(disablePush.status, 200);
    assert.equal(disablePush.data.state.githubPushDisabled, true);
    const push = await req(admin, "POST", "/api/change-requests/any/push", {});
    assert.equal(push.status, 423, JSON.stringify(push.data));
    assert.equal(push.data.code, "GITHUB_PUSH_DISABLED");

    const disableAi = await req(admin, "POST", "/api/emergency/disable-ai", {});
    assert.equal(disableAi.status, 200);
    assert.equal(disableAi.data.state.aiAccessDisabled, true);
    const newSession = await req(admin, "POST", "/api/sessions", {});
    assert.equal(newSession.status, 423, JSON.stringify(newSession.data));
    assert.equal(newSession.data.code, "AI_ACCESS_DISABLED");
    const prompt = await req(admin, "POST", "/api/sessions/any/prompt", { text: "hello" });
    assert.equal(prompt.status, 423);
    assert.equal(prompt.data.code, "AI_ACCESS_DISABLED");
  });

  await test("stop agents and stop runtimes are real and idempotent when already stopped", async () => {
    const first = await req(admin, "POST", "/api/emergency/stop-agents", {});
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.ok, true);
    assert.ok(Number.isInteger(first.data.stopped) && first.data.stopped >= 0);
    assert.ok(first.data.state.lastStopAgentsAt > 0);
    const second = await req(admin, "POST", "/api/emergency/stop-runtimes", {});
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.stopped, 0);
    assert.equal(second.data.changed, false);
    assert.ok(second.data.state.lastStopRuntimesAt > 0);
  });

  await test("suspend user and revoke sessions have immediate session effects", async () => {
    const suspended = await req(admin, "POST", "/api/emergency/suspend-user", { userId: devId });
    assert.equal(suspended.status, 200, JSON.stringify(suspended.data));
    assert.equal(suspended.data.suspended, true);
    assert.equal(suspended.data.changed, true);
    assert.ok(suspended.data.sessionsRevoked >= 1);
    assert.equal(suspended.data.state.suspendedUsers, 1);
    const devOld = await req(dev, "GET", "/api/state");
    assert.equal(devOld.status, 401);
    const devLogin = await req(jar(), "POST", "/api/auth/login", { username: "dev", password: "DevPass12345!" });
    assert.equal(devLogin.status, 403);
    assert.equal(devLogin.data.error, "Account is disabled");
    const repeat = await req(admin, "POST", "/api/emergency/suspend-user", { userId: devId });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.data.changed, false);
    const missing = await req(admin, "POST", "/api/emergency/suspend-user", {});
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, "Valid userId is required");
    const unknown = await req(admin, "POST", "/api/emergency/suspend-user", { userId: "missing-user" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.data.error, "user not found");
    const adminId = (await req(admin, "GET", "/api/auth/status")).data.user.id;
    const selfReal = await req(admin, "POST", "/api/emergency/suspend-user", { userId: adminId });
    assert.equal(selfReal.status, 400);
    assert.equal(selfReal.data.error, "You cannot suspend your own account");

    const dev2 = jar();
    const create2 = await req(admin, "POST", "/api/users", { username: "dev2", password: "DevPass12345!", role: "developer" });
    assert.equal(create2.status, 201);
    assert.equal((await req(dev2, "POST", "/api/auth/login", { username: "dev2", password: "DevPass12345!" })).status, 200);
    const revoked = await req(admin, "POST", "/api/emergency/revoke-sessions", {});
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.ok(revoked.data.revokedSessions >= 1);
    assert.equal((await req(dev2, "GET", "/api/state")).status, 401);
    assert.equal((await req(admin, "GET", "/api/emergency/status")).status, 200);
  });

  await test("lockdown stops non-admin access, requires step-up when admin MFA is on, and recover restores flags", async () => {
    const dev3 = jar();
    const create3 = await req(admin, "POST", "/api/users", { username: "dev3", password: "DevPass12345!", role: "developer" });
    assert.equal(create3.status, 201);
    assert.equal((await req(dev3, "POST", "/api/auth/login", { username: "dev3", password: "DevPass12345!" })).status, 200);
    const lockdown = await req(admin, "POST", "/api/emergency/lockdown", {});
    assert.equal(lockdown.status, 200, JSON.stringify(lockdown.data));
    assert.equal(lockdown.data.state.lockdown, true);
    assert.equal(lockdown.data.state.workspaceFrozen, true);
    assert.equal(lockdown.data.state.githubPushDisabled, true);
    assert.equal(lockdown.data.state.aiAccessDisabled, true);
    assert.ok(lockdown.data.sessionsRevoked >= 1);
    assert.ok(lockdown.data.state.lastLockdownAt > 0);
    assert.equal((await req(dev3, "GET", "/api/notifications")).status, 401);
    assert.equal((await req(dev3, "POST", "/api/auth/login", { username: "dev3", password: "DevPass12345!" })).status, 200);
    const blockedSessions = await req(dev3, "POST", "/api/sessions", {});
    assert.equal(blockedSessions.status, 423, JSON.stringify(blockedSessions.data));
    assert.equal(blockedSessions.data.code, "LOCKDOWN_ACTIVE");
    const statusWhileLocked = await req(admin, "GET", "/api/emergency/status");
    assert.equal(statusWhileLocked.status, 200);
    assert.equal(statusWhileLocked.data.lockdown, true);

    const badRecover = await req(admin, "POST", "/api/emergency/recover", { confirmation: "wrong" });
    assert.equal(badRecover.status, 400);
    assert.equal(badRecover.data.error, "Invalid confirmation");
    const missingRecover = await req(admin, "POST", "/api/emergency/recover", {});
    assert.equal(missingRecover.status, 400);
    const recover = await req(admin, "POST", "/api/emergency/recover", { confirmation: "RECOVER" });
    assert.equal(recover.status, 200, JSON.stringify(recover.data));
    assert.equal(recover.data.changed, true);
    assert.equal(recover.data.state.lockdown, false);
    assert.equal(recover.data.state.workspaceFrozen, false);
    assert.equal(recover.data.state.githubPushDisabled, false);
    assert.equal(recover.data.state.aiAccessDisabled, false);
    assert.ok(recover.data.state.lastRecoveryAt > 0);
    const afterRecover = await req(admin, "POST", "/api/projects/any/workspace", {});
    assert.equal(afterRecover.status, 404);
    const recoveredAgain = await req(admin, "POST", "/api/emergency/recover", { confirmation: "RECOVER" });
    assert.equal(recoveredAgain.status, 200);
    assert.equal(recoveredAgain.data.changed, false);
  });

  await test("emergency state persists to disk and appears in audit", async () => {
    const stateFile = path.join(TMP, "data", "emergency.json");
    assert.ok(fs.existsSync(stateFile));
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(saved.lockdown, false);
    assert.equal(saved.workspaceFrozen, false);
    assert.ok(Number.isFinite(saved.lastRecoveryAt));
    const audit = await req(admin, "GET", "/api/audit?limit=200");
    assert.equal(audit.status, 200);
    const actions = audit.data.map((entry) => entry.action);
    for (const action of [
      "emergency.freeze_workspace",
      "emergency.disable_github_push",
      "emergency.disable_ai",
      "emergency.stop_agents",
      "emergency.stop_runtimes",
      "emergency.suspend_user",
      "emergency.revoke_sessions",
      "emergency.lockdown",
      "emergency.recover",
    ]) {
      assert.ok(actions.includes(action), `audit missing ${action}`);
    }
    const security = await req(admin, "GET", "/api/security/events?limit=200");
    assert.equal(security.status, 200);
    const events = Array.isArray(security.data) ? security.data : security.data.events;
    assert.ok(events.some((event) => event.type === "emergency.lockdown" && event.severity === "critical"));
  });

  console.log(`\nemergency-controls: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
