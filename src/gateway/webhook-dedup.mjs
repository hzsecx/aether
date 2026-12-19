import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_ID_LENGTH = 200;
const ID_RE = /^[A-Za-z0-9._:-]+$/;

export function deriveDeliveryId(header, raw, event) {
  const value = String(header ?? "").trim();
  if (value && value.length <= MAX_ID_LENGTH && ID_RE.test(value)) return value;
  const hash = crypto
    .createHash("sha256")
    .update(String(event ?? ""))
    .update("\n")
    .update(raw || Buffer.alloc(0))
    .digest("hex");
  return `fallback:${hash}`;
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX modes */
  }
}

export function createDeliveryTracker({
  file,
  ttlMs = 24 * 60 * 60 * 1000,
  maxEntries = 5000,
  now = () => Date.now(),
} = {}) {
  if (!file) throw new Error("delivery tracker requires a file path");
  const filePath = path.resolve(file);
  const entries = [];
  const ids = new Map();

  function load() {
    let parsed = [];
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      parsed = [];
    }
    if (!Array.isArray(parsed)) return;
    const ts = now();
    const seen = new Set();
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const id = String(entry.id || "").slice(0, 256);
      const at = Number(entry.at);
      if (!id || !Number.isFinite(at) || ts - at > ttlMs || seen.has(id)) continue;
      seen.add(id);
      entries.push({ id, event: String(entry.event || "").slice(0, 80), at });
      ids.set(id, true);
    }
    trim(ts);
  }

  function persistenceSafe() {
    try {
      writeFileAtomic(filePath, entries);
      return true;
    } catch {
      return false;
    }
  }

  function trim(ts = now()) {
    while (entries.length && ts - entries[0].at > ttlMs) {
      ids.delete(entries[0].id);
      entries.shift();
    }
    while (entries.length > maxEntries) {
      ids.delete(entries[0].id);
      entries.shift();
    }
  }

  function has(id) {
    const key = String(id || "").trim().slice(0, 256);
    if (!key) return false;
    trim(now());
    return ids.has(key);
  }

  function begin(id, event = "") {
    const key = String(id || "").trim().slice(0, 256);
    if (!key) return { duplicate: false, tracked: false };
    const ts = now();
    trim(ts);
    if (ids.has(key)) return { duplicate: true, tracked: true };
    entries.push({ id: key, event: String(event || "").slice(0, 80), at: ts });
    ids.set(key, true);
    trim(ts);
    persist();
    return { duplicate: false, tracked: true };
  }

  function forget(id) {
    const key = String(id || "").trim().slice(0, 256);
    if (!key || !ids.has(key)) return false;
    ids.delete(key);
    const index = entries.findIndex((entry) => entry.id === key);
    if (index >= 0) entries.splice(index, 1);
    persist();
    return true;
  }

  function persist() {
    persistenceSafe();
  }

  function sweep() {
    trim(now());
    persist();
  }

  load();
  return {
    begin,
    has,
    forget,
    sweep,
    size: () => entries.length,
    entries: () => entries.map((entry) => ({ ...entry })),
    file: filePath,
  };
}
