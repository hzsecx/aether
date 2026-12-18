// Sandboxed command console runtime for Aether.
//
// Every command runs in a one-off, locked-down container (Docker or Podman)
// with only the user's workspace mounted, no network by default, a read-only
// root filesystem, dropped capabilities and CPU/memory/PID/output/time limits.
// It is deliberately not a PTY: there is no host shell and no persistent
// session, so a compromised command cannot escape into the Aether host user.

import crypto from "node:crypto";
import fs from "node:fs";
import { execFile, spawn } from "node:child_process";

const VALID_PROVIDERS = new Set(["docker", "podman"]);

function clampInt(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function clampFloat(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseNetwork(raw) {
  const value = String(raw || "none").trim().toLowerCase();
  if (value === "none") return "none";
  if (value === "bridge") return "bridge";
  return "none";
}

function parseBool(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  return /^(1|true|on|yes)$/i.test(String(raw).trim());
}

function parseRuntimeMode(raw) {
  const value = String(raw ?? "disabled").trim().toLowerCase();
  if (!value || value === "0" || value === "off" || value === "false" || value === "disabled") return "disabled";
  if (value === "auto") return "auto";
  if (VALID_PROVIDERS.has(value)) return value;
  return "disabled";
}

export function getTerminalRuntimeConfig(env = process.env) {
  const mode = parseRuntimeMode(env.AETHER_TERMINAL_RUNTIME);
  const explicitBin = env.AETHER_TERMINAL_BIN ? String(env.AETHER_TERMINAL_BIN) : null;
  return {
    mode,
    explicitBin,
    image: String(env.AETHER_TERMINAL_IMAGE || "node:22-bookworm-slim").trim() || "node:22-bookworm-slim",
    writable: parseBool(env.AETHER_TERMINAL_WRITABLE, false),
    network: parseNetwork(env.AETHER_TERMINAL_NETWORK),
    timeoutMs: clampInt(env.AETHER_TERMINAL_TIMEOUT_MS, 30000, 1000, 120000),
    maxTimeoutMs: 120000,
    outputBytes: clampInt(env.AETHER_TERMINAL_OUTPUT_BYTES, 262144, 65536, 1048576),
    memoryMb: clampInt(env.AETHER_TERMINAL_MEMORY_MB, 256, 64, 2048),
    cpus: clampFloat(env.AETHER_TERMINAL_CPUS, 0.5, 0.1, 4),
    pids: clampInt(env.AETHER_TERMINAL_PIDS, 128, 32, 512),
    tmpfsMb: clampInt(env.AETHER_TERMINAL_TMPFS_MB, 64, 16, 512),
    uid: Number.isInteger(Number(env.AETHER_TERMINAL_UID)) ? Number(env.AETHER_TERMINAL_UID) : null,
    gid: Number.isInteger(Number(env.AETHER_TERMINAL_GID)) ? Number(env.AETHER_TERMINAL_GID) : null,
    maxCommandChars: 4000,
  };
}

/**
 * Build docker/podman arguments for one sandboxed, non-interactive command.
 * Exported for tests; no shell is involved on the host side.
 */
export function buildContainerArgs({ provider, config, workspaceDir, command, name }) {
  if (!VALID_PROVIDERS.has(provider)) throw new Error("invalid terminal runtime provider");
  if (typeof command !== "string" || !command.trim()) throw new Error("command is required");
  if (command.length > config.maxCommandChars) throw new Error("command is too long");
  if (command.includes("\0")) throw new Error("command contains a NUL byte");
  const realWorkspace = fs.realpathSync(workspaceDir);
  if (!fs.statSync(realWorkspace).isDirectory()) throw new Error("workspace is not a directory");
  if (/[\r\n]/.test(realWorkspace) || (process.platform !== "win32" && realWorkspace.includes(":"))) {
    throw new Error("workspace path is not safe for a container mount");
  }
  const mountMode = config.writable ? "rw" : "ro";
  const args = [
    "run",
    "--rm",
    "--name",
    name,
    "--network",
    config.network,
    "--memory",
    `${config.memoryMb}m`,
    "--memory-swap",
    `${config.memoryMb}m`,
    "--cpus",
    String(config.cpus),
    "--pids-limit",
    String(config.pids),
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,size=${config.tmpfsMb}m`,
    "--env",
    "HOME=/tmp",
    "--env",
    "TMPDIR=/tmp",
  ];
  let uid = config.uid;
  let gid = config.gid;
  if (uid === null && typeof process.getuid === "function") uid = process.getuid();
  if (gid === null && typeof process.getgid === "function") gid = process.getgid();
  // Never default to root inside the sandbox. If the host process is root or
  // the platform has no POSIX UID, fall back to an unprivileged numeric user.
  if (uid === null || gid === null || uid === 0) {
    uid = 65534;
    gid = 65534;
  }
  args.push("--user", `${uid}:${gid}`);
  args.push("-v", `${realWorkspace}:/workspace:${mountMode}`, "-w", "/workspace", config.image, "/bin/sh", "-lc", command);
  return args;
}

/** Minimal environment for the container CLI. Never forwards Aether/GitHub secrets. */
export function buildCliEnv(env = process.env) {
  const allow = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "ComSpec",
    "TMP",
    "TEMP",
    "TMPDIR",
    "DOCKER_HOST",
    "DOCKER_CONFIG",
    "DOCKER_CONTEXT",
    "XDG_RUNTIME_DIR",
    "CONTAINER_HOST",
    "WSLENV",
  ];
  const out = {};
  for (const key of allow) {
    if (env[key] !== undefined && env[key] !== "") out[key] = env[key];
  }
  return out;
}

/**
 * Create a terminal runtime bound to env and injectable child-process functions.
 */
export function createTerminalRuntime({
  env = process.env,
  spawnImpl = spawn,
  execFileImpl = execFile,
  now = () => Date.now(),
  randomName = () => `aether-term-${crypto.randomBytes(5).toString("hex")}`,
} = {}) {
  const config = getTerminalRuntimeConfig(env);
  let probeCache = null;

  function resolveProvider() {
    if (config.mode === "disabled") return null;
    if (config.mode === "docker" || config.mode === "podman") return config.mode;
    return "auto";
  }

  function binaryFor(provider) {
    if (config.explicitBin) return config.explicitBin;
    return provider;
  }

  function runProbe(bin) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok, detail) => {
        if (done) return;
        done = true;
        resolve({ ok, detail });
      };
      try {
        const child = execFileImpl(bin, ["info"], { timeout: 6000, windowsHide: true, env: buildCliEnv(env) }, (err, stdout, stderr) => {
          if (err) {
            const reason = err.code === "ENOENT" ? "runtime CLI not found" : "runtime daemon is not reachable";
            finish(false, reason);
          } else {
            finish(true, String(stdout || "").split(/\r?\n/)[0] || "runtime reachable");
          }
        });
        child?.on?.("error", (err) => finish(false, err?.code === "ENOENT" ? "runtime CLI not found" : "runtime CLI failed"));
      } catch (err) {
        finish(false, err?.code === "ENOENT" ? "runtime CLI not found" : "runtime CLI failed");
      }
    });
  }

  async function probe() {
    const mode = resolveProvider();
    if (!mode) {
      return {
        available: false,
        configured: false,
        provider: null,
        reason: "Terminal runtime is disabled (set AETHER_TERMINAL_RUNTIME=docker, podman or auto).",
      };
    }
    const cached = probeCache;
    if (cached && now() - cached.at < 15000) return cached.value;
    const candidates = mode === "auto" ? ["docker", "podman"] : [mode];
    let result = { available: false, configured: true, provider: null, reason: "No container runtime found." };
    for (const provider of candidates) {
      const bin = binaryFor(provider);
      if (config.explicitBin && !fs.existsSync(bin)) {
        result = { available: false, configured: true, provider: null, reason: "Configured terminal runtime binary does not exist." };
        continue;
      }
      const probed = await runProbe(bin);
      if (probed.ok) {
        result = { available: true, configured: true, provider, reason: null };
        break;
      }
      if (probed.detail === "runtime CLI not found" && candidates.length > 1) continue;
      result = { available: false, configured: true, provider: null, reason: probed.detail };
    }
    probeCache = { at: now(), value: result };
    return result;
  }

  async function status({ force = false } = {}) {
    if (force) probeCache = null;
    const info = await probe();
    return {
      available: info.available,
      configured: info.configured,
      provider: info.provider,
      reason: info.reason,
      image: config.image,
      network: config.network,
      workspaceAccess: config.writable ? "read-write" : "read-only",
      interactive: false,
      limits: {
        timeoutMs: config.timeoutMs,
        outputBytes: config.outputBytes,
        memoryMb: config.memoryMb,
        cpus: config.cpus,
        pids: config.pids,
        maxCommandChars: config.maxCommandChars,
      },
      checkedAt: now(),
    };
  }

  async function runCommand({ workspaceDir, command, timeoutMs } = {}) {
    if (typeof command !== "string" || !command.trim()) {
      return { ok: false, statusCode: 400, error: "command is required" };
    }
    if (command.length > config.maxCommandChars) {
      return { ok: false, statusCode: 400, error: "command is too long" };
    }
    if (command.includes("\0")) return { ok: false, statusCode: 400, error: "command contains invalid bytes" };
    let realWorkspace;
    try {
      realWorkspace = fs.realpathSync(workspaceDir);
      if (!fs.statSync(realWorkspace).isDirectory()) throw new Error("not a directory");
    } catch {
      return { ok: false, statusCode: 404, error: "workspace not found" };
    }
    const info = await probe();
    if (!info.available || !info.provider) {
      return { ok: false, statusCode: 503, error: info.reason || "Terminal runtime is unavailable" };
    }
    const effectiveTimeout = clampInt(timeoutMs, config.timeoutMs, 1000, config.maxTimeoutMs);
    let args;
    try {
      args = buildContainerArgs({
        provider: info.provider,
        config: { ...config, timeoutMs: effectiveTimeout },
        workspaceDir: realWorkspace,
        command,
        name: randomName(),
      });
    } catch (err) {
      return { ok: false, statusCode: 400, error: err.message || String(err) };
    }
    const bin = binaryFor(info.provider);
    const started = now();
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let outBytes = 0;
      let errBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let child;
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ ...result, provider: info.provider, durationMs: Math.max(0, now() - started), sandbox: { network: config.network, workspaceAccess: config.writable ? "read-write" : "read-only", image: config.image } });
      };
      const append = (chunk, stream) => {
        const text = String(chunk ?? "");
        if (stream === "stdout") {
          if (outBytes >= config.outputBytes) {
            truncated = true;
            return;
          }
          const room = config.outputBytes - outBytes;
          const piece = Buffer.byteLength(text) > room ? Buffer.from(text).subarray(0, room).toString("utf8") : text;
          stdout += piece;
          outBytes += Buffer.byteLength(piece);
          if (Buffer.byteLength(text) > room) truncated = true;
        } else {
          if (errBytes >= config.outputBytes) {
            truncated = true;
            return;
          }
          const room = config.outputBytes - errBytes;
          const piece = Buffer.byteLength(text) > room ? Buffer.from(text).subarray(0, room).toString("utf8") : text;
          stderr += piece;
          errBytes += Buffer.byteLength(piece);
          if (Buffer.byteLength(text) > room) truncated = true;
        }
      };
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child?.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, effectiveTimeout);
      try {
        child = spawnImpl(bin, args, { env: buildCliEnv(env), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (err) {
        finish({ ok: false, statusCode: 502, error: err?.code === "ENOENT" ? "terminal runtime CLI not found" : "failed to start terminal runtime" });
        return;
      }
      child.stdout?.on("data", (d) => append(d, "stdout"));
      child.stderr?.on("data", (d) => append(d, "stderr"));
      child.on?.("error", (err) => {
        finish({ ok: false, statusCode: 502, error: err?.code === "ENOENT" ? "terminal runtime CLI not found" : "terminal runtime failed" });
      });
      child.on?.("close", (code, signal) => {
        if (timedOut) {
          finish({ ok: true, exitCode: null, signal, timedOut: true, truncated, stdout, stderr, timeoutMs: effectiveTimeout });
        } else {
          finish({ ok: true, exitCode: typeof code === "number" ? code : null, signal: signal || null, timedOut: false, truncated, stdout, stderr, timeoutMs: effectiveTimeout });
        }
      });
    });
  }

  return { config, status, runCommand };
}
