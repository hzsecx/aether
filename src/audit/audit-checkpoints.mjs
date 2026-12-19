import crypto from "node:crypto";
import fs from "node:fs";
import { AUDIT_GENESIS_HASH, stableStringify } from "./audit-chain.mjs";

const HEX64_RE = /^[0-9a-f]{64}$/;
export const AUDIT_CHECKPOINT_VERSION = 1;
export const AUDIT_CHECKPOINT_LIMIT = 1000;

export function resolveAuditAnchorKey(env = process.env) {
  const explicit = typeof env.AETHER_AUDIT_ANCHOR_KEY === "string" ? env.AETHER_AUDIT_ANCHOR_KEY.trim() : "";
  if (explicit) return explicit;
  const fallback = typeof env.AETHER_ENCRYPTION_KEY === "string" ? env.AETHER_ENCRYPTION_KEY.trim() : "";
  return fallback || null;
}

function checkpointPayload(checkpoint) {
  return {
    v: checkpoint.v ?? AUDIT_CHECKPOINT_VERSION,
    seq: checkpoint.seq ?? null,
    headHash: checkpoint.headHash ?? null,
    length: checkpoint.length ?? null,
    at: checkpoint.at ?? null,
  };
}

export function computeCheckpointMac(checkpoint, key) {
  return crypto.createHmac("sha256", String(key)).update(stableStringify(checkpointPayload(checkpoint))).digest("hex");
}

export function createAuditCheckpoint(chainState, key, now = Date.now()) {
  if (!chainState || !Number.isInteger(chainState.headSeq) || !HEX64_RE.test(String(chainState.headHash || ""))) return null;
  const checkpoint = {
    v: AUDIT_CHECKPOINT_VERSION,
    seq: chainState.headSeq,
    headHash: chainState.headHash,
    length: chainState.length,
    at: now,
  };
  checkpoint.mac = computeCheckpointMac(checkpoint, key);
  return checkpoint;
}

export function verifyCheckpointMac(checkpoint, key) {
  if (!checkpoint || typeof checkpoint !== "object") return false;
  if (typeof checkpoint.mac !== "string" || !HEX64_RE.test(checkpoint.mac)) return false;
  if (!Number.isInteger(checkpoint.seq) || checkpoint.seq < 1) return false;
  if (!Number.isInteger(checkpoint.length) || checkpoint.length < 1) return false;
  if (typeof checkpoint.headHash !== "string" || !HEX64_RE.test(checkpoint.headHash)) return false;
  if (!Number.isFinite(checkpoint.at)) return false;
  const expected = computeCheckpointMac(checkpoint, key);
  const left = Buffer.from(expected);
  const right = Buffer.from(checkpoint.mac);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function readAuditCheckpoints(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, checkpoints: [], missing: true };
    return { ok: false, checkpoints: [], error: "read_failed", detail: error?.message || String(error) };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, checkpoints: [], error: "invalid_json" };
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.checkpoints) ? parsed.checkpoints : null;
  if (!list) return { ok: false, checkpoints: [], error: "invalid_shape" };
  if (list.length > AUDIT_CHECKPOINT_LIMIT) return { ok: false, checkpoints: [], error: "too_many_checkpoints" };
  return { ok: true, checkpoints: list, missing: false };
}

function writeCheckpointsAtomic(file, checkpoints) {
  const dir = pathDir(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: AUDIT_CHECKPOINT_VERSION, checkpoints }, null, 2));
  fs.renameSync(tmp, file);
}
function pathDir(file) {
  const idx = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  return idx >= 0 ? file.slice(0, idx) : ".";
}

