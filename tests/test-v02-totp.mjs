import crypto from "node:crypto";
import assert from "node:assert/strict";
import {
  TOTP_PERIOD_SECONDS,
  base32Decode,
  base32Encode,
  otpauthUri,
  totpAtStep,
  verifyTotp,
} from "../src/auth/totp.mjs";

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

test("base32 roundtrips random bytes and rejects invalid input", () => {
  for (const len of [10, 16, 20, 32]) {
    const buf = crypto.randomBytes(len);
    const encoded = base32Encode(buf);
    assert.match(encoded, /^[A-Z2-7]+$/);
    const decoded = base32Decode(encoded);
    assert.equal(decoded.length, buf.length);
    assert.deepEqual(decoded, buf);
  }
  assert.deepEqual(base32Decode("gezd gnbv"), base32Decode("GEZDGNBV"));
  assert.equal(base32Decode("not-base32!"), null);
  assert.equal(base32Decode(""), null);
  assert.equal(base32Decode(null), null);
});

test("TOTP matches RFC 6238 SHA1 test vectors", () => {
  const secretBuf = Buffer.from("12345678901234567890", "ascii");
  assert.equal(base32Encode(secretBuf), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  const vectors = [
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ];
  for (const [timeSec, expected] of vectors) {
    const step = Math.floor(timeSec / TOTP_PERIOD_SECONDS);
    assert.equal(totpAtStep(secretBuf, step), expected, `T=${timeSec}`);
  }
});

test("verifyTotp accepts current window codes, protects replay and rejects malformed input", () => {
  const secret = base32Encode(crypto.randomBytes(20));
  const secretBuf = base32Decode(secret);
  const stepNow = Math.floor(Date.now() / (TOTP_PERIOD_SECONDS * 1000));
  const codeNow = totpAtStep(secretBuf, stepNow);
  const matched = verifyTotp(secret, codeNow, { lastStep: 0, enforceReplay: true });
  assert.ok(matched === stepNow || matched === stepNow - 1 || matched === stepNow + 1);
  assert.equal(verifyTotp(secret, codeNow, { lastStep: matched, enforceReplay: true }), null);
  assert.equal(verifyTotp(secret, "123"), null);
  assert.equal(verifyTotp(secret, "abcdef"), null);
  assert.equal(verifyTotp("!!!!", "123456"), null);
  assert.equal(verifyTotp(base32Encode(Buffer.from("short")), "123456"), null);
  const prevStep = stepNow - 1;
  if (prevStep >= 0) {
    const codePrev = totpAtStep(secretBuf, prevStep);
    if (codePrev !== codeNow) {
      assert.ok(verifyTotp(secret, codePrev, { lastStep: 0, enforceReplay: false }) !== null);
      assert.equal(verifyTotp(secret, codePrev, { lastStep: prevStep, enforceReplay: true }), null);
    }
  }
});

test("otpauthUri includes expected issuer, algorithm and secret", () => {
  const uri = otpauthUri("dev user", "GEZDGNBVGY3TQOJQ");
  assert.ok(uri.startsWith("otpauth://totp/Aether:dev%20user?"));
  const url = new URL(uri);
  assert.equal(url.searchParams.get("secret"), "GEZDGNBVGY3TQOJQ");
  assert.equal(url.searchParams.get("issuer"), "Aether");
  assert.equal(url.searchParams.get("algorithm"), "SHA1");
  assert.equal(url.searchParams.get("digits"), "6");
  assert.equal(url.searchParams.get("period"), "30");
});

console.log(`\ntotp: ${passed} checks passed`);
