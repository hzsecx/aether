import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { buildCliEnv } from "../../terminal-runtime.mjs";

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
  const value = String(raw ?? "none").trim().toLowerCase();
  return value === "bridge" ? "bridge" : "none";
}

function parsePull(raw) {
  const value = String(raw ?? "never").trim().toLowerCase();
  return value === "missing" ? "missing" : "never";
}

function hostUidGid(config) {
  let uid = config.uid;
  let gid = config.gid;
  if (uid === null && typeof process.getuid === "function") uid = process.getuid();
  if (gid === null && typeof process.getgid === "function") gid = process.getgid();
  if (uid === null || gid === null || uid === 0) {
    uid = 65534;
    gid = 65534;
  }
  return { uid, gid };
}

const CONTAINER_ENV_RE =
  /^(JCODE_(?!HOME$)|OPENAI_|ANTHROPIC_|DEEPSEEK_|OPENROUTER_|GEMINI_|GOOGLE_|GROQ_|MISTRAL_|NVIDIA_NIM_|NVIDIA_|XAI_|OLLAMA_|OPENCODE_|AZURE_OPENAI_|TOGETHER_|FIREWORKS_|PERPLEXITY_|COHERE_)/;

export function getContainerDriverConfig(env = process.env) {
  const requested = String(env.AETHER_ACP_CONTAINER_RUNTIME || "auto").trim().toLowerCase();
  const provider = VALID_PROVIDERS.has(requested) ? requested : "auto";
  return {
    provider,
    explicitBin: env.AETHER_ACP_CONTAINER_BIN ? String(env.AETHER_ACP_CONTAINER_BIN) : null,
    image: String(env.AETHER_ACP_CONTAINER_IMAGE || "").trim(),
    jcodePath: String(env.AETHER_ACP_CONTAINER_JCODE_PATH || "/usr/local/bin/jcode").trim() || "/usr/local/bin/jcode",
    network: parseNetwork(env.AETHER_ACP_CONTAINER_NETWORK),
    pull: parsePull(env.AETHER_ACP_CONTAINER_PULL),
    memoryMb: clampInt(env.AETHER_ACP_CONTAINER_MEMORY_MB, 512, 128, 8192),
    cpus: clampFloat(env.AETHER_ACP_CONTAINER_CPUS, 1, 0.25, 4),
    pids: clampInt(env.AETHER_ACP_CONTAINER_PIDS, 256, 64, 1024),
    tmpfsMb: clampInt(env.AETHER_ACP_CONTAINER_TMPFS_MB, 64, 16, 512),
    uid: Number.isInteger(Number(env.AETHER_ACP_CONTAINER_UID)) ? Number(env.AETHER_ACP_CONTAINER_UID) : null,
    gid: Number.isInteger(Number(env.AETHER_ACP_CONTAINER_GID)) ? Number(env.AETHER_ACP_CONTAINER_GID) : null,
    namePrefix: "aether-acp",
  };
}

