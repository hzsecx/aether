import assert from "node:assert/strict";
import { clientIp, requestProto, trustProxyEnabled } from "../src/security/proxy-trust.mjs";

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

function req({ remote = "203.0.113.10", headers = {}, encrypted = false } = {}) {
  return { socket: { remoteAddress: remote, encrypted }, headers };
}

test("untrusted remote clients cannot spoof forwarded headers", () => {
  const r = req({ remote: "203.0.113.10", headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8", "x-forwarded-proto": "https" } });
  assert.equal(trustProxyEnabled(r, {}), false);
  assert.equal(clientIp(r, {}), "203.0.113.10");
  assert.equal(requestProto(r, {}), "http");
});

test("loopback proxy is trusted by default and uses real IP first", () => {
  const r = req({ remote: "127.0.0.1", headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "198.51.100.7", "x-forwarded-proto": "https" } });
  assert.equal(trustProxyEnabled(r, {}), true);
  assert.equal(clientIp(r, {}), "198.51.100.7");
  assert.equal(requestProto(r, {}), "https");
});

test("trusted proxy falls back to valid forwarded-for and ignores invalid values", () => {
  const ipv6 = req({ remote: "127.0.0.1", headers: { "x-forwarded-for": "2001:db8::10, 127.0.0.1" } });
  assert.equal(clientIp(ipv6, {}), "2001:db8::10");
  const invalid = req({ remote: "127.0.0.1", headers: { "x-forwarded-for": "not-an-ip", "x-real-ip": "also-bad" } });
  assert.equal(clientIp(invalid, {}), "127.0.0.1");
  const mapped = req({ remote: "::ffff:127.0.0.1", headers: { "x-forwarded-for": "198.51.100.22" } });
  assert.equal(clientIp(mapped, {}), "198.51.100.22");
});

test("explicit trust setting overrides loopback default", () => {
  const loop = req({ remote: "127.0.0.1", headers: { "x-real-ip": "198.51.100.7" } });
  assert.equal(trustProxyEnabled(loop, { AETHER_TRUST_PROXY: "0" }), false);
  assert.equal(clientIp(loop, { AETHER_TRUST_PROXY: "0" }), "127.0.0.1");
  const remote = req({ remote: "203.0.113.10", headers: { "x-real-ip": "198.51.100.7" } });
  assert.equal(clientIp(remote, { AETHER_TRUST_PROXY: "1" }), "198.51.100.7");
});

console.log(`\nproxy-trust: ${passed} checks passed`);
