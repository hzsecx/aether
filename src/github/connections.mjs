import fs from "node:fs";
import path from "node:path";

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeScopes(scopes) {
  if (Array.isArray(scopes)) {
    return scopes.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim());
  }
  if (typeof scopes === "string") {
    return scopes.split(/\s+/).filter(Boolean);
  }
  return [];
}

export function createGitHubConnectionStore({
  file,
  vault,
  now = () => Date.now(),
  purpose = "github-personal-token",
} = {}) {
  if (!nonEmptyString(file)) {
    throw new Error("createGitHubConnectionStore requires a file path");
  }
  const targetPath = path.resolve(file);
  let records = {};

  try {
    if (fs.existsSync(targetPath)) {
      const raw = fs.readFileSync(targetPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        records = parsed;
      }
    }
  } catch {
    records = {};
  }

  function persist() {
    const dir = path.dirname(targetPath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // Directory creation failures surface when writing below.
    }
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), "utf8");
    fs.renameSync(tmpPath, targetPath);
  }

  function getUserRecord(userId) {
    if (!nonEmptyString(userId)) return null;
    const record = records[userId];
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return null;
    }
    return record;
  }

  function getPublic(userId) {
    const record = getUserRecord(userId);
    if (!record) return { connected: false };
    if (
      !nonEmptyString(record.login) ||
      !nonEmptyString(record.tokenCipher)
    ) {
      return { connected: false };
    }
    return {
      connected: true,
      githubUserId: record.githubUserId ?? null,
      login: record.login,
      avatarUrl: typeof record.avatarUrl === "string" ? record.avatarUrl : null,
      name: typeof record.name === "string" ? record.name : null,
      scopes: normalizeScopes(record.scopes),
      connectedAt: record.connectedAt ?? null,
      updatedAt: record.updatedAt ?? null,
    };
  }

  function getToken(userId) {
    const record = getUserRecord(userId);
    if (!record || !nonEmptyString(record.tokenCipher)) return null;
    if (!vault || typeof vault.decrypt !== "function") return null;
    try {
      const result = vault.decrypt(record.tokenCipher, { purpose });
      if (result && typeof result.plaintext === "string" && result.plaintext) {
        return result.plaintext;
      }
      return null;
    } catch {
      return null;
    }
  }

  function connect(userId, input = {}) {
    if (!nonEmptyString(userId)) {
      throw new Error("connect requires a non-empty userId");
    }
    const { githubUserId = null, login, avatarUrl = null, name = null, token, scopes } = input || {};
    if (!nonEmptyString(login)) {
      throw new Error("connect requires a non-empty GitHub login");
    }
    if (!nonEmptyString(token)) {
      throw new Error("connect requires a non-empty GitHub access token");
    }
    if (!vault || typeof vault.encrypt !== "function") {
      throw new Error("Encryption vault is not configured");
    }
    const cipher = vault.encrypt(token, { purpose });
    if (typeof cipher !== "string" || !cipher) {
      throw new Error("Vault encryption did not return a ciphertext string");
    }
    const timestamp = now();
    const existing = getUserRecord(userId);
    records[userId] = {
      githubUserId: githubUserId ?? null,
      login: login.trim(),
      avatarUrl: typeof avatarUrl === "string" ? avatarUrl : null,
      name: typeof name === "string" ? name : null,
      scopes: normalizeScopes(scopes),
      tokenCipher: cipher,
      connectedAt: existing?.connectedAt ?? timestamp,
      updatedAt: timestamp,
    };
    persist();
    return getPublic(userId);
  }

  function disconnect(userId) {
    if (!nonEmptyString(userId)) return false;
    const existed = Boolean(getUserRecord(userId));
    if (!existed) return false;
    delete records[userId];
    persist();
    return true;
  }

  function listConnectedUserIds() {
    return Object.keys(records).filter((userId) => getPublic(userId).connected);
  }

  return {
    getPublic,
    getToken,
    connect,
    disconnect,
    listConnectedUserIds,
  };
}
