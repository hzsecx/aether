import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../data/cdp-helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aether-v03-github-connect-ui-"));
const PORT = Number(process.env.AETHER_V03_GITHUB_UI_PORT || 8831);
const MOCK_PORT = Number(process.env.AETHER_V03_GITHUB_MOCK_PORT || 8832);
const CDP_PORT = Number(process.env.AETHER_V03_GITHUB_CDP || 9375);
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
const SCREENS = path.join(ROOT, "data", "v03-screens");
fs.mkdirSync(SCREENS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.content) ? file.content : Buffer.from(String(file.content), "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, end]);
}

const MOCK_TOKEN = "gho_mock_secret_token_123";
const REPOS_PAGE_1 = [
  {
    id: 1,
    full_name: "acme/demo",
    name: "demo",
    owner: { login: "acme", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
    description: "Mövcud demo repository",
    private: false,
    visibility: "public",
    language: "JavaScript",
    updated_at: "2026-12-18T10:00:00Z",
    default_branch: "main",
    html_url: "https://github.com/acme/demo",
  },
  {
    id: 2,
    full_name: "octo-tester/private-tool",
    name: "private-tool",
    owner: { login: "octo-tester" },
    description: "Şəxsi alət repository-si",
    private: true,
    visibility: "private",
    language: "Python",
    updated_at: "2026-12-19T09:00:00Z",
    default_branch: "main",
    html_url: "https://github.com/octo-tester/private-tool",
  },
  {
    id: 3,
    full_name: "octo-tester/public-site",
    name: "public-site",
    owner: { login: "octo-tester" },
    description: "İctimai sayt repository-si",
    private: false,
    visibility: "public",
    language: "HTML",
    updated_at: "2026-12-17T09:00:00Z",
    default_branch: "main",
    html_url: "https://github.com/octo-tester/public-site",
  },
];
const REPOS_PAGE_2 = [
  {
    id: 4,
    full_name: "octo-tester/second-page",
    name: "second-page",
    owner: { login: "octo-tester" },
    description: "İkinci səhifə repository-si",
    private: false,
    visibility: "public",
    language: "Go",
    updated_at: "2026-12-16T09:00:00Z",
    default_branch: "develop",
    html_url: "https://github.com/octo-tester/second-page",
  },
];
const mockState = {
  exchangeCalls: 0,
  userCalls: 0,
  repoCalls: 0,
  branchCalls: 0,
  codeloadCalls: 0,
  codeloadAuth: false,
  mode: "normal",
};

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", MOCK_BASE);
  const auth = String(req.headers.authorization || "");
  const sendJson = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/login/oauth/authorize") {
    const redirect = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    if (url.searchParams.get("client_id") !== "mock-client" || !redirect || !state) {
      res.writeHead(400).end("bad authorize request");
      return;
    }
    res.writeHead(302, { location: `${redirect}?code=mock-code&state=${encodeURIComponent(state)}` });
    res.end();
    return;
  }
  if (url.pathname === "/login/oauth/access_token" && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {}
    if (
      body.client_id !== "mock-client" ||
      body.client_secret !== "mock-secret" ||
      body.code !== "mock-code" ||
      !String(body.redirect_uri || "").endsWith("/api/github/oauth/callback")
    ) {
      sendJson(400, { error: "bad_verification_code", error_description: "Mock rejected the code" });
      return;
    }
    mockState.exchangeCalls++;
    sendJson(200, { access_token: MOCK_TOKEN, token_type: "bearer", scope: "read:user repo" });
    return;
  }
  if (url.pathname.startsWith("/codeload/")) {
    mockState.codeloadCalls++;
    mockState.codeloadAuth = auth === `Bearer ${MOCK_TOKEN}`;
    if (auth !== `Bearer ${MOCK_TOKEN}`) {
      res.writeHead(401).end("missing token");
      return;
    }
    const zip = buildStoredZip([{ name: "README.md", content: "# Imported by mock GitHub\n" }]);
    res.writeHead(200, { "content-type": "application/zip" });
    res.end(zip);
    return;
  }
  if (auth !== `Bearer ${MOCK_TOKEN}`) {
    sendJson(401, { message: "Bad credentials" });
    return;
  }
  if (mockState.mode === "invalid_token") {
    sendJson(401, { message: "Bad credentials" });
    return;
  }
  if (mockState.mode === "rate_limit") {
    sendJson(
      403,
      { message: "API rate limit exceeded" },
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1790000100" },
    );
    return;
  }
  if (url.pathname === "/api/user") {
    mockState.userCalls++;
    sendJson(200, {
      id: 4242,
      login: "octo-tester",
      avatar_url: "https://avatars.githubusercontent.com/u/4242?v=4",
      name: "Octo Tester",
    });
    return;
  }
  if (url.pathname === "/api/user/repos") {
    mockState.repoCalls++;
    const page = Number(url.searchParams.get("page") || "1");
    if (page === 2) {
      sendJson(200, REPOS_PAGE_2, { "x-ratelimit-remaining": "4989" });
    } else {
      sendJson(200, REPOS_PAGE_1, {
        link: `<${MOCK_BASE}/api/user/repos?page=2>; rel="next"`,
        "x-ratelimit-remaining": "4990",
        "x-ratelimit-reset": "1790000000",
      });
    }
    return;
  }
  if (url.pathname === "/api/search/repositories") {
    const q = String(url.searchParams.get("q") || "").toLowerCase();
    const all = [...REPOS_PAGE_1, ...REPOS_PAGE_2];
    const items = all.filter((repo) => repo.full_name.toLowerCase().includes("site") && q.includes("site"));
    sendJson(200, { total_count: items.length, items });
    return;
  }
  if (/^\/api\/repos\/[^/]+\/[^/]+\/branches$/.test(url.pathname)) {
    mockState.branchCalls++;
    sendJson(200, [
      { name: "main", protected: false, commit: { sha: "abc123" } },
      { name: "release", protected: true, commit: { sha: "def456" } },
    ]);
    return;
  }
  if (/^\/api\/repos\/[^/]+\/[^/]+$/.test(url.pathname)) {
    sendJson(200, { default_branch: "main" });
    return;
  }
  if (/^\/api\/repos\/[^/]+\/[^/]+\/commits\//.test(url.pathname)) {
    sendJson(200, { sha: "1111222233334444555566667777888899990000" });
    return;
  }
  sendJson(404, { message: "Not Found" });
});

