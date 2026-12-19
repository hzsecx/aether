const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

export function sanitizeSseOptions(options = {}) {
  const out = {};
  if (options && options.adminOnly === true) out.adminOnly = true;
  if (options && options.includeAdmins === true) out.includeAdmins = true;
  if (options && options.userId !== undefined && options.userId !== null) out.userId = String(options.userId);
  if (options && Array.isArray(options.userIds)) {
    out.userIds = options.userIds
      .filter((id) => id !== undefined && id !== null)
      .map((id) => String(id));
  }
  return out;
}

export function isSseEventAllowed({
  user = null,
  payload = {},
  options = {},
  sessionOwnerId = null,
  multiUser = false,
} = {}) {
  const viewerId = user?.id ? String(user.id) : "local";
  const isAdmin = !user || user.role === "admin";
  if (options.adminOnly && !isAdmin) return false;
  let targetUserId = null;
  if (options.userId !== undefined && options.userId !== null) targetUserId = String(options.userId);
  else if (payload && payload.userId !== undefined && payload.userId !== null) targetUserId = String(payload.userId);
  if (targetUserId !== null && targetUserId !== viewerId) return false;
  if (Array.isArray(options.userIds)) {
    const allowed = options.userIds.map((id) => String(id));
    if (!allowed.includes(viewerId) && !(options.includeAdmins && isAdmin)) return false;
  }
  const sessionId = payload && typeof payload.sessionId === "string" ? payload.sessionId : null;
  if (multiUser && sessionId) {
    if (!isAdmin && (!sessionOwnerId || String(sessionOwnerId) !== viewerId)) return false;
  }
  return true;
}

export function createEventHistory({
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  let seq = 0;
  let bytes = 0;
  const entries = [];

  function trim() {
    while (entries.length > maxEntries || bytes > maxBytes) {
      const removed = entries.shift();
      if (!removed) break;
      bytes -= removed.data.length;
    }
  }

  function add(payload, options = {}) {
    const data = JSON.stringify(payload);
    const record = {
      seq: ++seq,
      payload,
      data,
      options: sanitizeSseOptions(options),
    };
    entries.push(record);
    bytes += data.length;
    trim();
    return record;
  }

  function replay({ lastEventId, isAllowed = null } = {}) {
    const raw = String(lastEventId ?? "").trim();
    if (!/^\d+$/.test(raw)) return { mode: "none", latest: seq, records: [] };
    const last = Number(raw);
    if (last > seq) return { mode: "reset", reason: "sequence_reset", latest: seq, records: [] };
    if (last === seq) return { mode: "uptodate", latest: seq, records: [] };
    const oldest = entries.length ? entries[0].seq : seq + 1;
    if (!entries.length || last < oldest - 1) {
      return { mode: "reset", reason: "replay_unavailable", latest: seq, records: [] };
    }
    const records = entries.filter((record) => record.seq > last && (!isAllowed || isAllowed(record)));
    return { mode: "replay", latest: seq, records };
  }

  return {
    add,
    replay,
    latest: () => seq,
    size: () => entries.length,
    bytes: () => bytes,
    records: () => entries.map((entry) => ({ seq: entry.seq, payload: entry.payload, options: entry.options })),
  };
}

export function formatSseFrame(record) {
  return `id: ${record.seq}\ndata: ${record.data}\n\n`;
}
