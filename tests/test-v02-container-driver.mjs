import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildContainerArgs,
  buildContainerCliEnv,
  containerEnvKeys,
  createContainerDriver,
  getContainerDriverConfig,
} from "../src/runtime/container-driver.mjs";
import { createAcpManager } from "../src/runtime/acp-manager.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-container-"));
const WORKSPACE = path.join(TMP, "workspace");
const HOME_DIR = path.join(TMP, "jcode-home");
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(HOME_DIR, { recursive: true });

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

const baseEnv = {
  AETHER_ACP_CONTAINER_IMAGE: "aether-jcode-runtime:test",
  AETHER_ACP_CONTAINER_RUNTIME: "docker",
  DEEPSEEK_API_KEY: "provider-secret-value",
  OPENROUTER_BASE_URL: "https://provider.example",
  JCODE_ACP_PROFILE: "extended",
  JCODE_NO_TELEMETRY: "1",
  JCODE_HOME: "/host/jcode-home",
  GITHUB_TOKEN: "ghp_should_not_leak",
  AETHER_ADMIN_PASSWORD: "admin-secret",
  PATH: "/usr/bin",
  HOME: "/home/aether",
};

try {
  await test("container driver config clamps limits, network and pull policy", () => {
    const config = getContainerDriverConfig(baseEnv);
    assert.equal(config.provider, "docker");
    assert.equal(config.image, "aether-jcode-runtime:test");
    assert.equal(config.network, "none");
    assert.equal(config.pull, "never");
    assert.equal(config.memoryMb, 512);
    assert.equal(config.cpus, 1);
    assert.equal(config.pids, 256);
    assert.equal(config.tmpfsMb, 64);
    const clamped = getContainerDriverConfig({
      AETHER_ACP_CONTAINER_RUNTIME: "podman",
      AETHER_ACP_CONTAINER_NETWORK: "host",
      AETHER_ACP_CONTAINER_PULL: "always",
      AETHER_ACP_CONTAINER_MEMORY_MB: "999999",
      AETHER_ACP_CONTAINER_CPUS: "99",
      AETHER_ACP_CONTAINER_PIDS: "5",
      AETHER_ACP_CONTAINER_TMPFS_MB: "1",
    });
    assert.equal(clamped.provider, "podman");
    assert.equal(clamped.network, "none");
    assert.equal(clamped.pull, "never");
    assert.equal(clamped.memoryMb, 8192);
    assert.equal(clamped.cpus, 4);
    assert.equal(clamped.pids, 64);
    assert.equal(clamped.tmpfsMb, 16);
    const bridge = getContainerDriverConfig({
      ...baseEnv,
      AETHER_ACP_CONTAINER_NETWORK: "bridge",
      AETHER_ACP_CONTAINER_PULL: "missing",
      AETHER_ACP_CONTAINER_RUNTIME: "auto",
    });
    assert.equal(bridge.network, "bridge");
    assert.equal(bridge.pull, "missing");
    assert.equal(bridge.provider, "auto");
    assert.deepEqual(
      containerEnvKeys({
        JCODE_HOME: "/x",
        DEEPSEEK_API_KEY: "k",
        JCODE_ACP_PROFILE: "extended",
        GITHUB_TOKEN: "bad",
        PATH: "/bin",
      }),
      ["DEEPSEEK_API_KEY", "JCODE_ACP_PROFILE"],
    );
  });

  await test("container args include sandbox flags, mounts and secret-free env names", () => {
    const config = getContainerDriverConfig(baseEnv);
    const args = buildContainerArgs({
      provider: "docker",
      config,
      workspaceDir: WORKSPACE,
      jcodeHome: HOME_DIR,
      jcodeArgs: ["--no-update", "--no-selfdev", "acp"],
      runtimeEnv: {
        JCODE_HOME: HOME_DIR,
        JCODE_NO_AUTO_UPDATE: "1",
        JCODE_ACP_PROFILE: "extended",
        JCODE_NO_TELEMETRY: "1",
        DEEPSEEK_API_KEY: "provider-secret-value",
        OPENROUTER_BASE_URL: "https://provider.example",
        GITHUB_TOKEN: "ghp_should_not_leak",
        PATH: "/usr/bin",
        HOME: "/home/aether",
      },
      name: "aether-acp-test-1",
    });
    assert.equal(args[0], "run");
    assert.ok(args.includes("--rm"));
    assert.ok(args.includes("--interactive"));
    assert.ok(args.includes("--read-only"));
    assert.ok(args.includes("--cap-drop"));
    assert.equal(args[args.indexOf("--cap-drop") + 1], "ALL");
    assert.equal(args[args.indexOf("--security-opt") + 1], "no-new-privileges");
    assert.equal(args[args.indexOf("--network") + 1], "none");
    assert.equal(args[args.indexOf("--pull") + 1], "never");
    assert.equal(args[args.indexOf("--memory") + 1], "512m");
    assert.equal(args[args.indexOf("--pids-limit") + 1], "256");
    const user = args[args.indexOf("--user") + 1];
    assert.ok(/^\d+:\d+$/.test(user) && !user.startsWith("0:"));
    const volumes = args.filter((part, index) => args[index - 1] === "-v");
    assert.ok(volumes.some((v) => v.endsWith(":/workspace:rw")));
    assert.ok(volumes.some((v) => v.endsWith(":/jcode-home:rw")));
    assert.equal(args[args.indexOf("-w") + 1], "/workspace");
    assert.equal(args[args.indexOf("--env") + 1], "HOME=/tmp");
    assert.ok(args.includes("JCODE_HOME=/jcode-home"));
    assert.ok(args.includes("DEEPSEEK_API_KEY"));
    assert.ok(args.includes("OPENROUTER_BASE_URL"));
    assert.ok(args.includes("JCODE_NO_TELEMETRY"));
    assert.ok(!args.includes("GITHUB_TOKEN"));
    assert.ok(!args.includes("PATH"));
    assert.ok(!args.includes("provider-secret-value"));
    assert.ok(!args.includes("ghp_should_not_leak"));
    assert.ok(args.includes("aether-jcode-runtime:test"));
    assert.ok(args.includes("/usr/local/bin/jcode"));
    assert.deepEqual(args.slice(-6), ["/usr/local/bin/jcode", "--no-update", "--no-selfdev", "acp", "-C", "/workspace"]);
    const cliEnv = buildContainerCliEnv(baseEnv, { DEEPSEEK_API_KEY: "provider-secret-value", GITHUB_TOKEN: "ghp_should_not_leak" });
    assert.equal(cliEnv.DEEPSEEK_API_KEY, "provider-secret-value");
    assert.equal(cliEnv.GITHUB_TOKEN, undefined);
  });

  await test("container args reject missing image, invalid provider, bad name and unsafe arguments", () => {
    const config = getContainerDriverConfig(baseEnv);
    assert.throws(
      () => buildContainerArgs({ provider: "lxc", config, workspaceDir: WORKSPACE, jcodeHome: HOME_DIR, name: "x" }),
      /invalid ACP container provider/,
    );
    assert.throws(
      () =>
        buildContainerArgs({
          provider: "docker",
          config: { ...config, image: "" },
          workspaceDir: WORKSPACE,
          jcodeHome: HOME_DIR,
          name: "x",
        }),
      /AETHER_ACP_CONTAINER_IMAGE/,
    );
    assert.throws(
      () =>
        buildContainerArgs({
          provider: "docker",
          config,
          workspaceDir: WORKSPACE,
          jcodeHome: "",
          name: "x",
        }),
      /JCODE_HOME is required/,
    );
    assert.throws(
      () =>
        buildContainerArgs({
          provider: "docker",
          config,
          workspaceDir: WORKSPACE,
          jcodeHome: HOME_DIR,
          name: "bad name with space",
        }),
      /invalid container name/,
    );
    assert.throws(
      () =>
        buildContainerArgs({
          provider: "docker",
          config,
          workspaceDir: WORKSPACE,
          jcodeHome: HOME_DIR,
          jcodeArgs: ["acp\n--evil"],
          name: "x",
        }),
      /invalid jcode argument/,
    );
  });

  await test("driver builds spawn specs, probes runtime and cleans up containers", async () => {
    const specs = [];
    const spawns = [];
    const execs = [];
    const fakeChild = { stdin: { on() {} }, stdout: { on() {} }, stderr: { on() {} }, kill() {} };
    const driver = createContainerDriver({
      env: {
        ...baseEnv,
        AETHER_ACP_CONTAINER_RUNTIME: "podman",
        AETHER_ACP_CONTAINER_BIN: "podman",
      },
      spawnImpl: (command, args, options) => {
        spawns.push({ command, args, options });
        return fakeChild;
      },
      execFileImpl: (command, args, options, callback) => {
        execs.push({ command, args });
        callback(null, "podman version 5.0\n", "");
        return { on() {} };
      },
      randomName: () => "abcd1234",
    });
    const spec = driver.spawnSpec({
      workspaceDir: WORKSPACE,
      jcodeHome: HOME_DIR,
      jcodeArgs: ["acp"],
      runtimeEnv: { DEEPSEEK_API_KEY: "provider-secret-value", JCODE_HOME: HOME_DIR },
      runtimeId: "runtime-1",
    });
    specs.push(spec);
    assert.equal(spec.command, "podman");
    assert.equal(spec.provider, "podman");
    assert.ok(spec.args.includes("aether-acp-runtime1-abcd1234"));
    assert.equal(spec.env.DEEPSEEK_API_KEY, "provider-secret-value");
    assert.equal(spec.env.JCODE_HOME, undefined);
    assert.deepEqual(driver.containerNames(), ["aether-acp-runtime1-abcd1234"]);
    const spawned = driver.spawnAcp({
      workspaceDir: WORKSPACE,
      jcodeHome: HOME_DIR,
      jcodeArgs: ["acp"],
      runtimeEnv: { DEEPSEEK_API_KEY: "provider-secret-value" },
      runtimeId: "runtime-2",
    });
    assert.equal(spawned.child, fakeChild);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].command, "podman");
    driver.cleanup(spec.containerName);
    assert.equal(execs.length, 1);
    assert.equal(execs[0].command, "podman");
    assert.deepEqual(execs[0].args, ["rm", "-f", spec.containerName]);
    assert.deepEqual(driver.containerNames(), ["aether-acp-runtime2-abcd1234"]);
    const probeA = await driver.probe();
    const probeB = await driver.probe();
    assert.equal(probeA.available, true);
    assert.equal(probeB.available, true);
    assert.equal(execs.length, 2);
    const missing = createContainerDriver({
      env: { ...baseEnv, AETHER_ACP_CONTAINER_RUNTIME: "docker" },
      execFileImpl: (command, args, options, callback) => {
        const err = new Error("ENOENT");
        err.code = "ENOENT";
        callback(err, "", "");
        return { on() {} };
      },
    });
    const probe = await missing.probe();
    assert.equal(probe.available, false);
    assert.match(probe.detail, /not found/);
  });

  await test("ACP manager spawns through container driver and cleans up on stopAll", async () => {
    const calls = { specs: [], cleanup: [] };
    const fixture = path.join(ROOT, "tests", "fixtures", "mock-acp.mjs");
    const driver = {
      spawnSpec(input) {
        calls.specs.push(input);
        const name = `fake-container-${calls.specs.length}`;
        return {
          command: process.execPath,
          args: [fixture],
          cwd: input.workspaceDir,
          env: { ...process.env, ...input.runtimeEnv },
          containerName: name,
        };
      },
      cleanup(name) {
        calls.cleanup.push(name);
      },
    };
    const workspace = path.join(TMP, "acp-workspace");
    const dataDir = path.join(TMP, "acp-data");
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    const manager = createAcpManager({
      workspace,
      dataDir,
      baseJcodeHome: HOME_DIR,
      baseEnv: { ...process.env, DEEPSEEK_API_KEY: "provider-secret-value", GITHUB_TOKEN: "ghp_secret" },
      jcodeArgs: ["acp"],
      containerDriver: driver,
    });
    const runtime = await manager.bootDefault();
    assert.equal(calls.specs.length, 1);
    assert.equal(calls.specs[0].workspaceDir, workspace);
    assert.equal(calls.specs[0].jcodeHome, HOME_DIR);
    assert.deepEqual(calls.specs[0].jcodeArgs, ["acp"]);
    assert.equal(calls.specs[0].runtimeEnv.DEEPSEEK_API_KEY, "provider-secret-value");
    assert.equal(calls.specs[0].runtimeEnv.GITHUB_TOKEN, undefined);
    assert.equal(runtime.info.agentInfo.name, "mock-acp");
    manager.stopAll();
    assert.ok(calls.cleanup.length >= 1);
    assert.equal(calls.cleanup[0], "fake-container-1");
  });

  console.log(`\ncontainer-driver: ${passed} checks passed`);
} finally {
  await new Promise((resolve) => setTimeout(resolve, 250));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      break;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}
