import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSecretVault, parseVaultKey } from "../src/auth/secret-vault.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-vault-"));
const keyA = crypto.randomBytes(32).toString("base64");
const keyB = crypto.randomBytes(32).toString("base64");
const keyC = crypto.randomBytes(32).toString("base64");

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
function test(name, fn) {
  try {
    fn();
    ok(name);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

try {
  test("encrypts and decrypts with AES-256-GCM and random IVs", () => {
    const vault = createSecretVault({ env: { AETHER_ENCRYPTION_KEY: keyA }, production: true, dataDir: TMP });
    assert.equal(vault.isConfigured(), true);
    assert.equal(vault.getActiveKeyId(), "v1");
    const first = vault.encrypt("JBSWY3DPEHPK3PXP");
    const second = vault.encrypt("JBSWY3DPEHPK3PXP");
    assert.ok(first.startsWith("aeg1:v1:"));
    assert.notEqual(first, second);
    assert.ok(!first.includes("JBSWY3DPEHPK3PXP"));
    assert.equal(vault.decrypt(first).plaintext, "JBSWY3DPEHPK3PXP");
    assert.equal(vault.decrypt(second).plaintext, "JBSWY3DPEHPK3PXP");
    assert.equal(vault.decrypt(first).needsRotation, false);
  });

  test("rejects tampered, malformed and unknown-key envelopes", () => {
    const vault = createSecretVault({ env: { AETHER_ENCRYPTION_KEY: keyA }, production: true, dataDir: TMP });
    const envelope = vault.encrypt("SECRETSECRETSECRET");
    const parts = envelope.split(":");
    const ciphertext = Buffer.from(parts[4], "base64url");
    ciphertext[0] ^= 0xff;
    const tampered = [...parts.slice(0, 4), ciphertext.toString("base64url")].join(":");
    assert.throws(() => vault.decrypt(tampered), (e) => e.code === "SECRET_VAULT_AUTH");
    const tag = Buffer.from(parts[3], "base64url");
    tag[0] ^= 0xff;
    const tamperedTag = [...parts.slice(0, 3), tag.toString("base64url"), parts[4]].join(":");
    assert.throws(() => vault.decrypt(tamperedTag), (e) => e.code === "SECRET_VAULT_AUTH");
    assert.throws(() => vault.decrypt("aeg1:v1:onlythree"), (e) => e.code === "SECRET_VAULT_FORMAT");
    const unknownKid = ["aeg1", "v9", parts[2], parts[3], parts[4]].join(":");
    assert.throws(() => vault.decrypt(unknownKid), (e) => e.code === "SECRET_VAULT_KEY_MISSING");
    const wrongKey = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY: keyB },
      production: true,
      dataDir: TMP,
    });
    assert.throws(() => wrongKey.decrypt(envelope), (e) => e.code === "SECRET_VAULT_AUTH");
  });

  test("supports key ids and rotation while decrypting old key versions", () => {
    const oldVault = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY: keyA, AETHER_ENCRYPTION_KEY_ID: "v1" },
      production: true,
      dataDir: TMP,
    });
    const oldEnvelope = oldVault.encrypt("OLDSECRET");
    const rotated = createSecretVault({
      env: {
        AETHER_ENCRYPTION_KEYS: JSON.stringify({ v1: keyA, v2: keyB }),
        AETHER_ENCRYPTION_KEY_ID: "v2",
      },
      production: true,
      dataDir: TMP,
    });
    assert.deepEqual(rotated.getKeyIds().sort(), ["v1", "v2"]);
    const decrypted = rotated.decrypt(oldEnvelope);
    assert.equal(decrypted.plaintext, "OLDSECRET");
    assert.equal(decrypted.kid, "v1");
    assert.equal(decrypted.needsRotation, true);
    const migrated = rotated.migrate(oldEnvelope);
    assert.equal(migrated.changed, true);
    assert.ok(migrated.value.startsWith("aeg1:v2:"));
    assert.equal(rotated.decrypt(migrated.value).plaintext, "OLDSECRET");
    assert.throws(() => rotated.decrypt(migrated.value.replace(":v2:", ":v3:")), (e) => e.code === "SECRET_VAULT_KEY_MISSING");
    assert.equal(rotated.migrate(migrated.value).changed, false);
  });

  test("migrates legacy plaintext secrets and can reject them explicitly", () => {
    const vault = createSecretVault({ env: { AETHER_ENCRYPTION_KEY: keyA }, production: true, dataDir: TMP });
    const legacy = vault.decrypt("LEGACYPLAINTEXT");
    assert.equal(legacy.legacy, true);
    assert.equal(legacy.encrypted, false);
    assert.equal(legacy.needsRotation, true);
    assert.throws(() => vault.decrypt("LEGACYPLAINTEXT", { allowLegacyPlaintext: false }), (e) => e.code === "SECRET_VAULT_LEGACY");
    const migrated = vault.migrate("LEGACYPLAINTEXT");
    assert.equal(migrated.changed, true);
    assert.ok(migrated.value.startsWith("aeg1:v1:"));
    assert.equal(vault.decrypt(migrated.value).plaintext, "LEGACYPLAINTEXT");
  });

  test("production without a key fails closed and dev auto-generates a key outside data dir", () => {
    const productionVault = createSecretVault({ env: {}, production: true, dataDir: path.join(TMP, "data") });
    assert.equal(productionVault.isConfigured(), false);
    assert.throws(() => productionVault.encrypt("SECRET"), (e) => e.code === "SECRET_VAULT_NOT_CONFIGURED");
    const keyFile = path.join(TMP, "keys", "dev.key");
    const devVault = createSecretVault({
      env: {},
      production: false,
      dataDir: path.join(TMP, "data"),
      keyFilePath: keyFile,
    });
    assert.equal(devVault.isConfigured(), true);
    assert.ok(fs.existsSync(keyFile));
    assert.ok(!keyFile.startsWith(path.join(TMP, "data") + path.sep));
    const envelope = devVault.encrypt("DEVSECRET");
    const reopened = createSecretVault({
      env: {},
      production: false,
      dataDir: path.join(TMP, "other-data"),
      keyFilePath: keyFile,
    });
    assert.equal(reopened.decrypt(envelope).plaintext, "DEVSECRET");
    const insideDataVault = createSecretVault({
      env: {},
      production: false,
      dataDir: path.join(TMP, "data"),
      keyFilePath: path.join(TMP, "data", "encryption.key"),
    });
    assert.equal(insideDataVault.isConfigured(), false);
    assert.equal(insideDataVault.getError().code, "SECRET_VAULT_KEY_LOCATION");
  });

  test("validates key material, key ids and key files", () => {
    assert.equal(parseVaultKey(keyA).length, 32);
    assert.equal(parseVaultKey(crypto.randomBytes(32).toString("hex")).length, 32);
    assert.equal(parseVaultKey("short"), null);
    assert.equal(parseVaultKey(""), null);
    const badKey = createSecretVault({ env: { AETHER_ENCRYPTION_KEY: "not-a-key" }, production: true, dataDir: TMP });
    assert.equal(badKey.isConfigured(), false);
    assert.equal(badKey.getError().code, "SECRET_VAULT_CONFIG");
    const badKid = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY: keyA, AETHER_ENCRYPTION_KEY_ID: "bad kid!" },
      production: true,
      dataDir: TMP,
    });
    assert.equal(badKid.isConfigured(), false);
    assert.equal(badKid.getError().code, "SECRET_VAULT_KEY_ID");
    const keyFileInData = path.join(TMP, "data", "secret.key");
    fs.mkdirSync(path.dirname(keyFileInData), { recursive: true });
    fs.writeFileSync(keyFileInData, keyC + "\n", { mode: 0o600 });
    const badLocation = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY_FILE: keyFileInData },
      production: true,
      dataDir: path.join(TMP, "data"),
    });
    assert.equal(badLocation.isConfigured(), false);
    assert.equal(badLocation.getError().code, "SECRET_VAULT_KEY_LOCATION");
    const goodKeyFile = path.join(TMP, "keys", "explicit.key");
    fs.mkdirSync(path.dirname(goodKeyFile), { recursive: true });
    fs.writeFileSync(goodKeyFile, keyC + "\n", { mode: 0o600 });
    const fileVault = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY_FILE: goodKeyFile },
      production: true,
      dataDir: path.join(TMP, "data"),
    });
    assert.equal(fileVault.isConfigured(), true);
    assert.equal(fileVault.decrypt(fileVault.encrypt("FILESECRET")).plaintext, "FILESECRET");
  });

  console.log(`\nsecret-vault: ${passed} checks passed`);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
