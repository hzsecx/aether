import crypto from "node:crypto";

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const MAX_TOTAL = 10_000;

export function createBudgetReservations({
  ttlMs = DEFAULT_TTL_MS,
  maxTotal = MAX_TOTAL,
  now = () => Date.now(),
} = {}) {
  const reservations = new Map();

  function sweep(ts = now()) {
    for (const [id, entry] of reservations) {
      if (!entry || ts - entry.at > ttlMs) reservations.delete(id);
    }
    trimTotal();
  }

  function trimTotal() {
    while (reservations.size > maxTotal) {
      const oldest = reservations.keys().next().value;
      if (oldest === undefined) break;
      reservations.delete(oldest);
    }
  }

  function reserve(userId, tokens = 1000) {
    const owner = String(userId || "");
    if (!owner) throw new Error("reservation requires a userId");
    const amount = Number(tokens);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("reservation tokens must be a positive number");
    const ts = now();
    sweep(ts);
    const entry = {
      id: crypto.randomUUID(),
      userId: owner,
      tokens: Math.round(amount),
      at: ts,
    };
    reservations.set(entry.id, entry);
    trimTotal();
    return { ...entry };
  }

  function release(id) {
    if (!id) return false;
    return reservations.delete(String(id));
  }

  function reservedFor(userId) {
    const owner = String(userId || "");
    if (!owner) return 0;
    sweep();
    let total = 0;
    for (const entry of reservations.values()) {
      if (entry.userId === owner) total += entry.tokens;
    }
    return total;
  }

  function countFor(userId) {
    const owner = String(userId || "");
    if (!owner) return 0;
    sweep();
    let count = 0;
    for (const entry of reservations.values()) {
      if (entry.userId === owner) count++;
    }
    return count;
  }

  return {
    reserve,
    release,
    reservedFor,
    countFor,
    sweep,
    size: () => reservations.size,
    entries: () => [...reservations.values()].map((entry) => ({ ...entry })),
  };
}
