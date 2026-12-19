import crypto from "node:crypto";

const DEFAULT_RETURN_TO = "/admin/github";
const DEFAULT_SCOPES = "read:user read:org repo";
const STATE_VERSION = 1;
const MAX_IAT_SKEW_MS = 5 * 60 * 1000;
const EXCHANGE_TIMEOUT_MS = 15000;
const USER_AGENT = "Aether";
const GITHUB_API_VERSION = "2022-11-28";

function trimSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function cleanEnvValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

function encodeBase64Url(input) {
  return Buffer.from(input).toString("base64url");
}

export function resolveGitHubOAuthConfig(env = process.env) {
  const source = env || {};
  const clientId = cleanEnvValue(source.GITHUB_OAUTH_CLIENT_ID);
  const clientSecret = cleanEnvValue(source.GITHUB_OAUTH_CLIENT_SECRET);
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    authorizeBase: trimSlash(
      source.GITHUB_OAUTH_AUTHORIZE_BASE ||
        "https://github.com/login/oauth/authorize",
    ),
    tokenBase: trimSlash(
      source.GITHUB_OAUTH_TOKEN_BASE ||
        "https://github.com/login/oauth/access_token",
    ),
    apiBase: trimSlash(source.GITHUB_API_BASE || "https://api.github.com"),
    redirectUri:
      String(source.GITHUB_OAUTH_REDIRECT_URI || "").trim() || null,
    scopes: String(source.GITHUB_OAUTH_SCOPES || DEFAULT_SCOPES).trim(),
  };
}

export function isSafeReturnTo(value) {
  if (typeof value !== "string") return false;
  if (!value || value.length > 2048) return false;
  if (!value.startsWith("/")) return false;
  if (value.startsWith("//")) return false;
  if (value.includes("\\")) return false;
  if (/[\r\n]/.test(value)) return false;
  // Reject any scheme-like prefix and encoded backslash/CRLF tricks.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  if (/%0d|%0a|%5c/i.test(value)) return false;
  return true;
}

function normalizeReturnTo(returnTo) {
  if (returnTo === undefined || returnTo === null || returnTo === "") {
    return DEFAULT_RETURN_TO;
  }
  if (!isSafeReturnTo(returnTo)) {
    throw new Error("Invalid returnTo: must be a safe local path starting with /");
  }
  return returnTo;
}

function signStateData(data, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
}

export function createOAuthState({
  userId,
  returnTo,
  ttlMs = 10 * 60 * 1000,
  now = Date.now(),
  secret,
} = {}) {
  if (typeof userId !== "string" || !userId.trim()) {
    throw new Error("createOAuthState requires a non-empty userId");
  }
  if (typeof secret !== "string" || !secret) {
    throw new Error("createOAuthState requires a non-empty secret");
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("createOAuthState requires a positive ttlMs");
  }
  if (!Number.isFinite(now)) {
    throw new Error("createOAuthState requires a numeric now");
  }
  const safeReturnTo = normalizeReturnTo(returnTo);
  const payload = {
    v: STATE_VERSION,
    userId: userId.trim(),
    returnTo: safeReturnTo,
    iat: now,
    exp: now + ttlMs,
    nonce: crypto.randomBytes(16).toString("hex"),
  };
  const data = encodeBase64Url(JSON.stringify(payload));
  const signature = signStateData(data, secret);
  return { state: `${data}.${signature}`, payload };
}

