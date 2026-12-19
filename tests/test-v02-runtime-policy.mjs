import assert from "node:assert/strict";
import { buildRuntimeEnv, isDeniedRuntimeEnvKey } from "../src/runtime/env-policy.mjs";
import { assertRuntimePolicy, getRuntimePolicy } from "../src/runtime/runtime-policy.mjs";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

test("runtime env keeps safe system and provider keys", () => {
  const env = buildRuntimeEnv(
    {
      PATH: "C:\\bin",
      USERPROFILE: "C:\\Users\\dev",
      DEEPSEEK_API_KEY: "provider-key",
      OPENROUTER_BASE_URL: "https://example.test",
      OPENCODE_GO_API_KEY: "opencode-go-key",
      JCODE_ACP_PROFILE: "extended",
      JCODE_HOME: "C:\\Users\\dev\\.jcode",
    },
    { jcodeHome: "C:\\data\\runtime-home", telemetryOptIn: false },
  );
  assert.equal(env.PATH, "C:\\bin");
  assert.equal(env.USERPROFILE, "C:\\Users\\dev");
  assert.equal(env.DEEPSEEK_API_KEY, "provider-key");
  assert.equal(env.OPENROUTER_BASE_URL, "https://example.test");
  assert.equal(env.OPENCODE_GO_API_KEY, "opencode-go-key");
  assert.equal(env.JCODE_HOME, "C:\\data\\runtime-home");
  assert.equal(env.JCODE_NO_AUTO_UPDATE, "1");
  assert.equal(env.JCODE_NO_TELEMETRY, "1");
});

test("runtime env strips Aether, GitHub, database and signing secrets", () => {
  const secrets = {
    AETHER_ADMIN_PASSWORD: "admin-pass",
    AETHER_DATA_DIR: "C:\\data",
    AETHER_SESSION_SECRET: "session-secret",
    AETHER_MASTER_KEY: "master-key",
    GITHUB_TOKEN: "ghp_secret",
    GITHUB_APP_PRIVATE_KEY: "private-key",
    GITHUB_WEBHOOK_SECRET: "webhook-secret",
    DATABASE_URL: "postgres://user:pass@db/aether",
    PGPASSWORD: "db-pass",
    SESSION_SECRET: "session",
    ENCRYPTION_KEY: "enc",
    SSH_AUTH_SOCK: "ssh-sock",
  };
  const env = buildRuntimeEnv({ ...secrets, PATH: "C:\\bin" }, { jcodeHome: "C:\\runtime" });
  for (const key of Object.keys(secrets)) {
    assert.equal(env[key], undefined, `${key} must not reach Jcode`);
    assert.equal(isDeniedRuntimeEnvKey(key), true, `${key} must be classified as denied`);
  }
  assert.equal(env.PATH, "C:\\bin");
});

test("runtime policy allows development process mode", () => {
  const policy = getRuntimePolicy({});
  assert.equal(policy.isolation, "process");
  assert.equal(policy.secureForProduction, false);
  assert.doesNotThrow(() => assertRuntimePolicy({ multiUser: true, env: {} }));
  assert.equal(
    assertRuntimePolicy({
      multiUser: false,
      env: { AETHER_RUNTIME_ISOLATION: "container", AETHER_ACP_CONTAINER_IMAGE: "aether-jcode:test" },
    }).isolation,
    "container",
  );
});

test("runtime policy fails closed for production multi-user and container mode requires an image", () => {
  assert.equal(getRuntimePolicy({ AETHER_PRODUCTION: "1" }).requiresContainer, true);
  assert.throws(() => assertRuntimePolicy({ multiUser: true, env: { NODE_ENV: "production" } }), /container isolation/i);
  assert.throws(() => assertRuntimePolicy({ multiUser: true, env: { AETHER_ENFORCE_ISOLATION: "1" } }), /container isolation/i);
  assert.throws(
    () => assertRuntimePolicy({ multiUser: true, env: { AETHER_RUNTIME_ISOLATION: "container" } }),
    /AETHER_ACP_CONTAINER_IMAGE/i,
  );
  const containerEnv = {
    NODE_ENV: "production",
    AETHER_RUNTIME_ISOLATION: "container",
    AETHER_ACP_CONTAINER_IMAGE: "aether-jcode:test",
  };
  const policy = getRuntimePolicy(containerEnv);
  assert.equal(policy.containerImplemented, true);
  assert.equal(policy.containerConfigured, true);
  assert.equal(policy.secureForProduction, true);
  assert.equal(policy.requiresContainer, false);
  assert.equal(assertRuntimePolicy({ multiUser: true, env: containerEnv }).isolation, "container");
});

console.log(`\nruntime-policy: ${passed} checks passed`);
