import crypto from "node:crypto";
import { stableStringify } from "../audit/audit-chain.mjs";

const HEX64_RE = /^[0-9a-f]{64}$/;
export const APPROVAL_SIGNATURE_VERSION = 1;
export const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export function resolveApprovalTtlMs(env = process.env) {
  const raw = env?.AETHER_APPROVAL_TTL_MS;
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed < 60_000) return DEFAULT_APPROVAL_TTL_MS;
  return Math.floor(parsed);
}

export function resolveApprovalSigningKey(env = process.env) {
  for (const name of ["AETHER_APPROVAL_SIGNING_KEY", "AETHER_AUDIT_ANCHOR_KEY", "AETHER_ENCRYPTION_KEY"]) {
    const value = typeof env?.[name] === "string" ? env[name].trim() : "";
    if (value) return value;
  }
  return null;
}

export function approvalSignaturePayload(approval, changeRequestId) {
  return {
    v: APPROVAL_SIGNATURE_VERSION,
    changeRequestId: changeRequestId ?? null,
    approvedBy: approval?.approvedBy ?? null,
    approvedByUsername: approval?.approvedByUsername ?? null,
    approvedAt: approval?.approvedAt ?? null,
    expiresAt: approval?.expiresAt ?? null,
    diffHash: approval?.diffHash ?? null,
    validationReportHash: approval?.validationReportHash ?? null,
  };
}

export function computeApprovalSignature(approval, changeRequestId, key) {
  return crypto
    .createHmac("sha256", String(key))
    .update(stableStringify(approvalSignaturePayload(approval, changeRequestId)))
    .digest("hex");
}

export function verifyApprovalSignature(approval, changeRequestId, key) {
  if (!key || !approval || typeof approval !== "object") return false;
  if (typeof approval.signature !== "string" || !HEX64_RE.test(approval.signature)) return false;
  const expected = computeApprovalSignature(approval, changeRequestId, key);
  const left = Buffer.from(expected);
  const right = Buffer.from(approval.signature);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function isApprovalExpired(approval, now = Date.now()) {
  if (!approval || typeof approval !== "object") return false;
  return Number.isFinite(approval.expiresAt) && now >= approval.expiresAt;
}