export function verifyOAuthState({ state, secret, now = Date.now() } = {}) {
  try {
    if (typeof state !== "string" || typeof secret !== "string" || !secret) {
      return null;
    }
    if (!Number.isFinite(now)) return null;
    const parts = state.split(".");
    if (parts.length !== 2) return null;
    const [data, signature] = parts;
    if (!data || !signature) return null;

    const expected = signStateData(data, secret);
    const providedBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expected);
    if (providedBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

    let payload;
    try {
      payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (!payload || typeof payload !== "object") return null;
    if (payload.v !== STATE_VERSION) return null;
    if (typeof payload.userId !== "string" || !payload.userId) return null;
    if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) {
      return null;
    }
    if (!(payload.exp > now)) return null;
    if (payload.iat > now + MAX_IAT_SKEW_MS) return null;
    if (!(payload.exp > payload.iat)) return null;
    if (!isSafeReturnTo(payload.returnTo)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function buildGitHubAuthorizeUrl({ config, state, redirectUri } = {}) {
  if (!config || !config.configured || !config.clientId) {
    throw new Error("GitHub OAuth is not configured (missing client id or secret)");
  }
  if (typeof state !== "string" || !state) {
    throw new Error("buildGitHubAuthorizeUrl requires a state value");
  }
  const resolvedRedirect = redirectUri || config.redirectUri;
  if (!resolvedRedirect) {
    throw new Error("GitHub OAuth redirect URI is not configured");
  }
  const base = trimSlash(config.authorizeBase);
  if (!base) {
    throw new Error("GitHub OAuth authorize base URL is not configured");
  }
  const url = new URL(base);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", resolvedRedirect);
  url.searchParams.set("scope", config.scopes || DEFAULT_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("allow_signup", "true");
  return url.toString();
}

function redactSecrets(text, secrets) {
  let out = String(text || "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out;
}

export async function exchangeGitHubCode({
  config,
  code,
  redirectUri,
  fetchImpl = fetch,
} = {}) {
  const fail = (error) => ({
    ok: false,
    token: null,
    tokenType: null,
    scope: null,
    error: redactSecrets(error, [config?.clientSecret]),
  });

  if (!config || !config.configured || !config.clientId || !config.clientSecret) {
    return fail("GitHub OAuth is not configured");
  }
  if (typeof code !== "string" || !code.trim()) {
    return fail("Missing GitHub OAuth authorization code");
  }
  const resolvedRedirect = redirectUri || config.redirectUri;
  if (!resolvedRedirect) {
    return fail("GitHub OAuth redirect URI is not configured");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXCHANGE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(config.tokenBase, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: resolvedRedirect,
      }),
      signal: controller.signal,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const detail =
        (data && (data.error_description || data.error)) ||
        `GitHub token exchange failed (HTTP ${response.status})`;
      return fail(redactSecrets(detail, [data?.access_token]));
    }
    if (!data || typeof data !== "object") {
      return fail("GitHub token exchange returned an invalid response");
    }
    if (data.error) {
      return fail(
        redactSecrets(
          data.error_description || data.error,
          [data.access_token],
        ),
      );
    }
    if (typeof data.access_token !== "string" || !data.access_token) {
      return fail("GitHub token exchange returned no access token");
    }
    return {
      ok: true,
      token: data.access_token,
      tokenType: typeof data.token_type === "string" ? data.token_type : "bearer",
      scope: typeof data.scope === "string" ? data.scope : "",
      error: null,
    };
  } catch (error) {
    const message =
      error && error.name === "AbortError"
        ? "GitHub token exchange timed out"
        : `GitHub token exchange failed: ${error?.message || "network error"}`;
    return fail(message);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGitHubUser({
  config,
  token,
  fetchImpl = fetch,
} = {}) {
  if (!config || !config.apiBase) {
    return { ok: false, user: null, status: 0, error: "GitHub API is not configured" };
  }
  if (typeof token !== "string" || !token.trim()) {
    return { ok: false, user: null, status: 0, error: "Missing GitHub access token" };
  }
  try {
    const response = await fetchImpl(`${trimSlash(config.apiBase)}/user`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
      },
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const detail =
        (data && typeof data.message === "string" && data.message) ||
        `GitHub user request failed (HTTP ${response.status})`;
      return {
        ok: false,
        user: null,
        status: response.status,
        error: redactSecrets(detail, [token]),
      };
    }
    if (!data || typeof data !== "object" || typeof data.login !== "string") {
      return {
        ok: false,
        user: null,
        status: response.status,
        error: "GitHub user response was invalid",
      };
    }
    return {
      ok: true,
      user: {
        id: data.id ?? null,
        login: data.login,
        avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : null,
        name: typeof data.name === "string" ? data.name : null,
      },
      status: response.status,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      user: null,
      status: 0,
      error: redactSecrets(
        `GitHub user request failed: ${error?.message || "network error"}`,
        [token],
      ),
    };
  }
}

function makeImportedLookup(importedSet) {
  const set = new Set();
  if (importedSet instanceof Set) {
    for (const value of importedSet) {
      if (typeof value === "string") set.add(value.toLowerCase());
    }
  } else if (Array.isArray(importedSet)) {
    for (const value of importedSet) {
      if (typeof value === "string") set.add(value.toLowerCase());
    }
  }
  return set;
}

export function normalizeGitHubRepository(repo, importedSet = new Set()) {
  if (!repo || typeof repo !== "object" || Array.isArray(repo)) return null;
  const owner =
    typeof repo.owner === "string"
      ? repo.owner
      : repo.owner && typeof repo.owner === "object"
        ? repo.owner.login
        : "";
  const fullName =
    typeof repo.full_name === "string" && repo.full_name
      ? repo.full_name
      : owner && typeof repo.name === "string" && repo.name
        ? `${owner}/${repo.name}`
        : "";
  if (!fullName || !fullName.includes("/")) return null;
  const name =
    typeof repo.name === "string" && repo.name
      ? repo.name
      : fullName.split("/").pop();
  const resolvedOwner = owner || fullName.split("/")[0];
  if (!name || !resolvedOwner) return null;

  const isPrivate = Boolean(repo.private);
  const visibility =
    typeof repo.visibility === "string" && repo.visibility
      ? repo.visibility
      : isPrivate
        ? "private"
        : "public";

  const importedLookup = makeImportedLookup(importedSet);
  const avatarUrl =
    repo.owner && typeof repo.owner === "object" &&
    typeof repo.owner.avatar_url === "string"
      ? repo.owner.avatar_url
      : null;

  const normalized = {
    id: repo.id ?? null,
    fullName,
    name,
    owner: resolvedOwner,
    description: typeof repo.description === "string" ? repo.description : null,
    private: isPrivate,
    visibility,
    language: typeof repo.language === "string" ? repo.language : null,
    updatedAt: typeof repo.updated_at === "string" ? repo.updated_at : null,
    defaultBranch:
      typeof repo.default_branch === "string" ? repo.default_branch : null,
    archived: Boolean(repo.archived),
    htmlUrl: typeof repo.html_url === "string" ? repo.html_url : null,
    imported: importedLookup.has(fullName.toLowerCase()),
  };
  if (avatarUrl) normalized.avatarUrl = avatarUrl;
  return normalized;
}

export function repoListFromGitHubApi(payload, importedSet = new Set()) {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray(payload.items)
      ? payload.items
      : [];
  return items
    .map((repo) => normalizeGitHubRepository(repo, importedSet))
    .filter(Boolean);
}
