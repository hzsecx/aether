// Multi-runtime ACP manager for Aether.
//
// Each isolated workspace runtime gets its own Jcode child process, request
// IDs, pending request map, stdout framing, session registry and JCODE_HOME
// directory. The shared runtime is kept only for legacy sessions and
// pre-v0.2 sessions that have no workspace JCODE_HOME yet. Container
// isolation is a separate P0 layer and is enforced by runtime-policy.mjs.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildRuntimeEnv } from "./env-policy.mjs";

const MAX_STDIN_BUFFER_BYTES = 4 * 1024 * 1024;
const MAX_STDOUT_LINE_BYTES = 8 * 1024 * 1024;
const AUTH_FILE_RE = /^(config\.toml|connect\.json|provider_activity\.json|setup_hints\.json|keymap-snapshot\.json|remote_header_hint\.json|provider-[A-Za-z0-9._-]+\.env|\.?auth[^/\\]*\.json|.*oauth.*\.json)$/i;

export class AcpError extends Error {
  constructor(message, { code = null, method = null, runtimeId = null } = {}) {
    super(message);
    this.name = "AcpError";
    this.code = code;
    this.method = method;
    this.runtimeId = runtimeId;
  }
}

function truthy(value) {
  return /^(1|true|on|yes)$/i.test(String(value ?? "").trim());
}

function resolveCwd(cwd) {
  return path.resolve(String(cwd || "."));
}

function runtimeKeyForHome(jcodeHome) {
  return `home:${path.resolve(jcodeHome)}`;
}

function defaultSharedKey() {
  return "shared";
}

function copyRuntimeConfig(baseHome, targetHome) {
  if (!baseHome || !targetHome) return;
  const baseAbs = path.resolve(baseHome);
  const targetAbs = path.resolve(targetHome);
  if (baseAbs === targetAbs) return;
  fs.mkdirSync(targetAbs, { recursive: true, mode: 0o700 });
  let entries = [];
  try {
    entries = fs.readdirSync(baseAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!AUTH_FILE_RE.test(entry.name)) continue;
    const src = path.join(baseAbs, entry.name);
    const dst = path.join(targetAbs, entry.name);
    try {
      if (fs.existsSync(dst)) continue;
      const st = fs.lstatSync(src);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
      fs.copyFileSync(src, dst);
      try {
        fs.chmodSync(dst, 0o600);
      } catch {
        /* best effort on Windows */
      }
    } catch {
      /* config copy is best effort; missing auth surfaces as an agent error */
    }
  }
}

