import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  resolveGitHubOAuthConfig,
  createOAuthState,
  verifyOAuthState,
  buildGitHubAuthorizeUrl,
  exchangeGitHubCode,
  fetchGitHubUser,
  normalizeGitHubRepository,
  repoListFromGitHubApi,
} from "../src/github/oauth.mjs";
import { createGitHubConnectionStore } from "../src/github/connections.mjs";
import { createSecretVault } from "../src/auth/secret-vault.mjs";

const results = [];
function check(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.then(
        () => results.push({ name, ok: true }),
        (err) => results.push({ name, ok: false, err }),
      );
    }
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, err });
  }
  return Promise.resolve();
}

function makeVault() {
  const key = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
  return {
    encrypt(plaintext) {
      const iv = Buffer.alloc(12, 7);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
    },
    decrypt(ciphertext) {
      const parts = String(ciphertext).split(":");
      if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad ciphertext");
      const iv = Buffer.from(parts[1], "base64");
      const tag = Buffer.from(parts[2], "base64");
      const data = Buffer.from(parts[3], "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(data), decipher.final()]);
      return { plaintext: plain.toString("utf8") };
    },
  };
}

const SECRET = "test-state-secret-abcdef";
const config = resolveGitHubOAuthConfig({
  GITHUB_OAUTH_CLIENT_ID: "cid-123",
  GITHUB_OAUTH_CLIENT_SECRET: "csecret-xyz",
  GITHUB_OAUTH_REDIRECT_URI: "https://aether.example/auth/github/callback",
});

const checks = [];

checks.push(
  check("config: configured with env", () => {
    assert.equal(config.configured, true);
    assert.equal(config.clientId, "cid-123");
    assert.equal(config.clientSecret, "csecret-xyz");
    assert.equal(config.authorizeBase, "https://github.com/login/oauth/authorize");
    assert.equal(config.tokenBase, "https://github.com/login/oauth/access_token");
    assert.equal(config.apiBase, "https://api.github.com");
    assert.equal(config.redirectUri, "https://aether.example/auth/github/callback");
    assert.equal(config.scopes, "read:user read:org repo");
  }),
);

checks.push(
  check("config: unconfigured never invents secrets", () => {
    const cfg = resolveGitHubOAuthConfig({});
    assert.equal(cfg.configured, false);
    assert.equal(cfg.clientId, "");
    assert.equal(cfg.clientSecret, "");
    assert.equal(cfg.redirectUri, null);
    const cfg2 = resolveGitHubOAuthConfig({
      GITHUB_OAUTH_CLIENT_ID: "only-id",
    });
    assert.equal(cfg2.configured, false);
  }),
);

checks.push(
  check("state: roundtrip valid", () => {
    const now = 1_700_000_000_000;
    const { state, payload } = createOAuthState({
      userId: "u1",
      returnTo: "/admin/github?tab=repos",
      now,
      secret: SECRET,
    });
    assert.equal(payload.v, 1);
    assert.equal(payload.userId, "u1");
    assert.equal(payload.returnTo, "/admin/github?tab=repos");
    assert.equal(payload.exp - payload.iat, 10 * 60 * 1000);
    assert.equal(payload.nonce.length, 32);
    const verified = verifyOAuthState({ state, secret: SECRET, now: now + 1000 });
    assert.deepEqual(verified, payload);
    assert.equal(
      verifyOAuthState({ state, secret: SECRET, now: now + 10 * 60 * 1000 }),
      null,
    );
  }),
);

checks.push(
  check("state: tamper/wrong secret/expired/relabeled rejected", () => {
    const now = 1_700_000_000_000;
    const { state } = createOAuthState({ userId: "u2", now, secret: SECRET });
    const [data, sig] = state.split(".");
    const flipped = sig[0] === "A" ? "B" + sig.slice(1) : "A" + sig.slice(1);
    assert.equal(verifyOAuthState({ state: `${data}.${flipped}`, secret: SECRET, now }), null);
    assert.equal(verifyOAuthState({ state, secret: "wrong-secret", now }), null);
    assert.equal(verifyOAuthState({ state: "not-a-state", secret: SECRET, now }), null);
    assert.equal(verifyOAuthState({ state: "", secret: SECRET, now }), null);
    assert.equal(verifyOAuthState({ state, secret: SECRET, now: now + 11 * 60 * 1000 }), null);
    const forged = Buffer.from(
      JSON.stringify({ v: 1, userId: "u2", returnTo: "//evil.example", iat: now, exp: now + 60000, nonce: "x" }),
    ).toString("base64url");
    const forgedSig = crypto.createHmac("sha256", SECRET).update(forged).digest("base64url");
    assert.equal(verifyOAuthState({ state: `${forged}.${forgedSig}`, secret: SECRET, now }), null);
  }),
);

checks.push(
  check("state: unsafe returnTo rejected", () => {
    const bad = ["//evil.example", "https://evil.example", "/ok\\bad", "/x\r\nSet-Cookie: a=b", "relative/path"];
    for (const returnTo of bad) {
      assert.throws(() =>
        createOAuthState({ userId: "u3", returnTo, secret: SECRET }),
      );
      assert.equal(verifyOAuthState({ state: "x.y", secret: SECRET }), null);
    }
    const ok = createOAuthState({ userId: "u3", returnTo: "/dashboard", secret: SECRET });
    assert.equal(verifyOAuthState({ state: ok.state, secret: SECRET }).returnTo, "/dashboard");
  }),
);

checks.push(
  check("authorize URL encoding", () => {
    const state = "abc.def";
    const url = buildGitHubAuthorizeUrl({
      config: { ...config, scopes: "read:user repo" },
      state,
      redirectUri: "https://aether.example/auth/github/callback?x=1",
    });
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(parsed.searchParams.get("client_id"), "cid-123");
    assert.equal(parsed.searchParams.get("redirect_uri"), "https://aether.example/auth/github/callback?x=1");
    assert.equal(parsed.searchParams.get("scope"), "read:user repo");
    assert.equal(parsed.searchParams.get("state"), "abc.def");
    assert.equal(parsed.searchParams.get("allow_signup"), "true");
    assert.throws(() => buildGitHubAuthorizeUrl({ config: resolveGitHubOAuthConfig({}), state }));
    assert.throws(() =>
      buildGitHubAuthorizeUrl({ config: { ...config, redirectUri: null }, state }),
    );
  }),
);

checks.push(
  check("exchange code: success and error with secret redaction", async () => {
    let seen = null;
    const okFetch = async (url, init) => {
      seen = { url, init };
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: "gho_tok", token_type: "bearer", scope: "repo" }),
      };
    };
    const okRes = await exchangeGitHubCode({ config, code: "code123", fetchImpl: okFetch });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.token, "gho_tok");
    assert.equal(okRes.tokenType, "bearer");
    assert.equal(okRes.scope, "repo");
    assert.equal(seen.url, config.tokenBase);
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers["User-Agent"], "Aether");
    assert.equal(seen.init.headers.Accept, "application/json");
    const body = JSON.parse(seen.init.body);
    assert.equal(body.client_secret, "csecret-xyz");
    assert.equal(body.code, "code123");
    assert.equal(body.redirect_uri, config.redirectUri);

    const errFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        error: "bad_verification_code",
        error_description: "bad code csecret-xyz",
      }),
    });
    const errRes = await exchangeGitHubCode({ config, code: "code123", fetchImpl: errFetch });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.token, null);
    assert.ok(errRes.error.includes("bad code"));
    assert.ok(!errRes.error.includes("csecret-xyz"));

    const httpErr = await exchangeGitHubCode({
      config,
      code: "code123",
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ message: "boom" }) }),
    });
    assert.equal(httpErr.ok, false);
    assert.ok(!httpErr.error.includes("csecret-xyz"));
  }),
);