function safeMountPath(raw, label) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${label} path is required`);
  if (raw.includes("\0") || /[\r\n]/.test(raw)) throw new Error(`${label} path contains unsafe characters`);
  const resolved = fs.realpathSync(path.resolve(raw));
  if (process.platform !== "win32" && resolved.includes(":")) {
    throw new Error(`${label} path is not safe for a container mount`);
  }
  if (!fs.statSync(resolved).isDirectory()) throw new Error(`${label} is not a directory`);
  return resolved;
}

export function containerEnvKeys(runtimeEnv = {}) {
  return Object.keys(runtimeEnv || {})
    .filter((key) => CONTAINER_ENV_RE.test(key))
    .filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .sort();
}

export function buildContainerArgs({
  provider,
  config,
  workspaceDir,
  jcodeHome,
  jcodeArgs = [],
  runtimeEnv = {},
  name,
}) {
  if (!VALID_PROVIDERS.has(provider)) throw new Error("invalid ACP container provider");
  if (!config || !config.image) throw new Error("AETHER_ACP_CONTAINER_IMAGE is required for container isolation");
  if (!name || !/^[A-Za-z0-9_.-]{1,120}$/.test(name)) throw new Error("invalid container name");
  if (!Array.isArray(jcodeArgs)) throw new Error("jcodeArgs must be an array");
  for (const arg of jcodeArgs) {
    if (typeof arg !== "string" || arg.includes("\0") || /[\r\n]/.test(arg)) {
      throw new Error("invalid jcode argument");
    }
  }
  const workspace = safeMountPath(workspaceDir, "workspace");
  let home = path.resolve(jcodeHome || "");
  if (!jcodeHome) throw new Error("JCODE_HOME is required for container isolation");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  home = safeMountPath(home, "JCODE_HOME");
  const { uid, gid } = hostUidGid(config);
  const args = [
    "run",
    "--rm",
    "--interactive",
    "--name",
    name,
    "--pull",
    config.pull,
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
    "--user",
    `${uid}:${gid}`,
    "-v",
    `${workspace}:/workspace:rw`,
    "-v",
    `${home}:/jcode-home:rw`,
    "-w",
    "/workspace",
    "--env",
    "HOME=/tmp",
    "--env",
    "JCODE_HOME=/jcode-home",
  ];
  const keys = containerEnvKeys(runtimeEnv);
  for (const key of keys) {
    // Pass only the variable name; the value stays in the CLI process env and
    // never appears in the host process argument list.
    args.push("--env", key);
  }
  args.push(config.image, config.jcodePath, ...jcodeArgs, "-C", "/workspace");
  return args;
}

export function buildContainerCliEnv(sourceEnv = process.env, runtimeEnv = {}) {
  const cliEnv = buildCliEnv(sourceEnv);
  for (const key of containerEnvKeys(runtimeEnv)) {
    if (runtimeEnv[key] !== undefined) cliEnv[key] = runtimeEnv[key];
  }
  return cliEnv;
}

export function createContainerDriver({
  env = process.env,
  spawnImpl = spawn,
  execFileImpl = execFile,
  randomName = () => crypto.randomBytes(4).toString("hex"),
} = {}) {
  const config = getContainerDriverConfig(env);
  const containers = new Map();
  let probeCache = null;

  function providerFor() {
    if (config.provider === "podman") return "podman";
    return "docker";
  }

  function binaryFor(provider = providerFor()) {
    return config.explicitBin || provider;
  }

  function isEnabled() {
    return Boolean(config.image);
  }

  function spawnSpec({ workspaceDir, jcodeHome, jcodeArgs = [], runtimeEnv = {}, runtimeId = null } = {}) {
    if (!config.image) throw new Error("AETHER_ACP_CONTAINER_IMAGE is required for container isolation");
    const provider = providerFor();
    const bin = binaryFor(provider);
    const shortId = String(runtimeId || "rt").replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "rt";
    const name = `${config.namePrefix}-${shortId}-${randomName()}`.replace(/[^A-Za-z0-9_.-]/g, "-");
    const args = buildContainerArgs({ provider, config, workspaceDir, jcodeHome, jcodeArgs, runtimeEnv, name });
    const cliEnv = buildContainerCliEnv(env, runtimeEnv);
    containers.set(name, { provider, bin });
    return {
      command: bin,
      args,
      cwd: workspaceDir,
      env: cliEnv,
      containerName: name,
      provider,
    };
  }

  function spawnAcp(options = {}) {
    const spec = spawnSpec(options);
    const child = spawnImpl(spec.command, spec.args, {
      cwd: spec.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: spec.env,
    });
    return { child, spec };
  }

  function probe() {
    if (probeCache) return probeCache;
    const provider = providerFor();
    const bin = binaryFor(provider);
    probeCache = new Promise((resolve) => {
      let done = false;
      const finish = (ok, detail) => {
        if (done) return;
        done = true;
        resolve({ available: ok, provider, detail });
      };
      try {
        const child = execFileImpl(
          bin,
          ["info"],
          { timeout: 6000, windowsHide: true, env: buildCliEnv(env) },
          (err, stdout, stderr) => {
            if (err) {
              const detail = err.code === "ENOENT" ? "container CLI not found" : "container daemon is not reachable";
              finish(false, detail);
            } else {
              finish(true, String(stdout || "").split(/\r?\n/)[0] || "container runtime reachable");
            }
          },
        );
        child?.on?.("error", (err) => finish(false, err?.code === "ENOENT" ? "container CLI not found" : "container CLI failed"));
      } catch (err) {
        finish(false, err?.code === "ENOENT" ? "container CLI not found" : "container CLI failed");
      }
    });
    return probeCache;
  }

  function cleanup(containerName) {
    if (!containerName) return;
    const meta = containers.get(containerName) || { provider: providerFor(), bin: binaryFor() };
    containers.delete(containerName);
    try {
      execFileImpl(meta.bin, ["rm", "-f", containerName], {
        timeout: 8000,
        windowsHide: true,
        env: buildCliEnv(env),
      }, () => {});
    } catch {
      /* best-effort cleanup */
    }
  }

  function containerNames() {
    return [...containers.keys()];
  }

  return {
    config,
    isEnabled,
    getConfig: () => ({ ...config }),
    providerFor,
    binaryFor,
    spawnSpec,
    spawnAcp,
    probe,
    cleanup,
    containerNames,
  };
}