await new Promise((resolve) => mockServer.listen(MOCK_PORT, "127.0.0.1", resolve));

for (const dir of ["data", "repos", "ws", "user-ws"]) {
  fs.mkdirSync(path.join(TMP, dir), { recursive: true });
}
const dataDir = path.join(TMP, "data");
const now = Date.now();
fs.writeFileSync(
  path.join(dataDir, "users.json"),
  JSON.stringify([
    {
      id: "dev-1",
      username: "dev",
      role: "developer",
      active: true,
      mfaEnabled: false,
      createdAt: now - 86400000,
      updatedAt: now - 3600000,
      lastLoginAt: now - 1800000,
    },
  ]),
);
fs.writeFileSync(
  path.join(dataDir, "projects.json"),
  JSON.stringify([
    {
      id: "proj-1",
      name: "Demo Layihə",
      owner: "acme",
      repo: "demo",
      repoUrl: "https://github.com/acme/demo",
      defaultBranch: "main",
      baseSha: "abcdef1234567890abcdef1234567890abcdef12",
      createdAt: now - 172800000,
      updatedAt: now - 7200000,
      createdBy: "local",
    },
  ]),
);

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
    GITHUB_TOKEN: "",
    GITHUB_APP_ID: "",
    GITHUB_APP_INSTALLATION_ID: "",
    GITHUB_APP_PRIVATE_KEY: "",
    GITHUB_WEBHOOK_SECRET: "",
    GITHUB_OAUTH_CLIENT_ID: "mock-client",
    GITHUB_OAUTH_CLIENT_SECRET: "mock-secret",
    GITHUB_OAUTH_REDIRECT_URI: `${BASE}/api/github/oauth/callback`,
    GITHUB_OAUTH_AUTHORIZE_BASE: `${MOCK_BASE}/login/oauth/authorize`,
    GITHUB_OAUTH_TOKEN_BASE: `${MOCK_BASE}/login/oauth/access_token`,
    GITHUB_API_BASE: `${MOCK_BASE}/api`,
    GITHUB_CODELOAD_BASE: `${MOCK_BASE}/codeload`,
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

