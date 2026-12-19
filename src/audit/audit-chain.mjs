import crypto from "node:crypto";

export const AUDIT_GENESIS_HASH = "0".repeat(64);
const HEX64_RE = /^[0-9a-f]{64}$/;

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

export function auditEntryPayload(entry, prevHash) {
  return {
    seq: entry.seq,
    id: entry.id ?? null,
    at: entry.at ?? null,
    actorId: entry.actorId ?? null,
    actorUsername: entry.actorUsername ?? null,
    action: entry.action ?? null,
    projectId: entry.projectId ?? null,
    targetId: entry.targetId ?? null,
    detail: entry.detail ?? null,
    ip: entry.ip ?? null,
    prevHash,
  };
}

export function computeAuditHash(entry, prevHash) {
  return sha256Hex(stableStringify(auditEntryPayload(entry, prevHash)));
}

export function appendAuditEntry(entries, entry) {
  const list = Array.isArray(entries) ? entries : [];
  const latest = list[0];
  const prevHash = latest && typeof latest.hash === "string" && HEX64_RE.test(latest.hash) ? latest.hash : AUDIT_GENESIS_HASH;
  const seq = latest && Number.isInteger(latest.seq) && latest.seq >= 1 ? latest.seq + 1 : 1;
  const next = { ...entry, seq };
  next.prevHash = prevHash;
  next.hash = computeAuditHash(next, prevHash);
  list.unshift(next);
  return next;
}

export function verifyAuditChain(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { ok: true, length: 0, firstSeq: null, headSeq: null, headHash: null };
  const chronological = [...list].reverse();
  for (let i = 0; i < chronological.length; i++) {
    const entry = chronological[i];
    const fail = (reason, detail) => ({
      ok: false,
      length: list.length,
      brokenAt: i,
      entryId: entry && typeof entry === "object" ? entry.id ?? null : null,
      reason,
      detail,
    });
    if (!entry || typeof entry !== "object") return fail("invalid_entry", "audit entry is not an object");
    if (!Number.isInteger(entry.seq) || entry.seq < 1) return fail("invalid_sequence", "seq is missing or invalid");
    if (typeof entry.hash !== "string" || !HEX64_RE.test(entry.hash)) return fail("invalid_hash", "hash is missing or malformed");
    if (typeof entry.prevHash !== "string" || !HEX64_RE.test(entry.prevHash)) return fail("invalid_prev_hash", "prevHash is missing or malformed");
    const expected = computeAuditHash(entry, entry.prevHash);
    if (expected !== entry.hash) return fail("hash_mismatch", "entry hash does not match contents");
    if (i > 0) {
      const prev = chronological[i - 1];
      if (entry.prevHash !== prev.hash) return fail("prev_hash_mismatch", "prevHash does not match previous entry hash");
      if (entry.seq !== prev.seq + 1) return fail("sequence_gap", "seq is not contiguous");
    }
  }
  const head = chronological[chronological.length - 1];
  return {
    ok: true,
    length: list.length,
    firstSeq: chronological[0].seq,
    headSeq: head.seq,
    headHash: head.hash,
  };
}

export function migrateAuditChain(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { changed: false, ok: true, length: 0, firstSeq: null, headSeq: null, headHash: null };
  const anyHashed = list.some((e) => e && typeof e === "object" && (e.hash !== undefined || e.seq !== undefined || e.prevHash !== undefined));
  if (anyHashed) return { changed: false, ...verifyAuditChain(list) };
  const chronological = [...list].reverse();
  let prevHash = AUDIT_GENESIS_HASH;
  for (let i = 0; i < chronological.length; i++) {
    const entry = chronological[i];
    if (!entry || typeof entry !== "object") continue;
    entry.seq = i + 1;
    entry.prevHash = prevHash;
    entry.hash = computeAuditHash(entry, prevHash);
    prevHash = entry.hash;
  }
  return { changed: true, ...verifyAuditChain(list) };
}
