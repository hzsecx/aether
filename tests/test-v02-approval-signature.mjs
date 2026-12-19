import assert from "node:assert/strict";
import {
  APPROVAL_SIGNATURE_VERSION,
  DEFAULT_APPROVAL_TTL_MS,
  approvalSignaturePayload,
  computeApprovalSignature,
  isApprovalExpired,
  resolveApprovalSigningKey,
  resolveApprovalTtlMs,
  verifyApprovalSignature,
} from "../src/validation/approval-signature.mjs";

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

const KEY = "approval-unit-key-0123456789abcdef";
const approval = {
  changeRequestId: "cr-1",
  approvedBy: "u-admin",
  approvedByUsername: "admin",
  approvedAt: 1700000000000,
  expiresAt: 1700086400000,
  diffHash: "a".repeat(64),
  validationReportHash: "b".repeat(64),
};
approval.signature = computeApprovalSignature(approval, "cr-1", KEY);
approval.signatureAlgorithm = "HMAC-SHA256";

test("approval TTL resolves defaults and enforces a minimum", () => {
  assert.equal(resolveApprovalTtlMs({}), DEFAULT_APPROVAL_TTL_MS);
  assert.equal(resolveApprovalTtlMs({ AETHER_APPROVAL_TTL_MS: "" }), DEFAULT_APPROVAL_TTL_MS);
  assert.equal(resolveApprovalTtlMs({ AETHER_APPROVAL_TTL_MS: "not-a-number" }), DEFAULT_APPROVAL_TTL_MS);
  assert.equal(resolveApprovalTtlMs({ AETHER_APPROVAL_TTL_MS: "59999" }), DEFAULT_APPROVAL_TTL_MS);
  assert.equal(resolveApprovalTtlMs({ AETHER_APPROVAL_TTL_MS: "60000" }), 60000);
  assert.equal(resolveApprovalTtlMs({ AETHER_APPROVAL_TTL_MS: "3600000" }), 3600000);
});

test("approval signing key precedence is explicit key, anchor key, encryption key", () => {
  assert.equal(resolveApprovalSigningKey({}), null);
  assert.equal(resolveApprovalSigningKey({ AETHER_ENCRYPTION_KEY: "enc" }), "enc");
  assert.equal(resolveApprovalSigningKey({ AETHER_ENCRYPTION_KEY: "enc", AETHER_AUDIT_ANCHOR_KEY: "anchor" }), "anchor");
  assert.equal(
    resolveApprovalSigningKey({ AETHER_ENCRYPTION_KEY: "enc", AETHER_AUDIT_ANCHOR_KEY: "anchor", AETHER_APPROVAL_SIGNING_KEY: " approval " }),
    "approval"
  );
});

test("approval signature covers identity, binding hashes, expiry and change request id", () => {
  assert.equal(approvalSignaturePayload(approval, "cr-1").v, APPROVAL_SIGNATURE_VERSION);
  assert.match(approval.signature, /^[0-9a-f]{64}$/);
  assert.equal(verifyApprovalSignature(approval, "cr-1", KEY), true);
  assert.equal(verifyApprovalSignature(approval, "cr-1", "wrong-key"), false);
  assert.equal(verifyApprovalSignature(approval, "cr-2", KEY), false);
  assert.equal(verifyApprovalSignature({ ...approval, expiresAt: approval.expiresAt + 1 }, "cr-1", KEY), false);
  assert.equal(verifyApprovalSignature({ ...approval, diffHash: "c".repeat(64) }, "cr-1", KEY), false);
  assert.equal(verifyApprovalSignature({ ...approval, signature: "0".repeat(64) }, "cr-1", KEY), false);
  assert.equal(verifyApprovalSignature({ ...approval, signature: null }, "cr-1", KEY), false);
  assert.equal(verifyApprovalSignature(approval, "cr-1", null), false);
});

test("approval expiry boundary is inclusive and missing expiry stays valid", () => {
  assert.equal(isApprovalExpired(approval, approval.expiresAt - 1), false);
  assert.equal(isApprovalExpired(approval, approval.expiresAt), true);
  assert.equal(isApprovalExpired(approval, approval.expiresAt + 5000), true);
  assert.equal(isApprovalExpired({ ...approval, expiresAt: null }, approval.expiresAt + 5000), false);
  assert.equal(isApprovalExpired(null), false);
});

console.log(`\napproval-signature: ${passed} checks passed`);