checks.push(
  check("fetch user: success and rejection", async () => {
    let seenHeaders = null;
    const res = await fetchGitHubUser({
      config,
      token: "gho_tok",
      fetchImpl: async (url, init) => {
        seenHeaders = init.headers;
        assert.equal(url, `${config.apiBase}/user`);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 42, login: "octocat", avatar_url: "https://x/a.png", name: "Cat" }),
        };
      },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.user, { id: 42, login: "octocat", avatarUrl: "https://x/a.png", name: "Cat" });
    assert.equal(seenHeaders.Authorization, "Bearer gho_tok");
    assert.equal(seenHeaders["X-GitHub-Api-Version"], "2022-11-28");

    const missing = await fetchGitHubUser({ config, token: "" });
    assert.equal(missing.ok, false);
    const unauthorized = await fetchGitHubUser({
      config,
      token: "bad-tok",
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: "Bad credentials" }) }),
    });
    assert.equal(unauthorized.ok, false);
    assert.equal(unauthorized.status, 401);
  }),
);

checks.push(
  check("normalize repo: imported flag case-insensitive and invalid null", () => {
    const raw = {
      id: 7,
      full_name: "Acme/Widgets",
      name: "Widgets",
      owner: { login: "Acme", avatar_url: "https://x/avatar.png" },
      description: "desc",
      private: false,
      language: "JavaScript",
      updated_at: "2026-01-01T00:00:00Z",
      default_branch: "main",
      archived: false,
      html_url: "https://github.com/Acme/Widgets",
    };
    const notImported = normalizeGitHubRepository(raw, new Set(["acme/other"]));
    assert.equal(notImported.imported, false);
    assert.equal(notImported.fullName, "Acme/Widgets");
    assert.equal(notImported.owner, "Acme");
    assert.equal(notImported.visibility, "public");
    assert.equal(notImported.avatarUrl, "https://x/avatar.png");
    const imported = normalizeGitHubRepository(raw, new Set(["acme/widgets"]));
    assert.equal(imported.imported, true);
    assert.equal(normalizeGitHubRepository(null), null);
    assert.equal(normalizeGitHubRepository({}), null);
    const list = repoListFromGitHubApi({ items: [raw, { junk: true }] }, new Set(["ACME/WIDGETS"]));
    assert.equal(list.length, 1);
    assert.equal(list[0].imported, true);
    assert.equal(repoListFromGitHubApi([raw]).length, 1);
  }),
);

