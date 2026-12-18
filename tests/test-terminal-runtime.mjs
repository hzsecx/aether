import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { buildCliEnv, buildContainerArgs, createTerminalRuntime, getTerminalRuntimeConfig } from "../terminal-runtime.mjs";

let passed = 0;
function ok(name) {
  passed++;
  console.log(`  ok ${passed} - ${name}`);
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "aether-term-test-"));
}

function mockExecFileOk(calls) {
  return (bin, args, opts, cb) => {
    calls.push({ bin, args });
    const child = new EventEmitter();
    setImmediate(() => cb(null, "Server Version: 27.0.0\n", ""));
    return child;
  };
}

function mockExecFileFail(code) {
  return (bin, args, opts, cb) => {
    const child = new EventEmitter();
    const err = Object.assign(new Error("failed"), { code });
    setImmediate(() => cb(err, "", ""));
    return child;
  };
}

function mockSpawn({ chunks = [], exitCode = 0, signal = null, onStart, autoClose = true } = {}) {
  return (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = (sig) => {
      child.killed = sig;
      child.emit("close", null, "SIGKILL");
    };
    onStart?.(child, { bin, args, opts });
    setImmediate(() => {
      for (const chunk of chunks) {
        if (chunk.stream === "stderr") child.stderr.emit("data", chunk.text);
        else child.stdout.emit("data", chunk.text);
      }
      if (autoClose) child.emit("close", exitCode, signal);
    });
    return child;
  };
}