export function createAcpManager({
  jcodeBin = "jcode",
  jcodeArgs = null,
  workspace,
  dataDir,
  baseJcodeHome,
  baseEnv = process.env,
  allowSelfDev = false,
  telemetryOptIn = false,
  onNotification = () => {},
  onExit = () => {},
  onProtocolError = () => {},
  containerDriver = null,
  logger = console,
  requestTimeoutMs = null,
  promptTimeoutMs = null,
} = {}) {
  const defaultCwd = resolveCwd(workspace);
  const runtimesRoot = path.join(path.resolve(dataDir), "runtime-homes");
  const baseHome = baseJcodeHome ? path.resolve(baseJcodeHome) : null;
  const runtimes = new Map();
  const sessionRuntime = new Map();
  let defaultRuntime = null;
  let stopped = false;

  const defaultTimeout =
    Number.isFinite(Number(requestTimeoutMs)) && Number(requestTimeoutMs) > 0
      ? Number(requestTimeoutMs)
      : Number(process.env.AETHER_ACP_REQUEST_TIMEOUT_MS) > 0
        ? Number(process.env.AETHER_ACP_REQUEST_TIMEOUT_MS)
        : 60000;
  const promptTimeout =
    Number.isFinite(Number(promptTimeoutMs)) && Number(promptTimeoutMs) > 0
      ? Number(promptTimeoutMs)
      : Number(process.env.AETHER_ACP_PROMPT_TIMEOUT_MS) > 0
        ? Number(process.env.AETHER_ACP_PROMPT_TIMEOUT_MS)
        : 0;

  function homeFor(ownerId, cwd) {
    const hash = crypto
      .createHash("sha256")
      .update(`${ownerId || "local"}|${resolveCwd(cwd)}`)
      .digest("hex")
      .slice(0, 24);
    return path.join(runtimesRoot, hash, "jcode-home");
  }

  function timeoutFor(method) {
    if (method === "session/prompt") return promptTimeout;
    if (method === "initialize") return Math.min(defaultTimeout, 30000);
    return defaultTimeout;
  }

  function runtimeById(runtimeId) {
    for (const rt of runtimes.values()) if (rt.id === runtimeId) return rt;
    return null;
  }

  function bindSession(runtime, sessionId) {
    if (!runtime || !sessionId) return;
    runtime.sessions.add(sessionId);
    sessionRuntime.set(sessionId, runtime);
  }

  function unbindRuntimeSessions(runtime) {
    for (const [sessionId, rt] of sessionRuntime) {
      if (rt === runtime) sessionRuntime.delete(sessionId);
    }
  }

  function cleanupRuntime(runtime) {
    if (runtimes.get(runtime.key) === runtime) runtimes.delete(runtime.key);
    if (defaultRuntime === runtime) defaultRuntime = null;
    unbindRuntimeSessions(runtime);
    if (containerDriver && runtime.containerName) {
      try {
        containerDriver.cleanup(runtime.containerName);
      } catch {
        /* best-effort container cleanup */
      }
      runtime.containerName = null;
    }
  }

  function rejectPending(runtime, err) {
    for (const [, entry] of runtime.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    runtime.pending.clear();
  }

  function sendRaw(runtime, obj) {
    if (!runtime.child?.stdin?.writable || runtime.dead) {
      throw new AcpError("jcode acp is not running", { code: "ACP_NOT_RUNNING", runtimeId: runtime.id });
    }
    if (runtime.child.stdin.writableLength > MAX_STDIN_BUFFER_BYTES) {
      throw new AcpError("jcode acp stdin backpressure limit exceeded", {
        code: "ACP_BACKPRESSURE",
        runtimeId: runtime.id,
      });
    }
    runtime.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  function runtimeRequest(runtime, method, params, timeoutMs) {
    const id = runtime.nextId++;
    return new Promise((resolve, reject) => {
      const pending = { resolve, reject, timer: null, method };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          if (!runtime.pending.has(id)) return;
          runtime.pending.delete(id);
          reject(new AcpError(`ACP request timed out: ${method}`, { code: "ACP_TIMEOUT", method, runtimeId: runtime.id }));
        }, timeoutMs);
        if (pending.timer.unref) pending.timer.unref();
      }
      runtime.pending.set(id, pending);
      try {
        sendRaw(runtime, { jsonrpc: "2.0", id, method, params });
      } catch (err) {
        runtime.pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        reject(err);
      }
    });
  }

  function handleRuntimeMessage(runtime, msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
      const entry = runtime.pending.get(msg.id);
      if (!entry) return;
      runtime.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        const err = new AcpError(msg.error.message || "ACP error", {
          code: msg.error.code ?? null,
          method: entry.method,
          runtimeId: runtime.id,
        });
        entry.reject(err);
      } else {
        if (msg.result && typeof msg.result.sessionId === "string") bindSession(runtime, msg.result.sessionId);
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      const sessionId = msg.params?.sessionId;
      const isSessionEvent = msg.method === "session/update" || msg.method === "_jcode/server_event";
      if (isSessionEvent) {
        if (!sessionId || !runtime.sessions.has(sessionId)) {
          onProtocolError(
            new AcpError(`Dropped ${msg.method} for unregistered session`, {
              code: "ACP_SESSION_MISMATCH",
              method: msg.method,
              runtimeId: runtime.id,
            }),
          );
          return;
        }
      }
      if (msg.id != null) {
        // Agent-to-client request is not supported by Aether; inform the runtime
        // and let the host observe it for diagnostics.
        onNotification(runtime, msg);
        try {
          sendRaw(runtime, {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: "Not supported by this client" },
          });
        } catch {
          /* runtime may be exiting */
        }
        return;
      }
      onNotification(runtime, msg);
    }
  }

  function startRuntimeProcess(runtime) {
    const baseArgs = Array.isArray(jcodeArgs)
      ? jcodeArgs
      : ["--no-update", ...(allowSelfDev ? [] : ["--no-selfdev"]), "acp"];
    const acpEnv = buildRuntimeEnv(baseEnv, { jcodeHome: runtime.jcodeHome, telemetryOptIn });
    let child;
    if (containerDriver) {
      const spec = containerDriver.spawnSpec({
        workspaceDir: runtime.cwd,
        jcodeHome: runtime.jcodeHome,
        jcodeArgs: baseArgs,
        runtimeEnv: acpEnv,
        runtimeId: runtime.id,
      });
      runtime.containerName = spec.containerName;
      child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: spec.env,
      });
    } else {
      const acpArgs = [...baseArgs, "-C", runtime.cwd];
      child = spawn(jcodeBin, acpArgs, {
        cwd: runtime.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: acpEnv,
      });
    }
    runtime.child = child;
    child.stdin.on("error", () => {});
    if (!process.env.AETHER_DEBUG) child.stderr.on("data", () => {});
    else child.stderr.on("data", (chunk) => process.stderr.write(`[acp ${runtime.id.slice(0, 8)} stderr] ${chunk.toString()}`));
    child.stdout.on("data", (chunk) => {
      runtime.stdoutBuf += chunk.toString();
      if (runtime.stdoutBuf.length > MAX_STDOUT_LINE_BYTES && !runtime.stdoutBuf.includes("\n")) {
        const err = new AcpError("ACP stdout line exceeded limit", {
          code: "ACP_OUTPUT_LIMIT",
          runtimeId: runtime.id,
        });
        onProtocolError(err);
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        return;
      }
      let idx;
      while ((idx = runtime.stdoutBuf.indexOf("\n")) >= 0) {
        const line = runtime.stdoutBuf.slice(0, idx).trim();
        runtime.stdoutBuf = runtime.stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          onProtocolError(new AcpError("Invalid JSON from ACP runtime", { code: "ACP_PROTOCOL", runtimeId: runtime.id }));
          continue;
        }
        handleRuntimeMessage(runtime, msg);
      }
    });
    let down = false;
    const fail = (err, code = null, signal = null) => {
      if (down) return;
      down = true;
      runtime.dead = true;
      runtime.ready = false;
      rejectPending(runtime, err);
      cleanupRuntime(runtime);
      if (!stopped) {
        onExit({
          runtimeId: runtime.id,
          key: runtime.key,
          isDefault: runtime.isDefault === true,
          ownerId: runtime.ownerId || null,
          isolated: runtime.isolated === true,
          code,
          signal,
          error: err?.message || null,
        });
      }
    };
    child.on("error", (err) => {
      fail(new AcpError(err?.message || "jcode acp spawn error", { code: "ACP_SPAWN", runtimeId: runtime.id }));
    });
    child.on("exit", (code, signal) => {
      fail(
        new AcpError(`jcode acp exited (${code ?? signal})`, { code: "ACP_EXIT", runtimeId: runtime.id }),
        code,
        signal,
      );
    });
  }

  async function initializeRuntime(runtime) {
    startRuntimeProcess(runtime);
    try {
      const info = await runtimeRequest(
        runtime,
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            subagents: {},
            session: { notices: {} },
          },
        },
        timeoutFor("initialize"),
      );
      runtime.info = info;
      runtime.ready = true;
      return runtime;
    } catch (err) {
      runtime.dead = true;
      try {
        runtime.child?.kill();
      } catch {
        /* ignore */
      }
      cleanupRuntime(runtime);
      throw err;
    }
  }

  async function ensureRuntime({ cwd = defaultCwd, ownerId = null, isolated = false, jcodeHome = null, isDefault = false } = {}) {
    if (stopped) throw new AcpError("ACP manager stopped", { code: "ACP_STOPPED" });
    const resolvedCwd = resolveCwd(cwd);
    let key;
    let home;
    if (isolated) {
      home = jcodeHome ? path.resolve(jcodeHome) : homeFor(ownerId, resolvedCwd);
      key = runtimeKeyForHome(home);
    } else {
      home = baseHome || (process.env.JCODE_HOME ? path.resolve(process.env.JCODE_HOME) : null);
      key = defaultSharedKey();
    }
    let runtime = runtimes.get(key);
    if (runtime && !runtime.dead) {
      if (isDefault) {
        runtime.isDefault = true;
        defaultRuntime = runtime;
      }
      return runtime;
    }
    if (isolated) copyRuntimeConfig(baseHome, home);
    runtime = {
      id: crypto.randomUUID(),
      key,
      cwd: isolated ? resolvedCwd : defaultCwd,
      ownerId,
      isolated,
      jcodeHome: home,
      child: null,
      nextId: 1,
      pending: new Map(),
      stdoutBuf: "",
      ready: false,
      info: null,
      sessions: new Set(),
      dead: false,
      isDefault: isDefault || false,
    };
    runtimes.set(key, runtime);
    if (runtime.isDefault) defaultRuntime = runtime;
    try {
      return await initializeRuntime(runtime);
    } catch (err) {
      if (runtimes.get(key) === runtime) runtimes.delete(key);
      throw err;
    }
  }

  async function bootDefault() {
    return await ensureRuntime({ cwd: defaultCwd, ownerId: "local", isolated: false, isDefault: true });
  }

  async function runtimeForRequest(method, params, opts = {}) {
    const sessionId = opts.sessionId || (method !== "session/new" ? params?.sessionId : null) || null;
    if (sessionId && sessionRuntime.has(sessionId)) {
      const mapped = sessionRuntime.get(sessionId);
      if (!mapped.dead) return mapped;
      sessionRuntime.delete(sessionId);
    }
    if (method === "session/new") {
      return await ensureRuntime({
        cwd: params?.cwd || opts.cwd || defaultCwd,
        ownerId: opts.ownerId || null,
        isolated: Boolean(opts.isolated),
        jcodeHome: opts.jcodeHome || null,
      });
    }
    if (opts.jcodeHome || opts.isolated) {
      return await ensureRuntime({
        cwd: opts.cwd || params?.cwd || defaultCwd,
        ownerId: opts.ownerId || null,
        isolated: Boolean(opts.isolated || opts.jcodeHome),
        jcodeHome: opts.jcodeHome || null,
      });
    }
    if (defaultRuntime && !defaultRuntime.dead) return defaultRuntime;
    return await ensureRuntime({ cwd: opts.cwd || params?.cwd || defaultCwd, ownerId: null, isolated: false, isDefault: true });
  }

  async function request(method, params = {}, opts = {}) {
    const runtime = await runtimeForRequest(method, params, opts);
    const sessionId = opts.sessionId || params?.sessionId || null;
    if (sessionId) bindSession(runtime, sessionId);
    try {
      const result = await runtimeRequest(runtime, method, params, timeoutFor(method));
      if (result?.sessionId) bindSession(runtime, result.sessionId);
      return result;
    } catch (err) {
      if (sessionId && !runtime.sessions.has(sessionId)) sessionRuntime.delete(sessionId);
      throw err;
    }
  }

  async function notifySession(sessionId, method, params = {}, opts = {}) {
    let runtime = sessionRuntime.get(sessionId);
    if (!runtime || runtime.dead) {
      runtime = await runtimeForRequest(method, params, { ...opts, sessionId });
      if (runtime) bindSession(runtime, sessionId);
    }
    if (!runtime) return false;
    sendRaw(runtime, { jsonrpc: "2.0", method, params });
    return true;
  }

  function homeForSession(sessionId) {
    const runtime = sessionRuntime.get(sessionId);
    return runtime?.isolated ? runtime.jcodeHome : null;
  }

  function hasSession(sessionId) {
    return sessionRuntime.has(sessionId);
  }

  function runtimeCounts() {
    let alive = 0;
    let isolated = 0;
    let pending = 0;
    for (const rt of runtimes.values()) {
      if (!rt.dead) alive++;
      if (rt.isolated) isolated++;
      pending += rt.pending.size;
    }
    return { total: runtimes.size, alive, isolated, pending };
  }

  function stopAll({ permanent = true } = {}) {
    if (permanent) stopped = true;
    const count = runtimes.size;
    for (const runtime of [...runtimes.values()]) {
      runtime.dead = true;
      rejectPending(runtime, new AcpError("Aether shutting down", { code: "ACP_SHUTDOWN", runtimeId: runtime.id }));
      try {
        runtime.child?.kill();
      } catch {
        /* ignore */
      }
      if (containerDriver && runtime.containerName) {
        try {
          containerDriver.cleanup(runtime.containerName);
        } catch {
          /* best-effort container cleanup */
        }
        runtime.containerName = null;
      }
    }
    runtimes.clear();
    sessionRuntime.clear();
    defaultRuntime = null;
    return { stopped: count };
  }

  return {
    bootDefault,
    request,
    notifySession,
    homeFor,
    homeForSession,
    hasSession,
    runtimeCounts,
    stopAll,
    getRuntime: ensureRuntime,
    getStatus: () => ({ counts: runtimeCounts(), defaultReady: Boolean(defaultRuntime && defaultRuntime.ready && !defaultRuntime.dead) }),
  };
}
