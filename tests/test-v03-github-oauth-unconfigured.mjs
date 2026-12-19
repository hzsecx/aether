import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-github-oauth-unconfigured-"));
const PORT = Number(process.env.AETHER_V03_GITHUB_UNCONFIGURED_PORT || 8833);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const dir of ["data", "repos", "ws", "user-ws"]) {
  fs.mkdirSync(path.join(TMP, dir), { recursive: true });
}
const dataDir = path.join(TMP, "data");

const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    AETHER_MULTI_USER: "0",
    AETHER_SKIP_ACP_BOOT: "1",
    AETHER_DATA_DIR: dataDir,
    AETHER_REPOS_DIR: path.join(TMP, "repos"),
    AETHER_WORKSPACES_DIR: path.join(TMP, "ws"),
    AETHER_USER_WORKSPACES_DIR: path.join(TMP, "user-ws"),
    AETHER_CWD: path.join(TMP, "ws"),
    AETHER_TERMINAL_RUNTIME: "disabled",
    AETHER_ENCRYPTION_KEY: "a1".repeat(32),
    GITHUB_OAUTH_CLIENT_ID: "",
    GITHUB_OAUTH_CLIENT_SECRET: "",
    GITHUB_OAUTH_REDIRECT_URI: "",
    GITHUB_OAUTH_STATE_SECRET: "",
    GITHUB_TOKEN: "",
    GITHUB_APP_ID: "",
    GITHUB_APP_INSTALLATION_ID: "",
    GITHUB_APP_PRIVATE_KEY: "",
    GITHUB_WEBHOOK_SECRET: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (chunk) => (serverLog += chunk.toString()));
server.stderr.on("data", (chunk) => (serverLog += chunk.toString()));

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.error(`FAIL - ${name}${detail ? `: ${detail}` : ""}`);
  }
}

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(`${BASE}/health/live`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await sleep(120);
  }
  if (!ready) throw new Error("server did not start\n" + serverLog.slice(-2000));

  // 1. Connection summary reports unconfigured OAuth honestly and exposes no secrets.
  const connectionRes = await fetch(`${BASE}/api/github/connection`);
  const connectionText = await connectionRes.text();
  let connectionBody = null;
  try {
    connectionBody = JSON.parse(connectionText);
  } catch {}
  const missing = Array.isArray(connectionBody?.oauth?.missing) ? connectionBody.oauth.missing : [];
  check(
    "GET /api/github/connection reports unconfigured oauth with all missing env names",
    connectionRes.status === 200 &&
      connectionBody?.oauth?.configured === false &&
      missing.includes("GITHUB_OAUTH_CLIENT_ID") &&
      missing.includes("GITHUB_OAUTH_CLIENT_SECRET") &&
      missing.includes("GITHUB_OAUTH_REDIRECT_URI") &&
      connectionBody?.connection?.connected === false &&
      connectionBody?.serverIntegration?.configured === false &&
      !connectionText.includes("clientSecret") &&
      !connectionText.includes("client_secret") &&
      !connectionText.includes("tokenCipher") &&
      !connectionText.includes("access_token"),
    JSON.stringify({ status: connectionRes.status, body: connectionBody }),
  );

  // 2. OAuth start refuses to redirect to GitHub and sets no state cookie.
  const startRes = await fetch(`${BASE}/api/github/oauth/start`, { redirect: "manual" });
  const startLocation = String(startRes.headers.get("location") || "");
  const startSetCookie = String(startRes.headers.get("set-cookie") || "");
  check(
    "GET /api/github/oauth/start redirects to not_configured without setting a state cookie",
    startRes.status === 302 &&
      startLocation === "/admin/github?github=not_configured" &&
      !startSetCookie.includes("aether_github_oauth_state"),
    JSON.stringify({ status: startRes.status, startLocation, startSetCookie }),
  );

  // 3. OAuth callback redirects to not_configured and clears any stale state cookie.
  const callbackRes = await fetch(`${BASE}/api/github/oauth/callback?code=x&state=y`, {
    redirect: "manual",
  });
  const callbackLocation = String(callbackRes.headers.get("location") || "");
  const callbackSetCookie = String(callbackRes.headers.get("set-cookie") || "");
  check(
    "GET /api/github/oauth/callback redirects to not_configured and clears the state cookie",
    callbackRes.status === 302 &&
      callbackLocation === "/admin/github?github=not_configured" &&
      callbackSetCookie.includes("aether_github_oauth_state=") &&
      callbackSetCookie.includes("Max-Age=0"),
    JSON.stringify({ status: callbackRes.status, callbackLocation, callbackSetCookie }),
  );

  // 4. Repo listing refuses when no personal connection exists.
  const reposRes = await fetch(`${BASE}/api/github/repos`);
  const reposText = await reposRes.text();
  let reposBody = null;
  try {
    reposBody = JSON.parse(reposText);
  } catch {}
  check(
    "GET /api/github/repos returns 409 GITHUB_NOT_CONNECTED",
    reposRes.status === 409 && reposBody?.code === "GITHUB_NOT_CONNECTED",
    JSON.stringify({ status: reposRes.status, body: reposBody }),
  );

  // 5. Disconnect is idempotent for an unconnected account with same-origin headers.
  const disconnectRes = await fetch(`${BASE}/api/github/oauth/disconnect`, {
    method: "POST",
    headers: {
      origin: BASE,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: "{}",
  });
  const disconnectBody = await disconnectRes.json();
  check(
    "POST /api/github/oauth/disconnect returns ok with disconnected state",
    disconnectRes.status === 200 &&
      disconnectBody?.ok === true &&
      disconnectBody?.connection?.connected === false,
    JSON.stringify({ status: disconnectRes.status, body: disconnectBody }),
  );

  // 6. Server GitHub integration status reports none/admin local.
  const statusRes = await fetch(`${BASE}/api/github/status`);
  const statusBody = await statusRes.json();
  check(
    "GET /api/github/status reports configured false and authMode none",
    statusRes.status === 200 &&
      statusBody?.configured === false &&
      statusBody?.authMode === "none",
    JSON.stringify({ status: statusRes.status, body: statusBody }),
  );
} catch (err) {
  failures.push(`uncaught: ${err.message}`);
  console.error(err);
} finally {
  try {
    server.kill();
  } catch {}
  await new Promise((resolve) => {
    if (server.exitCode !== null || server.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, 5000);
    server.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
}

console.log(`\ngithub-oauth-unconfigured: ${passed} checks passed`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
