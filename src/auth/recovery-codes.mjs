import crypto from "node:crypto";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;
const GROUP_SIZE = 5;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function randomChar() {
  return ALPHABET[crypto.randomInt(ALPHABET.length)];
}

function randomCode() {
  let raw = "";
  for (let i = 0; i < CODE_LENGTH; i++) raw += randomChar();
  return `${raw.slice(0, GROUP_SIZE)}-${raw.slice(GROUP_SIZE)}`;
}

export function normalizeRecoveryCode(input) {
  if (typeof input !== "string") return "";
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length !== CODE_LENGTH) return "";
  for (const ch of cleaned) {
    if (!ALPHABET.includes(ch)) return "";
  }
  return cleaned;
}

export function generateRecoveryCodes(count = 10) {
  const target = Number.isInteger(count) && count > 0 && count <= 50 ? count : 10;
  const codes = new Set();
  while (codes.size < target) codes.add(randomCode());
  return [...codes];
}

function hashCode(normalized, salt) {
  return crypto.scryptSync(normalized, salt, 32, SCRYPT_OPTIONS).toString("hex");
}

export function hashRecoveryCodes(codes) {
  if (!Array.isArray(codes)) return [];
  const records = [];
  for (const code of codes) {
    const normalized = normalizeRecoveryCode(code);
    if (!normalized) continue;
    const salt = crypto.randomBytes(16).toString("hex");
    records.push({ salt, hash: hashCode(normalized, Buffer.from(salt, "hex")), usedAt: null });
  }
  return records;
}

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

export function consumeRecoveryCode(records, input, { now = Date.now() } = {}) {
  const list = Array.isArray(records) ? records : [];
  const normalized = normalizeRecoveryCode(input);
  if (!normalized) return { ok: false, reason: "format", records: list };
  for (let i = 0; i < list.length; i++) {
    const record = list[i];
    if (!record || typeof record !== "object" || record.usedAt || typeof record.salt !== "string" || typeof record.hash !== "string") continue;
    let candidate;
    try {
      candidate = hashCode(normalized, Buffer.from(record.salt, "hex"));
    } catch {
      continue;
    }
    if (safeEqualHex(candidate, record.hash)) {
      const updated = list.map((item, idx) => (idx === i ? { ...record, usedAt: now } : item));
      return { ok: true, index: i, records: updated };
    }
  }
  return { ok: false, reason: "mismatch", records: list };
}

export function countUnusedRecoveryCodes(records) {
  if (!Array.isArray(records)) return 0;
  return records.filter((r) => r && typeof r === "object" && !r.usedAt && typeof r.hash === "string").length;
}
