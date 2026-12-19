import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createEventHistory,
  formatSseFrame,
  isSseEventAllowed,
  sanitizeSseOptions,
} from "../src/gateway/sse-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-sse-"));
const PORT = Number(process.env.AETHER_V02_SSE_PORT || 8816);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(TMP, "data");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(150);
  }
  return false;
}
function jar() {
  return { cookie: "" };
}
async function req(who, method, p, body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who?.cookie) headers.cookie = who.cookie;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  for (const c of res.headers.getSetCookie?.() || []) {
    const first = c.split(";")[0];
    if (first.startsWith("aether_session=")) {
      who.cookie = first.endsWith("aether_session=") ? "" : first;
    }
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}
function parseFrame(raw) {
  let id = null;
  const dataLines = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("id:")) id = Number(line.slice(3).trim());
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  const text = dataLines.join("\n");
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep raw */
  }
  return { id, data };
}
async function openSse(who, extraHeaders = {}) {
  const controller = new AbortController();
  const res = await fetch(BASE + "/api/events", {
    headers: { cookie: who.cookie, ...extraHeaders },
    signal: controller.signal,
  });
  const frames = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const pump = (async () => {
    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const raw = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const frame = parseFrame(raw);
          if (frame) frames.push(frame);
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return {
    res,
    frames,
    pump,
    waitFor: async (predicate, timeoutMs = 6000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const found = frames.find(predicate);
        if (found) return found;
        await sleep(50);
      }
      throw new Error("timeout waiting for SSE frame; got " + JSON.stringify(frames));
    },
    close: () => {
      try {
        controller.abort();
      } catch {}
    },
  };
}

let passed = 0;
function ok(name) {
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

let server = null;
const streams = [];
try {
  await test("event history sequences, replays, resets and trims by count and bytes", async () => {
    const history = createEventHistory({ maxEntries: 3, maxBytes: 10_000 });
    const first = history.add({ type: "a", sessionId: "s1" });
    const second = history.add({ type: "b" }, { userId: "u1" });
    const third = history.add({ type: "c" });
    assert.equal(first.seq, 1);
    assert.equal(formatSseFrame(second), `id: 2\ndata: ${JSON.stringify({ type: "b" })}\n\n`);
    assert.deepEqual(history.replay({ lastEventId: "1" }).records.map((r) => r.seq), [2, 3]);
    assert.equal(history.replay({ lastEventId: "3" }).mode, "uptodate");
    assert.equal(history.replay({ lastEventId: "9" }).mode, "reset");
    assert.equal(history.replay({ lastEventId: "9" }).reason, "sequence_reset");
    assert.equal(history.replay({ lastEventId: "abc" }).mode, "none");
    history.add({ type: "d" });
    history.add({ type: "e" });
    assert.equal(history.size(), 3);
    assert.deepEqual(history.records().map((r) => r.seq), [3, 4, 5]);
    assert.equal(history.replay({ lastEventId: "1" }).mode, "reset");
    assert.equal(history.replay({ lastEventId: "1" }).reason, "replay_unavailable");
    assert.deepEqual(history.replay({ lastEventId: "3" }).records.map((r) => r.seq), [4, 5]);
    const filtered = history.replay({ lastEventId: "3", isAllowed: (r) => r.payload.type === "e" });
    assert.deepEqual(filtered.records.map((r) => r.seq), [5]);
    const tiny = createEventHistory({ maxEntries: 50, maxBytes: 50 });
    tiny.add({ type: "x", value: "1234567890" });
    tiny.add({ type: "y", value: "1234567890" });
    assert.equal(tiny.size(), 1);
    assert.equal(tiny.records()[0].payload.type, "y");
    assert.deepEqual(sanitizeSseOptions({ adminOnly: true, userIds: ["a", null], includeAdmins: true }), {
      adminOnly: true,
      includeAdmins: true,
      userIds: ["a"],
    });
  });

  await test("event visibility scoping covers admin, user, list and session rules", async () => {
    const adminUser = { id: "admin-1", role: "admin" };
    const devA = { id: "dev-a", role: "developer" };
    const devB = { id: "dev-b", role: "developer" };
    assert.equal(isSseEventAllowed({ user: adminUser, payload: { type: "x" }, options: { adminOnly: true } }), true);
    assert.equal(isSseEventAllowed({ user: devA, payload: { type: "x" }, options: { adminOnly: true } }), false);
    assert.equal(isSseEventAllowed({ user: devA, payload: { type: "n", userId: "dev-a" } }), true);
    assert.equal(isSseEventAllowed({ user: devB, payload: { type: "n", userId: "dev-a" } }), false);
    assert.equal(
      isSseEventAllowed({ user: devA, payload: { type: "cr" }, options: { userIds: ["dev-a"], includeAdmins: true } }),
      true,
    );
    assert.equal(
      isSseEventAllowed({ user: devB, payload: { type: "cr" }, options: { userIds: ["dev-a"], includeAdmins: true } }),
      false,
    );
    assert.equal(
      isSseEventAllowed({ user: adminUser, payload: { type: "cr" }, options: { userIds: ["dev-a"], includeAdmins: true } }),
      true,
    );
    assert.equal(
      isSseEventAllowed({
        user: devA,
        payload: { type: "update", sessionId: "s1" },
        sessionOwnerId: "dev-a",
        multiUser: true,
      }),
      true,
    );
    assert.equal(
      isSseEventAllowed({
        user: devB,
        payload: { type: "update", sessionId: "s1" },
        sessionOwnerId: "dev-a",
        multiUser: true,
      }),
      false,
    );
    assert.equal(
      isSseEventAllowed({
        user: adminUser,
        payload: { type: "update", sessionId: "s1" },
        sessionOwnerId: "dev-a",
        multiUser: true,
      }),
      true,
    );
    assert.equal(
      isSseEventAllowed({ user: devA, payload: { type: "update", sessionId: "s1" }, multiUser: false }),
      true,
    );
  });

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(DATA_DIR, "projects.json"),
    JSON.stringify(
      [
        {
          id: "proj-1",
          name: "Demo Project",
          owner: "acme",
          repo: "demo",
          branch: "main",
          baseSha: "abc123",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      null,
      2,
    ),
  );

  server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      AETHER_MULTI_USER: "1",
      AETHER_DATA_DIR: DATA_DIR,
      AETHER_REPOS_DIR: path.join(TMP, "repos"),
      AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
      AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
      AETHER_TERMINAL_RUNTIME: "disabled",
      GITHUB_TOKEN: "",
      PORT: String(PORT),
      HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d.toString()));
  server.stderr.on("data", (d) => (log += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + log.slice(-2000));

  const admin = jar();
  const devA = jar();
  const devB = jar();
  let devAId = "";
  let devBId = "";

  await test("SSE sequence ids and targeted notifications replay with Last-Event-ID", async () => {
    assert.equal((await req(admin, "POST", "/api/auth/setup", { username: "admin", password: "AdminPass123!" })).status, 200);
    const createA = await req(admin, "POST", "/api/users", {
      username: "deva",
      password: "DevPass1234!",
      role: "developer",
    });
    assert.ok([200, 201].includes(createA.status), JSON.stringify(createA.data));
    devAId = createA.data.id;
    const createB = await req(admin, "POST", "/api/users", {
      username: "devb",
      password: "DevPass1234!",
      role: "developer",
    });
    assert.ok([200, 201].includes(createB.status), JSON.stringify(createB.data));
    devBId = createB.data.id;
    assert.equal((await req(devA, "POST", "/api/auth/login", { username: "deva", password: "DevPass1234!" })).status, 200);
    assert.equal((await req(devB, "POST", "/api/auth/login", { username: "devb", password: "DevPass1234!" })).status, 200);

    const streamA = await openSse(devA);
    streams.push(streamA);
    const streamB = await openSse(devB);
    streams.push(streamB);
    await streamA.waitFor((f) => f.data?.type === "ready");
    await streamB.waitFor((f) => f.data?.type === "ready");

    const permA = await req(admin, "PUT", "/api/projects/proj-1/permissions", {
      userId: devAId,
      paths: ["src/**"],
    });
    assert.equal(permA.status, 200, JSON.stringify(permA.data));
    const firstNotification = await streamA.waitFor((f) => f.data?.type === "notification");
    assert.equal(firstNotification.data.notification.type, "permission.updated");
    assert.ok(Number.isInteger(firstNotification.id) && firstNotification.id > 0);
    await sleep(400);
    assert.equal(streamB.frames.some((f) => f.data?.type === "notification"), false);
    streamA.close();

    const permA2 = await req(admin, "PUT", "/api/projects/proj-1/permissions", {
      userId: devAId,
      paths: ["src/**", "docs/**"],
    });
    assert.equal(permA2.status, 200);
    await sleep(200);
    const replayA = await openSse(devA, { "last-event-id": String(firstNotification.id) });
    streams.push(replayA);
    const replayed = await replayA.waitFor((f) => f.data?.type === "notification");
    assert.ok(replayed.id > firstNotification.id);
    assert.deepEqual(replayed.data.notification.meta.paths, ["src/**", "docs/**"]);
    replayA.close();

    const replayB = await openSse(devB, { "last-event-id": String(firstNotification.id - 1) });
    streams.push(replayB);
    await replayB.waitFor((f) => f.data?.type === "ready");
    await sleep(300);
    assert.equal(replayB.frames.some((f) => f.data?.type === "notification" && f.data.notification?.userId === devAId), false);
    replayB.close();

    const resetStream = await openSse(devA, { "last-event-id": "999999" });
    streams.push(resetStream);
    const resetFrame = await resetStream.waitFor((f) => f.data?.type === "events_reset");
    assert.equal(resetFrame.data.reason, "sequence_reset");
    resetStream.close();
  });

  console.log(`\nsse-replay: ${passed} checks passed`);
} finally {
  for (const stream of streams) stream.close();
  try {
    server?.kill();
  } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
