import assert from "node:assert/strict";
import { createBudgetReservations } from "../src/gateway/budget-reservations.mjs";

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

test("reserves and releases per-user token amounts", () => {
  const reservations = createBudgetReservations({ now: () => 1000 });
  const first = reservations.reserve("user-a", 500);
  const second = reservations.reserve("user-a", 250);
  const other = reservations.reserve("user-b", 900);
  assert.ok(first.id && second.id && other.id);
  assert.equal(first.userId, "user-a");
  assert.equal(first.tokens, 500);
  assert.equal(first.at, 1000);
  assert.equal(reservations.reservedFor("user-a"), 750);
  assert.equal(reservations.reservedFor("user-b"), 900);
  assert.equal(reservations.reservedFor("missing"), 0);
  assert.equal(reservations.countFor("user-a"), 2);
  assert.equal(reservations.size(), 3);
  assert.equal(reservations.release(first.id), true);
  assert.equal(reservations.release(first.id), false);
  assert.equal(reservations.reservedFor("user-a"), 250);
  assert.equal(reservations.release(""), false);
  assert.equal(reservations.entries().length, 2);
});

test("expires stale reservations by TTL and caps total entries", () => {
  let clock = 5000;
  const reservations = createBudgetReservations({ ttlMs: 1000, maxTotal: 2, now: () => clock });
  const a = reservations.reserve("user-a", 10);
  clock += 10;
  const b = reservations.reserve("user-a", 20);
  clock += 10;
  const c = reservations.reserve("user-b", 30);
  assert.deepEqual(
    reservations.entries().map((entry) => entry.id),
    [b.id, c.id],
  );
  assert.equal(reservations.reservedFor("user-a"), 20);
  clock += 1500;
  assert.equal(reservations.reservedFor("user-a"), 0);
  assert.equal(reservations.size(), 0);
  assert.equal(a.id.length > 0, true);
});

test("validates reservation inputs", () => {
  const reservations = createBudgetReservations();
  assert.throws(() => reservations.reserve("", 100), /userId/);
  assert.throws(() => reservations.reserve("user-a", 0), /positive/);
  assert.throws(() => reservations.reserve("user-a", -5), /positive/);
  assert.throws(() => reservations.reserve("user-a", "not-a-number"), /positive/);
  const entry = reservations.reserve("user-a", 10.6);
  assert.equal(entry.tokens, 11);
  assert.equal(reservations.reservedFor("user-a"), 11);
});

console.log(`\nbudget-reservations: ${passed} checks passed`);