export function verifyAuditCheckpoints({ checkpointsState, chain, entries, key }) {
  if (!key) return { configured: false, ok: true, verified: false, count: 0, anchored: false };
  if (!checkpointsState?.ok) {
    return {
      configured: true,
      ok: false,
      verified: false,
      count: 0,
      anchored: false,
      reason: "checkpoint_file_invalid",
      detail: checkpointsState?.error || "invalid",
    };
  }
  const checkpoints = checkpointsState.checkpoints || [];
  if (!checkpoints.length) return { configured: true, ok: true, verified: true, count: 0, anchored: false };
  let previousSeq = 0;
  for (const checkpoint of checkpoints) {
    if (!verifyCheckpointMac(checkpoint, key)) {
      return {
        configured: true,
        ok: false,
        verified: false,
        count: checkpoints.length,
        anchored: false,
        reason: "checkpoint_mac_invalid",
        checkpointSeq: checkpoint?.seq ?? null,
        checkpointAt: checkpoint?.at ?? null,
      };
    }
    if (checkpoint.seq <= previousSeq) {
      return {
        configured: true,
        ok: false,
        verified: false,
        count: checkpoints.length,
        anchored: false,
        reason: "checkpoint_sequence_invalid",
        checkpointSeq: checkpoint.seq,
      };
    }
    previousSeq = checkpoint.seq;
  }
  const latest = checkpoints[checkpoints.length - 1];
  const resultBase = {
    configured: true,
    ok: true,
    verified: true,
    count: checkpoints.length,
    anchored: true,
    latest: {
      seq: latest.seq,
      headHash: latest.headHash,
      length: latest.length,
      at: latest.at,
    },
  };
  if (!chain?.ok) {
    return { ...resultBase, ok: false, reason: "audit_chain_invalid", checkpointSeq: latest.seq };
  }
  if (!chain.headSeq || chain.headSeq === 0) {
    return { ...resultBase, ok: false, reason: "chain_rollback", checkpointSeq: latest.seq, chainHeadSeq: 0 };
  }
  if (chain.headSeq < latest.seq) {
    return { ...resultBase, ok: false, reason: "chain_rollback", checkpointSeq: latest.seq, chainHeadSeq: chain.headSeq };
  }
  const list = Array.isArray(entries) ? entries : [];
  const anchoredEntry = list.find((entry) => entry && entry.seq === latest.seq);
  if (!anchoredEntry) {
    return { ...resultBase, ok: false, reason: "checkpoint_entry_missing", checkpointSeq: latest.seq, chainHeadSeq: chain.headSeq };
  }
  if (anchoredEntry.hash !== latest.headHash) {
    return {
      ...resultBase,
      ok: false,
      reason: "checkpoint_head_mismatch",
      checkpointSeq: latest.seq,
      chainHeadSeq: chain.headSeq,
      checkpointHeadHash: latest.headHash,
      chainEntryHash: anchoredEntry.hash,
    };
  }
  return { ...resultBase, chainAheadBy: chain.headSeq - latest.seq };
}

export function appendAuditCheckpoint(file, chainState, key, now = Date.now()) {
  if (!key) return { ok: false, configured: false, error: "anchor_key_missing" };
  const checkpoint = createAuditCheckpoint(chainState, key, now);
  if (!checkpoint) return { ok: false, configured: true, error: "chain_empty" };
  const state = readAuditCheckpoints(file);
  if (!state.ok) return { ok: false, configured: true, error: state.error };
  const checkpoints = state.checkpoints;
  const latest = checkpoints[checkpoints.length - 1];
  if (latest) {
    if (!verifyCheckpointMac(latest, key)) return { ok: false, configured: true, error: "checkpoint_mac_invalid" };
    if (latest.seq > chainState.headSeq) return { ok: false, configured: true, error: "chain_rollback" };
    if (latest.seq === chainState.headSeq) {
      if (latest.headHash === chainState.headHash && latest.length === chainState.length) {
        return { ok: true, configured: true, appended: false, count: checkpoints.length, checkpoint: latest };
      }
      return { ok: false, configured: true, error: "checkpoint_head_mismatch" };
    }
  }
  checkpoints.push(checkpoint);
  while (checkpoints.length > AUDIT_CHECKPOINT_LIMIT) checkpoints.shift();
  writeCheckpointsAtomic(file, checkpoints);
  return { ok: true, configured: true, appended: true, count: checkpoints.length, checkpoint };
}

export { AUDIT_GENESIS_HASH };