let browser = null;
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

  const preConnection = await (await fetch(`${BASE}/api/github/connection`)).json();
  check(
    "unconfigured personal state is honest and OAuth config is exposed",
    preConnection.oauth?.configured === true &&
      preConnection.connection?.connected === false &&
      preConnection.serverIntegration?.configured === false,
    JSON.stringify(preConnection),
  );
  const preRepos = await fetch(`${BASE}/api/github/repos`);
  check("repo API refuses before personal connection", preRepos.status === 409);

  const startRes = await fetch(`${BASE}/api/github/oauth/start`, { redirect: "manual" });
  const authorizeLocation = String(startRes.headers.get("location") || "");
  const stateSetCookie = String(startRes.headers.get("set-cookie") || "");
  const stateCookieMatch = stateSetCookie.match(/aether_github_oauth_state=([^;]+)/);
  const stateValue = stateCookieMatch ? decodeURIComponent(stateCookieMatch[1]) : "";
  check(
    "OAuth start redirects with signed state and a path-scoped HttpOnly cookie",
    startRes.status === 302 &&
      authorizeLocation.startsWith(`${MOCK_BASE}/login/oauth/authorize?`) &&
      authorizeLocation.includes("client_id=mock-client") &&
      authorizeLocation.includes("allow_signup=true") &&
      stateValue.length > 20 &&
      stateSetCookie.includes("HttpOnly") &&
      stateSetCookie.includes("SameSite=Lax") &&
      stateSetCookie.includes("Path=/api/github/oauth"),
    JSON.stringify({ status: startRes.status, authorizeLocation, stateSetCookie }),
  );
  const stateCookieHeader = `aether_github_oauth_state=${encodeURIComponent(stateValue)}`;
  const tamperedRes = await fetch(
    `${BASE}/api/github/oauth/callback?code=mock-code&state=${encodeURIComponent(`${stateValue}x`)}`,
    { redirect: "manual", headers: { cookie: stateCookieHeader } },
  );
  check(
    "callback rejects a tampered state and clears the state cookie",
    tamperedRes.status === 302 &&
      String(tamperedRes.headers.get("location") || "").includes("github=invalid_state") &&
      String(tamperedRes.headers.get("set-cookie") || "").includes("Max-Age=0"),
  );
  const missingCookieRes = await fetch(
    `${BASE}/api/github/oauth/callback?code=mock-code&state=${encodeURIComponent(stateValue)}`,
    { redirect: "manual" },
  );
  check(
    "callback requires the state cookie bound to the signed state",
    missingCookieRes.status === 302 &&
      String(missingCookieRes.headers.get("location") || "").includes("github=invalid_state"),
  );
  const deniedRes = await fetch(
    `${BASE}/api/github/oauth/callback?error=access_denied&state=${encodeURIComponent(stateValue)}`,
    { redirect: "manual", headers: { cookie: stateCookieHeader } },
  );
  const deniedConnection = await (await fetch(`${BASE}/api/github/connection`)).json();
  check(
    "access_denied redirects honestly and grants no connection",
    deniedRes.status === 302 &&
      String(deniedRes.headers.get("location") || "").includes("github=denied") &&
      String(deniedRes.headers.get("location") || "").includes("reason=access_denied") &&
      mockState.exchangeCalls === 0 &&
      deniedConnection.connection?.connected === false,
  );

  browser = await launchBrowser({
    port: CDP_PORT,
    profile: path.join(TMP, "chrome"),
    width: 1440,
    height: 900,
  });

  await browser.navigate(`${BASE}/admin/github`);
  await browser.waitFor(
    `location.pathname === '/admin/github' && !!document.querySelector('#admin-github [data-github-action="connect"]') && document.querySelector('#admin-github')?.textContent.includes('Bağlanmayıb')`,
    20000,
    "unconnected GitHub account card",
  );
  check(
    "GitHub page shows connect action when OAuth is configured",
    (await browser.evaluate(`!!document.querySelector('#admin-github [data-github-action="connect"]')`)) === true,
  );
  check(
    "repo picker is not rendered before connection",
    (await browser.evaluate(`!document.querySelector('#github-repo-picker')`)) === true,
  );

  // Full browser OAuth flow: start -> mock authorize -> callback -> admin page.
  await browser.navigate(`${BASE}/api/github/oauth/start`);
  await browser.waitFor(
    `location.pathname === '/admin/github' && !!document.querySelector('#admin-github [data-github-action="disconnect"]') && document.querySelector('#admin-github')?.textContent.includes('@octo-tester')`,
    25000,
    "connected GitHub account after OAuth callback",
  );
  await browser.waitFor(
    `document.querySelectorAll('#github-repo-results .github-repo-card').length === 3`,
    15000,
    "initial repository list",
  );
  await browser.screenshot(path.join(SCREENS, "v03-github-connected-desktop.png"));
  const oauthResult = await browser.evaluate(`({ search: location.search, text: document.getElementById('admin-github')?.textContent?.slice(0, 600) || '' })`);
  check(
    "OAuth callback exchanges code, fetches user and clears query notice",
    mockState.exchangeCalls === 1 &&
      mockState.userCalls === 1 &&
      oauthResult.search === "" &&
      oauthResult.text.includes("Scope-lar: read:user"),
    JSON.stringify({ exchangeCalls: mockState.exchangeCalls, userCalls: mockState.userCalls, oauthResult }),
  );
  check(
    "connected card exposes safe avatar and disconnect action",
    (await browser.evaluate(`(() => { const img = document.querySelector('.github-account-avatar'); return !!document.querySelector('[data-github-action="disconnect"]') && img && img.getAttribute('src').startsWith('https://avatars.githubusercontent.com/'); })()`)) === true,
  );
  const connectionFile = path.join(dataDir, "github-connections.json");
  const rawConnection = fs.readFileSync(connectionFile, "utf8");
  check(
    "personal token is stored encrypted and never exposed to the browser",
    !rawConnection.includes(MOCK_TOKEN) &&
      rawConnection.includes('"tokenCipher": "aeg1:') &&
      !(await browser.evaluate(`document.documentElement.innerHTML.includes(${JSON.stringify(MOCK_TOKEN)})`)),
  );

  const initialRepoUi = await browser.evaluate(`(() => {
    const text = document.getElementById('github-repo-results')?.textContent || '';
    const cards = [...document.querySelectorAll('#github-repo-results .github-repo-card')];
    const imported = cards.find((c) => c.textContent.includes('acme/demo'));
    const privateCard = cards.find((c) => c.textContent.includes('private-tool'));
    return {
      summary: text,
      cardCount: cards.length,
      importedHasButton: !!imported?.querySelector('[data-github-repo-import]'),
      importedText: imported?.textContent || '',
      privateText: privateCard?.textContent || '',
      importButtons: document.querySelectorAll('#github-repo-results [data-github-repo-import]').length,
    };
  })()`);
  check(
    "repo list shows real counts, imported flag and private visibility",
    initialRepoUi.cardCount === 3 &&
      initialRepoUi.summary.includes("Yükləndi: 3 repo") &&
      initialRepoUi.summary.includes("1 artıq layihədədir") &&
      initialRepoUi.summary.includes("1 şəxsi") &&
      initialRepoUi.importedText.includes("Artıq layihədədir") &&
      !initialRepoUi.importedHasButton &&
      initialRepoUi.importButtons === 2 &&
      initialRepoUi.privateText.includes("Şəxsi"),
    JSON.stringify(initialRepoUi),
  );

  await browser.evaluate(`(() => {
    const input = document.getElementById('github-repo-search');
    input.value = 'site';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const filtered = await browser.evaluate(`(() => ({
    count: document.querySelectorAll('#github-repo-results .github-repo-card').length,
    text: document.getElementById('github-repo-results')?.textContent || '',
  }))()`);
  check(
    "client filter narrows loaded repositories without fake data",
    filtered.count === 1 && filtered.text.includes("octo-tester/public-site") && filtered.text.includes("Filtr nəticəsi: 1"),
    JSON.stringify(filtered),
  );

  await browser.evaluate(`document.querySelector('[data-github-action="repo-search"]').click()`);
  await browser.waitFor(
    `document.getElementById('github-repo-results')?.textContent.includes('GitHub axtarışı: 1 nəticə') && document.querySelectorAll('#github-repo-results .github-repo-card').length === 1`,
    15000,
    "GitHub search results",
  );
  check(
    "server-backed GitHub repo search normalizes and reports total",
    (await browser.evaluate(`document.getElementById('github-repo-results').textContent.includes('octo-tester/public-site')`)) === true,
  );

  await browser.evaluate(`(() => {
    const input = document.getElementById('github-repo-search');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-github-action="repo-search"]').click();
  })()`);
  await browser.waitFor(
    `document.querySelectorAll('#github-repo-results .github-repo-card').length === 3 && !!document.querySelector('[data-github-action="repo-more"]')`,
    15000,
    "cleared search with next page action",
  );
  await browser.evaluate(`document.querySelector('[data-github-action="repo-more"]').click()`);
  await browser.waitFor(
    `document.querySelectorAll('#github-repo-results .github-repo-card').length === 4 && document.getElementById('github-repo-results').textContent.includes('second-page') && !document.querySelector('[data-github-action="repo-more"]')`,
    15000,
    "next repository page merged",
  );
  check(
    "pagination appends page 2 and marks no further pages",
    mockState.repoCalls === 3 &&
      (await browser.evaluate(`document.getElementById('github-repo-results').textContent.includes('Yükləndi: 4 repo')`)) === true,
    JSON.stringify({
      repoCalls: mockState.repoCalls,
      text: await browser.evaluate(`document.getElementById('github-repo-results')?.textContent || ''`),
    }),
  );

  // Start the visual import wizard from the private repo card.
  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll('[data-github-repo-import]')].find((b) => b.dataset.githubRepoImport === 'octo-tester/private-tool');
    btn.click();
  })()`);
  await browser.waitFor(
    `!!document.getElementById('github-import-wizard') && document.querySelectorAll('#github-wizard-branch option').length === 2 && document.querySelectorAll('.github-wizard-step').length === 4`,
    15000,
    "wizard step 2 with branches",
  );
  check(
    "wizard opens at config step with real branches and default branch selected",
    mockState.branchCalls >= 1 &&
      (await browser.evaluate(`(() => ({
        step: document.querySelector('.github-wizard-step.active')?.textContent || '',
        branch: document.getElementById('github-wizard-branch')?.value,
        options: [...document.querySelectorAll('#github-wizard-branch option')].map((o) => o.textContent),
        name: document.getElementById('github-wizard-name')?.value,
        nextDisabled: document.getElementById('github-wizard-next')?.disabled,
      }))()`).then((w) => w.branch === "main" && w.options.some((x) => x.includes("main")) && w.options.some((x) => x.includes("qorunur")) && w.name === "private-tool" && w.nextDisabled === false) === true),
  );

  await browser.evaluate(`(() => {
    const name = document.getElementById('github-wizard-name');
    name.value = 'Şəxsi Alət';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const branch = document.getElementById('github-wizard-branch');
    branch.value = 'release';
    branch.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await browser.waitFor(
    `document.querySelector('.github-wizard-step.active')?.textContent.includes('konfiqurasiyası')`,
    5000,
    "config step remains active after branch change",
  );
  await browser.evaluate(`document.getElementById('github-wizard-next').click()`);
  await browser.waitFor(
    `document.querySelector('.github-wizard-step.active')?.textContent.includes('Komanda') && !!document.querySelector('[data-github-wizard-user="dev-1"]')`,
    15000,
    "wizard team step with real users",
  );
  await browser.evaluate(`(() => {
    const cb = document.querySelector('[data-github-wizard-user="dev-1"]');
    cb.click();
    const paths = document.getElementById('github-wizard-paths');
    paths.value = '**\\nsrc/**';
    paths.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  check(
    "team selection stores real user and permission paths",
    (await browser.evaluate(`document.getElementById('github-wizard-team-count')?.textContent`)) === "Seçildi: 1",
  );
  await browser.evaluate(`document.querySelector('.github-import-wizard [data-github-action="wizard-next"]').click()`);
  await browser.waitFor(
    `document.querySelector('.github-wizard-step.active')?.textContent.includes('Yoxlama') && document.querySelector('.github-import-wizard')?.textContent.includes('Şəxsi Alət') && document.querySelector('.github-import-wizard')?.textContent.includes('dev')`,
    10000,
    "wizard review step",
  );
  await browser.screenshot(path.join(SCREENS, "v03-github-import-wizard-review.png"));
  await browser.evaluate(`document.querySelector('[data-github-action="wizard-create"]').click()`);
  await browser.waitFor(
    `document.querySelector('.github-import-wizard')?.textContent.includes('Layihə yaradıldı') && document.querySelector('.github-import-wizard')?.textContent.includes('Layihəyə bax')`,
    25000,
    "wizard project creation success",
  );
  const createdProjects = JSON.parse(fs.readFileSync(path.join(dataDir, "projects.json"), "utf8"));
  const imported = createdProjects.find((p) => p.owner === "octo-tester" && p.repo === "private-tool");
  const permissions = fs.existsSync(path.join(dataDir, "permissions.json"))
    ? JSON.parse(fs.readFileSync(path.join(dataDir, "permissions.json"), "utf8"))
    : [];
  const devPerm = imported ? permissions.find((p) => p.projectId === imported.id && p.userId === "dev-1") : null;
  check(
    "wizard created project with selected branch and downloaded snapshot using personal read fallback",
    Boolean(imported) &&
      imported.name === "Şəxsi Alət" &&
      imported.defaultBranch === "release" &&
      imported.baseSha === "1111222233334444555566667777888899990000" &&
      fs.existsSync(path.join(TMP, "repos", imported.id, "base", "README.md")) &&
      mockState.codeloadCalls === 1 &&
      mockState.codeloadAuth === true,
    JSON.stringify({ imported, codeloadCalls: mockState.codeloadCalls, codeloadAuth: mockState.codeloadAuth }),
  );
  check(
    "wizard applied real permission entries for selected team members",
    Boolean(devPerm) &&
      Array.isArray(devPerm.paths) &&
      devPerm.paths.includes("**") &&
      devPerm.paths.includes("src/**"),
    JSON.stringify(devPerm),
  );
  check(
    "created repo card becomes imported in admin page",
    (await browser.evaluate(`(() => { const cards = [...document.querySelectorAll('#github-repo-results .github-repo-card')]; const card = cards.find((c) => c.textContent.includes('octo-tester/private-tool')); return !!card && card.textContent.includes('Artıq layihədədir') && !card.querySelector('[data-github-repo-import]'); })()`)) === true,
  );
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await browser.sleep(250);
  const mobileLayout = await browser.evaluate(
    `({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })`,
  );
  await browser.screenshot(path.join(SCREENS, "v03-github-connected-mobile.png"));
  check(
    "GitHub admin page does not overflow horizontally at 390px",
    mobileLayout.scrollWidth <= mobileLayout.innerWidth + 1,
    JSON.stringify(mobileLayout),
  );
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const audit = fs.existsSync(path.join(dataDir, "audit.json"))
    ? JSON.parse(fs.readFileSync(path.join(dataDir, "audit.json"), "utf8"))
    : [];
  const actions = Array.isArray(audit) ? audit.map((e) => e.action) : [];
  check(
    "audit records connect, project create and permission writes without token leakage",
    actions.includes("github.connect") &&
      actions.includes("project.create") &&
      !JSON.stringify(audit).includes(MOCK_TOKEN),
    JSON.stringify(actions),
  );

  mockState.mode = "rate_limit";
  const rateLimited = await fetch(`${BASE}/api/github/repos`);
  const rateBody = await rateLimited.json();
  mockState.mode = "invalid_token";
  const invalidToken = await fetch(`${BASE}/api/github/repos`);
  const invalidBody = await invalidToken.json();
  mockState.mode = "normal";
  check(
    "repo API maps GitHub rate limits and invalid tokens without logging the user out",
    rateLimited.status === 429 &&
      rateBody.code === "GITHUB_RATE_LIMIT" &&
      invalidToken.status === 409 &&
      invalidBody.code === "GITHUB_TOKEN_INVALID" &&
      (await (await fetch(`${BASE}/api/github/connection`)).json()).connection?.connected === true,
    JSON.stringify({ rate: [rateLimited.status, rateBody], invalid: [invalidToken.status, invalidBody] }),
  );

  await browser.evaluate(`(() => {
    window.confirm = () => true;
    document.querySelector('[data-github-action="disconnect"]')?.click();
  })()`);
  await browser.waitFor(
    `document.getElementById('admin-github')?.textContent.includes('Bağlanmayıb') && !document.querySelector('#github-repo-picker')`,
    15000,
    "disconnected GitHub state",
  );
  const postConnection = await (await fetch(`${BASE}/api/github/connection`)).json();
  const postRepos = await fetch(`${BASE}/api/github/repos`);
  check(
    "disconnect removes stored connection and revokes repo access",
    postConnection.connection?.connected === false &&
      postRepos.status === 409 &&
      !fs.readFileSync(connectionFile, "utf8").includes(MOCK_TOKEN),
  );
  check("browser reported no runtime errors", browser.errors.length === 0, browser.errors.join(" | "));
} catch (err) {
  failures.push(`uncaught: ${err.message}`);
  console.error(err);
} finally {
  try {
    if (browser) await browser.close();
  } catch {}
  try {
    server.kill();
  } catch {}
  try {
    mockServer.close();
  } catch {}
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
}

console.log(`\ngithub-connect-ui: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
process.exit(0);
