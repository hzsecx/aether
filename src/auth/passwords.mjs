import crypto from "node:crypto";

export const ARGON2_MEMORY_KIB = 19456;
export const ARGON2_PASSES = 2;
export const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_LENGTH = 32;
const ARGON2_SALT_LENGTH = 16;

let dummyHash = null;

export function argon2idAvailable() {
  return typeof crypto.argon2Sync === "function";
}

export function resolvePasswordHashing(env = process.env) {
  const raw = String(env?.AETHER_PASSWORD_HASHING ?? "auto").trim().toLowerCase();
  const requested = raw || "auto";
  if (!["auto", "argon2id", "scrypt"].includes(requested)) {
    throw new Error("AETHER_PASSWORD_HASHING must be auto, argon2id or scrypt");
  }
  const available = argon2idAvailable();
  const mode = requested === "auto" ? (available ? "argon2id" : "scrypt") : requested;
  if (mode === "argon2id" && !available) {
    throw new Error("Argon2id password hashing is not supported by this Node.js runtime (requires crypto.argon2Sync)");
  }
  return { requested, mode, argon2Available: available };
}

function hashScrypt(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function hashArgon2id(password) {
  const salt = crypto.randomBytes(ARGON2_SALT_LENGTH);
  const tag = crypto.argon2Sync("argon2id", {
    message: Buffer.from(String(password), "utf8"),
    nonce: salt,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_LENGTH,
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
  });
  return `argon2id$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${salt.toString("hex")}$${tag.toString("hex")}`;
}

export function hashPassword(password, { env = process.env } = {}) {
  const { mode } = resolvePasswordHashing(env);
  return mode === "argon2id" ? hashArgon2id(password) : hashScrypt(password);
}

function verifyScrypt(password, parts) {
  if (parts.length !== 3) return false;
  try {
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (!salt.length || !expected.length) return false;
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function verifyArgon2id(password, parts) {
  if (parts.length !== 4) return false;
  const params = {};
  for (const pair of parts[1].split(",")) {
    const [key, value] = pair.split("=");
    if (!key || value === undefined) return false;
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) return false;
    params[key] = n;
  }
  if (!params.m || !params.t || !params.p) return false;
  if (!argon2idAvailable()) return false;
  try {
    const salt = Buffer.from(parts[2], "hex");
    const expected = Buffer.from(parts[3], "hex");
    if (!salt.length || !expected.length) return false;
    const actual = crypto.argon2Sync("argon2id", {
      message: Buffer.from(String(password), "utf8"),
      nonce: salt,
      parallelism: params.p,
      tagLength: expected.length,
      memory: params.m,
      passes: params.t,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts[0] === "scrypt") return verifyScrypt(password, parts);
  if (parts[0] === "argon2id") return verifyArgon2id(password, parts);
  return false;
}

export function passwordHashNeedsUpgrade(stored, { env = process.env } = {}) {
  if (typeof stored !== "string") return false;
  if (stored.startsWith("argon2id$")) return false;
  try {
    const { mode } = resolvePasswordHashing(env);
    return mode === "argon2id" && stored.startsWith("scrypt$");
  } catch {
    return false;
  }
}

export function dummyPasswordCheck(password) {
  if (!dummyHash) {
    dummyHash = hashPassword(crypto.randomBytes(32).toString("hex"));
  }
  return verifyPassword(password, dummyHash);
}
