import crypto from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  if (typeof str !== "string") return null;
  const clean = str.toUpperCase().replace(/[\s=]/g, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totpAtStep(secretBuf, step) {
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = crypto.createHmac("sha1", secretBuf).update(counter).digest();
  const offset = digest[19] & 0xf;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(TOTP_DIGITS, "0");
}

export function verifyTotp(secretStr, code, { lastStep = 0, enforceReplay = false } = {}) {
  const secretBuf = base32Decode(secretStr);
  if (!secretBuf || secretBuf.length < 10) return null;
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return null;
  const want = code.trim();
  const stepNow = Math.floor(Date.now() / (TOTP_PERIOD_SECONDS * 1000));
  let matched = null;
  for (let delta = -1; delta <= 1; delta++) {
    const step = stepNow + delta;
    if (step < 0) continue;
    if (totpAtStep(secretBuf, step) === want) {
      if (enforceReplay && step <= (Number(lastStep) || 0)) return null;
      matched = step;
      break;
    }
  }
  return matched;
}

export function otpauthUri(username, secret) {
  const label = `Aether:${encodeURIComponent(username)}`;
  const params = new URLSearchParams({ secret, issuer: "Aether", algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${params.toString()}`;
}
