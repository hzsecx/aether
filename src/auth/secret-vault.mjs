import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ENVELOPE_PREFIX = "aeg1";
const CIPHER = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KID_RE = /^[A-Za-z0-9._-]{1,32}$/;

export class SecretVaultError extends Error {
  constructor(message, code = "SECRET_VAULT_ERROR") {
    super(message);
    this.name = "SecretVaultError";
    this.code = code;
  }
}

export function parseVaultKey(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    const buf = Buffer.from(value, "hex");
    return buf.length === KEY_BYTES ? buf : null;
  }
  for (const encoding of ["base64url", "base64"]) {
    try {
      const buf = Buffer.from(value, encoding);
      if (buf.length === KEY_BYTES) return buf;
    } catch {
      /* try next encoding */
    }
  }
  return null;
}

function normalizeKid(raw, fallback = "v1") {
  const value = String(raw ?? "").trim();
  if (!value) return fallback;
  if (!KID_RE.test(value)) {
    throw new SecretVaultError("Encryption key id must match [A-Za-z0-9._-]{1,32}", "SECRET_VAULT_KEY_ID");
  }
  return value;
}

function normalizeForCompare(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInside(child, parent) {
  const c = normalizeForCompare(child);
  const p = normalizeForCompare(parent);
  return c === p || c.startsWith(p + path.sep);
}

function readKeyFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  const key = parseVaultKey(raw);
  if (!key) throw new SecretVaultError("Encryption key file does not contain a 32-byte key", "SECRET_VAULT_KEY_FILE");
  return key;
}

function ensureDevKeyFile(file) {
  try {
    return readKeyFile(file);
  } catch (error) {
    if (error && error.code !== "ENOENT") throw error;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(KEY_BYTES);
  try {
    fs.writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error && error.code === "EEXIST") {
      return readKeyFile(file);
    }
    throw error;
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX modes */
  }
  return key;
}

const PURPOSE_RE = /^[a-z0-9-]{1,32}$/;

function resolvePurpose(purpose) {
  if (purpose === undefined || purpose === null || purpose === "") return "mfa-secret";
  const value = String(purpose);
  if (!PURPOSE_RE.test(value)) {
    throw new SecretVaultError("Encryption purpose must match [a-z0-9-]{1,32}", "SECRET_VAULT_PURPOSE");
  }
  return value;
}

function envelopeAad(kid, purpose = "mfa-secret") {
  return Buffer.from(`aether:${purpose}:v1:${kid}`, "utf8");
}

