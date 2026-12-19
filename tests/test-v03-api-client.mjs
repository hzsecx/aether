import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApiClient } from "../public/api-client.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function response(status, body, { malformed = false } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (malformed) throw new Error("invalid json");
      return body;
    },
  };
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

await check("request sends JSON options and returns parsed success data", async () => {
  let seen = null;
  const client = createApiClient({
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return response(200, { ok: true });
    },
  });
  const data = await client.request("/api/test", { method: "POST", body: '{"x":1}' });
  assert.deepEqual(data, { ok: true });
  assert.equal(seen.url, "/api/test");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.body, '{"x":1}');
  assert.equal(seen.init.headers["content-type"], "application/json");
});

await check("errors expose status, data and raw message with translation", async () => {
  const client = createApiClient({
    fetchImpl: async () => response(409, { error: "Conflict here", code: "X" }),
    translateError: (message) => `AZ:${message}`,
  });
  await assert.rejects(
    () => client.request("/api/test"),
    (err) => {
      assert.equal(err.message, "AZ:Conflict here");
      assert.equal(err.rawMessage, "Conflict here");
      assert.equal(err.status, 409);
      assert.equal(err.data.code, "X");
      return true;
    },
  );
  const malformed = createApiClient({ fetchImpl: async () => response(500, null, { malformed: true }) });
  await assert.rejects(
    () => malformed.request("/api/test"),
    (err) => {
      assert.equal(err.message, "HTTP 500");
      assert.equal(err.status, 500);
      return true;
    },
  );
});

await check("step-up retries the same request once after confirmation", async () => {
  const calls = [];
  let prompts = 0;
  const client = createApiClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) return response(403, { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" });
      return response(200, { approved: true });
    },
    onStepUpRequired: async () => {
      prompts++;
      return true;
    },
  });
  const data = await client.request("/api/sensitive", { method: "PATCH", body: '{"a":1}' }, true);
  assert.deepEqual(data, { approved: true });
  assert.equal(prompts, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.body, '{"a":1}');
  assert.equal(calls[1].init.method, "PATCH");
});

await check("step-up refusal and suppressed retry return the original error", async () => {
  let calls = 0;
  let prompts = 0;
  const refused = createApiClient({
    fetchImpl: async () => {
      calls++;
      return response(403, { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" });
    },
    onStepUpRequired: async () => {
      prompts++;
      return false;
    },
  });
  await assert.rejects(
    () => refused.request("/api/sensitive"),
    (err) => err.status === 403 && err.data.code === "STEP_UP_REQUIRED",
  );
  assert.equal(calls, 1);
  assert.equal(prompts, 1);

  calls = 0;
  prompts = 0;
  await assert.rejects(
    () => refused.request("/api/auth/step-up", { method: "POST", body: "{}" }, false),
    (err) => err.status === 403,
  );
  assert.equal(calls, 1);
  assert.equal(prompts, 0);
});

await check("app.js delegates fetch and step-up retry to the shared API client", () => {
  const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  assert.match(app, /import \{ createApiClient \} from "\.\/api-client\.js";/);
  assert.match(app, /const apiClient = createApiClient\(\{/);
  assert.match(app, /return apiClient\.request\(path, options, allowStepUp\)/);
  assert.doesNotMatch(app, /async function api\([\s\S]{0,400}const res = await fetch\(path/);
});

console.log(`\napi-client: ${passed} checks passed`);
