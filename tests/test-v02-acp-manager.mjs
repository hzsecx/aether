import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAcpManager } from "../src/runtime/acp-manager.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "mock-acp.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-acp-"));
const WS_A = path.join(TMP, "ws-a");
const WS_B = path.join(TMP, "ws-b");
const DATA_DIR = path.join(TMP, "data");
const BASE_HOME = path.join(TMP, "base-home");
fs.mkdirSync(WS_A, { recursive: true });
fs.mkdirSync(WS_B, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(BASE_HOME, "sessions"), { recursive: true });
fs.writeFileSync(path.join(BASE_HOME, "config.toml"), "model = \"mock\"\n");
fs.writeFileSync(path.join(BASE_HOME, "auth.json"), "{\"token\":\"fixture\"}\n");
fs.writeFileSync(path.join(BASE_HOME, "provider-opencode-go.env"), "OPENCODE_GO_API_KEY=fixture\n");
fs.writeFileSync(path.join(BASE_HOME, "sessions", "old.json"), "{}");
fs.writeFileSync(path.join(BASE_HOME, "unrelated-secret.txt"), "do not copy\n");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

const notifications = [];
const protocolErrors = [];
const exits = [];
const manager = createAcpManager({
  jcodeBin: process.execPath,
  jcodeArgs: [FIXTURE],
  workspace: WS_A,
  dataDir: DATA_DIR,
  baseJcodeHome: BASE_HOME,
  baseEnv: {
    ...process.env,
    GITHUB_TOKEN: "ghp_secret",
    AETHER_ADMIN_PASSWORD: "admin-secret",
    DATABASE_URL: "postgres://user:password@db/aether",
    DEEPSEEK_API_KEY: "provider-key",
  },
  requestTimeoutMs: 1500,
  promptTimeoutMs: 250,
  onNotification: (runtime, msg) => notifications.push({ runtimeId: runtime.id, msg }),
  onProtocolError: (err) => protocolErrors.push(err),
  onExit: (info) => exits.push(info),
});

let defaultPid = null;
let pidA = null;
let pidB = null;
let sessionA = null;
let sessionB = null;
let homeA = null;
let homeB = null;