const dir = tempDir();
try {
  // Config parsing and bounds.
  const cfg = getTerminalRuntimeConfig({
    AETHER_TERMINAL_RUNTIME: "docker",
    AETHER_TERMINAL_MEMORY_MB: "999999",
    AETHER_TERMINAL_CPUS: "99",
    AETHER_TERMINAL_TIMEOUT_MS: "50",
    AETHER_TERMINAL_OUTPUT_BYTES: "10",
    AETHER_TERMINAL_PIDS: "99999",
    AETHER_TERMINAL_NETWORK: "host",
    AETHER_TERMINAL_WRITABLE: "1",
  });
  assert.equal(cfg.mode, "docker");
  assert.equal(cfg.memoryMb, 2048);
  assert.equal(cfg.cpus, 4);
  assert.equal(cfg.timeoutMs, 1000);
  assert.equal(cfg.outputBytes, 65536);
  assert.equal(cfg.pids, 512);
  assert.equal(cfg.network, "none");
  assert.equal(cfg.writable, true);
  ok("config clamps limits and refuses host network");

  // Arg construction hardening.
  const args = buildContainerArgs({ provider: "docker", config: cfg, workspaceDir: dir, command: "echo hi", name: "aether-term-test" });
  assert.equal(args[0], "run");
  assert.ok(args.includes("--rm"));
  assert.deepEqual(args.slice(args.indexOf("--network"), args.indexOf("--network") + 2), ["--network", "none"]);
  assert.ok(args.includes("--cap-drop"));
  assert.ok(args.includes("no-new-privileges"));
  assert.ok(args.includes("--read-only"));
  assert.ok(args.some((a) => a.endsWith(":/workspace:rw")));
  assert.ok(args.some((a) => a.includes("--memory") === false)); // memory is split as two args
  assert.deepEqual(args.slice(args.indexOf("--memory"), args.indexOf("--memory") + 2), ["--memory", "2048m"]);
  assert.deepEqual(args.slice(-3), ["/bin/sh", "-lc", "echo hi"]);
  assert.equal(args.filter((a) => a === "--env").length, 2);
  const roCfg = { ...cfg, writable: false };
  const roArgs = buildContainerArgs({ provider: "podman", config: roCfg, workspaceDir: dir, command: "ls", name: "n" });
  assert.ok(roArgs.some((a) => a.endsWith(":/workspace:ro")));
  assert.throws(() => buildContainerArgs({ provider: "docker", config: cfg, workspaceDir: dir, command: "x".repeat(5000), name: "n" }));
  assert.throws(() => buildContainerArgs({ provider: "docker", config: cfg, workspaceDir: dir, command: "a\0b", name: "n" }));
  ok("container args include sandbox flags and reject invalid commands");

  const env = buildCliEnv({ PATH: "/bin", HOME: "/home/u", GITHUB_TOKEN: "secret", AETHER_ADMIN_PASSWORD: "pw", DOCKER_HOST: "unix:///x" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/home/u", DOCKER_HOST: "unix:///x" });
  ok("container CLI env drops secrets");

  // Disabled runtime.
  const disabled = createTerminalRuntime({ env: {}, execFileImpl: mockExecFileFail("ENOENT"), spawnImpl: mockSpawn() });
  const ds = await disabled.status();
  assert.equal(ds.available, false);
  assert.equal(ds.configured, false);
  const dr = await disabled.runCommand({ workspaceDir: dir, command: "ls" });
  assert.equal(dr.statusCode, 503);
  ok("disabled runtime reports unavailable and refuses commands");

  // Unavailable CLI / daemon.
  const missing = createTerminalRuntime({ env: { AETHER_TERMINAL_RUNTIME: "docker" }, execFileImpl: mockExecFileFail("ENOENT"), spawnImpl: mockSpawn() });
  const ms = await missing.status();
  assert.equal(ms.available, false);
  assert.match(ms.reason, /not found/);
  const dead = createTerminalRuntime({ env: { AETHER_TERMINAL_RUNTIME: "docker" }, execFileImpl: mockExecFileFail("ECONNREFUSED"), spawnImpl: mockSpawn() });
  const deadS = await dead.status();
  assert.equal(deadS.available, false);
  assert.match(deadS.reason, /not reachable/);
  ok("missing CLI and unreachable daemon are reported honestly");

  // Available runtime + successful command using a mocked spawn.
  const calls = [];
  let spawned = null;
  const available = createTerminalRuntime({
    env: { AETHER_TERMINAL_RUNTIME: "docker", AETHER_TERMINAL_OUTPUT_BYTES: "65536" },
    execFileImpl: mockExecFileOk(calls),
    spawnImpl: mockSpawn({
      chunks: [
        { stream: "stdout", text: "hello stdout\n" },
        { stream: "stderr", text: "warn\n" },
      ],
      exitCode: 0,
      onStart: (_child, info) => {
        spawned = info;
      },
    }),
  });
  const result = await available.runCommand({ workspaceDir: dir, command: "echo hi" });
  assert.equal(typeof result.durationMs, "number");
  const { durationMs, ...resultRest } = result;
  assert.deepEqual(resultRest, {
    ok: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    truncated: false,
    stdout: "hello stdout\n",
    stderr: "warn\n",
    timeoutMs: 30000,
    provider: "docker",
    sandbox: { network: "none", workspaceAccess: "read-only", image: "node:22-bookworm-slim" },
  });
  assert.equal(spawned.bin, "docker");
  assert.equal(calls.length, 1);
  ok("available runtime executes through mocked docker CLI");

  // Output truncation.
  const truncRuntime = createTerminalRuntime({
    env: { AETHER_TERMINAL_RUNTIME: "docker", AETHER_TERMINAL_OUTPUT_BYTES: "65536" },
    execFileImpl: mockExecFileOk([]),
    spawnImpl: mockSpawn({ chunks: [{ stream: "stdout", text: "x".repeat(70000) }], exitCode: 0 }),
  });
  const trunc = await truncRuntime.runCommand({ workspaceDir: dir, command: "big" });
  assert.equal(trunc.truncated, true);
  assert.equal(Buffer.byteLength(trunc.stdout), 65536);
  ok("output cap truncates and is reported");

  // Timeout kills the CLI.
  const timeoutRuntime = createTerminalRuntime({
    env: { AETHER_TERMINAL_RUNTIME: "docker" },
    execFileImpl: mockExecFileOk([]),
    spawnImpl: mockSpawn({ autoClose: false, onStart: (child, info) => { spawned = info; } }),
  });
  const started = Date.now();
  const timed = await timeoutRuntime.runCommand({ workspaceDir: dir, command: "sleep 100", timeoutMs: 1000 });
  assert.equal(timed.timedOut, true);
  assert.equal(timed.exitCode, null);
  assert.ok(Date.now() - started < 4000);
  ok("timeout terminates the command and reports timedOut");

  // Validation errors before spawn.
  const invalid = await available.runCommand({ workspaceDir: dir, command: "   " });
  assert.equal(invalid.statusCode, 400);
  const tooLong = await available.runCommand({ workspaceDir: dir, command: "x".repeat(4001) });
  assert.equal(tooLong.statusCode, 400);
  const missingWs = await available.runCommand({ workspaceDir: path.join(dir, "nope"), command: "ls" });
  assert.equal(missingWs.statusCode, 404);
  ok("command validation rejects empty/too-long/missing-workspace");

  console.log(`\nterminal runtime: ${passed}/${passed} passed`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
