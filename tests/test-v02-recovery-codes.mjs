import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  consumeRecoveryCode,
  countUnusedRecoveryCodes,
  generateRecoveryCodes,
  hashRecoveryCodes,
  normalizeRecoveryCode,
} from "../src/auth/recovery-codes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-recovery-"));
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = Number(process.env.AETHER_V02_RECOVERY_PORT || 8812);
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
async function req(base, who, method, p, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(base + p, {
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

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function totpAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[19] & 0xf;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(6, "0");
}
const currentStep = () => Math.floor(Date.now() / 30000);

function startServer(port, dataDir) {
  const env = {
    ...process.env,
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_MULTI_USER: "1",
    AETHER_ENCRYPTION_KEY: KEY,
    PORT: String(port),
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
  const base = `http://127.0.0.1:${PORT}`;
  const dataDir = path.join(TMP, "data");
  const usersFile = path.join(dataDir, "users.json");
  const admin = jar();
  let secret = null;
  let recoveryCodes = [];

  await test("recovery code module generates unique codes and hashes only them", async () => {
    const codes = generateRecoveryCodes(10);
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    for (const code of codes) {
      assert.match(code, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
      assert.equal(normalizeRecoveryCode(code.toLowerCase().replace("-", " ")), code.replace("-", ""));
    }
    assert.equal(normalizeRecoveryCode("short"), "");
    assert.equal(normalizeRecoveryCode("AAAAA-AAAAO"), "");
    assert.equal(normalizeRecoveryCode(42), "");
    const records = hashRecoveryCodes(codes);
    assert.equal(records.length, 10);
    const serialized = JSON.stringify(records);
    for (const code of codes) assert.ok(!serialized.includes(code.replace("-", "")), "plaintext code leaked");
    for (const record of records) {
      assert.match(record.salt, /^[0-9a-f]{32}$/);
      assert.match(record.hash, /^[0-9a-f]{64}$/);
      assert.equal(record.usedAt, null);
    }
    assert.equal(countUnusedRecoveryCodes(records), 10);
    const first = consumeRecoveryCode(records, codes[0].toLowerCase(), { now: 12345 });
    assert.equal(first.ok, true);
    assert.equal(first.records[0].usedAt, 12345);
    assert.equal(countUnusedRecoveryCodes(first.records), 9);
    assert.equal(consumeRecoveryCode(first.records, codes[0]).ok, false);
    assert.equal(consumeRecoveryCode(records, "AAAAA-AAAAA").ok, false);
    assert.equal(consumeRecoveryCode([null, {}, { salt: "zz", hash: "bad" }], codes[1]).ok, false);
  });

  await test("MFA enable returns recovery codes once and stores salted hashes", async () => {
    server = startServer(PORT, dataDir);
    if (!(await waitFor(base + "/api/health"))) throw new Error("server did not start\n" + server.log.slice(-2000));
    const setupAdmin = await req(base, admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" });
    assert.equal(setupAdmin.status, 200);
    const mfaSetup = await req(base, admin, "POST", "/api/auth/mfa/setup", {});
    assert.equal(mfaSetup.status, 200);
    secret = mfaSetup.data.secret;
    const enabled = await req(base, admin, "POST", "/api/auth/mfa/enable", {
      secret,
      code: totpAt(secret, currentStep()),
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    assert.equal(enabled.data.user.mfaEnabled, true);
    assert.equal(enabled.data.user.mfaRecoveryCodesRemaining, 10);
    recoveryCodes = enabled.data.recoveryCodes;
    assert.equal(recoveryCodes.length, 10);
    assert.equal(new Set(recoveryCodes).size, 10);
    const stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.equal(stored.mfaRecoveryCodes.length, 10);
    assert.ok(!JSON.stringify(stored.mfaRecoveryCodes).includes(recoveryCodes[0].replace("-", "")));
    assert.ok(!JSON.stringify(stored).includes(recoveryCodes[0]));
    assert.equal(stored.mfaRecoveryCodes.every((r) => /^[0-9a-f]{64}$/.test(r.hash) && r.usedAt === null), true);
  });

  await test("recovery code accepted at challenge login, single use enforced, remaining count exposed", async () => {
    const first = jar();
    const login1 = await req(base, first, "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login1.status, 200);
    assert.equal(login1.data.mfaRequired, true);
    const wrong = await req(base, first, "POST", "/api/auth/login/mfa", {
      challengeToken: login1.data.challengeToken,
      code: "AAAAA-AAAAA",
    });
    assert.equal(wrong.status, 401);
    const entered = recoveryCodes[0].toLowerCase().replace("-", " ");
    const accepted = await req(base, first, "POST", "/api/auth/login/mfa", {
      challengeToken: login1.data.challengeToken,
      code: entered,
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.user.mfaRecoveryCodesRemaining, 9);
    const status = await req(base, first, "GET", "/api/auth/status");
    assert.equal(status.status, 200);
    assert.equal(status.data.user.mfaRecoveryCodesRemaining, 9);
    const stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.equal(stored.mfaRecoveryCodes.filter((r) => r.usedAt).length, 1);

    const second = jar();
    const login2 = await req(base, second, "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login2.status, 200);
    assert.equal(login2.data.mfaRequired, true);
    const replay = await req(base, second, "POST", "/api/auth/login/mfa", {
      challengeToken: login2.data.challengeToken,
      code: recoveryCodes[0],
    });
    assert.equal(replay.status, 401);
    const usedSecond = await req(base, second, "POST", "/api/auth/login/mfa", {
      challengeToken: login2.data.challengeToken,
      code: recoveryCodes[1],
    });
    assert.equal(usedSecond.status, 200, JSON.stringify(usedSecond.data));
    assert.equal(usedSecond.data.user.mfaRecoveryCodesRemaining, 8);
  });

  await test("disabling MFA clears stored recovery codes", async () => {
    const res = await req(base, admin, "POST", "/api/auth/mfa/disable", {
      password: "AdminPass123!",
      code: totpAt(secret, currentStep() + 1),
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.user.mfaEnabled, false);
    assert.equal(res.data.user.mfaRecoveryCodesRemaining, 0);
    const stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.deepEqual(stored.mfaRecoveryCodes, []);
  });

  await test("regenerating recovery codes requires password and TOTP and invalidates old codes", async () => {
    const oldCodes = recoveryCodes;
    const mfaSetup = await req(base, admin, "POST", "/api/auth/mfa/setup", {});
    assert.equal(mfaSetup.status, 200);
    const secret2 = mfaSetup.data.secret;
    const enabled = await req(base, admin, "POST", "/api/auth/mfa/enable", {
      secret: secret2,
      code: totpAt(secret2, currentStep()),
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    const wrongPass = await req(base, admin, "POST", "/api/auth/mfa/recovery-codes/regenerate", {
      password: "WrongPass123!",
      code: totpAt(secret2, currentStep() + 1),
    });
    assert.equal(wrongPass.status, 401);
    const wrongCode = await req(base, admin, "POST", "/api/auth/mfa/recovery-codes/regenerate", {
      password: "AdminPass123!",
      code: "000000",
    });
    assert.equal(wrongCode.status, 401);
    const regenerated = await req(base, admin, "POST", "/api/auth/mfa/recovery-codes/regenerate", {
      password: "AdminPass123!",
      code: totpAt(secret2, currentStep() + 1),
    });
    assert.equal(regenerated.status, 200, JSON.stringify(regenerated.data));
    const newCodes = regenerated.data.recoveryCodes;
    assert.equal(newCodes.length, 10);
    assert.equal(new Set(newCodes).size, 10);
    assert.equal(regenerated.data.user.mfaRecoveryCodesRemaining, 10);
    const stored = JSON.parse(fs.readFileSync(usersFile, "utf8")).find((u) => u.username === "admin");
    assert.equal(stored.mfaRecoveryCodes.length, 10);
    assert.ok(!JSON.stringify(stored.mfaRecoveryCodes).includes(newCodes[0].replace("-", "")));

    const login = await req(base, jar(), "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login.status, 200);
    assert.equal(login.data.mfaRequired, true);
    const oldRejected = await req(base, jar(), "POST", "/api/auth/login/mfa", {
      challengeToken: login.data.challengeToken,
      code: oldCodes[2],
    });
    assert.equal(oldRejected.status, 401);
    const fresh = jar();
    const login2 = await req(base, fresh, "POST", "/api/auth/login", { username: "admin", password: "AdminPass123!" });
    assert.equal(login2.status, 200);
    const accepted = await req(base, fresh, "POST", "/api/auth/login/mfa", {
      challengeToken: login2.data.challengeToken,
      code: newCodes[0],
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.user.mfaRecoveryCodesRemaining, 9);
  });

  console.log(`\nrecovery-codes: ${passed} checks passed`);
} finally {
  await stopServer(server);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