try {
  await test("bootDefault initializes shared runtime with scrubbed env and base JCODE_HOME", async () => {
    const runtime = await manager.bootDefault();
    assert.equal(runtime.isDefault, true);
    assert.equal(runtime.info.agentInfo.name, "mock-acp");
    defaultPid = runtime.info.agentInfo.pid;
    assert.ok(defaultPid > 0);
    const info = runtime.info.agentInfo;
    assert.equal(info.githubToken, null);
    assert.equal(info.adminPassword, null);
    assert.equal(info.dbPassword, null);
    assert.equal(info.providerKey, "provider-key");
    assert.equal(path.resolve(info.jcodeHome), path.resolve(BASE_HOME));
    assert.equal(path.resolve(info.workspace), path.resolve(WS_A));
    assert.equal(manager.getStatus().counts.alive, 1);
  });

  await test("isolated session/new creates separate processes and JCODE_HOME directories", async () => {
    const a = await manager.request("session/new", { cwd: WS_A, mcpServers: [] }, { cwd: WS_A, ownerId: "userA", isolated: true });
    sessionA = a.sessionId;
    pidA = a.pid;
    const b = await manager.request("session/new", { cwd: WS_B, mcpServers: [] }, { cwd: WS_B, ownerId: "userB", isolated: true });
    sessionB = b.sessionId;
    pidB = b.pid;
    assert.notEqual(pidA, pidB, "each isolated workspace must have its own ACP process");
    assert.notEqual(pidA, defaultPid);
    assert.notEqual(pidB, defaultPid);
    homeA = manager.homeForSession(sessionA);
    homeB = manager.homeForSession(sessionB);
    assert.ok(homeA && homeB);
    assert.notEqual(homeA, homeB);
    assert.ok(homeA.startsWith(path.join(DATA_DIR, "runtime-homes")));
    assert.ok(homeB.startsWith(path.join(DATA_DIR, "runtime-homes")));
    assert.equal(manager.homeFor("userA", WS_A), homeA);
    assert.equal(manager.homeFor("userA", WS_A), manager.homeFor("userA", WS_A));
    assert.ok(fs.existsSync(path.join(homeA, "config.toml")));
    assert.ok(fs.existsSync(path.join(homeA, "auth.json")));
    assert.equal(
      fs.readFileSync(path.join(homeA, "provider-opencode-go.env"), "utf8"),
      "OPENCODE_GO_API_KEY=fixture\n",
      "provider env files must be copied to isolated runtime homes",
    );
    assert.ok(!fs.existsSync(path.join(homeA, "sessions", "old.json")), "sessions must not be shared");
    assert.ok(!fs.existsSync(path.join(homeA, "unrelated-secret.txt")), "unrelated files must not be copied");
    assert.equal(manager.getStatus().counts.isolated, 2);
    assert.equal(manager.getStatus().counts.alive, 3);
  });

  await test("session creation updates are captured before same-chunk delivery", async () => {
    await sleep(120);
    assert.ok(
      notifications.some((n) => n.msg.method === "session/update" && n.msg.params?.sessionId === sessionA),
      "session A available_commands update was not accepted",
    );
    assert.ok(notifications.some((n) => n.msg.method === "session/update" && n.msg.params?.sessionId === sessionB));
  });

  await test("concurrent prompts use independent runtimes and pending maps", async () => {
    const [ra, rb] = await Promise.all([
      manager.request("session/prompt", { sessionId: sessionA, prompt: [{ type: "text", text: "hello-A" }] }),
      manager.request("session/prompt", { sessionId: sessionB, prompt: [{ type: "text", text: "hello-B" }] }),
    ]);
    assert.equal(ra.pid, pidA);
    assert.equal(rb.pid, pidB);
    assert.equal(ra.usage.inputTokens, 2);
    assert.equal(rb.usage.outputTokens, 3);
    assert.ok(notifications.some((n) => n.msg.params?.sessionId === sessionA && /hello-A/.test(n.msg.params?.update?.text || "")));
    assert.ok(notifications.some((n) => n.msg.params?.sessionId === sessionB && /hello-B/.test(n.msg.params?.update?.text || "")));
  });

  await test("session/fork stays on the same runtime and workspace home", async () => {
    const fork = await manager.request("session/fork", { sessionId: sessionA, cwd: WS_A, mcpServers: [] });
    assert.ok(fork.sessionId && fork.sessionId !== sessionA);
    assert.equal(manager.homeForSession(fork.sessionId), homeA);
    assert.equal(manager.hasSession(fork.sessionId), true);
  });

  await test("unregistered session updates are dropped with ACP_SESSION_MISMATCH", async () => {
    protocolErrors.length = 0;
    notifications.length = 0;
    await manager.request("session/prompt", { sessionId: sessionA, prompt: [{ type: "text", text: "__emit_unknown__" }] });
    await sleep(30);
    assert.ok(protocolErrors.some((e) => e.code === "ACP_SESSION_MISMATCH"));
    assert.ok(notifications.every((n) => n.msg.params?.sessionId !== "unregistered-session"));
    assert.ok(notifications.some((n) => n.msg.params?.sessionId === sessionA));
  });

  await test("prompt timeout rejects with ACP_TIMEOUT and runtime remains usable", async () => {
    await assert.rejects(
      () => manager.request("session/prompt", { sessionId: sessionA, prompt: [{ type: "text", text: "__slow__" }] }),
      (err) => err.code === "ACP_TIMEOUT" && err.method === "session/prompt",
    );
    await sleep(50);
    const res = await manager.request("session/prompt", { sessionId: sessionB, prompt: [{ type: "text", text: "after-timeout" }] });
    assert.equal(res.pid, pidB);
  });

  await test("unknown session id produces a structured ACP error", async () => {
    await assert.rejects(
      () => manager.request("session/prompt", { sessionId: "no-such-session", prompt: [{ type: "text", text: "x" }] }),
      (err) => err.name === "AcpError" && /Unknown ACP session id/.test(err.message),
    );
  });

  await test("notifySession sends cancel notification and stopAll terminates all runtimes", async () => {
    const sent = await manager.notifySession(sessionA, "session/cancel", { sessionId: sessionA });
    assert.equal(sent, true);
    await sleep(30);
    manager.stopAll();
    assert.equal(manager.getStatus().counts.total, 0);
    assert.equal(manager.getStatus().defaultReady, false);
    await sleep(200);
    for (const pid of [defaultPid, pidA, pidB]) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      assert.equal(alive, false, `runtime process ${pid} must exit after stopAll`);
    }
  });

  console.log(`\nacp-manager: ${passed} checks passed`);
} finally {
  try {
    manager.stopAll();
  } catch {
    /* ignore */
  }
  await sleep(150);
  fs.rmSync(TMP, { recursive: true, force: true });
}
