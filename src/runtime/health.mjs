import fs from "node:fs";

export function buildLiveness({ now = Date.now(), uptimeSeconds = Math.floor(process.uptime()) } = {}) {
  return {
    ok: true,
    status: "ok",
    uptimeSeconds,
    timestamp: now,
  };
}

export function buildReadiness(checks, now = Date.now()) {
  const list = Array.isArray(checks) ? checks : [];
  const required = list.filter((check) => check && check.required !== false);
  const ready = required.every((check) => check.ok === true);
  return {
    ok: ready,
    status: ready ? "ready" : "not_ready",
    timestamp: now,
    checks: list,
  };
}

export function summarizeReadiness(readiness) {
  return {
    ok: Boolean(readiness?.ok),
    status: readiness?.status === "ready" ? "ready" : "not_ready",
    timestamp: readiness?.timestamp ?? Date.now(),
  };
}

export function checkWritableDir(dir, fsModule = fs) {
  try {
    const constants = fsModule.constants || fs.constants;
    fsModule.accessSync(dir, constants.W_OK);
    return { ok: true };
  } catch {
    return { ok: false, detail: "data directory is not writable" };
  }
}