checks.push(
  check("store: connect/public/token/encrypted-at-rest/disconnect", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-gh-"));
    const file = path.join(dir, "connections.json");
    fs.writeFileSync(file, "not-json{{{", "utf8");
    const vault = makeVault();
    const store = createGitHubConnectionStore({ file, vault, now: () => 12345 });
    assert.deepEqual(store.getPublic("nobody"), { connected: false });
    assert.equal(store.getToken("nobody"), null);

    const pub = store.connect("u1", {
      githubUserId: 42,
      login: "octocat",
      avatarUrl: "https://x/a.png",
      name: "Cat",
      token: "gho_secret_token_123",
      scopes: "read:user repo",
    });
    assert.equal(pub.connected, true);
    assert.equal(pub.login, "octocat");
    assert.equal(pub.githubUserId, 42);
    assert.deepEqual(pub.scopes, ["read:user", "repo"]);
    assert.equal("token" in pub, false);
    assert.equal("tokenCipher" in pub, false);
    assert.equal(JSON.stringify(pub).includes("gho_secret_token_123"), false);

    const onDisk = fs.readFileSync(file, "utf8");
    assert.ok(!onDisk.includes("gho_secret_token_123"));
    assert.ok(onDisk.includes("tokenCipher"));
    assert.equal(store.getToken("u1"), "gho_secret_token_123");
    assert.deepEqual(store.listConnectedUserIds(), ["u1"]);

    assert.throws(() => store.connect("u2", { login: "", token: "t" }));
    assert.throws(() => store.connect("u2", { login: "x", token: "" }));

    assert.equal(store.disconnect("u1"), true);
    assert.equal(store.disconnect("u1"), false);
    assert.deepEqual(store.getPublic("u1"), { connected: false });
    assert.equal(store.getToken("u1"), null);
  }),
);

checks.push(
  check("store: corrupt JSON tolerance and missing vault behavior", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-gh2-"));
    const file = path.join(dir, "connections.json");
    fs.writeFileSync(file, "{bad", "utf8");
    const store = createGitHubConnectionStore({ file, vault: null });
    assert.deepEqual(store.getPublic("any"), { connected: false });
    assert.equal(store.getToken("any"), null);
    assert.throws(() => store.connect("u1", { login: "l", token: "t" }), /vault/i);
    const freshFile = path.join(dir, "missing.json");
    const store2 = createGitHubConnectionStore({ file: freshFile, vault: makeVault() });
    assert.deepEqual(store2.getPublic("x"), { connected: false });
  }),
);

checks.push(
  check("store: decrypt failure yields null token", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-gh3-"));
    const file = path.join(dir, "connections.json");
    const vault = makeVault();
    const store = createGitHubConnectionStore({ file, vault });
    store.connect("u9", { login: "l", token: "tok" });
    const broken = createGitHubConnectionStore({
      file,
      vault: { encrypt: vault.encrypt, decrypt() { throw new Error("bad key"); } },
    });
    assert.equal(broken.getToken("u9"), null);
    assert.equal(broken.getPublic("u9").connected, true);
  }),
);

checks.push(
  check("store: real vault encrypts with github purpose and blocks cross-purpose ciphertext", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-gh-purpose-"));
    const file = path.join(dir, "connections.json");
    const vault = createSecretVault({
      env: { AETHER_ENCRYPTION_KEY: "ab".repeat(32) },
      production: false,
    });
    const store = createGitHubConnectionStore({ file, vault });
    store.connect("u1", { login: "octo", token: "gho_purpose_secret", scopes: "repo" });
    assert.equal(store.getToken("u1"), "gho_purpose_secret");
    const mfaCipher = vault.encrypt("mfa-secret");
    assert.throws(
      () => vault.decrypt(mfaCipher, { purpose: "github-personal-token" }),
      /authentication failed/i,
    );
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.match(raw.u1.tokenCipher, /^aeg1:/);
    assert.equal(raw.u1.tokenCipher.includes("gho_purpose_secret"), false);
  }),
);

await Promise.all(checks);

let failed = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`PASS ${r.name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${r.name}`);
    console.log(r.err?.stack || r.err);
  }
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed > 0) process.exit(1);