export function createSecretVault(options = {}) {
  const env = options.env || process.env;
  const production = options.production === true;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : null;
  const explicitKeyFile = String(env.AETHER_ENCRYPTION_KEY_FILE || "").trim();
  const devKeyFile =
    options.keyFilePath ||
    explicitKeyFile ||
    path.join(os.homedir(), ".aether", "encryption.key");

  let keys = new Map();
  let activeKid = "v1";
  let configError = null;

  try {
    activeKid = normalizeKid(env.AETHER_ENCRYPTION_KEY_ID || "v1");
    const rawKeys = String(env.AETHER_ENCRYPTION_KEYS || "").trim();
    if (rawKeys) {
      let parsed;
      try {
        parsed = JSON.parse(rawKeys);
      } catch {
        throw new SecretVaultError("AETHER_ENCRYPTION_KEYS must be valid JSON", "SECRET_VAULT_CONFIG");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new SecretVaultError("AETHER_ENCRYPTION_KEYS must be a JSON object", "SECRET_VAULT_CONFIG");
      }
      for (const [rawKid, rawKey] of Object.entries(parsed)) {
        const kid = normalizeKid(rawKid);
        const key = parseVaultKey(String(rawKey ?? ""));
        if (!key) throw new SecretVaultError(`Invalid encryption key for key id ${kid}`, "SECRET_VAULT_CONFIG");
        keys.set(kid, key);
      }
    }
    const rawKey = String(env.AETHER_ENCRYPTION_KEY || "").trim();
    if (rawKey) {
      const key = parseVaultKey(rawKey);
      if (!key) throw new SecretVaultError("AETHER_ENCRYPTION_KEY must be 32 bytes (base64/base64url or 64 hex chars)", "SECRET_VAULT_CONFIG");
      keys.set(activeKid, key);
    } else if (explicitKeyFile) {
      if (dataDir && isPathInside(explicitKeyFile, dataDir)) {
        throw new SecretVaultError("Encryption key file must not live inside AETHER_DATA_DIR", "SECRET_VAULT_KEY_LOCATION");
      }
      keys.set(activeKid, readKeyFile(explicitKeyFile));
    } else if (keys.size === 0 && !production) {
      if (dataDir && isPathInside(devKeyFile, dataDir)) {
        throw new SecretVaultError("Encryption key file must not live inside AETHER_DATA_DIR", "SECRET_VAULT_KEY_LOCATION");
      }
      keys.set(activeKid, ensureDevKeyFile(devKeyFile));
    }
    if (keys.size > 0 && !keys.has(activeKid)) {
      throw new SecretVaultError(`Active encryption key id ${activeKid} is not configured`, "SECRET_VAULT_CONFIG");
    }
  } catch (error) {
    keys = new Map();
    configError = error instanceof SecretVaultError ? error : new SecretVaultError(String(error?.message || error), "SECRET_VAULT_CONFIG");
  }

  function isConfigured() {
    return !configError && keys.size > 0 && keys.has(activeKid);
  }

  function requireConfigured() {
    if (!isConfigured()) {
      const reason = configError
        ? configError.message
        : "MFA secret encryption is not configured (set AETHER_ENCRYPTION_KEY)";
      throw new SecretVaultError(reason, configError?.code || "SECRET_VAULT_NOT_CONFIGURED");
    }
  }

  function isEncrypted(value) {
    return typeof value === "string" && value.startsWith(`${ENVELOPE_PREFIX}:`);
  }

  function encrypt(plaintext, { purpose } = {}) {
    requireConfigured();
    if (typeof plaintext !== "string" || !plaintext) {
      throw new SecretVaultError("Secret plaintext must be a non-empty string", "SECRET_VAULT_INPUT");
    }
    const resolvedPurpose = resolvePurpose(purpose);
    const kid = activeKid;
    const key = keys.get(kid);
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(envelopeAad(kid, resolvedPurpose));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      ENVELOPE_PREFIX,
      kid,
      iv.toString("base64url"),
      tag.toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(":");
  }

  function decrypt(value, { allowLegacyPlaintext = true, purpose } = {}) {
    if (typeof value !== "string" || !value) {
      throw new SecretVaultError("Secret value is missing", "SECRET_VAULT_INPUT");
    }
    if (!isEncrypted(value)) {
      if (!allowLegacyPlaintext) {
        throw new SecretVaultError("Secret is not encrypted", "SECRET_VAULT_LEGACY");
      }
      return { plaintext: value, encrypted: false, legacy: true, kid: null, needsRotation: true };
    }
    requireConfigured();
    const resolvedPurpose = resolvePurpose(purpose);
    const parts = value.split(":");
    if (parts.length !== 5 || parts[0] !== ENVELOPE_PREFIX) {
      throw new SecretVaultError("Secret envelope is malformed", "SECRET_VAULT_FORMAT");
    }
    const [, kid, ivRaw, tagRaw, ctRaw] = parts;
    if (!KID_RE.test(kid)) {
      throw new SecretVaultError("Secret envelope key id is invalid", "SECRET_VAULT_FORMAT");
    }
    const key = keys.get(kid);
    if (!key) {
      throw new SecretVaultError(`Encryption key id ${kid} is not configured`, "SECRET_VAULT_KEY_MISSING");
    }
    let iv;
    let tag;
    let ciphertext;
    try {
      iv = Buffer.from(ivRaw, "base64url");
      tag = Buffer.from(tagRaw, "base64url");
      ciphertext = Buffer.from(ctRaw, "base64url");
    } catch {
      throw new SecretVaultError("Secret envelope encoding is invalid", "SECRET_VAULT_FORMAT");
    }
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new SecretVaultError("Secret envelope parameters are invalid", "SECRET_VAULT_FORMAT");
    }
    try {
      const decipher = crypto.createDecipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(envelopeAad(kid, resolvedPurpose));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      return { plaintext, encrypted: true, legacy: false, kid, needsRotation: kid !== activeKid };
    } catch {
      throw new SecretVaultError("Secret authentication failed", "SECRET_VAULT_AUTH");
    }
  }

  function migrate(value) {
    const info = decrypt(value);
    if (info.encrypted && !info.needsRotation) return { value, changed: false, kid: info.kid };
    return { value: encrypt(info.plaintext), changed: true, kid: activeKid };
  }

  return {
    isConfigured,
    getError: () => (configError ? { code: configError.code, message: configError.message } : null),
    getActiveKeyId: () => activeKid,
    getKeyIds: () => [...keys.keys()],
    getKeyFile: () => (explicitKeyFile || keys.size > 0 ? null : devKeyFile),
    isEncrypted,
    encrypt,
    decrypt,
    migrate,
  };
}

export const SECRET_VAULT_ALGORITHM = CIPHER;
