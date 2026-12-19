import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDeliveryTracker, deriveDeliveryId } from "../src/gateway/webhook-dedup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v02-webhook-"));
const PORT = Number(process.env.AETHER_V02_WEBHOOK_PORT || 8812);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = "v02-webhook-secret";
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

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function sign(raw, secret = SECRET) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
}
async function deliver(payload, { event = "pull_request", deliveryId = null, secret = SECRET } = {}) {
  const raw = Buffer.from(JSON.stringify(payload));
  const headers = {
    "content-type": "application/json",
    "x-github-event": event,
    "x-hub-signature-256": sign(raw, secret),
  };
  if (deliveryId !== null) headers["x-github-delivery"] = deliveryId;
  const res = await fetch(BASE + "/api/github/webhook", { method: "POST", headers, body: raw });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const trackerFile = path.join(TMP, "tracker", "deliveries.json");
let server = null;
try {
  await test("delivery tracker deduplicates, trims, expires and persists ids", async () => {
    let clock = 1_000_000;
    const tracker = createDeliveryTracker({
      file: trackerFile,
      ttlMs: 1_000,
      maxEntries: 2,
      now: () => clock,
    });
    assert.equal(tracker.begin("a-1", "pull_request").duplicate, false);
    assert.equal(tracker.begin("a-1", "pull_request").duplicate, true);
    assert.equal(tracker.begin("b-2", "push").duplicate, false);
    assert.equal(tracker.begin("c-3", "push").duplicate, false);
    assert.deepEqual(tracker.entries().map((e) => e.id), ["b-2", "c-3"]);
    assert.equal(tracker.has("a-1"), false);
    assert.equal(JSON.parse(fs.readFileSync(trackerFile, "utf8")).length, 2);
    clock += 2_000;
    assert.equal(tracker.has("b-2"), false);
    assert.equal(tracker.begin("b-2", "push").duplicate, false);
    const reloaded = createDeliveryTracker({
      file: trackerFile,
      ttlMs: 1_000,
      maxEntries: 2,
      now: () => clock,
    });
    assert.equal(reloaded.has("b-2"), true);
    assert.equal(reloaded.forget("b-2"), true);
    assert.equal(reloaded.has("b-2"), false);
    assert.equal(deriveDeliveryId("abc-123_X", Buffer.from("x"), "push"), "abc-123_X");
    const fallbackA = deriveDeliveryId("", Buffer.from("payload"), "pull_request");
    const fallbackB = deriveDeliveryId("bad id with spaces", Buffer.from("payload"), "pull_request");
    assert.ok(fallbackA.startsWith("fallback:"));
    assert.equal(fallbackA, fallbackB);
    assert.notEqual(fallbackA, deriveDeliveryId("", Buffer.from("other"), "pull_request"));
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
          baseCommit: "abc123",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(DATA_DIR, "change-requests.json"),
    JSON.stringify(
      [
        {
          id: "cr-1",
          projectId: "proj-1",
          userId: "dev-user",
          title: "Update greeting",
          status: "pushed",
          pushed: {
            branch: "aether/dev/cr-1",
            prUrl: "https://github.com/acme/demo/pull/7",
            prNumber: 7,
            commitSha: "def456",
            pushedAt: 1,
          },
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(DATA_DIR, "notifications.json"), "[]");
  fs.writeFileSync(path.join(DATA_DIR, "audit.json"), "[]");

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
      GITHUB_WEBHOOK_SECRET: SECRET,
      PORT: String(PORT),
      HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d.toString()));
  server.stderr.on("data", (d) => (log += d.toString()));
  if (!(await waitFor(BASE + "/api/health"))) throw new Error("server did not start\n" + log.slice(-2000));

  const notificationsFile = path.join(DATA_DIR, "notifications.json");
  const auditFile = path.join(DATA_DIR, "audit.json");
  const changeRequestsFile = path.join(DATA_DIR, "change-requests.json");
  const deliveriesFile = path.join(DATA_DIR, "webhook-deliveries.json");
  const mergedPayload = {
    action: "closed",
    number: 7,
    pull_request: {
      number: 7,
      state: "closed",
      merged: true,
      merged_at: "2026-12-19T00:00:00Z",
      html_url: "https://github.com/acme/demo/pull/7",
      head: { ref: "aether/dev/cr-1" },
    },
    repository: { full_name: "acme/demo" },
  };
  const openPayload = {
    action: "reopened",
    number: 7,
    pull_request: {
      number: 7,
      state: "open",
      merged: false,
      merged_at: null,
      html_url: "https://github.com/acme/demo/pull/7",
      head: { ref: "aether/dev/cr-1" },
    },
    repository: { full_name: "acme/demo" },
  };

  await test("first signed delivery updates PR state, notifies once and records the delivery", async () => {
    const response = await deliver(mergedPayload, { deliveryId: "delivery-1" });
    assert.equal(response.status, 200);
    assert.equal(response.data.ok, true);
    const cr = readJson(changeRequestsFile).find((c) => c.id === "cr-1");
    assert.equal(cr.prState, "closed");
    assert.equal(cr.prMerged, true);
    const notifications = readJson(notificationsFile).filter((n) => n.type === "change.pr_merged");
    assert.equal(notifications.length, 1);
    assert.equal(readJson(auditFile).filter((a) => a.action === "github.webhook.pull_request").length, 1);
    const deliveries = readJson(deliveriesFile);
    assert.deepEqual(deliveries.map((d) => d.id), ["delivery-1"]);
    assert.equal(deliveries[0].event, "pull_request");
  });

  await test("duplicate delivery id returns duplicate without new notification, audit or state write", async () => {
    const before = readJson(changeRequestsFile).find((c) => c.id === "cr-1");
    const response = await deliver(mergedPayload, { deliveryId: "delivery-1" });
    assert.equal(response.status, 200);
    assert.equal(response.data.duplicate, true);
    assert.equal(readJson(notificationsFile).filter((n) => n.type === "change.pr_merged").length, 1);
    assert.equal(readJson(auditFile).filter((a) => a.action === "github.webhook.pull_request").length, 1);
    const after = readJson(changeRequestsFile).find((c) => c.id === "cr-1");
    assert.equal(after.prUpdatedAt, before.prUpdatedAt);
    assert.equal(readJson(deliveriesFile).length, 1);
  });

  await test("new delivery id with unchanged PR state is idempotent", async () => {
    const response = await deliver(mergedPayload, { deliveryId: "delivery-2" });
    assert.equal(response.status, 200);
    assert.equal(response.data.unchanged, true);
    assert.equal(readJson(notificationsFile).filter((n) => n.type === "change.pr_merged").length, 1);
    assert.equal(readJson(auditFile).filter((a) => a.action === "github.webhook.pull_request").length, 1);
    assert.equal(readJson(deliveriesFile).length, 2);
  });

  await test("real PR state transition with a new delivery id is processed", async () => {
    const response = await deliver(openPayload, { deliveryId: "delivery-3" });
    assert.equal(response.status, 200);
    assert.equal(response.data.ok, true);
    const cr = readJson(changeRequestsFile).find((c) => c.id === "cr-1");
    assert.equal(cr.prState, "open");
    assert.equal(cr.prMerged, false);
    assert.equal(readJson(auditFile).filter((a) => a.action === "github.webhook.pull_request").length, 2);
    assert.equal(readJson(notificationsFile).filter((n) => n.type === "change.pr_merged").length, 1);
    assert.equal(readJson(deliveriesFile).length, 3);
  });

  await test("invalid signatures are rejected and not recorded as delivered", async () => {
    const response = await deliver(mergedPayload, { deliveryId: "delivery-bad", secret: "wrong-secret" });
    assert.equal(response.status, 401);
    assert.equal(response.data.error, "invalid webhook signature");
    assert.equal(readJson(deliveriesFile).some((d) => d.id === "delivery-bad"), false);
  });

  await test("missing delivery header falls back to a payload hash for replay protection", async () => {
    const first = await deliver(openPayload, { deliveryId: null });
    assert.equal(first.status, 200);
    assert.equal(first.data.unchanged, true);
    const second = await deliver(openPayload, { deliveryId: null });
    assert.equal(second.status, 200);
    assert.equal(second.data.duplicate, true);
    const fallback = readJson(deliveriesFile).filter((d) => d.id.startsWith("fallback:"));
    assert.equal(fallback.length, 1);
  });

  console.log(`\nwebhook-dedup: ${passed} checks passed`);
} finally {
  try {
    server?.kill();
  } catch {}
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true });
}
