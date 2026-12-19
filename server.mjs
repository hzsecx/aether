import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTerminalRuntime } from "./terminal-runtime.mjs";
import {
  IGNORED_DIRS,
  createFilesystemPolicy,
  normalizeRelPath,
  resolveFsPath,
  validateAclPattern,
} from "./src/security/filesystem-policy.mjs";
import { buildRuntimeEnv } from "./src/runtime/env-policy.mjs";
import { assertRuntimePolicy, getRuntimePolicy } from "./src/runtime/runtime-policy.mjs";
import { clientIp, requestProto } from "./src/security/proxy-trust.mjs";
import { createCsrfPolicy, isCsrfStrictConfigured } from "./src/security/csrf.mjs";
import { createAcpManager } from "./src/runtime/acp-manager.mjs";
import { createSecretVault } from "./src/auth/secret-vault.mjs";
import { createDeliveryTracker, deriveDeliveryId } from "./src/gateway/webhook-dedup.mjs";
import {
  createEventHistory,
  formatSseFrame,
  isSseEventAllowed,
} from "./src/gateway/sse-events.mjs";
import { createBudgetReservations } from "./src/gateway/budget-reservations.mjs";
import { createContainerDriver } from "./src/runtime/container-driver.mjs";
import {
  consumeRecoveryCode,
  countUnusedRecoveryCodes,
  generateRecoveryCodes,
  hashRecoveryCodes,
} from "./src/auth/recovery-codes.mjs";
import { isAdminMfaBlocked, isAdminMfaGuardedRequest, isAdminMfaRequired } from "./src/auth/admin-mfa.mjs";
import { runValidationPreflight, verifyValidationReportHash } from "./src/validation/preflight.mjs";
import {
  dummyPasswordCheck,
  hashPassword,
  passwordHashNeedsUpgrade,
  resolvePasswordHashing,
  verifyPassword,
} from "./src/auth/passwords.mjs";
import { base32Decode, base32Encode, otpauthUri, verifyTotp } from "./src/auth/totp.mjs";
import { appendAuditEntry, migrateAuditChain, verifyAuditChain } from "./src/audit/audit-chain.mjs";
import {
  appendAuditCheckpoint,
  readAuditCheckpoints,
  resolveAuditAnchorKey,
  verifyAuditCheckpoints,
} from "./src/audit/audit-checkpoints.mjs";
import {
  computeApprovalSignature,
  isApprovalExpired,
  resolveApprovalSigningKey,
  resolveApprovalTtlMs,
  verifyApprovalSignature,
} from "./src/validation/approval-signature.mjs";
import { buildLiveness, buildReadiness, checkWritableDir, summarizeReadiness } from "./src/runtime/health.mjs";
import {
  buildGitHubAuthorizeUrl,
  createOAuthState,
  exchangeGitHubCode,
  fetchGitHubUser,
  repoListFromGitHubApi,
  resolveGitHubOAuthConfig,
  verifyOAuthState,
} from "./src/github/oauth.mjs";
import { createGitHubConnectionStore } from "./src/github/connections.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const passwordHashingConfig = resolvePasswordHashing(process.env);
if (passwordHashingConfig.mode === "scrypt" && isProductionMode()) {
  console.warn(
    "Aether: Argon2id password hashing is unavailable in this Node.js runtime; falling back to scrypt (set AETHER_PASSWORD_HASHING=argon2id to fail closed).",
  );
}
const PUBLIC_DIR = path.join(__dirname, "public");
const MULTI_USER = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_MULTI_USER || "").trim());
const DATA_DIR = path.resolve(process.env.AETHER_DATA_DIR || path.join(__dirname, "data"));
const META_FILE = path.join(DATA_DIR, "sessions.json");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const GITHUB_API_BASE = (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
const GITHUB_CODELOAD_BASE = (process.env.GITHUB_CODELOAD_BASE || "https://codeload.github.com").replace(/\/+$/, "");
const GITHUB_APP_ID = String(process.env.GITHUB_APP_ID || "").trim();
const GITHUB_APP_INSTALLATION_ID = String(process.env.GITHUB_APP_INSTALLATION_ID || "").trim();
const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || "";
const terminalRuntime = createTerminalRuntime({ env: process.env });
const WORKSPACE = path.resolve(process.env.AETHER_CWD || __dirname);
const JCODE_BIN = process.env.JCODE_BINARY || "jcode";
const JCODE_HOME = process.env.JCODE_HOME || path.join(os.homedir(), ".jcode");
const JCODE_SESSIONS_DIR = path.join(JCODE_HOME, "sessions");

fs.mkdirSync(DATA_DIR, { recursive: true });
const secretVault = createSecretVault({
  env: process.env,
  production: isProductionMode(),
  dataDir: DATA_DIR,
});
const webhookDeliveries = createDeliveryTracker({
  file: path.join(DATA_DIR, "webhook-deliveries.json"),
});
const csrfPolicy = createCsrfPolicy({
  multiUser: MULTI_USER,
  strict: isCsrfStrictConfigured(process.env),
  production: isProductionMode(),
});

/** @type {{id:string,title:string,cwd:string,createdAt:number,updatedAt:number}[]} */
let sessionsMeta = [];
try {
  sessionsMeta = JSON.parse(fs.readFileSync(META_FILE, "utf8"));
} catch {
  sessionsMeta = [];
}
function saveMeta() {
  fs.writeFileSync(META_FILE, JSON.stringify(sessionsMeta, null, 2));
}
function touchSession(id, patch = {}) {
  let meta = sessionsMeta.find((s) => s.id === id);
  if (!meta) {
    meta = { id, title: `Session ${id.slice(-6)}`, cwd: WORKSPACE, createdAt: Date.now(), updatedAt: Date.now() };
    sessionsMeta.unshift(meta);
  }
  Object.assign(meta, patch, { updatedAt: Date.now() });
  saveMeta();
  return meta;
}

// ---------------------------------------------------------------------------
// Workspaces: folder browser, recent list, GitHub zip cloning, reveal
// ---------------------------------------------------------------------------
const WORKSPACES_DIR = path.resolve(expandHome(process.env.AETHER_WORKSPACES_DIR || "~/jcode-workspaces"));
const RECENT_WORKSPACES_FILE = path.join(DATA_DIR, "workspaces.json");
const MAX_RECENT_WORKSPACES = 8;
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MAX_EXTRACT_BYTES = 512 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_SSE_CLIENTS_PER_USER = 5;
const MAX_SSE_BUFFER_BYTES = 2 * 1024 * 1024;
const PROMPT_RESERVATION_TOKENS = (() => {
  const value = Number(process.env.AETHER_PROMPT_RESERVATION_TOKENS);
  if (!Number.isFinite(value) || value <= 0) return 1000;
  return Math.min(100_000_000, Math.round(value));
})();
const PROMPT_RESERVATION_TTL_MS = (() => {
  const value = Number(process.env.AETHER_PROMPT_RESERVATION_TTL_MS);
  if (!Number.isFinite(value) || value <= 0) return 30 * 60 * 1000;
  return Math.max(1000, Math.round(value));
})();
const budgetReservations = createBudgetReservations({ ttlMs: PROMPT_RESERVATION_TTL_MS });
const ALLOWED_WORKSPACE_ROOTS = (process.env.AETHER_WORKSPACE_ROOTS || "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => path.resolve(expandHome(entry)));

function expandHome(value) {
  const s = String(value ?? "");
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(os.homedir(), s.slice(2));
  return s;
}

function normalizeForCompare(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInside(child, parent) {
  const c = normalizeForCompare(child);
  const p = normalizeForCompare(parent);
  if (c === p) return true;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(prefix);
}

function isAllowedWorkspacePath(absPath) {
  if (!ALLOWED_WORKSPACE_ROOTS.length) return true;
  return ALLOWED_WORKSPACE_ROOTS.some((root) => isPathInside(absPath, root));
}

function workspaceRoots() {
  const roots = [];
  const seen = new Set();
  const add = (name, p) => {
    if (!p) return;
    const abs = path.resolve(p);
    const key = normalizeForCompare(abs);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push({ name, path: abs });
  };
  add("Home", os.homedir());
  add("Workspace", WORKSPACE);
  add("Workspaces", WORKSPACES_DIR);
  if (process.platform === "win32") {
    for (let i = 65; i <= 90; i++) {
      const drive = `${String.fromCharCode(i)}:\\`;
      try {
        if (fs.existsSync(drive)) add(drive, drive);
      } catch {
        /* ignore unavailable drives */
      }
    }
  }
  return roots;
}

function loadRecentWorkspaces() {
  try {
    const parsed = JSON.parse(fs.readFileSync(RECENT_WORKSPACES_FILE, "utf8"));
    if (Array.isArray(parsed)) {
      return parsed
        .filter((entry) => entry && typeof entry.path === "string" && entry.path)
        .map((entry) => ({
          path: entry.path,
          name: typeof entry.name === "string" && entry.name ? entry.name : path.basename(entry.path) || entry.path,
          lastOpenedAt: Number(entry.lastOpenedAt) || 0,
        }))
        .slice(0, MAX_RECENT_WORKSPACES);
    }
  } catch {
    /* no recent workspaces yet */
  }
  return [];
}

let recentWorkspaces = loadRecentWorkspaces();

function saveRecentWorkspaces() {
  try {
    fs.writeFileSync(RECENT_WORKSPACES_FILE, JSON.stringify(recentWorkspaces, null, 2));
  } catch (err) {
    console.error(`Could not save recent workspaces: ${err.message}`);
  }
}

function recordWorkspace(dir) {
  const abs = path.resolve(expandHome(dir));
  const key = normalizeForCompare(abs);
  const name = path.basename(abs) || abs;
  recentWorkspaces = recentWorkspaces.filter((entry) => normalizeForCompare(entry.path) !== key);
  recentWorkspaces.unshift({ path: abs, name, lastOpenedAt: Date.now() });
  if (recentWorkspaces.length > MAX_RECENT_WORKSPACES) {
    recentWorkspaces = recentWorkspaces.slice(0, MAX_RECENT_WORKSPACES);
  }
  saveRecentWorkspaces();
  return abs;
}

function workspaceError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function validateWorkspaceDir(raw, { label = "path" } = {}) {
  if (typeof raw !== "string" || !raw.trim()) throw workspaceError(400, `Missing ${label}`);
  const abs = path.resolve(expandHome(raw.trim()));
  if (!isAllowedWorkspacePath(abs)) throw workspaceError(403, "Folder is outside allowed workspace roots");
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw workspaceError(404, `Folder not found: ${abs}`);
  }
  if (!stat.isDirectory()) throw workspaceError(400, `Not a directory: ${abs}`);
  return abs;
}

function sanitizeFolderName(name) {
  let value = String(name || "")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^\.+/, "");
  if (!value || value === "." || value === "..") value = "repo";
  return value;
}

function parseGitHubRepo(input) {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || /[\s;&|`$<>"'{}()\\]/.test(raw)) return null;
  let candidate = raw;
  const sshMatch = raw.match(/^git@github\.com:(.+)$/i);
  if (sshMatch) {
    candidate = sshMatch[1];
  } else {
    const urlMatch = raw.match(/^https?:\/\/(?:www\.)?github\.com\/(.+)$/i);
    if (urlMatch) {
      candidate = urlMatch[1];
    } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^git@/i.test(raw) || raw.includes("@")) {
      return null;
    } else if (/^(?:www\.)?github\.com\//i.test(raw)) {
      candidate = raw.replace(/^(?:www\.)?github\.com\//i, "");
    }
  }
  candidate = candidate.split(/[?#]/)[0].replace(/\/+$/, "");
  const segments = candidate.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  let [owner, repo] = segments;
  if (repo.toLowerCase().endsWith(".git")) repo = repo.slice(0, -4);
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(repo) || repo === "." || repo === "..") return null;
  return { owner, repo, slug: `${owner}/${repo}` };
}

function normalizeBranch(raw) {
  if (raw == null) return "";
  if (typeof raw !== "string") throw workspaceError(400, "Invalid branch name");
  const branch = raw.trim();
  if (!branch) return "";
  if (branch.length > 250 || /[\s\x00-\x1f]/.test(branch)) throw workspaceError(400, "Invalid branch name");
  return branch;
}

async function downloadZipBuffer(url, onProgress, tokenOverride) {
  const headers = { "user-agent": "Aether" };
  const token = tokenOverride !== undefined ? tokenOverride : process.env.GITHUB_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) {
    let detail = "";
    try {
      const text = (await response.text()).trim();
      if (text) detail = `: ${text.replace(/\s+/g, " ").slice(0, 120)}`;
    } catch {
      /* ignore body read failure */
    }
    throw new Error(`GitHub download failed (${response.status} ${response.statusText || "error"})${detail}`);
  }
  const totalHeader = response.headers.get("content-length");
  const total = totalHeader && /^\d+$/.test(totalHeader) ? Number(totalHeader) : null;
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error("Repository download exceeds 256 MB limit");
    onProgress?.(buf.length, total);
    return buf;
  }
  const chunks = [];
  let received = 0;
  let lastReportAt = 0;
  let lastReportBytes = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk);
    received += buf.length;
    if (received > MAX_DOWNLOAD_BYTES) throw new Error("Repository download exceeds 256 MB limit");
    chunks.push(buf);
    const now = Date.now();
    if (now - lastReportAt >= 200 || received - lastReportBytes >= 1024 * 1024) {
      lastReportAt = now;
      lastReportBytes = received;
      onProgress?.(received, total);
    }
  }
  if (received !== lastReportBytes || !lastReportAt) onProgress?.(received, total);
  return Buffer.concat(chunks);
}

function extractZipBuffer(zipBuf, destDir, onProgress) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) throw new Error("Downloaded file is not a valid zip archive");
  let eocd = -1;
  const minPos = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Downloaded file is not a valid zip archive");
  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  const cdSize = zipBuf.readUInt32LE(eocd + 12);
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || totalEntries === 0xffff) throw new Error("Zip64 archives are not supported");
  if (cdOffset + cdSize > zipBuf.length) throw new Error("Corrupt zip archive");

  const entries = [];
  let off = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (off + 46 > zipBuf.length || zipBuf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error("Corrupt zip central directory");
    }
    const flags = zipBuf.readUInt16LE(off + 8);
    const method = zipBuf.readUInt16LE(off + 10);
    const compSize = zipBuf.readUInt32LE(off + 20);
    const uncompSize = zipBuf.readUInt32LE(off + 24);
    const nameLen = zipBuf.readUInt16LE(off + 28);
    const extraLen = zipBuf.readUInt16LE(off + 30);
    const commentLen = zipBuf.readUInt16LE(off + 32);
    const localOffset = zipBuf.readUInt32LE(off + 42);
    if (flags & 0x1) throw new Error("Encrypted zip entries are not supported");
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("Zip64 archives are not supported");
    }
    const rawName = zipBuf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    off += 46 + nameLen + extraLen + commentLen;
    if (!rawName || rawName.includes("\0")) throw new Error("Unsafe zip entry path");
    const normalized = rawName.replace(/\\/g, "/");
    if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
      throw new Error(`Unsafe zip entry path: ${rawName}`);
    }
    const parts = [];
    for (const segment of normalized.split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === "..") throw new Error(`Unsafe zip entry path: ${rawName}`);
      parts.push(segment);
    }
    const isDir = normalized.endsWith("/") || parts.length === 0;
    entries.push({ rawName, parts, isDir, method, compSize, uncompSize, localOffset });
  }

  const firstLevel = new Set(entries.filter((entry) => entry.parts.length > 0).map((entry) => entry.parts[0]));
  const stripWrapper = firstLevel.size === 1 && entries.some((entry) => entry.parts.length > 1);
  const destRoot = path.resolve(destDir);
  let files = 0;
  let totalBytes = 0;
  let processed = 0;
  const total = entries.length;

  for (const entry of entries) {
    processed++;
    let relParts = entry.parts;
    if (stripWrapper && relParts.length > 0) relParts = relParts.slice(1);
    if (!relParts.length) {
      onProgress?.(processed, total);
      continue;
    }
    const destPath = path.resolve(destRoot, ...relParts);
    if (destPath !== destRoot && !isPathInside(destPath, destRoot)) {
      throw new Error(`Zip entry escapes target folder: ${entry.rawName}`);
    }
    if (entry.isDir) {
      fs.mkdirSync(destPath, { recursive: true });
      onProgress?.(processed, total);
      continue;
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const lh = entry.localOffset;
    if (lh + 30 > zipBuf.length || zipBuf.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`Corrupt zip entry: ${entry.rawName}`);
    }
    const lNameLen = zipBuf.readUInt16LE(lh + 26);
    const lExtraLen = zipBuf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + entry.compSize;
    if (dataEnd > zipBuf.length) throw new Error(`Truncated zip entry: ${entry.rawName}`);
    if (entry.uncompSize > MAX_ZIP_ENTRY_BYTES || entry.compSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`Zip entry too large: ${entry.rawName}`);
    }
    const compressed = zipBuf.subarray(dataStart, dataEnd);
    let data;
    if (entry.compSize === 0) data = Buffer.alloc(0);
    else if (entry.method === 0) data = compressed;
    else if (entry.method === 8) {
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      } catch (err) {
        if (err?.code === "ERR_BUFFER_TOO_LARGE") throw new Error(`Zip entry too large: ${entry.rawName}`);
        throw err;
      }
    } else throw new Error(`Unsupported zip compression method ${entry.method}`);
    totalBytes += data.length;
    if (totalBytes > MAX_EXTRACT_BYTES) throw new Error("Extracted content exceeds 512 MB limit");
    fs.writeFileSync(destPath, data);
    files++;
    onProgress?.(processed, total);
  }
  return files;
}

async function createSessionForCwd(cwd, extraMeta = {}) {
  const isolated = MULTI_USER && Boolean(extraMeta.ownerId);
  const result = await rpc(
    "session/new",
    { cwd, mcpServers: [] },
    { cwd, ownerId: extraMeta.ownerId || null, isolated },
  );
  rememberModelOptions(result.configOptions || []);
  const configOptions = withCachedModelOptions(
    await applyPreferredModel(result.sessionId, result.configOptions || [], { force: true }),
  );
  const metaPatch = { cwd, title: `Session ${result.sessionId.slice(-6)}`, ...extraMeta };
  const jcodeHome = acpManager.homeForSession(result.sessionId);
  if (jcodeHome) metaPatch.jcodeHome = jcodeHome;
  const meta = touchSession(result.sessionId, metaPatch);
  return { sessionId: result.sessionId, configOptions, models: result.models, meta };
}

// Preferred model for new sessions (and legacy sessions still on the daemon
// default). Defaults to the OpenCode Go DeepSeek route configured on this host.
const DEFAULT_MODEL = process.env.AETHER_DEFAULT_MODEL ?? "deepseek-v4.1-flash";
const sessionModels = new Map();
const MODEL_CACHE_FILE = path.join(DATA_DIR, "model-options.json");
let cachedModelOptions = [];
try {
  const parsed = JSON.parse(fs.readFileSync(MODEL_CACHE_FILE, "utf8"));
  if (Array.isArray(parsed)) cachedModelOptions = parsed;
} catch {
  cachedModelOptions = [];
}
function rememberModelOptions(configOptions) {
  const opt = (configOptions || []).find((o) => o.id === "model");
  const options = opt?.options;
  if (!Array.isArray(options) || options.length <= cachedModelOptions.length) return;
  cachedModelOptions = options.map((o) => ({ value: o.value, name: o.name || o.value }));
  try {
    fs.writeFileSync(MODEL_CACHE_FILE, JSON.stringify(cachedModelOptions));
  } catch {
    /* cache is best-effort */
  }
}
function withCachedModelOptions(configOptions) {
  if (!cachedModelOptions.length) return configOptions || [];
  return (configOptions || []).map((o) => {
    if (o.id !== "model") return o;
    if ((o.options?.length || 0) >= cachedModelOptions.length) return o;
    const merged = [...(o.options || [])];
    for (const opt of cachedModelOptions) {
      if (!merged.some((x) => x.value === opt.value)) merged.push(opt);
    }
    return { ...o, options: merged };
  });
}

function isOpenAiModelName(model) {
  return typeof model === "string" && /^(gpt-|chatgpt-|o\d)/i.test(model);
}

function modelFromOptions(configOptions) {
  return (configOptions || []).find((o) => o.id === "model")?.currentValue;
}

function ensureModelOption(configOptions, model) {
  const list = Array.isArray(configOptions) ? [...configOptions] : [];
  const idx = list.findIndex((o) => o.id === "model");
  if (idx < 0 || !model) return list;
  const opt = { ...list[idx], options: Array.isArray(list[idx].options) ? [...list[idx].options] : [] };
  if (!opt.options.some((o) => o.value === model)) {
    opt.options.unshift({ value: model, name: `${model} (preferred)` });
  }
  list[idx] = opt;
  return list;
}

// ---------------------------------------------------------------------------
// Jcode session history (the same JSON the Jcode TUI renders from)
// ---------------------------------------------------------------------------
const TOOL_TITLES = {
  bash: "Running shell command",
  read: "Reading file",
  write: "Writing file",
  edit: "Editing files",
  multiedit: "Editing files",
  patch: "Editing files",
  apply_patch: "Editing files",
  replace: "Editing files",
  agentgrep: "Searching workspace",
  grep: "Searching workspace",
  glob: "Searching workspace",
  ls: "Searching workspace",
  webfetch: "Fetching web content",
  websearch: "Fetching web content",
  todo: "Updating plan",
  bg: "Managing background tasks",
  skill_manage: "Loading skill",
  swarm: "Coordinating agents",
  codemode: "Running script",
};
const TOOL_KINDS = {
  read: "read",
  write: "edit",
  edit: "edit",
  multiedit: "edit",
  patch: "edit",
  apply_patch: "edit",
  replace: "edit",
  bash: "execute",
  bg: "execute",
  selfdev: "execute",
  codemode: "execute",
  agentgrep: "search",
  grep: "search",
  glob: "search",
  ls: "search",
  session_search: "search",
  conversation_search: "search",
  webfetch: "fetch",
  websearch: "fetch",
  codesearch: "fetch",
  browser: "fetch",
  skill_manage: "read",
  todo: "think",
};

function toolTitle(name) {
  return TOOL_TITLES[name] || String(name || "Tool").replace(/_/g, " ");
}
function toolKind(name) {
  return TOOL_KINDS[name] || "other";
}
function toolResultText(part) {
  if (typeof part.content === "string") return part.content;
  if (Array.isArray(part.content)) {
    return part.content
      .map((x) => (typeof x === "string" ? x : x?.text || x?.content || ""))
      .filter(Boolean)
      .join("\n");
  }
  return part.content == null ? "" : String(part.content);
}

const sessionFileCache = new Map();
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
function isValidSessionId(id) {
  return typeof id === "string" && SESSION_ID_RE.test(id);
}
function readJcodeSession(id) {
  if (!isValidSessionId(id)) return null;
  const meta = sessionsMeta.find((s) => s.id === id);
  const sessionsDir = meta?.jcodeHome ? path.join(meta.jcodeHome, "sessions") : JCODE_SESSIONS_DIR;
  const dirAbs = path.resolve(sessionsDir);
  const file = path.resolve(dirAbs, `${id}.json`);
  if (!file.startsWith(dirAbs + path.sep)) return null;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const cached = sessionFileCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    sessionFileCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    if (sessionFileCache.size > 40) sessionFileCache.delete(sessionFileCache.keys().next().value);
    return data;
  } catch {
    return null;
  }
}

function imageUrl(id, messageIndex, partIndex) {
  return `/api/sessions/${encodeURIComponent(id)}/image?m=${messageIndex}&p=${partIndex}`;
}

function readReasoningDisplayMode() {
  if (process.env.AETHER_SHOW_HISTORY_REASONING === "1") return "full";
  try {
    const text = fs.readFileSync(path.join(JCODE_HOME, "config.toml"), "utf8");
    const section = text.match(/\[display\]([\s\S]*?)(?=\n\[|$)/);
    const mode = section?.[1]?.match(/reasoning_display\s*=\s*"([^"]+)"/)?.[1];
    return (mode || "current").toLowerCase();
  } catch {
    return "current";
  }
}

function autoPokeSummary(message) {
  let trimmed = String(message || "").trim();
  if (trimmed.startsWith("<system-reminder>") && trimmed.endsWith("</system-reminder>")) {
    trimmed = trimmed.slice("<system-reminder>".length, -"</system-reminder>".length).trim();
  }
  trimmed = trimmed.replace(/^Automated continuation from Jcode, not a message from the user\.\s*/i, "");
  if (/^You have \d+ incomplete todo/.test(trimmed) && trimmed.includes("\nActionable todos:")) {
    return "Auto-poking: incomplete todos...";
  }
  if (trimmed.startsWith("Review these related directions against the original user request")) {
    return "Following up on related directions...";
  }
  return null;
}

function isBackgroundTaskText(text, displayRole) {
  if (displayRole === "background_task") return true;
  const t = String(text || "").trimStart();
  return /^\*\*Background task(?:\*\*| started\*\*| progress\*\*| stalled\*\*| elapsed review\*\*)/.test(t);
}

function backgroundTaskInfo(text) {
  const trimmed = String(text || "").trim();
  const m = trimmed.match(/^\*\*(Background task[^*]*)\*\*\s*([\s\S]*)$/);
  if (m) return { title: m[1].trim(), text: m[2].trim() };
  return { title: "Background task", text: trimmed };
}

const IMAGE_LABEL_PREFIX = "[Attached image associated with the preceding tool result:";
function parseImageLabel(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith(IMAGE_LABEL_PREFIX)) return null;
  const inner = trimmed.slice(IMAGE_LABEL_PREFIX.length);
  const end = inner.lastIndexOf("]");
  return (end >= 0 ? inner.slice(0, end) : inner).trim();
}

/**
 * Convert a Jcode session transcript into the item list the Aether UI renders.
 * Mirrors Jcode's own grouping: assistant reasoning/text/tool parts stay in
 * order, tool results attach to their tool card, system reminders are hidden,
 * and background-task prompts become notices.
 */
function normalizeJcodeHistory(session) {
  const items = [];
  const toolById = new Map();
  let lastUsage = null;
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const includeReasoning = readReasoningDisplayMode() === "full";
  const replayErrors = (Array.isArray(session.replay_events) ? session.replay_events : [])
    .filter((ev) => ev && ev.event === "display_message" && ev.role === "error" && ev.content)
    .map((ev) => ({ ts: Date.parse(ev.timestamp) || 0, text: String(ev.content) }))
    .sort((a, b) => a.ts - b.ts);
  let replayIdx = 0;
  const flushReplayErrors = (untilTs) => {
    while (replayIdx < replayErrors.length && replayErrors[replayIdx].ts <= untilTs) {
      items.push({ type: "error", title: "Replay error", text: replayErrors[replayIdx].text.slice(0, 2000) });
      replayIdx++;
    }
  };
  for (let mi = 0; mi < messages.length; mi++) {
    const message = messages[mi];
    const parts = Array.isArray(message.content) ? message.content : [];
    flushReplayErrors(Date.parse(message.timestamp) || 0);
    if (message.token_usage) {
      const tu = message.token_usage;
      lastUsage = {
        inputTokens: Number(tu.input_tokens ?? tu.prompt_tokens ?? 0) || 0,
        outputTokens: Number(tu.output_tokens ?? 0) || 0,
        cachedReadTokens: Number(tu.cache_read_input_tokens ?? 0) || 0,
        cachedWriteTokens: Number(tu.cache_creation_input_tokens ?? 0) || 0,
        elapsedMs: Number(tu.request_elapsed_ms ?? 0) || 0,
      };
    }
    const displayRole = message.display_role || "";
    if (message.role === "user") {
      const userTextParts = [];
      const flushUser = () => {
        const text = userTextParts.join("").trim();
        userTextParts.length = 0;
        if (text) items.push({ type: "user", text });
      };
      for (let pi = 0; pi < parts.length; pi++) {
        const part = parts[pi];
        if (!part || typeof part !== "object") continue;
        if (part.type === "tool_result") {
          const text = toolResultText(part);
          const error = part.is_error ? text || "Tool failed" : "";
          const tool = toolById.get(part.tool_use_id);
          if (tool) {
            tool.status = part.is_error ? "failed" : "completed";
            tool.rawOutput = { output: text, error };
            tool.content = [{ type: "content", content: { type: "text", text } }];
            if (message.tool_duration_ms != null) tool.durationMs = Number(message.tool_duration_ms) || 0;
          } else {
            items.push({
              type: "tool",
              toolId: part.tool_use_id || `tool-${mi}-${pi}`,
              title: "Tool result",
              kind: "other",
              status: part.is_error ? "failed" : "completed",
              rawOutput: { output: text, error },
              content: [{ type: "content", content: { type: "text", text } }],
            });
          }
        } else if (part.type === "text") {
          const text = String(part.text || "");
          if (!text.trim()) continue;
          const trimmed = text.trimStart();
          const autoPoke = autoPokeSummary(trimmed);
          if (autoPoke) {
            items.push({ type: "notice", title: "Auto-poke", text: autoPoke });
            continue;
          }
          if (isBackgroundTaskText(trimmed, displayRole)) {
            const info = backgroundTaskInfo(trimmed);
            items.push({ type: "notice", title: info.title, text: info.text });
            continue;
          }
          if (displayRole === "system") continue;
          // Internal reminders and synthetic metadata match Jcode's renderer.
          if (trimmed.startsWith("<system-reminder>")) continue;
          const label = parseImageLabel(trimmed);
          if (label != null) {
            const img = [...items].reverse().find((item) => item.type === "image");
            if (img) {
              img.label = label;
              if (label) img.alt = label;
            }
            continue;
          }
          userTextParts.push(text);
        } else if (part.type === "image") {
          flushUser();
          items.push({
            type: "image",
            mediaType: part.media_type || "image/png",
            src: imageUrl(session.id, mi, pi),
            alt: "Attached image",
          });
        }
      }
      flushUser();
      continue;
    }
    if (message.role !== "assistant") continue;
    // Jcode renders reasoning before the answer even though providers persist
    // assistant turns as [text, reasoning, tool_use]. Buffer both and flush at
    // tool boundaries so the web transcript matches live streaming order.
    const reasoningParts = [];
    const textParts = [];
    const flushText = () => {
      const reasoning = reasoningParts.join("\n\n").trim();
      const answer = textParts.join("").trim();
      reasoningParts.length = 0;
      textParts.length = 0;
      if (reasoning && includeReasoning) items.push({ type: "thought", text: reasoning });
      if (answer) items.push({ type: "assistant", text: answer });
    };
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      if (!part || typeof part !== "object") continue;
      if (part.type === "reasoning") {
        const text = String(part.text || "");
        if (!text.trim() || !includeReasoning) continue;
        reasoningParts.push(text);
      } else if (part.type === "text") {
        const text = String(part.text || "");
        if (!text.trim()) continue;
        textParts.push(text);
      } else if (part.type === "tool_use") {
        flushText();
        const tool = {
          type: "tool",
          toolId: part.id || `tool-${mi}-${pi}`,
          toolName: part.name || "",
          title: toolTitle(part.name),
          kind: toolKind(part.name),
          status: "pending",
          rawInput: part.input,
        };
        items.push(tool);
        if (part.id) toolById.set(part.id, tool);
      } else if (part.type === "image") {
        flushText();
        items.push({
          type: "image",
          mediaType: part.media_type || "image/png",
          src: imageUrl(session.id, mi, pi),
          alt: "Generated image",
        });
      }
    }
    flushText();
  }
  flushReplayErrors(Number.POSITIVE_INFINITY);
  return {
    id: session.id,
    title: session.title || null,
    model: session.model || null,
    provider: session.provider_key || null,
    cwd: session.working_dir || null,
    createdAt: session.created_at ? Date.parse(session.created_at) : null,
    updatedAt: session.updated_at ? Date.parse(session.updated_at) : null,
    lastUsage,
    items,
  };
}

async function applyPreferredModel(sessionId, configOptions, { force = false } = {}) {
  if (!DEFAULT_MODEL) return configOptions || [];
  const current = modelFromOptions(configOptions);
  if (current === DEFAULT_MODEL) {
    sessionModels.set(sessionId, current);
    return ensureModelOption(configOptions, DEFAULT_MODEL);
  }
  // Leave an explicit non-OpenAI choice alone; switch new sessions, sessions
  // with no reported model, and sessions still on an OpenAI model.
  if (!force && current && !isOpenAiModelName(current)) {
    sessionModels.set(sessionId, current);
    return ensureModelOption(configOptions, DEFAULT_MODEL);
  }
  try {
    const result = await rpc("session/set_config_option", {
      sessionId,
      configId: "model",
      value: DEFAULT_MODEL,
    });
    sessionModels.set(sessionId, modelFromOptions(result?.configOptions) || DEFAULT_MODEL);
    return ensureModelOption(result?.configOptions || configOptions, DEFAULT_MODEL);
  } catch (err) {
    console.error(`Could not select preferred model ${DEFAULT_MODEL}: ${err.message}`);
    if (current) sessionModels.set(sessionId, current);
    return ensureModelOption(configOptions, DEFAULT_MODEL);
  }
}

// ---------------------------------------------------------------------------
// ACP process: jcode speaks JSON-RPC 2.0 (NDJSON) over stdin/stdout.
// ---------------------------------------------------------------------------
const sseClients = new Set();
const sseHistory = createEventHistory({ maxEntries: 500, maxBytes: 4 * 1024 * 1024 });
function broadcast(payload, options = {}) {
  const record = sseHistory.add(payload, options);
  const frame = formatSseFrame(record);
  const sessionId = payload && typeof payload.sessionId === "string" ? payload.sessionId : null;
  const sessionOwnerId = sessionId ? sessionsMeta.find((s) => s.id === sessionId)?.ownerId || null : null;
  for (const client of [...sseClients]) {
    let liveUser = client.user;
    if (MULTI_USER && client.user && client.user.id !== "local") {
      liveUser = users.find((u) => u.id === client.user.id) || null;
      if (!liveUser || liveUser.active === false) {
        try {
          client.res.end();
        } catch {
          /* ignore */
        }
        sseClients.delete(client);
        continue;
      }
    }
    if (
      !isSseEventAllowed({
        user: liveUser,
        payload,
        options: record.options,
        sessionOwnerId,
        multiUser: MULTI_USER,
      })
    ) {
      continue;
    }
    try {
      if (client.res.writableLength > MAX_SSE_BUFFER_BYTES) {
        client.res.end();
        sseClients.delete(client);
        continue;
      }
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
  return record.seq;
}

let childReady = false;
/** @type {Map<string, Set<{updates:any[]}>>} */
const loadCaptures = new Map();
let acpInfo = null;

const allowSelfDev = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_ALLOW_SELFDEV || "").trim());
const telemetryOptIn = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_JCODE_TELEMETRY || "").trim());
const acpManager = createAcpManager({
  jcodeBin: JCODE_BIN,
  workspace: WORKSPACE,
  dataDir: DATA_DIR,
  baseJcodeHome: JCODE_HOME,
  baseEnv: process.env,
  allowSelfDev,
  telemetryOptIn,
  containerDriver: getRuntimePolicy(process.env).isolation === "container" ? createContainerDriver({ env: process.env }) : null,
  onNotification: handleAcpNotification,
  onExit: handleAcpExit,
  onProtocolError: (err) => {
    if (process.env.AETHER_DEBUG) console.error(`[acp protocol] ${err.code || "error"}: ${err.message}`);
  },
});

function handleAcpNotification(runtime, msg) {
  if (msg.method === "session/update") {
    const { sessionId, update } = msg.params || {};
    const waiters = loadCaptures.get(sessionId);
    if (waiters?.size) {
      for (const cap of waiters) cap.updates.push(update);
      return;
    }
    if (update?.sessionUpdate === "session_info_update" && update.title) {
      touchSession(sessionId, { title: update.title });
    }
    if (update?.sessionUpdate === "usage_update" && update.size) {
      const meta = sessionsMeta.find((s) => s.id === sessionId);
      if (meta && meta.contextSize !== update.size) {
        meta.contextSize = update.size;
        saveMeta();
      }
    }
    broadcast({ type: "update", sessionId, update });
    return;
  }
  if (msg.method === "_jcode/server_event") {
    const { sessionId, event } = msg.params || {};
    if (sessionId && event) broadcast({ type: "server_event", sessionId, event });
    return;
  }
  if (msg.method && msg.id != null) {
    const requestSessionId =
      msg.params && typeof msg.params === "object" && typeof msg.params.sessionId === "string"
        ? msg.params.sessionId
        : null;
    const payload = { type: "agent_request", id: msg.id, method: msg.method, params: msg.params };
    if (requestSessionId) payload.sessionId = requestSessionId;
    broadcast(payload, requestSessionId ? {} : { adminOnly: true });
  }
}

function handleAcpExit({ isDefault, code, signal, error, runtimeId, ownerId, isolated }) {
  if (isDefault) childReady = false;
  const options = MULTI_USER && isolated && ownerId ? { userIds: [ownerId], includeAdmins: true } : {};
  broadcast({ type: "acp_exit", code, signal, error, runtimeId }, options);
}

function runtimeOptionsForSession(sessionId, extra = {}) {
  const meta = sessionsMeta.find((s) => s.id === sessionId);
  return {
    sessionId,
    cwd: extra.cwd || meta?.cwd || WORKSPACE,
    ownerId: extra.ownerId !== undefined ? extra.ownerId : meta?.ownerId || null,
    isolated: extra.isolated !== undefined ? extra.isolated : Boolean(meta?.jcodeHome),
    jcodeHome: extra.jcodeHome !== undefined ? extra.jcodeHome : meta?.jcodeHome || null,
  };
}

function rpc(method, params = {}, opts = {}) {
  const sessionId = opts.sessionId || params?.sessionId || null;
  const requestOpts = sessionId ? runtimeOptionsForSession(sessionId, opts) : { ...opts };
  return acpManager.request(method, params, requestOpts);
}

function notifyForSession(sessionId, method, params = {}) {
  return acpManager.notifySession(sessionId, method, params, runtimeOptionsForSession(sessionId));
}

async function boot() {
  assertRuntimePolicy({ multiUser: MULTI_USER });
  assertSecretVaultPolicy();
  const skipAcpBoot = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_SKIP_ACP_BOOT || "").trim());
  if (skipAcpBoot) {
    childReady = false;
    acpInfo = null;
    console.log("Aether: ACP boot skipped (AETHER_SKIP_ACP_BOOT=1).");
    broadcast({ type: "ready", agentInfo: undefined, workspace: MULTI_USER ? undefined : WORKSPACE });
    return;
  }
  const runtime = await acpManager.bootDefault();
  acpInfo = runtime.info;
  childReady = true;
  broadcast({
    type: "ready",
    agentInfo: acpInfo?.agentInfo,
    workspace: MULTI_USER ? undefined : WORKSPACE,
  });
}

function assertSecretVaultPolicy() {
  if (!isProductionMode()) return;
  const configuredByEnv = Boolean(
    String(process.env.AETHER_ENCRYPTION_KEY || "").trim() ||
      String(process.env.AETHER_ENCRYPTION_KEYS || "").trim() ||
      String(process.env.AETHER_ENCRYPTION_KEY_FILE || "").trim(),
  );
  const configError = secretVault.getError();
  if (configError && configuredByEnv) {
    throw new Error(`MFA secret encryption configuration is invalid: ${configError.message}`);
  }
  if (!secretVault.isConfigured() && users.some((u) => u && u.mfaEnabled === true && u.mfaSecret)) {
    throw new Error("MFA secrets exist but AETHER_ENCRYPTION_KEY is not configured");
  }
}

// ---------------------------------------------------------------------------
// Multi-user layer: users, web sessions, projects, ACL, workspaces, change
// requests, GitHub API push, audit. Legacy mode (AETHER_MULTI_USER unset)
// treats every request as the local admin pseudo-user.
// ---------------------------------------------------------------------------
const USERS_FILE = path.join(DATA_DIR, "users.json");
const WEB_SESSIONS_FILE = path.join(DATA_DIR, "web-sessions.json");
const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");
const PERMISSIONS_FILE = path.join(DATA_DIR, "permissions.json");
const USER_WORKSPACES_FILE = path.join(DATA_DIR, "user-workspaces.json");
const CHANGE_REQUESTS_FILE = path.join(DATA_DIR, "change-requests.json");
const CHANGE_REQUEST_SNAPSHOTS_DIR = path.join(DATA_DIR, "change-requests");
const AUDIT_FILE = path.join(DATA_DIR, "audit.json");
const EMERGENCY_FILE = path.join(DATA_DIR, "emergency.json");
const AUDIT_CHECKPOINT_FILE = process.env.AETHER_AUDIT_ANCHOR_FILE
  ? path.resolve(process.env.AETHER_AUDIT_ANCHOR_FILE.trim())
  : path.join(DATA_DIR, "audit-checkpoints.json");
const AUDIT_ANCHOR_KEY = resolveAuditAnchorKey(process.env);
const APPROVAL_SIGNING_KEY = resolveApprovalSigningKey(process.env);
const APPROVAL_TTL_MS = resolveApprovalTtlMs(process.env);
const HEALTH_TOKEN = String(process.env.AETHER_HEALTH_TOKEN || "").trim();
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const TASKS_FILE = path.join(DATA_DIR, "tasks.json");
const NOTIFICATIONS_FILE = path.join(DATA_DIR, "notifications.json");
const SECURITY_EVENTS_FILE = path.join(DATA_DIR, "security-events.json");
const USAGE_FILE = path.join(DATA_DIR, "usage.json");
const GITHUB_CONNECTIONS_FILE = path.join(DATA_DIR, "github-connections.json");
const WORKSPACES_META_DIR = path.join(DATA_DIR, "workspaces-meta");
const REPOS_DIR = path.resolve(process.env.AETHER_REPOS_DIR || path.join(DATA_DIR, "repos"));
const githubConnectionStore = createGitHubConnectionStore({
  file: GITHUB_CONNECTIONS_FILE,
  vault: secretVault,
});
const USER_WORKSPACES_DIR = path.resolve(
  process.env.AETHER_USER_WORKSPACES_DIR || path.join(WORKSPACES_DIR, "users"),
);
const ADMIN_USERNAME = process.env.AETHER_ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.AETHER_ADMIN_PASSWORD || "";
const SESSION_IDLE_MS = 30 * 60 * 1000;
const STEP_UP_TTL_MS = 5 * 60 * 1000;
const SESSION_ABS_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const AUTH_THROTTLE_MAX_ENTRIES = 5000;
const AUTH_THROTTLE_SWEEP_MS = 60 * 1000;
const loginAttempts = new Map();
const AUDIT_LIMIT = 5000;
const MAX_WORKSPACE_FILE_BYTES = 1024 * 1024;
const MAX_WORKSPACE_LIST_ENTRIES = 2000;
const TELEMETRY_LIMITS = {
  notifications: 500,
  securityEvents: 2000,
  audit: 5000,
  usage: 20000,
};
const THEME_VALUES = ["aether-dark", "aether-light", "midnight", "graphite", "emerald", "nord", "high-contrast"];
const SETTINGS_DEFAULTS = {
  theme: "aether-dark",
  accent: "iris",
  density: "comfortable",
  fontSize: 13,
  sidebarWidth: 264,
  inspectorWidth: 312,
  bottomPanelHeight: 220,
  wordWrap: true,
  reduceMotion: false,
  notificationsDesktop: false,
};
const SYSTEM_SETTINGS_DEFAULTS = { announcement: "", defaultTheme: "aether-dark", updatedAt: 0 };
const TASK_STATUSES = ["backlog", "todo", "in_progress", "review", "done", "cancelled"];
const TASK_PRIORITIES = ["low", "medium", "high", "urgent"];
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
const securityEventThrottle = new Map();
const mfaChallenges = new Map();

function pruneLoginAttempts(now = Date.now()) {
  for (const [key, list] of loginAttempts) {
    const fresh = (Array.isArray(list) ? list : []).filter(
      (stamp) => Number.isFinite(stamp) && now - stamp < LOGIN_WINDOW_MS,
    );
    if (fresh.length) loginAttempts.set(key, fresh);
    else loginAttempts.delete(key);
  }
  while (loginAttempts.size > AUTH_THROTTLE_MAX_ENTRIES) {
    const oldest = loginAttempts.keys().next().value;
    if (oldest === undefined) break;
    loginAttempts.delete(oldest);
  }
}

function pruneMfaChallenges(now = Date.now()) {
  for (const [key, challenge] of mfaChallenges) {
    if (!challenge || !(challenge.expiresAt > now)) mfaChallenges.delete(key);
  }
  while (mfaChallenges.size > AUTH_THROTTLE_MAX_ENTRIES) {
    const oldest = mfaChallenges.keys().next().value;
    if (oldest === undefined) break;
    mfaChallenges.delete(oldest);
  }
}

const authThrottleSweepTimer = setInterval(() => {
  pruneLoginAttempts();
  pruneMfaChallenges();
}, AUTH_THROTTLE_SWEEP_MS);
authThrottleSweepTimer.unref?.();

function readJsonFile(file, fallback) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX modes */
  }
}
function loadArray(file) {
  const parsed = readJsonFile(file, []);
  return Array.isArray(parsed) ? parsed : [];
}
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

let users = loadArray(USERS_FILE);
let webSessions = loadArray(WEB_SESSIONS_FILE);
let projects = loadArray(PROJECTS_FILE);
let permissions = loadArray(PERMISSIONS_FILE);
let userWorkspaces = loadArray(USER_WORKSPACES_FILE);
let changeRequests = loadArray(CHANGE_REQUESTS_FILE);
let auditLog = loadArray(AUDIT_FILE);
const auditChainBoot = migrateAuditChain(auditLog);
if (auditChainBoot.changed) writeJsonAtomic(AUDIT_FILE, auditLog);
if (!auditChainBoot.ok) {
  console.warn(`Aether: audit hash chain verification failed at boot (${auditChainBoot.reason || "unknown"}); existing entries were not rewritten.`);
} else if (AUDIT_ANCHOR_KEY) {
  const checkpointBoot = verifyAuditCheckpoints({
    checkpointsState: readAuditCheckpoints(AUDIT_CHECKPOINT_FILE),
    chain: verifyAuditChain(auditLog),
    entries: auditLog,
    key: AUDIT_ANCHOR_KEY,
  });
  if (!checkpointBoot.ok) {
    console.warn(`Aether: audit checkpoint verification failed at boot (${checkpointBoot.reason || "unknown"}); checkpoint file was not rewritten.`);
  } else if (checkpointBoot.anchored) {
    console.log(`Aether: audit checkpoint verified (seq ${checkpointBoot.latest.seq}, ${checkpointBoot.count} checkpoint(s)).`);
  } else {
    const created = appendAuditCheckpoint(AUDIT_CHECKPOINT_FILE, verifyAuditChain(auditLog), AUDIT_ANCHOR_KEY);
    if (!created.ok && created.error !== "chain_empty") {
      console.warn(`Aether: audit checkpoint could not be written at boot (${created.error || "unknown"}).`);
    }
  }
}
let settingsStore = readJsonFile(SETTINGS_FILE, { byUser: {}, system: {} });
if (!settingsStore || typeof settingsStore !== "object" || Array.isArray(settingsStore)) {
  settingsStore = { byUser: {}, system: {} };
}
if (!settingsStore.byUser || typeof settingsStore.byUser !== "object" || Array.isArray(settingsStore.byUser)) {
  settingsStore.byUser = {};
}
if (!settingsStore.system || typeof settingsStore.system !== "object" || Array.isArray(settingsStore.system)) {
  settingsStore.system = {};
}
let tasks = loadArray(TASKS_FILE);
let notifications = loadArray(NOTIFICATIONS_FILE);
let securityEvents = loadArray(SECURITY_EVENTS_FILE);
let usageStore = readJsonFile(USAGE_FILE, { records: [] });
if (!usageStore || typeof usageStore !== "object" || !Array.isArray(usageStore.records)) {
  usageStore = { records: [] };
}
function defaultEmergencyState() {
  return {
    version: 1,
    lockdown: false,
    workspaceFrozen: false,
    githubPushDisabled: false,
    aiAccessDisabled: false,
    updatedAt: null,
    updatedBy: null,
    lastLockdownAt: null,
    lastStopAgentsAt: null,
    lastStopRuntimesAt: null,
    lastRecoveryAt: null,
  };
}
function normalizeEmergencyState(raw) {
  const base = defaultEmergencyState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  return {
    ...base,
    lockdown: raw.lockdown === true,
    workspaceFrozen: raw.workspaceFrozen === true,
    githubPushDisabled: raw.githubPushDisabled === true,
    aiAccessDisabled: raw.aiAccessDisabled === true,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
    updatedBy: typeof raw.updatedBy === "string" ? raw.updatedBy : null,
    lastLockdownAt: Number.isFinite(raw.lastLockdownAt) ? raw.lastLockdownAt : null,
    lastStopAgentsAt: Number.isFinite(raw.lastStopAgentsAt) ? raw.lastStopAgentsAt : null,
    lastStopRuntimesAt: Number.isFinite(raw.lastStopRuntimesAt) ? raw.lastStopRuntimesAt : null,
    lastRecoveryAt: Number.isFinite(raw.lastRecoveryAt) ? raw.lastRecoveryAt : null,
  };
}
let emergencyState = normalizeEmergencyState(readJsonFile(EMERGENCY_FILE, null));
function saveEmergencyState() {
  writeJsonAtomic(EMERGENCY_FILE, emergencyState);
}
function emergencySnapshot() {
  return {
    ok: true,
    lockdown: emergencyState.lockdown,
    workspaceFrozen: emergencyState.workspaceFrozen,
    githubPushDisabled: emergencyState.githubPushDisabled,
    aiAccessDisabled: emergencyState.aiAccessDisabled,
    updatedAt: emergencyState.updatedAt,
    updatedBy: emergencyState.updatedBy,
    lastLockdownAt: emergencyState.lastLockdownAt,
    lastStopAgentsAt: emergencyState.lastStopAgentsAt,
    lastStopRuntimesAt: emergencyState.lastStopRuntimesAt,
    lastRecoveryAt: emergencyState.lastRecoveryAt,
    acp: acpManager.getStatus(),
    activeSessions: webSessions.length,
    suspendedUsers: users.filter((u) => u && u.active === false).length,
  };
}
function emergencyRequestBlock(method, pathname, user) {
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  const isAdmin = !MULTI_USER || user?.role === "admin";
  if (emergencyState.lockdown && !isAdmin && !p.startsWith("/api/auth")) {
    return { error: "Lockdown mode is active", code: "LOCKDOWN_ACTIVE" };
  }
  if (
    emergencyState.aiAccessDisabled &&
    ((p === "/api/sessions" && m === "POST") || /^\/api\/sessions\/[^/]+\/prompt$/.test(p))
  ) {
    return { error: "AI access is disabled", code: "AI_ACCESS_DISABLED" };
  }
  if (emergencyState.githubPushDisabled && /^\/api\/change-requests\/[^/]+\/push$/.test(p)) {
    return { error: "GitHub push is disabled", code: "GITHUB_PUSH_DISABLED" };
  }
  if (
    emergencyState.workspaceFrozen &&
    (/^\/api\/projects\/[^/]+\/workspace(\/|$)/.test(p) ||
      /^\/api\/projects\/[^/]+\/submit$/.test(p) ||
      /^\/api\/workspaces\/(clone|reveal)$/.test(p) ||
      /^\/api\/projects\/[^/]+\/terminal\/exec$/.test(p))
  ) {
    return { error: "Workspace is frozen", code: "WORKSPACE_FROZEN" };
  }
  if (emergencyState.lockdown && /^\/api\/projects\/[^/]+\/terminal\/exec$/.test(p)) {
    return { error: "Lockdown mode is active", code: "LOCKDOWN_ACTIVE" };
  }
  return null;
}
let migratedMfaSecrets = false;
for (const u of users) {
  if (!u || typeof u !== "object") continue;
  if (u.mfaEnabled === undefined) u.mfaEnabled = false;
  if (u.mfaSecret === undefined) u.mfaSecret = null;
  if (!Array.isArray(u.mfaRecoveryCodes)) u.mfaRecoveryCodes = [];
  if (u.mfaLastStep === undefined) u.mfaLastStep = 0;
  if (u.aiMonthlyTokenLimit === undefined) u.aiMonthlyTokenLimit = null;
  if (u.aiMonthlyCostLimit === undefined) u.aiMonthlyCostLimit = null;
  if (u.lastLoginAt === undefined) u.lastLoginAt = null;
  if (u.mfaSecret && secretVault.isConfigured()) {
    try {
      const migrated = secretVault.migrate(u.mfaSecret);
      if (migrated.changed) {
        u.mfaSecret = migrated.value;
        u.updatedAt = Date.now();
        migratedMfaSecrets = true;
      }
    } catch {
      /* Leave an unreadable secret in place so MFA login fails closed without logging it. */
    }
  }
}
if (migratedMfaSecrets) saveUsers();

function saveUsers() {
  writeJsonAtomic(USERS_FILE, users);
}
function saveWebSessions() {
  writeJsonAtomic(WEB_SESSIONS_FILE, webSessions);
}
function saveProjects() {
  writeJsonAtomic(PROJECTS_FILE, projects);
}
function savePermissions() {
  writeJsonAtomic(PERMISSIONS_FILE, permissions);
}
function saveUserWorkspaces() {
  writeJsonAtomic(USER_WORKSPACES_FILE, userWorkspaces);
}
function saveChangeRequests() {
  writeJsonAtomic(CHANGE_REQUESTS_FILE, changeRequests);
}
function saveAudit() {
  writeJsonAtomic(AUDIT_FILE, auditLog);
}
function saveSettings() {
  writeJsonAtomic(SETTINGS_FILE, settingsStore);
}
function saveTasks() {
  writeJsonAtomic(TASKS_FILE, tasks);
}
function saveNotifications() {
  writeJsonAtomic(NOTIFICATIONS_FILE, notifications);
}
function saveSecurityEvents() {
  writeJsonAtomic(SECURITY_EVENTS_FILE, securityEvents);
}
function saveUsage() {
  writeJsonAtomic(USAGE_FILE, usageStore);
}

function localUser() {
  return { id: "local", username: "local", role: "admin", active: true };
}
function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    active: u.active !== false,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    mfaEnabled: u.mfaEnabled === true,
    lastLoginAt: u.lastLoginAt ?? null,
    aiMonthlyTokenLimit: u.aiMonthlyTokenLimit ?? null,
    aiMonthlyCostLimit: u.aiMonthlyCostLimit ?? null,
  };
}
function authUserSummary(u) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    mfaEnabled: u.mfaEnabled === true,
    mfaRecoveryCodesRemaining: countUnusedRecoveryCodes(u.mfaRecoveryCodes),
    lastLoginAt: u.lastLoginAt ?? null,
    aiMonthlyTokenLimit: u.aiMonthlyTokenLimit ?? null,
    aiMonthlyCostLimit: u.aiMonthlyCostLimit ?? null,
  };
}

// --- Notifications ----------------------------------------------------------
function createNotification(userId, { type, title, body = "", level = "info", link = null, meta = null } = {}) {
  if (!userId) return null;
  const notification = {
    id: crypto.randomUUID(),
    userId,
    type: type || "notice",
    title: String(title || ""),
    body: String(body || ""),
    level: ["info", "success", "warning", "error"].includes(level) ? level : "info",
    link: link ?? null,
    read: false,
    createdAt: Date.now(),
    meta: meta ?? null,
  };
  notifications.unshift(notification);
  const mine = notifications.filter((n) => n.userId === userId);
  if (mine.length > TELEMETRY_LIMITS.notifications) {
    const drop = new Set(mine.slice(TELEMETRY_LIMITS.notifications).map((n) => n.id));
    notifications = notifications.filter((n) => !drop.has(n.id));
  }
  saveNotifications();
  broadcast({ type: "notification", userId, notification });
  return notification;
}
function notifyActiveAdmins(payload) {
  if (!MULTI_USER) {
    createNotification("local", payload);
    return;
  }
  for (const admin of users) {
    if (admin.role === "admin" && admin.active !== false) createNotification(admin.id, payload);
  }
}

// --- Security events --------------------------------------------------------
const SECURITY_SEVERITY_BY_TYPE = {
  "auth.login.failed": "warning",
  "auth.login.rate_limited": "warning",
  "auth.login.disabled": "warning",
  "auth.login.mfa_required": "info",
  "auth.login.mfa_failed": "warning",
  "auth.login.success": "info",
  "auth.login.mfa_success": "info",
  "auth.mfa.enabled": "info",
  "auth.mfa.disabled": "warning",
  "auth.mfa.reset": "warning",
  "security.session.revoked": "warning",
  "emergency.lockdown": "critical",
  "emergency.recovered": "warning",
  "emergency.agents_stopped": "warning",
  "emergency.runtimes_stopped": "warning",
  "emergency.workspace_frozen": "warning",
  "emergency.github_push_disabled": "warning",
  "emergency.ai_disabled": "warning",
  "emergency.user_suspended": "warning",
  "emergency.sessions_revoked": "warning",
};
function recordSecurityEvent(type, { req = null, userId = null, username = null, detail = null, severity = null } = {}) {
  const ip = req ? clientIp(req) : null;
  if (type === "auth.login.rate_limited") {
    const key = `${ip || "unknown"}|${String(username || "").toLowerCase()}`;
    const now = Date.now();
    const last = securityEventThrottle.get(key) || 0;
    if (now - last < 60 * 1000) return null;
    securityEventThrottle.set(key, now);
    if (securityEventThrottle.size > 1000) {
      for (const [k, t] of securityEventThrottle) {
        if (now - t > 10 * 60 * 1000) securityEventThrottle.delete(k);
      }
    }
  }
  const event = {
    id: crypto.randomUUID(),
    at: Date.now(),
    type,
    severity: severity || SECURITY_SEVERITY_BY_TYPE[type] || "info",
    userId: userId ?? null,
    username: username ?? null,
    ip,
    userAgent: req?.headers?.["user-agent"] ? String(req.headers["user-agent"]).slice(0, 512) : null,
    detail: detail ?? null,
  };
  securityEvents.unshift(event);
  if (securityEvents.length > TELEMETRY_LIMITS.securityEvents) {
    securityEvents.length = TELEMETRY_LIMITS.securityEvents;
  }
  saveSecurityEvents();
  return event;
}
function closeSseClientsForTokenHash(tokenHash) {
  for (const client of [...sseClients]) {
    if (client.tokenHash === tokenHash) {
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
      sseClients.delete(client);
    }
  }
}
function closeSseClientsForUser(userId) {
  for (const client of [...sseClients]) {
    if (client.user && client.user.id === userId) {
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
      sseClients.delete(client);
    }
  }
}
function stableSessionId(session) {
  if (!session) return null;
  if (typeof session.id === "string" && session.id) return session.id;
  return sha256Hex(String(session.tokenHash || "")).slice(0, 16);
}

// --- Settings helpers -------------------------------------------------------
function cleanUserSettingsPatch(body) {
  const patch = {};
  const errors = [];
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
  if (has("theme")) {
    if (!THEME_VALUES.includes(body.theme)) errors.push("Invalid theme");
    else patch.theme = body.theme;
  }
  if (has("accent")) {
    if (typeof body.accent !== "string" || !/^[a-z0-9-]{1,24}$/.test(body.accent)) errors.push("Invalid accent");
    else patch.accent = body.accent;
  }
  if (has("density")) {
    if (!["comfortable", "compact", "spacious"].includes(body.density)) errors.push("Invalid density");
    else patch.density = body.density;
  }
  const intRange = (key, min, max) => {
    if (!has(key)) return;
    const n = Number(body[key]);
    if (!Number.isFinite(n) || n < min || n > max) errors.push(`Invalid ${key}`);
    else patch[key] = Math.round(n);
  };
  intRange("fontSize", 11, 18);
  intRange("sidebarWidth", 180, 420);
  intRange("inspectorWidth", 220, 560);
  intRange("bottomPanelHeight", 120, 500);
  for (const key of ["wordWrap", "reduceMotion", "notificationsDesktop"]) {
    if (!has(key)) continue;
    if (typeof body[key] !== "boolean") errors.push(`Invalid ${key}`);
    else patch[key] = body[key];
  }
  return { patch, errors };
}
function effectiveSystemSettings() {
  const raw = settingsStore.system || {};
  return {
    announcement: typeof raw.announcement === "string" ? raw.announcement : SYSTEM_SETTINGS_DEFAULTS.announcement,
    defaultTheme: THEME_VALUES.includes(raw.defaultTheme) ? raw.defaultTheme : SYSTEM_SETTINGS_DEFAULTS.defaultTheme,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}
function effectiveUserSettings(userId) {
  const overrides = settingsStore.byUser?.[userId] || {};
  const out = { ...SETTINGS_DEFAULTS };
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    if (overrides[key] !== undefined) out[key] = overrides[key];
  }
  if (overrides.updatedAt) out.updatedAt = overrides.updatedAt;
  return out;
}

// --- Task helpers -----------------------------------------------------------
function enrichTask(task) {
  const project = projects.find((p) => p.id === task.projectId);
  const assignee = task.assigneeId ? users.find((u) => u.id === task.assigneeId) : null;
  const creator = task.createdBy ? users.find((u) => u.id === task.createdBy) : null;
  return {
    ...task,
    projectName: project?.name || null,
    assigneeUsername: assignee?.username || null,
    createdByUsername: creator?.username || (task.createdBy === "local" ? "local" : null),
  };
}
function parseTaskLimitField(raw, key) {
  if (raw === undefined) return { present: false, value: undefined };
  if (raw === null || raw === 0) return { present: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return { present: true, error: `${key} must be a positive number or null` };
  return { present: true, value: n };
}
function cleanTaskFields(body, { existing = null } = {}) {
  const errors = [];
  const out = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
  const isCreate = !existing;
  if (isCreate || has("title")) {
    if (typeof body.title !== "string") errors.push("title is required");
    else {
      const title = body.title.trim();
      if (!title || title.length > 160) errors.push("title must be 1..160 characters");
      else out.title = title;
    }
  }
  if (has("description")) {
    if (typeof body.description !== "string") errors.push("description must be a string");
    else if (body.description.length > 5000) errors.push("description must be <=5000 characters");
    else out.description = body.description;
  } else if (isCreate) {
    out.description = "";
  }
  if (isCreate || has("projectId")) {
    const pid = typeof body.projectId === "string" ? body.projectId : "";
    if (!pid || !projects.some((p) => p.id === pid)) errors.push("projectId must reference an existing project");
    else out.projectId = pid;
  }
  if (has("assigneeId")) {
    if (body.assigneeId === null || body.assigneeId === "") out.assigneeId = null;
    else {
      const target = users.find((u) => u.id === body.assigneeId);
      if (!target || target.active === false) errors.push("assigneeId must reference an active user");
      else out.assigneeId = target.id;
    }
  } else if (isCreate) {
    out.assigneeId = null;
  }
  if (has("status")) {
    if (!TASK_STATUSES.includes(body.status)) errors.push("Invalid status");
    else out.status = body.status;
  } else if (isCreate) {
    out.status = "todo";
  }
  if (has("priority")) {
    if (!TASK_PRIORITIES.includes(body.priority)) errors.push("Invalid priority");
    else out.priority = body.priority;
  } else if (isCreate) {
    out.priority = "medium";
  }
  if (has("dueDate")) {
    if (body.dueDate === null) out.dueDate = null;
    else {
      const n = Number(body.dueDate);
      if (!Number.isFinite(n) || n <= 0) errors.push("dueDate must be a ms timestamp or null");
      else out.dueDate = Math.floor(n);
    }
  } else if (isCreate) {
    out.dueDate = null;
  }
  if (has("labels")) {
    if (!Array.isArray(body.labels)) errors.push("labels must be an array");
    else if (body.labels.length > 20) errors.push("labels max 20 items");
    else {
      const labels = [];
      for (const raw of body.labels) {
        if (typeof raw !== "string" || raw.length > 32) {
          errors.push("labels must be strings <=32 chars");
          break;
        }
        labels.push(raw);
      }
      if (!errors.length) out.labels = labels;
    }
  } else if (isCreate) {
    out.labels = [];
  }
  if (has("aiTokenBudget")) {
    if (body.aiTokenBudget === null) out.aiTokenBudget = null;
    else {
      const n = Number(body.aiTokenBudget);
      if (!Number.isFinite(n) || n <= 0) errors.push("aiTokenBudget must be a positive number or null");
      else out.aiTokenBudget = n;
    }
  } else if (isCreate) {
    out.aiTokenBudget = null;
  }
  return { fields: out, errors };
}

// --- TOTP / MFA helpers -----------------------------------------------------
function clearChallengesForUser(userId) {
  for (const [key, ch] of mfaChallenges) {
    if (ch.userId === userId) mfaChallenges.delete(key);
  }
}
function decryptUserMfaSecret(user, { persist = true } = {}) {
  if (!user || !user.mfaSecret) return null;
  try {
    const result = secretVault.decrypt(user.mfaSecret);
    if ((result.legacy || result.needsRotation) && secretVault.isConfigured()) {
      user.mfaSecret = secretVault.encrypt(result.plaintext);
      user.updatedAt = Date.now();
      if (persist && MULTI_USER) saveUsers();
    }
    return result.plaintext;
  } catch {
    return null;
  }
}

// --- AI usage / pricing helpers --------------------------------------------
let pricingCache = null;
function loadModelPrices() {
  if (pricingCache) return pricingCache;
  const prices = {};
  const raw = process.env.AETHER_MODEL_PRICES;
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [model, entry] of Object.entries(parsed)) {
          if (!entry || typeof entry !== "object") continue;
          const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
          prices[model] = {
            input: num(entry.input),
            output: num(entry.output),
            cachedRead: num(entry.cachedRead ?? entry.cache_read_input),
            cachedWrite: num(entry.cachedWrite ?? entry.cache_write_input),
          };
        }
      }
    } catch {
      /* invalid pricing JSON => unconfigured */
    }
  }
  pricingCache = prices;
  return pricingCache;
}
function pricingInfo() {
  const prices = loadModelPrices();
  return { configured: Object.keys(prices).length > 0, models: Object.keys(prices) };
}
function computeUsageCost(model, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens) {
  const prices = loadModelPrices();
  const price = model && Object.prototype.hasOwnProperty.call(prices, model) ? prices[model] : null;
  if (!price) return null;
  return (
    (inputTokens * price.input +
      outputTokens * price.output +
      cachedReadTokens * price.cachedRead +
      cachedWriteTokens * price.cachedWrite) /
    1e6
  );
}
function currentUtcMonth() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
function validMonthParam(raw) {
  if (raw === null || raw === undefined || raw === "") return currentUtcMonth();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(raw)) ? String(raw) : null;
}
function monthBoundsUtc(month) {
  const [y, m] = month.split("-").map(Number);
  const start = Date.UTC(y, m - 1, 1);
  const end = Date.UTC(y, m, 1);
  return { start, end };
}
function emptyTotals() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    totalTokens: 0,
    requests: 0,
    costUsd: null,
  };
}
function addRecordToTotals(totals, rec) {
  totals.inputTokens += rec.inputTokens;
  totals.outputTokens += rec.outputTokens;
  totals.cachedReadTokens += rec.cachedReadTokens;
  totals.cachedWriteTokens += rec.cachedWriteTokens;
  totals.totalTokens += rec.inputTokens + rec.outputTokens + rec.cachedReadTokens + rec.cachedWriteTokens;
  totals.requests += 1;
  if (rec.costUsd !== null && rec.costUsd !== undefined && Number.isFinite(Number(rec.costUsd))) {
    totals.costUsd = (totals.costUsd ?? 0) + Number(rec.costUsd);
  } else {
    totals.unpricedTokens = (totals.unpricedTokens || 0) + rec.inputTokens + rec.outputTokens + rec.cachedReadTokens + rec.cachedWriteTokens;
  }
}
function finalizeTotals(totals) {
  const out = {
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cachedReadTokens: totals.cachedReadTokens,
    cachedWriteTokens: totals.cachedWriteTokens,
    totalTokens: totals.totalTokens,
    requests: totals.requests,
    costUsd: totals.costUsd,
  };
  if (totals.costUsd !== null && totals.unpricedTokens > 0) out.unpricedTokens = totals.unpricedTokens;
  return out;
}
function computeUserUsage(userId, month, userRecord = null) {
  const { start, end } = monthBoundsUtc(month);
  const records = usageStore.records.filter(
    (r) => r && r.userId === userId && typeof r.at === "number" && r.at >= start && r.at < end,
  );
  const totalsRaw = { ...emptyTotals(), unpricedTokens: 0 };
  const byModelMap = new Map();
  const byDayMap = new Map();
  for (const rec of records) {
    addRecordToTotals(totalsRaw, rec);
    const modelKey = rec.model || "unknown";
    if (!byModelMap.has(modelKey)) byModelMap.set(modelKey, { ...emptyTotals(), unpricedTokens: 0 });
    addRecordToTotals(byModelMap.get(modelKey), rec);
    const day = new Date(rec.at).toISOString().slice(0, 10);
    if (!byDayMap.has(day)) byDayMap.set(day, { ...emptyTotals(), unpricedTokens: 0 });
    addRecordToTotals(byDayMap.get(day), rec);
  }
  const totals = finalizeTotals(totalsRaw);
  const byModel = [...byModelMap.entries()]
    .map(([model, t]) => ({ model, ...finalizeTotals(t) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  const byDay = [...byDayMap.entries()]
    .map(([date, t]) => ({ date, ...finalizeTotals(t) }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const user = userRecord || users.find((u) => u.id === userId) || null;
  const tokenLimit = user?.aiMonthlyTokenLimit ?? null;
  const costLimit = user?.aiMonthlyCostLimit ?? null;
  const tokenLimitActive = typeof tokenLimit === "number" && tokenLimit > 0;
  const costLimitActive = typeof costLimit === "number" && costLimit > 0;
  let reason = null;
  if (tokenLimitActive && totals.totalTokens >= tokenLimit) reason = "tokens";
  else if (costLimitActive && totals.costUsd !== null && totals.costUsd >= costLimit) reason = "cost";
  const limit = {
    aiMonthlyTokenLimit: tokenLimit,
    aiMonthlyCostLimit: costLimit,
    tokensRemaining: tokenLimitActive ? Math.max(0, tokenLimit - totals.totalTokens) : null,
    costRemaining: costLimitActive ? (totals.costUsd === null ? null : Math.max(0, costLimit - totals.costUsd)) : null,
    exceeded: Boolean(reason),
    reason,
  };
  return {
    month,
    totals,
    byModel,
    byDay,
    limit,
    pricing: { configured: pricingInfo().configured },
  };
}
function recordUsageFromSession(sessionId, { resultUsage = null } = {}) {
  const meta = sessionsMeta.find((s) => s.id === sessionId);
  const ownerId = meta?.ownerId || (MULTI_USER ? null : "local");
  if (!ownerId) return 0;
  const jcode = readJcodeSession(sessionId);
  const messages = Array.isArray(jcode?.messages) ? jcode.messages : [];
  const existingRefs = new Set(usageStore.records.map((r) => r.ref));
  const modelFallback = jcode?.model || sessionModels.get(sessionId) || null;
  let added = 0;
  for (let mi = 0; mi < messages.length; mi++) {
    const msg = messages[mi];
    if (!msg || msg.role !== "assistant" || !msg.token_usage) continue;
    const tu = msg.token_usage;
    const ref = `${sessionId}:${msg.timestamp || mi}`;
    if (existingRefs.has(ref)) continue;
    const inputTokens = Number(tu.input_tokens ?? tu.prompt_tokens ?? 0) || 0;
    const outputTokens = Number(tu.output_tokens ?? 0) || 0;
    const cachedReadTokens = Number(tu.cache_read_input_tokens ?? 0) || 0;
    const cachedWriteTokens = Number(tu.cache_creation_input_tokens ?? 0) || 0;
    const model = msg.model || msg.model_id || modelFallback;
    const at = Date.parse(msg.timestamp) || Date.now();
    const rec = {
      id: crypto.randomUUID(),
      at,
      userId: ownerId,
      sessionId,
      model,
      inputTokens,
      outputTokens,
      cachedReadTokens,
      cachedWriteTokens,
      elapsedMs: Number(tu.request_elapsed_ms ?? tu.elapsed_ms ?? 0) || 0,
      costUsd: computeUsageCost(model, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens),
      ref,
    };
    usageStore.records.push(rec);
    existingRefs.add(ref);
    added++;
  }
  if (added === 0 && resultUsage && typeof resultUsage === "object") {
    const inputTokens = Number(resultUsage.input_tokens ?? resultUsage.prompt_tokens ?? 0) || 0;
    const outputTokens = Number(resultUsage.output_tokens ?? 0) || 0;
    const cachedReadTokens = Number(resultUsage.cache_read_input_tokens ?? resultUsage.cached_read_tokens ?? 0) || 0;
    const cachedWriteTokens = Number(resultUsage.cache_creation_input_tokens ?? resultUsage.cached_write_tokens ?? 0) || 0;
    if (inputTokens || outputTokens || cachedReadTokens || cachedWriteTokens) {
      const model = resultUsage.model || modelFallback;
      const ref = `${sessionId}:result:${messages.length}`;
      if (!existingRefs.has(ref)) {
        usageStore.records.push({
          id: crypto.randomUUID(),
          at: Date.now(),
          userId: ownerId,
          sessionId,
          model,
          inputTokens,
          outputTokens,
          cachedReadTokens,
          cachedWriteTokens,
          elapsedMs: Number(resultUsage.request_elapsed_ms ?? resultUsage.elapsed_ms ?? 0) || 0,
          costUsd: computeUsageCost(model, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens),
          ref,
        });
        added++;
      }
    }
  }
  if (added > 0) {
    if (usageStore.records.length > TELEMETRY_LIMITS.usage) {
      usageStore.records = usageStore.records.slice(-TELEMETRY_LIMITS.usage);
    }
    saveUsage();
  }
  return added;
}

// --- Terminal runtime helpers ----------------------------------------------
let lastCpuTicksSnapshot = null;
function computeSystemMetrics() {
  const cpus = os.cpus() || [];
  let totalTicks = 0;
  let idleTicks = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    totalTicks += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    idleTicks += t.idle || 0;
  }
  let usagePct = null;
  if (lastCpuTicksSnapshot) {
    const dTotal = totalTicks - lastCpuTicksSnapshot.total;
    const dIdle = idleTicks - lastCpuTicksSnapshot.idle;
    if (dTotal > 0) usagePct = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10));
  }
  lastCpuTicksSnapshot = { total: totalTicks, idle: idleTicks };
  const load = os.loadavg();
  const memTotal = os.totalmem();
  const memFree = os.freemem();
  const memUsed = memTotal - memFree;
  const procMem = process.memoryUsage();
  let disk = null;
  try {
    if (typeof fs.statfsSync === "function") {
      const st = fs.statfsSync(DATA_DIR);
      const total = Number(st.blocks) * Number(st.bsize);
      const free = Number(st.bavail ?? st.bfree) * Number(st.bsize);
      const used = total - free;
      disk = {
        path: DATA_DIR,
        total,
        free,
        used,
        usedPct: total > 0 ? Math.round((used / total) * 1000) / 10 : null,
      };
    }
  } catch {
    disk = null;
  }
  return {
    at: Date.now(),
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    uptimeSec: Math.round(os.uptime()),
    nodeVersion: process.version,
    cpu: {
      model: cpus[0]?.model || "unknown",
      cores: cpus.length,
      load1: load[0] ?? 0,
      load5: load[1] ?? 0,
      load15: load[2] ?? 0,
      usagePct,
    },
    memory: {
      total: memTotal,
      free: memFree,
      used: memUsed,
      usedPct: memTotal > 0 ? Math.round((memUsed / memTotal) * 1000) / 10 : null,
    },
    process: {
      pid: process.pid,
      rss: procMem.rss,
      heapUsed: procMem.heapUsed,
      heapTotal: procMem.heapTotal,
    },
    disk,
  };
}
async function terminalStatus() {
  const status = await terminalRuntime.status();
  return { terminal: status };
}
function parseCookies(req) {
  const out = {};
  const header = req.headers?.cookie;
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    let value = part.slice(idx + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep raw */
    }
    out[key] = value;
  }
  return out;
}
function isProductionMode() {
  return (
    String(process.env.NODE_ENV || "").trim().toLowerCase() === "production" ||
    /^(1|true|on|yes)$/i.test(String(process.env.AETHER_PRODUCTION || "").trim())
  );
}
function safeStringEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}
function cookieAttrs(req) {
  let attrs = "HttpOnly; SameSite=Lax; Path=/";
  const forced = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_COOKIE_SECURE || "").trim());
  const proto = requestProto(req);
  if (forced || proto === "https") attrs += "; Secure";
  return attrs;
}
function pruneWebSessions() {
  const now = Date.now();
  webSessions = webSessions.filter((s) => s && s.expiresAt > now && now - s.lastSeenAt <= SESSION_IDLE_MS);
}
function startWebSession(req, res, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  pruneWebSessions();
  webSessions.push({
    id: crypto.randomUUID(),
    tokenHash: sha256Hex(token),
    userId: user.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_ABS_MS,
    ip: clientIp(req),
    userAgent: req.headers?.["user-agent"] ? String(req.headers["user-agent"]).slice(0, 512) : null,
  });
  saveWebSessions();
  res.setHeader("set-cookie", `aether_session=${token}; Max-Age=${Math.floor(SESSION_ABS_MS / 1000)}; ${cookieAttrs(req)}`);
  return token;
}
function clearWebSession(req, res) {
  const token = parseCookies(req).aether_session;
  if (token) {
    const hash = sha256Hex(token);
    const before = webSessions.length;
    webSessions = webSessions.filter((s) => s.tokenHash !== hash);
    if (webSessions.length !== before) saveWebSessions();
    closeSseClientsForTokenHash(hash);
  }
  res.setHeader("set-cookie", `aether_session=; Max-Age=0; ${cookieAttrs(req)}`);
}
function authenticate(req) {
  if (!MULTI_USER) return localUser();
  const token = parseCookies(req).aether_session;
  if (!token) return null;
  const hash = sha256Hex(token);
  const now = Date.now();
  const entry = webSessions.find((s) => s.tokenHash === hash);
  if (!entry) return null;
  if (entry.expiresAt <= now || now - entry.lastSeenAt > SESSION_IDLE_MS) {
    webSessions = webSessions.filter((s) => s !== entry);
    saveWebSessions();
    return null;
  }
  const user = users.find((u) => u.id === entry.userId);
  if (!user || user.active === false) return null;
  entry.lastSeenAt = now;
  saveWebSessions();
  req.aetherSession = entry;
  return user;
}
function hasFreshStepUp(req) {
  const at = req?.aetherSession?.stepUpAt;
  return typeof at === "number" && at > 0 && Date.now() - at < STEP_UP_TTL_MS;
}
function revokeSessionsWhere(predicate) {
  let revoked = 0;
  const remaining = [];
  for (const entry of webSessions) {
    if (predicate(entry)) {
      revoked++;
      closeSseClientsForTokenHash(entry.tokenHash);
    } else {
      remaining.push(entry);
    }
  }
  if (revoked) {
    webSessions = remaining;
    saveWebSessions();
  }
  return revoked;
}

function auditAction(user, action, projectId = null, targetId = null, detail = null, req = null) {
  appendAuditEntry(auditLog, {
    id: crypto.randomUUID(),
    at: Date.now(),
    actorId: user?.id ?? null,
    actorUsername: user?.username ?? null,
    action,
    projectId: projectId ?? null,
    targetId: targetId ?? null,
    detail: detail ?? null,
    ip: req ? clientIp(req) : null,
  });
  if (auditLog.length > AUDIT_LIMIT) auditLog.length = AUDIT_LIMIT;
  saveAudit();
}

function assignOwnerlessSessions(admin) {
  if (admin) {
    let changed = false;
    for (const session of sessionsMeta) {
      if (!session.ownerId) {
        session.ownerId = admin.id;
        changed = true;
      }
    }
    if (changed) saveMeta();
  }
}
function initMultiUserState() {
  if (!MULTI_USER) return;
  pruneWebSessions();
  saveWebSessions();
  if (users.length === 0 && ADMIN_PASSWORD) {
    const now = Date.now();
    users.push({
      id: crypto.randomUUID(),
      username: ADMIN_USERNAME,
      passwordHash: hashPassword(ADMIN_PASSWORD),
      role: "admin",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    saveUsers();
  }
  assignOwnerlessSessions(users.find((u) => u.role === "admin" && u.active !== false));
}
initMultiUserState();

// --- GitHub REST helpers ---------------------------------------------------
let githubAppKeyCache = { source: null, key: null };
function getGitHubAppPrivateKey() {
  const inline = process.env.GITHUB_APP_PRIVATE_KEY;
  const keyPath = process.env.GITHUB_APP_PRIVATE_KEY_PATH;
  if (inline && inline.trim()) {
    const normalized = String(inline).replace(/\\n/g, "\n");
    if (githubAppKeyCache.source !== "inline") githubAppKeyCache = { source: "inline", key: normalized };
    return githubAppKeyCache.key;
  }
  if (keyPath) {
    if (githubAppKeyCache.source !== keyPath) {
      let key = null;
      try {
        key = fs.readFileSync(keyPath, "utf8");
      } catch {
        key = null;
      }
      githubAppKeyCache = { source: keyPath, key };
    }
    return githubAppKeyCache.key;
  }
  return null;
}
function isGitHubAppConfigured() {
  return Boolean(String(process.env.GITHUB_APP_ID || "").trim() && getGitHubAppPrivateKey());
}
function isGitHubConfigured() {
  return isGitHubAppConfigured() || Boolean(process.env.GITHUB_TOKEN);
}
let githubAppJwtCache = null;
function createGitHubAppJwt() {
  const appId = String(process.env.GITHUB_APP_ID || "").trim();
  const key = getGitHubAppPrivateKey();
  if (!appId || !key) throw new Error("GitHub App is not configured");
  const now = Math.floor(Date.now() / 1000);
  if (githubAppJwtCache && githubAppJwtCache.exp - 60 > now) return githubAppJwtCache.jwt;
  const header = { alg: "RS256", typ: "JWT" };
  const payload = { iat: now - 60, exp: now + 540, iss: /^\d+$/.test(appId) ? Number(appId) : appId };
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput = `${enc(header)}.${enc(payload)}`;
  let signature;
  try {
    signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(key).toString("base64url");
  } catch {
    throw new Error("GitHub App private key is invalid");
  }
  const jwt = `${signingInput}.${signature}`;
  githubAppJwtCache = { jwt, exp: payload.exp };
  return jwt;
}
async function githubAppFetch(pathname, { method = "GET", body } = {}) {
  const jwt = createGitHubAppJwt();
  const headers = {
    "user-agent": "Aether",
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    authorization: `Bearer ${jwt}`,
  };
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${GITHUB_API_BASE}${pathname}`, { method, headers, body: payload });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { ok: response.ok, status: response.status, data };
}
const githubInstallationTokenCache = new Map();
async function getGitHubToken({ owner, repo } = {}) {
  if (!isGitHubAppConfigured()) return process.env.GITHUB_TOKEN || null;
  let installationId = String(process.env.GITHUB_APP_INSTALLATION_ID || "").trim();
  if (!installationId) {
    if (!owner || !repo) throw new Error("GitHub App installation id is not configured and repository is unknown");
    const instRes = await githubAppFetch(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`,
    );
    if (!instRes.ok) {
      throw new Error(`Could not resolve GitHub App installation (${instRes.status} ${ghMessage(instRes, "error")})`);
    }
    installationId = String(instRes.data?.id || "");
    if (!installationId) throw new Error("GitHub App installation response did not include an id");
  }
  const cached = githubInstallationTokenCache.get(installationId);
  if (cached && cached.expiresAt - 60000 > Date.now()) return cached.token;
  const tokenRes = await githubAppFetch(`/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
    method: "POST",
  });
  if (!tokenRes.ok) {
    throw new Error(`Could not create GitHub App installation token (${tokenRes.status} ${ghMessage(tokenRes, "error")})`);
  }
  const token = tokenRes.data?.token;
  if (!token) throw new Error("GitHub App token response did not include a token");
  const expiresAt = Date.parse(tokenRes.data?.expires_at) || Date.now() + 55 * 60 * 1000;
  githubInstallationTokenCache.set(installationId, { token, expiresAt });
  return token;
}
async function ghFetch(pathname, opts = {}) {
  let token;
  if (opts.token !== undefined) token = opts.token;
  else if (isGitHubAppConfigured()) token = await getGitHubToken({ owner: opts.owner, repo: opts.repo });
  else token = process.env.GITHUB_TOKEN || null;
  const headers = {
    "user-agent": "Aether",
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const response = await fetch(`${GITHUB_API_BASE}${pathname}`, { method: opts.method || "GET", headers, body });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { ok: response.ok, status: response.status, data };
}
function ghMessage(result, fallback) {
  const msg = result?.data && typeof result.data === "object" ? result.data.message : typeof result.data === "string" ? result.data : "";
  return msg || `${fallback} (${result?.status ?? "error"})`;
}
function encodeRefPath(ref) {
  return String(ref).split("/").map((seg) => encodeURIComponent(seg)).join("/");
}
function projectBaseDir(projectId) {
  return path.join(REPOS_DIR, projectId, "base");
}
async function downloadProjectSnapshot(project, sha, tokenOverride) {
  const dest = projectBaseDir(project.id);
  const parent = path.dirname(dest);
  fs.mkdirSync(parent, { recursive: true });
  const zipUrl = `${GITHUB_CODELOAD_BASE}/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}/zip/${sha || "HEAD"}`;
  const token =
    tokenOverride !== undefined
      ? tokenOverride
      : await getGitHubToken({ owner: project.owner, repo: project.repo });
  const zipBuf = await downloadZipBuffer(zipUrl, undefined, token);
  const tmp = path.join(parent, `.base.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    extractZipBuffer(zipBuf, tmp);
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

// --- Path ACL --------------------------------------------------------------
function permissionFor(user, projectId) {
  return permissions.find((p) => p.projectId === projectId && p.userId === user.id) || null;
}
function allowedPathsFor(user, projectId) {
  if (user.role === "admin") return ["**"];
  const perm = permissionFor(user, projectId);
  return perm && Array.isArray(perm.paths) ? [...perm.paths] : [];
}
function deniedPathsFor(user, projectId) {
  if (user.role === "admin") return [];
  const perm = permissionFor(user, projectId);
  return perm && Array.isArray(perm.denyPaths) ? [...perm.denyPaths] : [];
}
function policyFor(user, projectId) {
  return createFilesystemPolicy({
    role: user.role,
    allowedPaths: allowedPathsFor(user, projectId),
    denyPaths: deniedPathsFor(user, projectId),
  });
}
function isPathAllowed(user, projectId, relPath) {
  return policyFor(user, projectId).canWrite(relPath);
}
function isPathReadable(user, projectId, relPath) {
  return policyFor(user, projectId).canRead(relPath);
}
function canAccessProject(user, projectId) {
  if (user.role === "admin") return true;
  return Boolean(permissionFor(user, projectId));
}
function findProject(projectId) {
  return projects.find((p) => p.id === projectId) || null;
}
function getProjectOrThrow(projectId) {
  const project = findProject(projectId);
  if (!project) throw workspaceError(404, "project not found");
  return project;
}
function requireProjectAccess(user, project) {
  if (!canAccessProject(user, project.id)) throw workspaceError(403, "project access denied");
}

// --- Workspaces and diffs --------------------------------------------------
function walkFiles(root, { filter = null, enterDir = null } = {}) {
  const out = new Map();
  if (!root || !fs.existsSync(root)) return out;
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, ...rel.split("/")) : root;
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        if (enterDir && !enterDir(childRel)) continue;
        stack.push(childRel);
      } else if (entry.isFile()) {
        if (filter && !filter(childRel)) continue;
        out.set(childRel, path.join(abs, entry.name));
      }
    }
  }
  return out;
}
function buildBaselineManifest(dir, baseSha, options = {}) {
  const files = {};
  for (const [rel, abs] of walkFiles(dir, options)) {
    try {
      const buf = fs.readFileSync(abs);
      files[rel] = { sha256: sha256Hex(buf), size: buf.length };
    } catch {
      /* skip unreadable */
    }
  }
  return { baseSha: baseSha ?? null, files };
}
function isBinaryBuffer(buf) {
  if (!buf) return false;
  if (buf.length > 1024 * 1024) return true;
  return buf.includes(0);
}
function splitTextLines(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}
function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ t: "add", line }));
  if (m === 0) return a.map((line) => ({ t: "del", line }));
  if (n * m > 4000000) {
    return [...a.map((line) => ({ t: "del", line })), ...b.map((line) => ({ t: "add", line }))];
  }
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j] ? dp[(i + 1) * width + (j + 1)] + 1 : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ t: "same", line: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ t: "del", line: a[i] });
      i++;
    } else {
      ops.push({ t: "add", line: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ t: "del", line: a[i++] });
  while (j < m) ops.push({ t: "add", line: b[j++] });
  return ops;
}
function buildUnifiedPatch(ops, rel) {
  const hunks = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].t === "same") {
      i++;
      continue;
    }
    const start = Math.max(0, i - 3);
    let end = i + 1;
    while (end < ops.length) {
      if (ops[end].t !== "same") {
        end++;
        continue;
      }
      let k = end;
      while (k < ops.length && k < end + 6 && ops[k].t === "same") k++;
      if (k < ops.length && ops[k].t !== "same") end = k + 1;
      else break;
    }
    end = Math.min(ops.length, end + 3);
    hunks.push([start, end]);
    i = end;
  }
  const out = [`--- a/${rel}`, `+++ b/${rel}`];
  let oldLine = 1;
  let newLine = 1;
  let lineIdx = 0;
  for (const [start, end] of hunks) {
    while (lineIdx < start) {
      const op = ops[lineIdx++];
      if (op.t !== "add") oldLine++;
      if (op.t !== "del") newLine++;
    }
    const oStart = oldLine;
    const nStart = newLine;
    let oCount = 0;
    let nCount = 0;
    const body = [];
    for (let k = start; k < end; k++) {
      const op = ops[k];
      if (op.t === "same") {
        body.push(` ${op.line}`);
        oldLine++;
        newLine++;
        oCount++;
        nCount++;
      } else if (op.t === "del") {
        body.push(`-${op.line}`);
        oldLine++;
        oCount++;
      } else {
        body.push(`+${op.line}`);
        newLine++;
        nCount++;
      }
    }
    lineIdx = end;
    out.push(`@@ -${oStart},${oCount} +${nStart},${nCount} @@`, ...body);
  }
  return out.join("\n");
}
function summarizeFileDiff(rel, status, oldBuf, newBuf) {
  const binary = isBinaryBuffer(oldBuf) || isBinaryBuffer(newBuf);
  if (binary) return { path: rel, status, additions: 0, deletions: 0, binary: true, patch: "" };
  const ops = lcsOps(splitTextLines(oldBuf ? oldBuf.toString("utf8") : ""), splitTextLines(newBuf ? newBuf.toString("utf8") : ""));
  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.t === "add") additions++;
    else if (op.t === "del") deletions++;
  }
  return { path: rel, status, additions, deletions, binary: false, patch: buildUnifiedPatch(ops, rel) };
}
function workspaceDirFor(projectId, userId) {
  return path.join(USER_WORKSPACES_DIR, projectId, userId);
}
function normalizeWorkspaceRelPath(raw, { allowRoot = false } = {}) {
  return normalizeRelPath(raw, { allowRoot });
}
function resolveWorkspaceFsPath(root, rel, { allowRoot = false } = {}) {
  return resolveFsPath(root, rel, { allowRoot });
}
function workspaceDirWritable(user, projectId, relDir) {
  return policyFor(user, projectId).canWriteDir(relDir);
}
function isBinaryContentBuffer(buf) {
  if (!buf) return false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) return true;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}
function workspaceFileWriteAtomic(absPath, content) {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${absPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, absPath);
}
function workspaceFor(user, projectId) {
  return userWorkspaces.find((w) => w.projectId === projectId && w.userId === user.id) || null;
}
function publicWorkspace(w) {
  if (!w) return null;
  return { id: w.id, path: w.dir, baseSha: w.baseSha, createdAt: w.createdAt, updatedAt: w.updatedAt };
}
function projectPublic(project, user) {
  const w = workspaceFor(user, project.id);
  return {
    id: project.id,
    name: project.name,
    repoUrl: project.repoUrl,
    owner: project.owner,
    repo: project.repo,
    defaultBranch: project.defaultBranch,
    baseSha: project.baseSha,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    allowedPaths: allowedPathsFor(user, project.id),
    deniedPaths: deniedPathsFor(user, project.id),
    workspace: w
      ? { exists: true, path: w.dir, baseSha: w.baseSha, updatedAt: w.updatedAt }
      : { exists: false },
  };
}
function ensureUserWorkspace(user, project) {
  let w = workspaceFor(user, project.id);
  if (w && fs.existsSync(w.dir)) return w;
  const baseDir = projectBaseDir(project.id);
  if (!fs.existsSync(baseDir)) throw workspaceError(409, "Project base snapshot is missing; sync the project first");
  const dir = workspaceDirFor(project.id, user.id);
  const policy = policyFor(user, project.id);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(baseDir, dir, {
    recursive: true,
    filter: (source) => {
      const rel = path.relative(baseDir, source).split(path.sep).join("/");
      if (!rel) return true;
      let st;
      try {
        st = fs.lstatSync(source);
      } catch {
        return false;
      }
      if (st.isSymbolicLink()) return false;
      return st.isDirectory() ? policy.canReadDir(rel) : policy.canRead(rel);
    },
  });
  const now = Date.now();
  let id;
  if (w) {
    id = w.id;
    Object.assign(w, { dir, baseSha: project.baseSha, updatedAt: now });
  } else {
    id = crypto.randomUUID();
    w = {
      id,
      projectId: project.id,
      userId: user.id,
      dir,
      baseSha: project.baseSha,
      baselineFile: path.join(WORKSPACES_META_DIR, `${id}.json`),
      createdAt: now,
      updatedAt: now,
    };
    userWorkspaces.push(w);
  }
  w.baselineFile = path.join(WORKSPACES_META_DIR, `${id}.json`);
  writeJsonAtomic(
    w.baselineFile,
    buildBaselineManifest(dir, project.baseSha, {
      filter: (rel) => policy.canRead(rel),
      enterDir: (rel) => policy.canReadDir(rel),
    }),
  );
  saveUserWorkspaces();
  auditAction(user, "workspace.create", project.id, w.id, { dir });
  return w;
}
function computeWorkspaceDiff(user, project, w) {
  const policy = policyFor(user, project.id);
  const manifest = readJsonFile(w.baselineFile, { baseSha: w.baseSha, files: {} });
  const manifestFiles = manifest && typeof manifest.files === "object" && manifest.files ? manifest.files : {};
  const wsFiles = walkFiles(w.dir, {
    filter: (rel) => policy.canRead(rel),
    enterDir: (rel) => policy.canReadDir(rel),
  });
  const baseDir = projectBaseDir(project.id);
  const allPaths = new Set([
    ...Object.keys(manifestFiles).filter((rel) => policy.canRead(rel)),
    ...wsFiles.keys(),
  ]);
  const files = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const rel of [...allPaths].sort()) {
    const entry = manifestFiles[rel];
    const wsAbs = wsFiles.get(rel);
    let status = null;
    if (entry && wsAbs) {
      let buf;
      try {
        buf = fs.readFileSync(wsAbs);
      } catch {
        continue;
      }
      if (sha256Hex(buf) !== entry.sha256) status = "modified";
    } else if (wsAbs && !entry) {
      status = "added";
    } else if (entry && !wsAbs) {
      status = "deleted";
    }
    if (!status) continue;
    let oldBuf = Buffer.alloc(0);
    let newBuf = Buffer.alloc(0);
    if (status !== "added") {
      try {
        oldBuf = fs.readFileSync(path.join(baseDir, ...rel.split("/")));
      } catch {
        oldBuf = Buffer.alloc(0);
      }
    }
    if (status !== "deleted" && wsAbs) {
      try {
        newBuf = fs.readFileSync(wsAbs);
      } catch {
        newBuf = Buffer.alloc(0);
      }
    }
    const summary = summarizeFileDiff(rel, status, oldBuf, newBuf);
    files.push(summary);
    totalAdditions += summary.additions;
    totalDeletions += summary.deletions;
  }
  const unauthorized = files.filter((f) => !policy.canWrite(f.path)).map((f) => f.path);
  return {
    files,
    summary: { files: files.length, additions: totalAdditions, deletions: totalDeletions },
    unauthorized,
  };
}

// --- Change request snapshots ----------------------------------------------
function snapshotPathFor(id) {
  return path.join(CHANGE_REQUEST_SNAPSHOTS_DIR, `${id}.json`);
}
function computeSnapshotDiffHash(files) {
  const input = (files || [])
    .map((f) => ({
      path: f.path,
      status: f.status,
      oldSha256: sha256Hex(Buffer.from(f.oldBase64 || "", "base64")),
      newSha256: sha256Hex(Buffer.from(f.newBase64 || "", "base64")),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha256Hex(JSON.stringify(input));
}
function changeRequestSnapshotToFiles(snapshot) {
  const out = [];
  for (const file of snapshot?.files || []) {
    const oldBuf = file.oldBase64 ? Buffer.from(file.oldBase64, "base64") : Buffer.alloc(0);
    const newBuf = file.newBase64 ? Buffer.from(file.newBase64, "base64") : Buffer.alloc(0);
    out.push(summarizeFileDiff(file.path, file.status, oldBuf, newBuf));
  }
  return out;
}

// --- GitHub push -----------------------------------------------------------
function sanitizeBranchPart(value) {
  let out = String(value || "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/\.{2,}/g, ".").replace(/^\.+/, "");
  if (!out) out = "user";
  return out;
}
async function pushChangeRequest(cr, project, snapshot) {
  const { owner, repo } = project;
  const token = await getGitHubToken({ owner, repo });
  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const api = (pathname, opts = {}) => ghFetch(pathname, { ...opts, token });
  const conflictError = (conflicts) => {
    const err = new Error("Conflict with newer commits");
    err.statusCode = 409;
    err.conflicts = conflicts;
    return err;
  };

  // 1. Resolve remote head.
  const refRes = await api(`${repoPath}/git/ref/heads/${encodeRefPath(project.defaultBranch)}`);
  if (!refRes.ok) throw new Error(ghMessage(refRes, "Could not resolve branch"));
  const headSha = refRes.data?.object?.sha;
  if (!headSha) throw new Error("Could not resolve branch head");

  // 2. Conflict check.
  if (cr.baseSha && headSha !== cr.baseSha) {
    const compareRes = await api(
      `${repoPath}/compare/${encodeURIComponent(cr.baseSha)}...${encodeURIComponent(headSha)}`,
    );
    if (!compareRes.ok) {
      const err = new Error(ghMessage(compareRes, "Could not compare commits"));
      err.statusCode = 409;
      err.conflicts = [];
      throw err;
    }
    const remoteFiles = new Set((compareRes.data?.files || []).map((f) => f.filename));
    const changedPaths = (snapshot.files || []).map((f) => f.path);
    const conflicts = changedPaths.filter((p) => remoteFiles.has(p));
    if (conflicts.length) throw conflictError(conflicts);
  }

  // 3. Get head commit tree.
  const commitRes = await api(`${repoPath}/git/commits/${encodeURIComponent(headSha)}`);
  if (!commitRes.ok) throw new Error(ghMessage(commitRes, "Could not read head commit"));
  const treeSha = commitRes.data?.tree?.sha;
  if (!treeSha) throw new Error("Could not read head tree");

  // 4. Blobs for added/modified files.
  const treeEntries = [];
  for (const file of snapshot.files || []) {
    if (file.status === "deleted") {
      treeEntries.push({ path: file.path, mode: "100644", type: "blob", sha: null });
      continue;
    }
    const blobRes = await api(`${repoPath}/git/blobs`, {
      method: "POST",
      body: { content: file.newBase64 || "", encoding: "base64" },
    });
    if (!blobRes.ok) throw new Error(ghMessage(blobRes, "Could not create blob"));
    treeEntries.push({ path: file.path, mode: "100644", type: "blob", sha: blobRes.data?.sha });
  }

  // 5. Create tree.
  const treeRes = await api(`${repoPath}/git/trees`, {
    method: "POST",
    body: { base_tree: treeSha, tree: treeEntries },
  });
  if (!treeRes.ok) throw new Error(ghMessage(treeRes, "Could not create tree"));
  const newTreeSha = treeRes.data?.sha;

  // 6. Create commit.
  const newCommitRes = await api(`${repoPath}/git/commits`, {
    method: "POST",
    body: { message: cr.message, tree: newTreeSha, parents: [headSha] },
  });
  if (!newCommitRes.ok) throw new Error(ghMessage(newCommitRes, "Could not create commit"));
  const commitSha = newCommitRes.data?.sha;

  // 7. Create or update branch.
  const branch = `aether/${sanitizeBranchPart(cr.username)}/${cr.id}`.slice(0, 200);
  const branchPath = encodeRefPath(branch);
  const branchRes = await api(`${repoPath}/git/ref/heads/${branchPath}`);
  if (branchRes.status === 404) {
    const createRes = await api(`${repoPath}/git/refs`, {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha: commitSha },
    });
    if (!createRes.ok) throw new Error(ghMessage(createRes, "Could not create branch"));
  } else if (branchRes.ok) {
    const updateRes = await api(`${repoPath}/git/refs/heads/${branchPath}`, {
      method: "PATCH",
      body: { sha: commitSha, force: false },
    });
    if (!updateRes.ok) throw new Error(ghMessage(updateRes, "Could not update branch"));
  } else {
    throw new Error(ghMessage(branchRes, "Could not check branch"));
  }

  // 8. Pull request.
  let prUrl = null;
  let prNumber = null;
  const prRes = await api(`${repoPath}/pulls`, {
    method: "POST",
    body: {
      title: String(cr.message || "").slice(0, 120) || `Aether change ${cr.id}`,
      head: branch,
      base: project.defaultBranch,
      body: `Created by Aether change request ${cr.id} for ${cr.username}`,
    },
  });
  if (prRes.ok) {
    prUrl = prRes.data?.html_url || prRes.data?.url || null;
    prNumber = typeof prRes.data?.number === "number" ? prRes.data.number : null;
  } else if (prRes.status === 422 && /already exists/i.test(String(prRes.data?.message || ""))) {
    const lookup = await api(
      `${repoPath}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=open`,
    );
    const found = Array.isArray(lookup.data) ? lookup.data[0] : null;
    prUrl = found?.html_url || found?.url || null;
    prNumber = typeof found?.number === "number" ? found.number : null;
  } else {
    throw new Error(ghMessage(prRes, "Could not create pull request"));
  }
  return { branch, commitSha, prUrl, prNumber };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
async function handleGithubWebhook(req, res) {
  if (!GITHUB_WEBHOOK_SECRET) return json(res, 503, { error: "webhook secret is not configured" });
  let raw;
  try {
    raw = await readRawBody(req, 2 * 1024 * 1024);
  } catch (err) {
    return json(res, err?.statusCode || 413, { error: err?.message || "request body too large" });
  }
  const sigHeader = String(req.headers["x-hub-signature-256"] || "");
  const expected = `sha256=${crypto.createHmac("sha256", GITHUB_WEBHOOK_SECRET).update(raw).digest("hex")}`;
  const a = Buffer.from(sigHeader);
  const b = Buffer.from(expected);
  if (!sigHeader || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return json(res, 401, { error: "invalid webhook signature" });
  }
  let payload;
  try {
    payload = raw.length ? JSON.parse(raw.toString("utf8")) : {};
  } catch {
    return json(res, 400, { error: "invalid JSON body" });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(res, 400, { error: "invalid payload" });
  }
  const event = String(req.headers["x-github-event"] || "").toLowerCase();
  if (event === "ping") return json(res, 200, { ok: true });
  const deliveryId = deriveDeliveryId(req.headers["x-github-delivery"], raw, event);
  const delivery = webhookDeliveries.begin(deliveryId, event);
  if (delivery.duplicate) {
    return json(res, 200, { ok: true, duplicate: true });
  }
  if (event === "pull_request") {
    const pr = payload.pull_request && typeof payload.pull_request === "object" ? payload.pull_request : {};
    const repoObj = payload.repository && typeof payload.repository === "object" ? payload.repository : {};
    const fullName = String(
      repoObj.full_name || `${repoObj.owner?.login || ""}/${repoObj.name || ""}`,
    ).toLowerCase();
    const [repoOwner, repoName] = fullName.split("/");
    const project = projects.find(
      (p) =>
        `${String(p.owner || "").toLowerCase()}/${String(p.repo || "").toLowerCase()}` === fullName ||
        (repoOwner && repoName && p.owner?.toLowerCase() === repoOwner && p.repo?.toLowerCase() === repoName),
    );
    const prUrl = pr.html_url || pr.url || null;
    const headRef = pr.head?.ref || null;
    let cr = null;
    for (const candidate of changeRequests) {
      if (project && candidate.projectId !== project.id) continue;
      const pushed = candidate.pushed || {};
      if (prUrl && pushed.prUrl && pushed.prUrl === prUrl) {
        cr = candidate;
        break;
      }
      if (headRef && pushed.branch && pushed.branch === headRef) {
        cr = candidate;
        break;
      }
    }
    if (cr) {
      const state = pr.state === "closed" ? "closed" : "open";
      const merged = Boolean(pr.merged || pr.merged_at);
      const number = typeof pr.number === "number" ? pr.number : cr.prNumber ?? null;
      if (
        cr.prState === state &&
        Boolean(cr.prMerged) === merged &&
        (cr.prNumber ?? null) === number
      ) {
        return json(res, 200, { ok: true, unchanged: true });
      }
      cr.prState = state;
      cr.prMerged = merged;
      cr.prNumber = number;
      cr.prUpdatedAt = Date.now();
      cr.updatedAt = Date.now();
      saveChangeRequests();
      if (merged || state === "closed") {
        if (cr.userId) {
          createNotification(cr.userId, {
            type: merged ? "change.pr_merged" : "change.pr_closed",
            title: merged ? "Pull request birləşdirildi" : "Pull request bağlandı",
            body: merged
              ? `Dəyişiklik sorğunuz üçün #${cr.prNumber ?? ""} pull request birləşdirildi`
              : `Dəyişiklik sorğunuz üçün #${cr.prNumber ?? ""} pull request bağlandı`,
            level: merged ? "success" : "info",
            link: `review:${cr.id}`,
            meta: { changeRequestId: cr.id, prNumber: cr.prNumber, prState: state, prMerged: merged },
          });
        }
      }
      auditAction(
        null,
        "github.webhook.pull_request",
        project?.id || cr.projectId || null,
        cr.id,
        {
          action: payload.action || null,
          state,
          merged,
          number: cr.prNumber,
          repo: fullName,
        },
        req,
      );
      broadcast(
        { type: "change_request_updated", changeRequestId: cr.id },
        { userIds: [cr.userId], includeAdmins: true },
      );
    }
    return json(res, 200, { ok: true });
  }
  try {
    auditAction(null, `github.webhook.${event || "unknown"}`.slice(0, 80), null, null, { event: event || null }, req);
  } catch {
    /* webhook processing should not fail on audit */
  }
  return json(res, 200, { ok: true });
}

function json(res, status, body, extraHeaders) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end(data);
}

function redirect(res, location, status = 302, extraHeaders = {}) {
  res.writeHead(status, {
    location,
    "cache-control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end();
}

async function readBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error("request body too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      const err = new Error("request body must be a JSON object");
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  } catch {
    const err = new Error("invalid JSON body");
    err.statusCode = 400;
    throw err;
  }
}
async function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error("request body too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function isSpaRoutePath(urlPath) {
  const p = String(urlPath || "/");
  if (/\.[A-Za-z0-9]+$/.test(p)) return false;
  return p === "/admin" || p.startsWith("/admin/");
}

function serveSpaIndex(res) {
  fs.readFile(path.join(PUBLIC_DIR, "index.html"), (err, data) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[".html"],
      "cache-control": "no-store",
    });
    res.end(data);
  });
}

function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!isPathInside(file, PUBLIC_DIR) || normalizeForCompare(file) === normalizeForCompare(PUBLIC_DIR)) {
    return json(res, 403, { error: "forbidden" });
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (isSpaRoutePath(urlPath)) {
        serveSpaIndex(res);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// GitHub personal account OAuth (FAZ 04)
// ---------------------------------------------------------------------------
const GITHUB_OAUTH_COOKIE = "aether_github_oauth_state";
const GITHUB_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const GITHUB_PERSONAL_TIMEOUT_MS = 15000;
const GITHUB_OWNER_REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;

function githubOAuthCookieAttrs(req) {
  return cookieAttrs(req).replace("Path=/", "Path=/api/github/oauth");
}

function githubOAuthStateCookie(req, state) {
  return `${GITHUB_OAUTH_COOKIE}=${encodeURIComponent(state)}; Max-Age=${Math.floor(GITHUB_OAUTH_STATE_TTL_MS / 1000)}; ${githubOAuthCookieAttrs(req)}`;
}

function githubOAuthClearCookie(req) {
  return `${GITHUB_OAUTH_COOKIE}=; Max-Age=0; ${githubOAuthCookieAttrs(req)}`;
}

function resolveGitHubOAuthRedirectUri(req, config) {
  if (config?.redirectUri) return config.redirectUri;
  if (isProductionMode()) return null;
  const host = String(req.headers?.host || "").trim();
  if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) return null;
  return `${requestProto(req)}://${host}/api/github/oauth/callback`;
}

function githubOAuthStateSecret(config) {
  return String(process.env.GITHUB_OAUTH_STATE_SECRET || "").trim() || config?.clientSecret || "";
}

function githubOAuthSummary(req) {
  const config = resolveGitHubOAuthConfig(process.env);
  const redirectUri = config.configured ? resolveGitHubOAuthRedirectUri(req, config) : null;
  const missing = [];
  if (!config.clientId) missing.push("GITHUB_OAUTH_CLIENT_ID");
  if (!config.clientSecret) missing.push("GITHUB_OAUTH_CLIENT_SECRET");
  if (!redirectUri) missing.push("GITHUB_OAUTH_REDIRECT_URI");
  return {
    configured: Boolean(config.configured && redirectUri),
    authorizePath: "/api/github/oauth/start",
    missing,
  };
}

function githubResultPath(returnTo, code, reason) {
  const base =
    typeof returnTo === "string" && /^\/[A-Za-z0-9._~\-/]*$/.test(returnTo) && !returnTo.startsWith("//")
      ? returnTo
      : "/admin/github";
  const params = new URLSearchParams();
  params.set("github", code);
  if (reason) params.set("reason", reason);
  return `${base}?${params.toString()}`;
}

function handleGitHubOAuthStart(req, res, user) {
  const config = resolveGitHubOAuthConfig(process.env);
  const redirectUri = config.configured ? resolveGitHubOAuthRedirectUri(req, config) : null;
  if (!config.configured || !redirectUri) {
    return redirect(res, githubResultPath("/admin/github", "not_configured"));
  }
  try {
    const { state } = createOAuthState({
      userId: user.id,
      returnTo: "/admin/github",
      ttlMs: GITHUB_OAUTH_STATE_TTL_MS,
      secret: githubOAuthStateSecret(config),
    });
    const authorizeUrl = buildGitHubAuthorizeUrl({ config, state, redirectUri });
    return redirect(res, authorizeUrl, 302, {
      "set-cookie": githubOAuthStateCookie(req, state),
    });
  } catch (err) {
    return redirect(res, githubResultPath("/admin/github", "error", "start"));
  }
}

function denyGitHubOAuth(req, res, user, code, reason, detail = {}) {
  try {
    auditAction(user, "github.oauth.denied", null, user.id, { reason, ...detail }, req);
  } catch {
    /* ignore audit failures */
  }
  try {
    recordSecurityEvent("github.oauth.denied", {
      req,
      userId: user.id,
      username: user.username,
      severity: "warning",
      detail: { reason, ...detail },
    });
  } catch {
    /* ignore security event failures */
  }
  return redirect(res, githubResultPath("/admin/github", code, reason), 302, {
    "set-cookie": githubOAuthClearCookie(req),
  });
}

async function handleGitHubOAuthCallback(req, res, url, user) {
  const config = resolveGitHubOAuthConfig(process.env);
  const redirectUri = config.configured ? resolveGitHubOAuthRedirectUri(req, config) : null;
  if (!config.configured || !redirectUri) {
    return redirect(res, githubResultPath("/admin/github", "not_configured"), 302, {
      "set-cookie": githubOAuthClearCookie(req),
    });
  }
  const stateParam = String(url.searchParams.get("state") || "");
  const stateCookie = String(parseCookies(req)[GITHUB_OAUTH_COOKIE] || "");
  const payload = verifyOAuthState({
    state: stateParam,
    secret: githubOAuthStateSecret(config),
  });
  if (!payload || payload.userId !== user.id || !stateCookie || !safeStringEqual(stateCookie, stateParam)) {
    return denyGitHubOAuth(req, res, user, "invalid_state", "state");
  }
  const returnTo = payload.returnTo || "/admin/github";
  const fail = (code, reason, detail = {}) => {
    try {
      auditAction(user, "github.oauth.denied", null, user.id, { reason, ...detail }, req);
    } catch {
      /* ignore audit failures */
    }
    try {
      recordSecurityEvent("github.oauth.denied", {
        req,
        userId: user.id,
        username: user.username,
        severity: "warning",
        detail: { reason, ...detail },
      });
    } catch {
      /* ignore security event failures */
    }
    return redirect(res, githubResultPath(returnTo, code, reason), 302, {
      "set-cookie": githubOAuthClearCookie(req),
    });
  };
  const ghError = String(url.searchParams.get("error") || "");
  if (ghError) {
    return fail(
      ghError === "access_denied" ? "denied" : "error",
      ghError === "access_denied" ? "access_denied" : "oauth",
    );
  }
  const code = String(url.searchParams.get("code") || "");
  if (!code) return fail("error", "missing_code");
  const exchange = await exchangeGitHubCode({ config, code, redirectUri });
  if (!exchange.ok || !exchange.token) {
    return fail("error", "exchange", { error: String(exchange.error || "").slice(0, 200) });
  }
  const userRes = await fetchGitHubUser({ config, token: exchange.token });
  if (!userRes.ok || !userRes.user || !userRes.user.login) {
    return fail("error", "user", {
      status: userRes.status || 0,
      error: String(userRes.error || "").slice(0, 200),
    });
  }
  let summary;
  try {
    summary = githubConnectionStore.connect(user.id, {
      githubUserId: userRes.user.id,
      login: userRes.user.login,
      avatarUrl: userRes.user.avatarUrl,
      name: userRes.user.name,
      token: exchange.token,
      scopes: exchange.scope,
    });
  } catch (err) {
    return fail("error", "vault", { message: String(err?.message || "").slice(0, 200) });
  }
  try {
    auditAction(
      user,
      "github.connect",
      null,
      user.id,
      {
        githubUserId: summary.githubUserId,
        login: summary.login,
        scopes: summary.scopes,
      },
      req,
    );
  } catch {
    /* ignore audit failures */
  }
  return redirect(res, githubResultPath(returnTo, "connected"), 302, {
    "set-cookie": githubOAuthClearCookie(req),
  });
}

function githubHeaderValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === lower) return value;
  }
  return null;
}

function githubRateLimitInfo(headers) {
  const remainingRaw = githubHeaderValue(headers, "x-ratelimit-remaining");
  const resetRaw = githubHeaderValue(headers, "x-ratelimit-reset");
  const retryRaw = githubHeaderValue(headers, "retry-after");
  const remaining = remainingRaw === null || remainingRaw === undefined ? null : Number(remainingRaw);
  const reset = resetRaw === null || resetRaw === undefined ? null : Number(resetRaw);
  const retryAfter = retryRaw === null || retryRaw === undefined ? null : Number(retryRaw);
  return {
    remaining: Number.isFinite(remaining) ? remaining : null,
    reset: Number.isFinite(reset) ? reset : null,
    retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
  };
}

async function fetchGitHubPersonal(config, apiUrl, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_PERSONAL_TIMEOUT_MS);
  try {
    const response = await fetch(apiUrl, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "Aether",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text.slice(0, 500);
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data,
      headers: response.headers,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      headers: null,
      error: err?.name === "AbortError" ? "timeout" : "network",
    };
  } finally {
    clearTimeout(timer);
  }
}

function sendGitHubPersonalFailure(res, result, { notFoundMessage } = {}) {
  if (result.status === 404) {
    return json(res, 404, {
      error: notFoundMessage || "GitHub repository not found or not accessible",
      code: "GITHUB_NOT_FOUND",
    });
  }
  if (result.status === 401) {
    return json(res, 409, {
      error: "GitHub connection is no longer authorized. Reconnect your account.",
      code: "GITHUB_TOKEN_INVALID",
    });
  }
  if (result.status === 403) {
    const rate = githubRateLimitInfo(result.headers);
    if (rate.remaining === 0 || rate.retryAfter !== null) {
      const retryAt =
        rate.reset !== null
          ? rate.reset * 1000
          : rate.retryAfter !== null
            ? Date.now() + rate.retryAfter * 1000
            : null;
      return json(res, 429, {
        error: "GitHub API rate limit exceeded. Try again later.",
        code: "GITHUB_RATE_LIMIT",
        retryAt,
      });
    }
    return json(res, 502, {
      error: "GitHub denied this request. Check the granted scopes.",
      code: "GITHUB_FORBIDDEN",
    });
  }
  return json(res, 502, {
    error: result.error === "timeout" ? "GitHub did not respond (timeout)" : "GitHub API request failed",
    code: "GITHUB_API_ERROR",
  });
}

function requireGitHubPersonalToken(res, user) {
  const connection = githubConnectionStore.getPublic(user.id);
  if (!connection.connected) {
    json(res, 409, {
      error: "Connect your personal GitHub account first.",
      code: "GITHUB_NOT_CONNECTED",
    });
    return null;
  }
  const token = githubConnectionStore.getToken(user.id);
  if (!token) {
    json(res, 409, {
      error: "GitHub connection could not be read. Reconnect your account.",
      code: "GITHUB_TOKEN_UNAVAILABLE",
    });
    return null;
  }
  return { connection, token };
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
  const method = req.method || "GET";

  if (parts[1] === "health" && parts.length === 2 && method === "GET") {
    return json(res, 200, { ok: true, multiUser: MULTI_USER });
  }

  // GitHub webhook is public and must run before CSRF/Origin checks. It
  // authenticates itself via the raw-body HMAC signature.
  if (parts[1] === "github" && parts[2] === "webhook" && parts.length === 3 && method === "POST") {
    return handleGithubWebhook(req, res);
  }

  // CSRF protection: misconfigured Origin/Referer/Sec-Fetch-Site headers are
  // rejected. Strict mode (default in production) also requires same-origin
  // evidence on cookie-authenticated mutating requests.
  const csrf = csrfPolicy.evaluate({ method, headers: req.headers });
  if (!csrf.allowed) return json(res, 403, { error: "invalid origin" });

  function validateUsername(raw) {
    if (typeof raw !== "string") return null;
    const s = raw.trim();
    return /^[A-Za-z0-9._-]{2,64}$/.test(s) ? s : null;
  }

  // ---- Auth endpoints (public) ---------------------------------------------
  if (parts[1] === "auth") {
    const action = parts[2];
    if (action === "status" && method === "GET") {
      const system = effectiveSystemSettings();
      const systemPublic = { announcement: system.announcement, defaultTheme: system.defaultTheme };
      if (!MULTI_USER) {
        return json(res, 200, {
          multiUser: false,
          authenticated: true,
          needsSetup: false,
          adminMfaRequired: false,
          user: authUserSummary(localUser()),
          system: systemPublic,
        });
      }
      const current = authenticate(req);
      return json(res, 200, {
        multiUser: true,
        authenticated: Boolean(current),
        needsSetup: users.length === 0,
        adminMfaRequired: isAdminMfaRequired(process.env),
        user: current ? authUserSummary(current) : null,
        system: systemPublic,
      });
    }
    if (action === "setup" && method === "POST") {
      if (!MULTI_USER) return json(res, 200, { user: authUserSummary(localUser()) });
      if (users.length > 0) return json(res, 409, { error: "Setup already completed" });
      const body = await readBody(req);
      const configuredSetupToken = String(process.env.AETHER_SETUP_TOKEN || "");
      if (isProductionMode() || configuredSetupToken) {
        if (!configuredSetupToken) {
          return json(res, 403, { error: "Setup is disabled until AETHER_SETUP_TOKEN is configured" });
        }
        const suppliedToken = String(req.headers?.["x-aether-setup-token"] || body.setupToken || "");
        if (!safeStringEqual(suppliedToken, configuredSetupToken)) {
          recordSecurityEvent("auth.setup.denied", {
            req,
            username: typeof body.username === "string" ? body.username.slice(0, 64) : null,
          });
          return json(res, 403, { error: "Invalid setup token" });
        }
      }
      const username = validateUsername(body.username);
      if (!username) return json(res, 400, { error: "Invalid username" });
      if (typeof body.password !== "string" || body.password.length < 10) {
        return json(res, 400, { error: "Password must be at least 10 characters" });
      }
      const now = Date.now();
      const created = {
        id: crypto.randomUUID(),
        username,
        passwordHash: hashPassword(body.password),
        role: "admin",
        active: true,
        mfaEnabled: false,
        mfaSecret: null,
        mfaRecoveryCodes: [],
        mfaLastStep: 0,
        lastLoginAt: null,
        aiMonthlyTokenLimit: null,
        aiMonthlyCostLimit: null,
        createdAt: now,
        updatedAt: now,
      };
      users.push(created);
      saveUsers();
      assignOwnerlessSessions(created);
      startWebSession(req, res, created);
      auditAction(created, "auth.setup", null, created.id, { username }, req);
      return json(res, 200, { user: authUserSummary(created) });
    }
    if (action === "login" && parts.length === 3 && method === "POST") {
      if (!MULTI_USER) return json(res, 200, { user: authUserSummary(localUser()) });
      const body = await readBody(req);
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const ip = clientIp(req);
      const key = `${ip}|${username.toLowerCase()}`;
      const now = Date.now();
      const attempts = (loginAttempts.get(key) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
      if (attempts.length >= LOGIN_MAX_ATTEMPTS) {
        const retryAfter = Math.max(1, Math.ceil((attempts[0] + LOGIN_WINDOW_MS - now) / 1000));
        loginAttempts.set(key, attempts);
        recordSecurityEvent("auth.login.rate_limited", { req, username, detail: { retryAfter } });
        return json(res, 429, { error: "Too many failed login attempts", retryAfter });
      }
      const found = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      let passwordValid = false;
      if (found) passwordValid = verifyPassword(password, found.passwordHash);
      else dummyPasswordCheck(password);
      if (!found || !passwordValid) {
        attempts.push(now);
        loginAttempts.set(key, attempts);
        if (loginAttempts.size > AUTH_THROTTLE_MAX_ENTRIES) pruneLoginAttempts(now);
        recordSecurityEvent("auth.login.failed", { req, userId: found?.id || null, username: username || null });
        return json(res, 401, { error: "Invalid username or password" });
      }
      if (passwordHashNeedsUpgrade(found.passwordHash)) {
        try {
          found.passwordHash = hashPassword(password);
          found.updatedAt = Date.now();
          if (MULTI_USER) saveUsers();
          auditAction(found, "auth.password.rehash", null, found.id, { algorithm: passwordHashingConfig.mode }, req);
          recordSecurityEvent("auth.password.rehashed", {
            req,
            userId: found.id,
            username: found.username,
            detail: { algorithm: passwordHashingConfig.mode },
          });
        } catch {
          /* keep legacy hash if rehash fails */
        }
      }
      if (found.active === false) {
        recordSecurityEvent("auth.login.disabled", { req, userId: found.id, username: found.username });
        return json(res, 403, { error: "Account is disabled" });
      }
      if (found.mfaEnabled === true) {
        loginAttempts.delete(key);
        const challengeToken = crypto.randomBytes(32).toString("base64url");
        mfaChallenges.set(sha256Hex(challengeToken), {
          userId: found.id,
          username: found.username,
          expiresAt: now + MFA_CHALLENGE_TTL_MS,
          attempts: 0,
          ip,
          userAgent: req.headers?.["user-agent"] ? String(req.headers["user-agent"]).slice(0, 512) : null,
          rateKey: key,
        });
        if (mfaChallenges.size > AUTH_THROTTLE_MAX_ENTRIES) pruneMfaChallenges(now);
        recordSecurityEvent("auth.login.mfa_required", { req, userId: found.id, username: found.username });
        return json(res, 200, {
          mfaRequired: true,
          challengeToken,
          expiresInSeconds: Math.floor(MFA_CHALLENGE_TTL_MS / 1000),
        });
      }
      loginAttempts.delete(key);
      found.lastLoginAt = Date.now();
      found.updatedAt = found.updatedAt || Date.now();
      saveUsers();
      startWebSession(req, res, found);
      auditAction(found, "auth.login", null, found.id, null, req);
      recordSecurityEvent("auth.login.success", { req, userId: found.id, username: found.username });
      return json(res, 200, { user: authUserSummary(found) });
    }
    if (action === "login" && parts[3] === "mfa" && method === "POST") {
      if (!MULTI_USER) return json(res, 400, { error: "MFA is not available in legacy mode" });
      const body = await readBody(req);
      const challengeToken = typeof body.challengeToken === "string" ? body.challengeToken : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!challengeToken) return json(res, 400, { error: "challengeToken is required" });
      const key = sha256Hex(challengeToken);
      const challenge = mfaChallenges.get(key);
      if (!challenge) return json(res, 401, { error: "Invalid or expired challenge" });
      if (challenge.expiresAt <= Date.now()) {
        mfaChallenges.delete(key);
        return json(res, 401, { error: "Challenge expired" });
      }
      if (challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
        mfaChallenges.delete(key);
        return json(res, 401, { error: "Too many attempts" });
      }
      const found = users.find((u) => u.id === challenge.userId);
      if (!found || found.active === false) {
        mfaChallenges.delete(key);
        return json(res, 403, { error: "Account is disabled" });
      }
      const mfaSecret = found.mfaEnabled ? decryptUserMfaSecret(found, { persist: false }) : null;
      const matchedStep = mfaSecret
        ? verifyTotp(mfaSecret, code, { lastStep: found.mfaLastStep || 0, enforceReplay: true })
        : null;
      let recoveryCodeUsed = false;
      if (matchedStep === null && found.mfaEnabled === true) {
        const consumed = consumeRecoveryCode(found.mfaRecoveryCodes || [], code);
        if (consumed.ok) {
          found.mfaRecoveryCodes = consumed.records;
          recoveryCodeUsed = true;
        }
      }
      if (matchedStep === null && !recoveryCodeUsed) {
        challenge.attempts += 1;
        recordSecurityEvent("auth.login.mfa_failed", {
          req,
          userId: found.id,
          username: found.username,
          detail: { attempts: challenge.attempts },
        });
        if (challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) mfaChallenges.delete(key);
        return json(res, 401, { error: "Invalid code" });
      }
      mfaChallenges.delete(key);
      if (matchedStep !== null) found.mfaLastStep = matchedStep;
      found.lastLoginAt = Date.now();
      found.updatedAt = Date.now();
      saveUsers();
      if (challenge.rateKey) loginAttempts.delete(challenge.rateKey);
      startWebSession(req, res, found);
      auditAction(found, "auth.login", null, found.id, recoveryCodeUsed ? { mfa: true, recoveryCode: true } : { mfa: true }, req);
      recordSecurityEvent("auth.login.mfa_success", { req, userId: found.id, username: found.username });
      const loginDetail = { mfa: true };
      if (recoveryCodeUsed) loginDetail.recoveryCode = true;
      recordSecurityEvent("auth.login.success", { req, userId: found.id, username: found.username, detail: loginDetail });
      return json(res, 200, { user: authUserSummary(found) });
    }
    if (action === "logout" && method === "POST") {
      if (!MULTI_USER) return json(res, 200, { ok: true });
      const current = authenticate(req);
      clearWebSession(req, res);
      if (current) auditAction(current, "auth.logout", null, current.id, null, req);
      return json(res, 200, { ok: true });
    }
    if (action === "password" && method === "POST") {
      if (!MULTI_USER) return json(res, 400, { error: "Password change is not available in legacy mode" });
      const current = authenticate(req);
      if (!current) return json(res, 401, { error: "authentication required" });
      const pwKey = `password-change|${current.id}`;
      const now = Date.now();
      const pwAttempts = (loginAttempts.get(pwKey) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
      if (pwAttempts.length >= LOGIN_MAX_ATTEMPTS) {
        const retryAfter = Math.max(1, Math.ceil((pwAttempts[0] + LOGIN_WINDOW_MS - now) / 1000));
        loginAttempts.set(pwKey, pwAttempts);
        recordSecurityEvent("auth.password.change_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { reason: "rate_limited", retryAfter },
        });
        return json(res, 429, { error: "Too many failed login attempts", retryAfter });
      }
      const body = await readBody(req);
      const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
      const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
      if (!verifyPassword(currentPassword, current.passwordHash)) {
        pwAttempts.push(now);
        loginAttempts.set(pwKey, pwAttempts);
        if (loginAttempts.size > AUTH_THROTTLE_MAX_ENTRIES) pruneLoginAttempts(now);
        recordSecurityEvent("auth.password.change_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { reason: "current_password" },
        });
        return json(res, 401, { error: "Invalid password" });
      }
      if (newPassword.length < 10) {
        return json(res, 400, { error: "Password must be at least 10 characters" });
      }
      if (newPassword === currentPassword) {
        return json(res, 400, { error: "New password must differ from current password" });
      }
      const oldToken = parseCookies(req).aether_session;
      const oldHash = oldToken ? sha256Hex(oldToken) : null;
      loginAttempts.delete(pwKey);
      current.passwordHash = hashPassword(newPassword);
      current.updatedAt = Date.now();
      saveUsers();
      webSessions = webSessions.filter((s) => s.userId !== current.id);
      saveWebSessions();
      clearChallengesForUser(current.id);
      if (oldHash) closeSseClientsForTokenHash(oldHash);
      closeSseClientsForUser(current.id);
      startWebSession(req, res, current);
      auditAction(current, "auth.password.change", null, current.id, { sessionsRevoked: true }, req);
      recordSecurityEvent("auth.password.changed", { req, userId: current.id, username: current.username, detail: { sessionsRevoked: true } });
      return json(res, 200, { user: authUserSummary(current), rotated: true });
    }
    if (action === "step-up" && method === "POST") {
      if (!MULTI_USER) return json(res, 400, { error: "MFA is not available in legacy mode" });
      const current = authenticate(req);
      if (!current) return json(res, 401, { error: "authentication required" });
      if (current.mfaEnabled !== true || !current.mfaSecret) {
        return json(res, 400, { error: "MFA is not enabled" });
      }
      const stepUpKey = `step-up|${current.id}`;
      const stepUpNow = Date.now();
      const stepUpAttempts = (loginAttempts.get(stepUpKey) || []).filter((t) => stepUpNow - t < LOGIN_WINDOW_MS);
      if (stepUpAttempts.length >= LOGIN_MAX_ATTEMPTS) {
        const retryAfter = Math.max(1, Math.ceil((stepUpAttempts[0] + LOGIN_WINDOW_MS - stepUpNow) / 1000));
        loginAttempts.set(stepUpKey, stepUpAttempts);
        recordSecurityEvent("auth.step_up_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { reason: "rate_limited", retryAfter },
        });
        return json(res, 429, { error: "Too many failed login attempts", retryAfter });
      }
      const body = await readBody(req);
      const password = typeof body.password === "string" ? body.password : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!verifyPassword(password, current.passwordHash)) {
        stepUpAttempts.push(stepUpNow);
        loginAttempts.set(stepUpKey, stepUpAttempts);
        if (loginAttempts.size > AUTH_THROTTLE_MAX_ENTRIES) pruneLoginAttempts(stepUpNow);
        recordSecurityEvent("auth.step_up_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { reason: "password" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      const stepUpSecret = decryptUserMfaSecret(current, { persist: false });
      const matchedStep = stepUpSecret
        ? verifyTotp(stepUpSecret, code, { lastStep: current.mfaLastStep || 0, enforceReplay: true })
        : null;
      let recoveryCodeUsed = false;
      if (matchedStep === null) {
        const consumed = consumeRecoveryCode(current.mfaRecoveryCodes || [], code);
        if (consumed.ok) {
          current.mfaRecoveryCodes = consumed.records;
          recoveryCodeUsed = true;
        }
      }
      if (matchedStep === null && !recoveryCodeUsed) {
        stepUpAttempts.push(stepUpNow);
        loginAttempts.set(stepUpKey, stepUpAttempts);
        if (loginAttempts.size > AUTH_THROTTLE_MAX_ENTRIES) pruneLoginAttempts(stepUpNow);
        recordSecurityEvent("auth.step_up_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { reason: "code" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      loginAttempts.delete(stepUpKey);
      if (matchedStep !== null) current.mfaLastStep = matchedStep;
      current.updatedAt = Date.now();
      saveUsers();
      if (!req.aetherSession) return json(res, 401, { error: "authentication required" });
      req.aetherSession.stepUpAt = Date.now();
      saveWebSessions();
      const expiresInSeconds = Math.floor(STEP_UP_TTL_MS / 1000);
      auditAction(current, "auth.step_up", null, current.id, recoveryCodeUsed ? { expiresInSeconds, recoveryCode: true } : { expiresInSeconds }, req);
      recordSecurityEvent("auth.step_up.success", {
        req,
        userId: current.id,
        username: current.username,
        detail: recoveryCodeUsed ? { recoveryCode: true } : null,
      });
      return json(res, 200, { ok: true, expiresInSeconds });
    }
    if (action === "mfa" && parts[3] === "recovery-codes" && parts[4] === "regenerate" && method === "POST") {
      const current = authenticate(req);
      if (!current) return json(res, 401, { error: "authentication required" });
      if (current.mfaEnabled !== true || !current.mfaSecret) {
        return json(res, 400, { error: "MFA is not enabled" });
      }
      const body = await readBody(req);
      const password = typeof body.password === "string" ? body.password : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!verifyPassword(password, current.passwordHash)) {
        recordSecurityEvent("auth.login.mfa_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { action: "regenerate_recovery_codes", reason: "password" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      const regenSecret = decryptUserMfaSecret(current, { persist: false });
      const matched = regenSecret
        ? verifyTotp(regenSecret, code, { lastStep: current.mfaLastStep || 0, enforceReplay: true })
        : null;
      if (matched === null) {
        recordSecurityEvent("auth.login.mfa_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { action: "regenerate_recovery_codes", reason: "code" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      const recoveryCodes = generateRecoveryCodes(10);
      current.mfaRecoveryCodes = hashRecoveryCodes(recoveryCodes);
      current.mfaLastStep = matched;
      current.updatedAt = Date.now();
      saveUsers();
      auditAction(current, "auth.mfa.recovery_regenerate", null, current.id, { recoveryCodes: recoveryCodes.length }, req);
      recordSecurityEvent("auth.mfa.recovery_regenerated", {
        req,
        userId: current.id,
        username: current.username,
        detail: { recoveryCodesGenerated: recoveryCodes.length },
      });
      return json(res, 200, { user: authUserSummary(current), recoveryCodes });
    }
    if (action === "mfa" && ["setup", "enable", "disable"].includes(parts[3]) && method === "POST") {
      const current = authenticate(req);
      if (!current) return json(res, 401, { error: "authentication required" });
      const mfaAction = parts[3];
      if (mfaAction === "setup") {
        if (!secretVault.isConfigured()) {
          return json(res, 503, { error: "MFA secret encryption is not configured" });
        }
        const secret = base32Encode(crypto.randomBytes(20));
        return json(res, 200, {
          secret,
          otpauthUri: otpauthUri(current.username, secret),
          digits: 6,
          period: 30,
          algorithm: "SHA1",
        });
      }
      const body = await readBody(req);
      if (mfaAction === "enable") {
        if (!secretVault.isConfigured()) {
          return json(res, 503, { error: "MFA secret encryption is not configured" });
        }
        const secret = typeof body.secret === "string" ? body.secret.trim() : "";
        const code = typeof body.code === "string" ? body.code.trim() : "";
        const decoded = base32Decode(secret);
        if (!decoded || decoded.length < 10) return json(res, 400, { error: "Invalid secret" });
        const matched = verifyTotp(secret, code, { lastStep: 0, enforceReplay: false });
        if (matched === null) return json(res, 400, { error: "Invalid code" });
        current.mfaSecret = secretVault.encrypt(base32Encode(decoded));
        current.mfaEnabled = true;
        current.mfaLastStep = matched;
        const recoveryCodes = generateRecoveryCodes(10);
        current.mfaRecoveryCodes = hashRecoveryCodes(recoveryCodes);
        current.updatedAt = Date.now();
        if (MULTI_USER) saveUsers();
        auditAction(current, "auth.mfa.enable", null, current.id, { recoveryCodes: recoveryCodes.length }, req);
        recordSecurityEvent("auth.mfa.enabled", {
          req,
          userId: current.id,
          username: current.username,
          detail: { recoveryCodesGenerated: recoveryCodes.length },
        });
        return json(res, 200, { user: authUserSummary(current), recoveryCodes });
      }
      // disable
      if (current.mfaEnabled !== true || !current.mfaSecret) {
        return json(res, 400, { error: "MFA is not enabled" });
      }
      const password = typeof body.password === "string" ? body.password : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!verifyPassword(password, current.passwordHash)) {
        recordSecurityEvent("auth.login.mfa_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { action: "disable", reason: "password" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      const disableSecret = decryptUserMfaSecret(current, { persist: false });
      const matched = disableSecret
        ? verifyTotp(disableSecret, code, {
            lastStep: current.mfaLastStep || 0,
            enforceReplay: true,
          })
        : null;
      if (matched === null) {
        recordSecurityEvent("auth.login.mfa_failed", {
          req,
          userId: current.id,
          username: current.username,
          detail: { action: "disable", reason: "code" },
        });
        return json(res, 401, { error: "Invalid password or code" });
      }
      current.mfaSecret = null;
      current.mfaEnabled = false;
      current.mfaLastStep = 0;
      current.mfaRecoveryCodes = [];
      current.updatedAt = Date.now();
      clearChallengesForUser(current.id);
      if (MULTI_USER) saveUsers();
      auditAction(current, "auth.mfa.disable", null, current.id, null, req);
      recordSecurityEvent("auth.mfa.disabled", { req, userId: current.id, username: current.username });
      return json(res, 200, { user: authUserSummary(current) });
    }
  }

  // GitHub personal OAuth browser flow: unauthenticated starts go back to the
  // login screen instead of a JSON 401. GET requests are CSRF-safe and the
  // state parameter is HMAC-signed, bound to the user, and checked against
  // the short-lived state cookie.
  if (
    parts[1] === "github" &&
    parts[2] === "oauth" &&
    parts.length === 4 &&
    (parts[3] === "start" || parts[3] === "callback") &&
    method === "GET"
  ) {
    const oauthUser = authenticate(req);
    if (!oauthUser) return redirect(res, "/", 302);
    if (parts[3] === "start") return handleGitHubOAuthStart(req, res, oauthUser);
    return await handleGitHubOAuthCallback(req, res, url, oauthUser);
  }

  // ---- Authentication required for everything below ------------------------
  const user = authenticate(req);
  if (!user) return json(res, 401, { error: "authentication required" });
  const isAdmin = user.role === "admin";
  const adminDenied = () => json(res, 403, { error: "admin required" });
  if (
    MULTI_USER &&
    isAdmin &&
    user.mfaEnabled === true &&
    !hasFreshStepUp(req) &&
    ((parts[1] === "users" && parts.length === 3 && (method === "PATCH" || method === "DELETE")) ||
      (parts[1] === "admin" && parts[2] === "settings" && method === "PUT") ||
      (parts[1] === "emergency" && method !== "GET") ||
      (parts[1] === "change-requests" && parts.length === 4 && method === "POST" && ["approve", "reject", "push"].includes(parts[3])))
  ) {
    return json(res, 403, { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" });
  }
  if (
    isAdminMfaBlocked(user, process.env, { multiUser: MULTI_USER }) &&
    isAdminMfaGuardedRequest(method, url.pathname)
  ) {
    return json(res, 403, { error: "Admin MFA is required", code: "ADMIN_MFA_REQUIRED" });
  }
  const canAccessSession = (id) => {
    if (!MULTI_USER || isAdmin) return true;
    const meta = sessionsMeta.find((s) => s.id === id);
    return Boolean(meta && meta.ownerId === user.id);
  };
  const isLastActiveAdmin = (target) =>
    users.filter((u) => u.id !== target.id && u.role === "admin" && u.active !== false).length === 0;

  const emergencyBlock = emergencyRequestBlock(method, url.pathname, user);
  if (emergencyBlock) return json(res, 423, emergencyBlock);

  // ---- Emergency controls --------------------------------------------------
  if (parts[1] === "emergency") {
    if (!isAdmin) return adminDenied();
    if (parts[2] === "status" && parts.length === 3 && method === "GET") {
      return json(res, 200, emergencySnapshot());
    }
    const emergencyAction = parts[2];
    if (
      parts.length === 3 &&
      method === "POST" &&
      [
        "stop-agents",
        "stop-runtimes",
        "freeze-workspace",
        "disable-github-push",
        "disable-ai",
        "suspend-user",
        "revoke-sessions",
        "lockdown",
        "recover",
      ].includes(emergencyAction)
    ) {
      const now = Date.now();
      const body = await readBody(req);
      if (emergencyAction === "stop-agents" || emergencyAction === "stop-runtimes") {
        const result = acpManager.stopAll({ permanent: false });
        const stopped = Number(result?.stopped) || 0;
        const key = emergencyAction === "stop-agents" ? "lastStopAgentsAt" : "lastStopRuntimesAt";
        emergencyState[key] = now;
        emergencyState.updatedAt = now;
        emergencyState.updatedBy = user.username;
        saveEmergencyState();
        const audit = emergencyAction === "stop-agents" ? "emergency.stop_agents" : "emergency.stop_runtimes";
        const eventType = emergencyAction === "stop-agents" ? "emergency.agents_stopped" : "emergency.runtimes_stopped";
        auditAction(user, audit, null, null, { stopped }, req);
        recordSecurityEvent(eventType, { req, userId: user.id, username: user.username, detail: { stopped } });
        return json(res, 200, { ok: true, changed: stopped > 0, stopped, state: emergencySnapshot() });
      }
      if (["freeze-workspace", "disable-github-push", "disable-ai"].includes(emergencyAction)) {
        const def =
          emergencyAction === "freeze-workspace"
            ? { key: "workspaceFrozen", audit: "emergency.freeze_workspace", eventType: "emergency.workspace_frozen" }
            : emergencyAction === "disable-github-push"
              ? { key: "githubPushDisabled", audit: "emergency.disable_github_push", eventType: "emergency.github_push_disabled" }
              : { key: "aiAccessDisabled", audit: "emergency.disable_ai", eventType: "emergency.ai_disabled" };
        const changed = emergencyState[def.key] !== true;
        if (changed) {
          emergencyState[def.key] = true;
          emergencyState.updatedAt = now;
          emergencyState.updatedBy = user.username;
          saveEmergencyState();
        }
        auditAction(user, def.audit, null, null, { changed }, req);
        recordSecurityEvent(def.eventType, { req, userId: user.id, username: user.username, detail: { changed } });
        return json(res, 200, { ok: true, changed, state: emergencySnapshot() });
      }
      if (emergencyAction === "suspend-user") {
        const targetId = typeof body.userId === "string" ? body.userId.trim() : "";
        if (!targetId) return json(res, 400, { error: "Valid userId is required" });
        const target = users.find((u) => u.id === targetId);
        if (!target) return json(res, 404, { error: "user not found" });
        if (target.id === user.id) return json(res, 400, { error: "You cannot suspend your own account" });
        if (target.role === "admin" && target.active !== false && isLastActiveAdmin(target)) {
          return json(res, 409, { error: "Cannot demote or deactivate the last active admin" });
        }
        const changed = target.active !== false;
        if (changed) {
          target.active = false;
          target.updatedAt = now;
          saveUsers();
        }
        const revoked = revokeSessionsWhere((entry) => entry.userId === target.id);
        clearChallengesForUser(target.id);
        auditAction(user, "emergency.suspend_user", null, target.id, { username: target.username, changed, sessionsRevoked: revoked }, req);
        recordSecurityEvent("emergency.user_suspended", {
          req,
          userId: user.id,
          username: user.username,
          detail: { targetUserId: target.id, targetUsername: target.username, changed, sessionsRevoked: revoked },
        });
        return json(res, 200, { ok: true, changed, suspended: true, userId: target.id, sessionsRevoked: revoked, state: emergencySnapshot() });
      }
      if (emergencyAction === "revoke-sessions") {
        const targetId = typeof body.userId === "string" ? body.userId.trim() : "";
        let target = null;
        let revoked = 0;
        if (targetId) {
          target = users.find((u) => u.id === targetId);
          if (!target) return json(res, 404, { error: "user not found" });
          revoked = revokeSessionsWhere((entry) => entry.userId === target.id);
          clearChallengesForUser(target.id);
        } else {
          const token = parseCookies(req).aether_session;
          const keepHash = token ? sha256Hex(token) : null;
          revoked = revokeSessionsWhere((entry) => !keepHash || entry.tokenHash !== keepHash);
          mfaChallenges.clear();
        }
        auditAction(user, "emergency.revoke_sessions", null, target?.id || null, {
          sessionsRevoked: revoked,
          scope: targetId ? "user" : "all_except_current",
        }, req);
        recordSecurityEvent("emergency.sessions_revoked", {
          req,
          userId: user.id,
          username: user.username,
          detail: { sessionsRevoked: revoked, targetUserId: target?.id || null },
        });
        return json(res, 200, { ok: true, changed: revoked > 0, revokedSessions: revoked, state: emergencySnapshot() });
      }
      if (emergencyAction === "lockdown") {
        const wasLockdown = emergencyState.lockdown === true;
        emergencyState.lockdown = true;
        emergencyState.workspaceFrozen = true;
        emergencyState.githubPushDisabled = true;
        emergencyState.aiAccessDisabled = true;
        emergencyState.lastLockdownAt = now;
        emergencyState.updatedAt = now;
        emergencyState.updatedBy = user.username;
        saveEmergencyState();
        const stopResult = acpManager.stopAll({ permanent: false });
        const stopped = Number(stopResult?.stopped) || 0;
        const token = parseCookies(req).aether_session;
        const keepHash = token ? sha256Hex(token) : null;
        const revoked = revokeSessionsWhere((entry) => !keepHash || entry.tokenHash !== keepHash);
        mfaChallenges.clear();
        auditAction(user, "emergency.lockdown", null, null, { changed: !wasLockdown, stopped, sessionsRevoked: revoked }, req);
        recordSecurityEvent("emergency.lockdown", {
          req,
          userId: user.id,
          username: user.username,
          severity: "critical",
          detail: { stoppedAgents: stopped, sessionsRevoked: revoked, changed: !wasLockdown },
        });
        return json(res, 200, { ok: true, changed: !wasLockdown, stopped, sessionsRevoked: revoked, state: emergencySnapshot() });
      }
      if (emergencyAction === "recover") {
        const confirmation = typeof body.confirmation === "string" ? body.confirmation.trim() : "";
        if (confirmation !== "RECOVER") return json(res, 400, { error: "Invalid confirmation" });
        const changed =
          emergencyState.lockdown ||
          emergencyState.workspaceFrozen ||
          emergencyState.githubPushDisabled ||
          emergencyState.aiAccessDisabled;
        if (changed) {
          emergencyState.lockdown = false;
          emergencyState.workspaceFrozen = false;
          emergencyState.githubPushDisabled = false;
          emergencyState.aiAccessDisabled = false;
          emergencyState.lastRecoveryAt = now;
          emergencyState.updatedAt = now;
          emergencyState.updatedBy = user.username;
          saveEmergencyState();
        }
        auditAction(user, "emergency.recover", null, null, { changed }, req);
        recordSecurityEvent("emergency.recovered", {
          req,
          userId: user.id,
          username: user.username,
          detail: { changed },
        });
        return json(res, 200, { ok: true, changed, state: emergencySnapshot() });
      }
    }
  }

  // ---- Users ---------------------------------------------------------------
  if (parts[1] === "users") {
    if (!isAdmin) return adminDenied();
    if (parts.length === 2 && method === "GET") {
      return json(res, 200, users.map(publicUser));
    }
    if (parts.length === 2 && method === "POST") {
      const body = await readBody(req);
      const username = validateUsername(body.username);
      if (!username) return json(res, 400, { error: "Invalid username" });
      if (typeof body.password !== "string" || body.password.length < 10) {
        return json(res, 400, { error: "Password must be at least 10 characters" });
      }
      const role = body.role === undefined ? "developer" : body.role;
      if (role !== "admin" && role !== "developer") return json(res, 400, { error: "Invalid role" });
      if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
        return json(res, 409, { error: "Username already exists" });
      }
      const now = Date.now();
      const created = {
        id: crypto.randomUUID(),
        username,
        passwordHash: hashPassword(body.password),
        role,
        active: true,
        mfaEnabled: false,
        mfaSecret: null,
        mfaRecoveryCodes: [],
        mfaLastStep: 0,
        lastLoginAt: null,
        aiMonthlyTokenLimit: null,
        aiMonthlyCostLimit: null,
        createdAt: now,
        updatedAt: now,
      };
      const tokenLimit = parseTaskLimitField(body.aiMonthlyTokenLimit, "aiMonthlyTokenLimit");
      const costLimit = parseTaskLimitField(body.aiMonthlyCostLimit, "aiMonthlyCostLimit");
      if (tokenLimit.error || costLimit.error) {
        return json(res, 400, { error: tokenLimit.error || costLimit.error });
      }
      if (tokenLimit.present) created.aiMonthlyTokenLimit = tokenLimit.value;
      if (costLimit.present) created.aiMonthlyCostLimit = costLimit.value;
      users.push(created);
      saveUsers();
      auditAction(user, "user.create", null, created.id, { username, role }, req);
      return json(res, 201, publicUser(created));
    }
    if (parts.length === 3) {
      const targetId = safeDecode(parts[2]);
      const target = users.find((u) => u.id === targetId);
      if (method === "PATCH") {
        if (!target) return json(res, 404, { error: "user not found" });
        const body = await readBody(req);
        const nextRole = body.role !== undefined ? body.role : target.role;
        if (nextRole !== "admin" && nextRole !== "developer") return json(res, 400, { error: "Invalid role" });
        const nextActive = body.active !== undefined ? Boolean(body.active) : target.active !== false;
        const losingLastAdmin =
          target.role === "admin" &&
          target.active !== false &&
          (nextRole !== "admin" || !nextActive) &&
          isLastActiveAdmin(target);
        if (losingLastAdmin) return json(res, 409, { error: "Cannot demote or deactivate the last active admin" });
        let resetMfa = false;
        let revokeSessions = !nextActive;
        if (body.password !== undefined) {
          if (typeof body.password !== "string" || body.password.length < 10) {
            return json(res, 400, { error: "Password must be at least 10 characters" });
          }
          target.passwordHash = hashPassword(body.password);
          revokeSessions = true;
        }
        const tokenLimit = parseTaskLimitField(body.aiMonthlyTokenLimit, "aiMonthlyTokenLimit");
        const costLimit = parseTaskLimitField(body.aiMonthlyCostLimit, "aiMonthlyCostLimit");
        if (tokenLimit.error || costLimit.error) {
          return json(res, 400, { error: tokenLimit.error || costLimit.error });
        }
        if (tokenLimit.present) target.aiMonthlyTokenLimit = tokenLimit.value;
        if (costLimit.present) target.aiMonthlyCostLimit = costLimit.value;
        if (body.resetMfa === true) {
          target.mfaSecret = null;
          target.mfaEnabled = false;
          target.mfaLastStep = 0;
          target.mfaRecoveryCodes = [];
          clearChallengesForUser(target.id);
          resetMfa = true;
          revokeSessions = true;
        }
        target.role = nextRole;
        target.active = nextActive;
        target.updatedAt = Date.now();
        saveUsers();
        if (revokeSessions) {
          webSessions = webSessions.filter((s) => s.userId !== target.id);
          saveWebSessions();
          clearChallengesForUser(target.id);
          closeSseClientsForUser(target.id);
        }
        auditAction(user, "user.update", null, target.id, { role: target.role, active: target.active }, req);
        if (resetMfa) {
          auditAction(user, "user.reset_mfa", null, target.id, { username: target.username }, req);
          recordSecurityEvent("auth.mfa.reset", {
            req,
            userId: target.id,
            username: target.username,
            detail: { by: user.username },
            severity: "warning",
          });
        }
        return json(res, 200, publicUser(target));
      }
      if (method === "DELETE") {
        if (!target) return json(res, 404, { error: "user not found" });
        if (target.id === user.id) return json(res, 409, { error: "Cannot delete your own account" });
        if (target.role === "admin" && isLastActiveAdmin(target)) {
          return json(res, 409, { error: "Cannot delete the last active admin" });
        }
        users = users.filter((u) => u.id !== target.id);
        saveUsers();
        webSessions = webSessions.filter((s) => s.userId !== target.id);
        saveWebSessions();
        closeSseClientsForUser(target.id);
        permissions = permissions.filter((p) => p.userId !== target.id);
        savePermissions();
        auditAction(user, "user.delete", null, target.id, { username: target.username }, req);
        return json(res, 200, { ok: true });
      }
    }
  }

  // ---- Audit ---------------------------------------------------------------
  if (parts[1] === "audit" && parts[2] === "verify" && parts.length === 3 && method === "GET") {
    if (!isAdmin) return adminDenied();
    const chainResult = verifyAuditChain(auditLog);
    const checkpoint = verifyAuditCheckpoints({
      checkpointsState: readAuditCheckpoints(AUDIT_CHECKPOINT_FILE),
      chain: chainResult,
      entries: auditLog,
      key: AUDIT_ANCHOR_KEY,
    });
    return json(res, 200, { ...chainResult, checkpoint });
  }
  if (parts[1] === "audit" && parts[2] === "checkpoint" && parts.length === 3 && method === "POST") {
    if (!isAdmin) return adminDenied();
    if (!AUDIT_ANCHOR_KEY) return json(res, 503, { error: "Audit anchor key is not configured" });
    const chainResult = verifyAuditChain(auditLog);
    if (!chainResult.ok) {
      return json(res, 409, { error: "Audit chain verification failed", code: "AUDIT_CHAIN_INVALID", reason: chainResult.reason || null });
    }
    const checkpointCheck = verifyAuditCheckpoints({
      checkpointsState: readAuditCheckpoints(AUDIT_CHECKPOINT_FILE),
      chain: chainResult,
      entries: auditLog,
      key: AUDIT_ANCHOR_KEY,
    });
    if (!checkpointCheck.ok) {
      return json(res, 409, {
        error: "Audit checkpoint verification failed",
        code: "AUDIT_CHECKPOINT_INVALID",
        reason: checkpointCheck.reason || null,
      });
    }
    auditAction(user, "audit.checkpoint", null, null, { count: checkpointCheck.count }, req);
    const latestChain = verifyAuditChain(auditLog);
    const written = appendAuditCheckpoint(AUDIT_CHECKPOINT_FILE, latestChain, AUDIT_ANCHOR_KEY);
    if (!written.ok) {
      return json(res, 409, {
        error: "Audit checkpoint verification failed",
        code: "AUDIT_CHECKPOINT_INVALID",
        reason: written.error || null,
      });
    }
    return json(res, 200, {
      ok: true,
      appended: Boolean(written.appended),
      count: written.count,
      checkpoint: written.checkpoint,
      chain: latestChain,
    });
  }
  if (parts[1] === "audit" && parts.length === 2 && method === "GET") {
    if (!isAdmin) return adminDenied();
    const limitRaw = Number(url.searchParams.get("limit") || 200);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(AUDIT_LIMIT, 1000, Math.floor(limitRaw)) : 200;
    const actionFilter = (url.searchParams.get("action") || "").trim().toLowerCase();
    const projectFilter = url.searchParams.get("projectId");
    const actorFilter = url.searchParams.get("actorId");
    const sinceRaw = url.searchParams.get("since");
    const untilRaw = url.searchParams.get("until");
    const since = sinceRaw !== null && sinceRaw !== "" && Number.isFinite(Number(sinceRaw)) ? Number(sinceRaw) : null;
    const until = untilRaw !== null && untilRaw !== "" && Number.isFinite(Number(untilRaw)) ? Number(untilRaw) : null;
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    let list = auditLog;
    if (actionFilter) list = list.filter((e) => String(e.action || "").toLowerCase().includes(actionFilter));
    if (projectFilter !== null && projectFilter !== "") list = list.filter((e) => e.projectId === projectFilter);
    if (actorFilter !== null && actorFilter !== "") list = list.filter((e) => e.actorId === actorFilter);
    if (since !== null) list = list.filter((e) => Number(e.at) >= since);
    if (until !== null) list = list.filter((e) => Number(e.at) <= until);
    if (q) {
      list = list.filter((e) => {
        const hay = `${e.actorUsername || ""}\n${e.action || ""}\n${e.targetId || ""}\n${JSON.stringify(e.detail ?? null)}`.toLowerCase();
        return hay.includes(q);
      });
    }
    return json(res, 200, list.slice(0, limit));
  }

  // ---- Projects ------------------------------------------------------------
  // ---- Settings ------------------------------------------------------------
  if (parts[1] === "settings" && parts.length === 2 && (method === "GET" || method === "PUT")) {
    if (method === "GET") return json(res, 200, { settings: effectiveUserSettings(user.id) });
    const body = await readBody(req);
    const { patch, errors } = cleanUserSettingsPatch(body);
    if (errors.length) return json(res, 400, { error: errors[0] });
    const existing = settingsStore.byUser[user.id] && typeof settingsStore.byUser[user.id] === "object" ? settingsStore.byUser[user.id] : {};
    settingsStore.byUser[user.id] = { ...existing, ...patch, updatedAt: Date.now() };
    saveSettings();
    return json(res, 200, { settings: effectiveUserSettings(user.id) });
  }
  if (parts[1] === "admin" && parts[2] === "settings" && parts.length === 3 && (method === "GET" || method === "PUT")) {
    if (!isAdmin) return adminDenied();
    if (method === "GET") return json(res, 200, { settings: effectiveSystemSettings() });
    const body = await readBody(req);
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(body, "announcement") && body.announcement !== undefined) {
      if (typeof body.announcement !== "string" || body.announcement.length > 280) {
        return json(res, 400, { error: "announcement must be a string <=280 characters" });
      }
      patch.announcement = body.announcement;
    }
    if (Object.prototype.hasOwnProperty.call(body, "defaultTheme") && body.defaultTheme !== undefined) {
      if (!THEME_VALUES.includes(body.defaultTheme)) return json(res, 400, { error: "Invalid defaultTheme" });
      patch.defaultTheme = body.defaultTheme;
    }
    const now = Date.now();
    settingsStore.system = { ...effectiveSystemSettings(), ...patch, updatedAt: now };
    saveSettings();
    auditAction(user, "settings.system.update", null, null, patch, req);
    return json(res, 200, { settings: effectiveSystemSettings() });
  }

  // ---- Tasks ---------------------------------------------------------------
  if (parts[1] === "tasks") {
    if (parts.length === 2 && method === "GET") {
      let list = isAdmin
        ? [...tasks]
        : tasks.filter((t) => t.assigneeId === user.id || t.createdBy === user.id);
      const projectFilter = url.searchParams.get("projectId");
      const statusFilter = url.searchParams.get("status");
      const assigneeFilter = url.searchParams.get("assigneeId");
      if (projectFilter) list = list.filter((t) => t.projectId === projectFilter);
      if (statusFilter) list = list.filter((t) => t.status === statusFilter);
      if (assigneeFilter) list = list.filter((t) => t.assigneeId === assigneeFilter);
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return json(res, 200, list.map(enrichTask));
    }
    if (parts.length === 2 && method === "POST") {
      if (!isAdmin) return adminDenied();
      const body = await readBody(req);
      const { fields, errors } = cleanTaskFields(body);
      if (errors.length) return json(res, 400, { error: errors[0] });
      const now = Date.now();
      const task = {
        id: crypto.randomUUID(),
        title: fields.title,
        description: fields.description,
        projectId: fields.projectId,
        assigneeId: fields.assigneeId,
        createdBy: user.id,
        status: fields.status,
        priority: fields.priority,
        dueDate: fields.dueDate,
        labels: fields.labels,
        aiTokenBudget: fields.aiTokenBudget,
        createdAt: now,
        updatedAt: now,
        completedAt: fields.status === "done" ? now : null,
      };
      tasks.push(task);
      saveTasks();
      if (task.assigneeId && task.assigneeId !== user.id) {
        createNotification(task.assigneeId, {
          type: "task.assigned",
          title: "Tapşırıq təyin edildi",
          body: `${user.username} sizə tapşırıq verdi: ${task.title}`,
          level: "info",
          link: "tasks",
          meta: { taskId: task.id },
        });
      }
      auditAction(user, "task.create", task.projectId, task.id, { title: task.title, assigneeId: task.assigneeId }, req);
      return json(res, 201, enrichTask(task));
    }
    if (parts.length === 3) {
      const taskId = safeDecode(parts[2]);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return json(res, 404, { error: "task not found" });
      if (method === "PATCH") {
        const body = await readBody(req);
        if (!isAdmin) {
          const keys = Object.keys(body);
          if (keys.some((k) => k !== "status")) return json(res, 403, { error: "only status can be changed" });
          if (task.assigneeId !== user.id) return json(res, 403, { error: "only the assignee can change status" });
          if (!TASK_STATUSES.includes(body.status)) return json(res, 400, { error: "Invalid status" });
          const prevStatus = task.status;
          task.status = body.status;
          task.completedAt = body.status === "done" ? (prevStatus === "done" ? task.completedAt || Date.now() : Date.now()) : null;
          task.updatedAt = Date.now();
          saveTasks();
          auditAction(user, "task.update", task.projectId, task.id, { status: task.status }, req);
          return json(res, 200, enrichTask(task));
        }
        const oldAssignee = task.assigneeId;
        const { fields, errors } = cleanTaskFields(body, { existing: task });
        if (errors.length) return json(res, 400, { error: errors[0] });
        Object.assign(task, fields);
        const now = Date.now();
        task.updatedAt = now;
        if (task.status === "done") {
          if (!task.completedAt) task.completedAt = now;
        } else {
          task.completedAt = null;
        }
        saveTasks();
        if (fields.assigneeId !== undefined && fields.assigneeId && fields.assigneeId !== oldAssignee && fields.assigneeId !== user.id) {
          createNotification(fields.assigneeId, {
            type: "task.assigned",
            title: "Tapşırıq təyin edildi",
            body: `${user.username} sizə tapşırıq verdi: ${task.title}`,
            level: "info",
            link: "tasks",
            meta: { taskId: task.id },
          });
        }
        auditAction(user, "task.update", task.projectId, task.id, { fields: Object.keys(fields) }, req);
        return json(res, 200, enrichTask(task));
      }
      if (method === "DELETE") {
        if (!isAdmin) return adminDenied();
        tasks = tasks.filter((t) => t.id !== task.id);
        saveTasks();
        auditAction(user, "task.delete", task.projectId, task.id, { title: task.title }, req);
        return json(res, 200, { ok: true });
      }
    }
  }

  // ---- Notifications -------------------------------------------------------
  if (parts[1] === "notifications") {
    if (parts.length === 2 && method === "GET") {
      const unreadOnly = ["1", "true", "on", "yes"].includes(String(url.searchParams.get("unread") || "").toLowerCase());
      const limitRaw = Number(url.searchParams.get("limit") || 100);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 100;
      const mine = notifications
        .filter((n) => n.userId === user.id)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const unreadCount = mine.filter((n) => !n.read).length;
      const list = (unreadOnly ? mine.filter((n) => !n.read) : mine).slice(0, limit);
      return json(res, 200, { notifications: list, unreadCount });
    }
    if (parts.length === 3 && parts[2] === "read-all" && method === "POST") {
      let changed = false;
      for (const n of notifications) {
        if (n.userId === user.id && !n.read) {
          n.read = true;
          changed = true;
        }
      }
      if (changed) saveNotifications();
      return json(res, 200, { ok: true, unreadCount: 0 });
    }
    if (parts.length === 4 && parts[3] === "read" && method === "POST") {
      const id = safeDecode(parts[2]);
      const notification = notifications.find((n) => n.id === id && n.userId === user.id);
      if (!notification) return json(res, 404, { error: "notification not found" });
      if (!notification.read) {
        notification.read = true;
        saveNotifications();
      }
      return json(res, 200, { notification });
    }
  }

  // ---- Security ------------------------------------------------------------
  if (parts[1] === "security") {
    if (parts[2] === "events" && parts.length === 3 && method === "GET") {
      if (!isAdmin) return adminDenied();
      const limitRaw = Number(url.searchParams.get("limit") || 200);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(1000, Math.floor(limitRaw)) : 200;
      const typeFilter = url.searchParams.get("type");
      const sinceRaw = url.searchParams.get("since");
      const since = sinceRaw !== null && sinceRaw !== "" && Number.isFinite(Number(sinceRaw)) ? Number(sinceRaw) : null;
      let list = securityEvents;
      if (typeFilter) list = list.filter((e) => String(e.type || "").startsWith(typeFilter));
      if (since !== null) list = list.filter((e) => Number(e.at) >= since);
      return json(res, 200, list.slice(0, limit));
    }
    if (parts[2] === "sessions" && parts.length === 3 && method === "GET") {
      if (!isAdmin) return adminDenied();
      pruneWebSessions();
      saveWebSessions();
      const rawToken = parseCookies(req).aether_session;
      const currentHash = rawToken ? sha256Hex(rawToken) : null;
      const list = webSessions
        .map((s) => {
          const owner = users.find((u) => u.id === s.userId);
          return {
            id: stableSessionId(s),
            userId: s.userId,
            username: owner?.username || null,
            role: owner?.role || null,
            createdAt: s.createdAt,
            lastSeenAt: s.lastSeenAt,
            expiresAt: s.expiresAt,
            ip: s.ip || null,
            userAgent: s.userAgent || null,
            current: Boolean(currentHash && s.tokenHash === currentHash),
          };
        })
        .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
      return json(res, 200, { sessions: list });
    }
    if (parts[2] === "sessions" && parts.length === 4 && method === "DELETE") {
      if (!isAdmin) return adminDenied();
      const sessionId = safeDecode(parts[3]);
      const entry = webSessions.find((s) => stableSessionId(s) === sessionId);
      if (!entry) return json(res, 404, { error: "session not found" });
      const owner = users.find((u) => u.id === entry.userId);
      webSessions = webSessions.filter((s) => s !== entry);
      saveWebSessions();
      closeSseClientsForTokenHash(entry.tokenHash);
      auditAction(user, "security.session.revoke", null, entry.userId, { sessionId, userId: entry.userId }, req);
      recordSecurityEvent("security.session.revoked", {
        req,
        userId: entry.userId,
        username: owner?.username || null,
        detail: { sessionId, by: user.username },
      });
      return json(res, 200, { ok: true });
    }
  }

  // ---- AI usage ------------------------------------------------------------
  if (parts[1] === "usage") {
    if (parts[2] === "me" && parts.length === 3 && method === "GET") {
      const month = validMonthParam(url.searchParams.get("month"));
      if (!month) return json(res, 400, { error: "month must be YYYY-MM" });
      return json(res, 200, computeUserUsage(user.id, month, MULTI_USER ? user : null));
    }
    if (parts.length === 2 && method === "GET") {
      if (!isAdmin) return adminDenied();
      const month = validMonthParam(url.searchParams.get("month"));
      if (!month) return json(res, 400, { error: "month must be YYYY-MM" });
      const userIdFilter = url.searchParams.get("userId");
      let targetUsers;
      if (userIdFilter) {
        targetUsers = users.filter((u) => u.id === userIdFilter);
        if (!targetUsers.length && !MULTI_USER && userIdFilter === "local") {
          targetUsers = [{ id: "local", username: "local", role: "admin" }];
        }
        if (!targetUsers.length) return json(res, 404, { error: "user not found" });
      } else {
        targetUsers = MULTI_USER ? users : [{ id: "local", username: "local", role: "admin" }];
      }
      const rows = targetUsers.map((u) => {
        const uu = computeUserUsage(u.id, month, MULTI_USER ? u : null);
        return { userId: u.id, username: u.username, role: u.role, ...uu.totals, limit: uu.limit };
      });
      const { start, end } = monthBoundsUtc(month);
      const ids = new Set(targetUsers.map((u) => u.id));
      const aggRaw = { ...emptyTotals(), unpricedTokens: 0 };
      for (const rec of usageStore.records) {
        if (!rec || !ids.has(rec.userId) || typeof rec.at !== "number" || rec.at < start || rec.at >= end) continue;
        addRecordToTotals(aggRaw, rec);
      }
      return json(res, 200, {
        month,
        users: rows,
        totals: finalizeTotals(aggRaw),
        pricing: { configured: pricingInfo().configured, models: pricingInfo().models },
      });
    }
  }

  // ---- System metrics ------------------------------------------------------
  if (parts[1] === "system" && parts[2] === "metrics" && parts.length === 3 && method === "GET") {
    if (!isAdmin) return adminDenied();
    return json(res, 200, computeSystemMetrics());
  }

  // ---- Runtime status ------------------------------------------------------
  if (parts[1] === "runtime" && parts[2] === "status" && parts.length === 3 && method === "GET") {
    return json(res, 200, {
      ...(await terminalStatus()),
      runtimeIsolation: getRuntimePolicy(),
      acp: acpManager.getStatus(),
    });
  }

  // ---- GitHub status -------------------------------------------------------
  if (parts[1] === "github" && parts[2] === "connection" && parts.length === 3 && method === "GET") {
    const connection = githubConnectionStore.getPublic(user.id);
    const serverIntegrationConfigured = isGitHubAppConfigured() || Boolean(process.env.GITHUB_TOKEN);
    return json(res, 200, {
      oauth: githubOAuthSummary(req),
      connection,
      serverIntegration: { configured: serverIntegrationConfigured },
      capabilities: {
        repoDiscovery: Boolean(connection.connected),
        personalSnapshotReadFallback: Boolean(connection.connected && !serverIntegrationConfigured),
      },
    });
  }

  if (parts[1] === "github" && parts[2] === "oauth" && parts[3] === "disconnect" && parts.length === 4 && method === "POST") {
    const existed = githubConnectionStore.disconnect(user.id);
    if (existed) auditAction(user, "github.disconnect", null, user.id, null, req);
    return json(res, 200, { ok: true, connection: githubConnectionStore.getPublic(user.id) });
  }

  if (parts[1] === "github" && parts[2] === "repos" && parts.length === 3 && method === "GET") {
    const auth = requireGitHubPersonalToken(res, user);
    if (!auth) return;
    const config = resolveGitHubOAuthConfig(process.env);
    const apiBase = (config.apiBase || GITHUB_API_BASE).replace(/\/+$/, "");
    const pageRaw = Number(url.searchParams.get("page") || "1");
    const perPageRaw = Number(url.searchParams.get("perPage") || url.searchParams.get("per_page") || "50");
    const page = Number.isFinite(pageRaw) ? Math.min(1000, Math.max(1, Math.trunc(pageRaw))) : 1;
    const perPage = Number.isFinite(perPageRaw) ? Math.min(100, Math.max(1, Math.trunc(perPageRaw))) : 50;
    const q = String(url.searchParams.get("q") || "").trim().slice(0, 100);
    const query = new URLSearchParams();
    let endpoint;
    if (q) {
      query.set("q", `${q} user:${auth.connection.login}`);
      query.set("sort", "updated");
      query.set("order", "desc");
      query.set("per_page", String(perPage));
      query.set("page", String(page));
      endpoint = `${apiBase}/search/repositories?${query.toString()}`;
    } else {
      query.set("affiliation", "owner,collaborator,organization_member");
      query.set("visibility", "all");
      query.set("sort", "updated");
      query.set("direction", "desc");
      query.set("per_page", String(perPage));
      query.set("page", String(page));
      endpoint = `${apiBase}/user/repos?${query.toString()}`;
    }
    const result = await fetchGitHubPersonal(config, endpoint, auth.token);
    if (!result.ok) return sendGitHubPersonalFailure(res, result);
    const importedSet = new Set(projects.map((p) => `${p.owner}/${p.repo}`.toLowerCase()));
    const items = repoListFromGitHubApi(result.data, importedSet);
    const linkHeader = String(githubHeaderValue(result.headers, "link") || "");
    const rate = githubRateLimitInfo(result.headers);
    const totalFromSearch =
      q && result.data && typeof result.data.total_count === "number" ? result.data.total_count : null;
    const hasMore = q
      ? totalFromSearch !== null
        ? page * perPage < totalFromSearch
        : items.length === perPage
      : /rel="next"/i.test(linkHeader);
    return json(res, 200, {
      items,
      page,
      perPage,
      hasMore,
      total: totalFromSearch,
      query: q || null,
      source: q ? "search" : "user-repos",
      rateLimit: {
        remaining: rate.remaining,
        resetAt: rate.reset !== null ? rate.reset * 1000 : null,
      },
    });
  }

  if (
    parts[1] === "github" &&
    parts[2] === "repos" &&
    parts.length === 6 &&
    parts[5] === "branches" &&
    method === "GET"
  ) {
    const auth = requireGitHubPersonalToken(res, user);
    if (!auth) return;
    const owner = safeDecode(parts[3]);
    const repo = safeDecode(parts[4]);
    if (!GITHUB_OWNER_REPO_RE.test(owner) || !GITHUB_OWNER_REPO_RE.test(repo)) {
      return json(res, 400, { error: "Invalid GitHub owner or repository" });
    }
    const config = resolveGitHubOAuthConfig(process.env);
    const apiBase = (config.apiBase || GITHUB_API_BASE).replace(/\/+$/, "");
    const endpoint = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`;
    const result = await fetchGitHubPersonal(config, endpoint, auth.token);
    if (!result.ok) {
      return sendGitHubPersonalFailure(res, result, {
        notFoundMessage: "Repository not found on GitHub or access is denied",
      });
    }
    const rawBranches = Array.isArray(result.data) ? result.data : [];
    const branches = rawBranches
      .map((branch) => ({
        name: typeof branch?.name === "string" ? branch.name.trim() : "",
        sha: typeof branch?.commit?.sha === "string" ? branch.commit.sha : null,
        protected: Boolean(branch?.protected),
      }))
      .filter((branch) => branch.name);
    return json(res, 200, { owner, repo, branches });
  }

  if (parts[1] === "github" && parts[2] === "status" && parts.length === 3 && method === "GET") {
    if (!isAdmin) return adminDenied();
    const appConfigured = isGitHubAppConfigured();
    const tokenConfigured = Boolean(process.env.GITHUB_TOKEN);
    const webhookConfigured = Boolean(GITHUB_WEBHOOK_SECRET);
    const authMode = appConfigured ? "app" : tokenConfigured ? "token" : "none";
    const configured = authMode !== "none";
    return json(res, 200, {
      configured,
      authMode,
      apiBase: GITHUB_API_BASE,
      appId: appConfigured ? String(process.env.GITHUB_APP_ID || "").trim() : false,
      installationId: Boolean(String(process.env.GITHUB_APP_INSTALLATION_ID || "").trim()),
      webhookConfigured,
      capabilities: { app: appConfigured, webhook: webhookConfigured, branchProtection: false },
      message: configured
        ? `GitHub authentication configured (${authMode})`
        : "GitHub authentication is not configured (set GitHub App credentials or GITHUB_TOKEN)",
    });
  }

  if (parts[1] === "projects") {
    if (parts.length === 2 && method === "GET") {
      const visible = isAdmin ? projects : projects.filter((p) => canAccessProject(user, p.id));
      return json(res, 200, visible.map((p) => projectPublic(p, user)));
    }
    if (parts.length === 2 && method === "POST") {
      if (!isAdmin) return adminDenied();
      const body = await readBody(req);
      const repoInfo = parseGitHubRepo(body.repoUrl);
      if (!repoInfo) return json(res, 400, { error: "Invalid GitHub repository URL" });
      if (
        projects.some(
          (p) => p.owner.toLowerCase() === repoInfo.owner.toLowerCase() && p.repo.toLowerCase() === repoInfo.repo.toLowerCase(),
        )
      ) {
        return json(res, 409, { error: "Project for this repository already exists" });
      }
      const branchRaw = body.defaultBranch === undefined || body.defaultBranch === null ? "" : String(body.defaultBranch).trim();
      let branchOverride = "";
      try {
        branchOverride = normalizeBranch(branchRaw);
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      let defaultBranch = branchOverride || "main";
      let baseSha = null;
      const serverGitHubConfigured = isGitHubAppConfigured() || Boolean(process.env.GITHUB_TOKEN);
      // A connected personal account can be used ONLY as a read fallback for
      // importing a snapshot when the server has no trusted integration
      // configured. Push/sync still requires the server GitHub App/token.
      const personalReadToken = serverGitHubConfigured
        ? undefined
        : githubConnectionStore.getToken(user.id) || null;
      try {
        const repoRes = await ghFetch(`/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}`, {
          owner: repoInfo.owner,
          repo: repoInfo.repo,
          token: personalReadToken,
        });
        if (repoRes.ok && repoRes.data?.default_branch && !branchOverride) defaultBranch = repoRes.data.default_branch;
      } catch {
        /* GitHub API unavailable: continue with default branch / HEAD */
      }
      try {
        const ref = branchOverride || defaultBranch;
        const commitRes = await ghFetch(
          `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/commits/${encodeRefPath(ref)}`,
          { owner: repoInfo.owner, repo: repoInfo.repo, token: personalReadToken },
        );
        if (commitRes.ok && commitRes.data?.sha) baseSha = commitRes.data.sha;
      } catch {
        /* GitHub API unavailable */
      }
      const id = crypto.randomUUID();
      const now = Date.now();
      const project = {
        id,
        name: (typeof body.name === "string" && body.name.trim()) || repoInfo.repo,
        repoUrl: String(body.repoUrl).trim(),
        owner: repoInfo.owner,
        repo: repoInfo.repo,
        defaultBranch,
        baseSha,
        baseDir: projectBaseDir(id),
        createdBy: user.id,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await downloadProjectSnapshot(project, baseSha, personalReadToken);
      } catch (err) {
        try {
          fs.rmSync(path.join(REPOS_DIR, id), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        return json(res, 502, { error: `Could not download repository snapshot: ${err.message}` });
      }
      projects.push(project);
      saveProjects();
      auditAction(
        user,
        "project.create",
        project.id,
        project.id,
        {
          owner: project.owner,
          repo: project.repo,
          baseSha,
          snapshotAuth: personalReadToken
            ? "personal-read"
            : serverGitHubConfigured
              ? "server"
              : "anonymous",
        },
        req,
      );
      return json(res, 201, projectPublic(project, user));
    }
    if (parts.length >= 3) {
      const projectId = safeDecode(parts[2]);
      if (parts.length === 3 && method === "DELETE") {
        if (!isAdmin) return adminDenied();
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        for (const cr of changeRequests.filter((c) => c.projectId === projectId)) {
          try {
            fs.rmSync(snapshotPathFor(cr.id), { force: true });
          } catch {
            /* ignore */
          }
        }
        changeRequests = changeRequests.filter((c) => c.projectId !== projectId);
        saveChangeRequests();
        permissions = permissions.filter((p) => p.projectId !== projectId);
        savePermissions();
        for (const w of userWorkspaces.filter((x) => x.projectId === projectId)) {
          try {
            fs.rmSync(w.dir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          try {
            fs.rmSync(w.baselineFile, { force: true });
          } catch {
            /* ignore */
          }
        }
        userWorkspaces = userWorkspaces.filter((w) => w.projectId !== projectId);
        saveUserWorkspaces();
        projects = projects.filter((p) => p.id !== projectId);
        saveProjects();
        try {
          fs.rmSync(path.join(REPOS_DIR, projectId), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        auditAction(user, "project.delete", projectId, projectId, { owner: project.owner, repo: project.repo }, req);
        return json(res, 200, { ok: true });
      }
      if (parts.length === 4 && parts[3] === "sync" && method === "POST") {
        if (!isAdmin) return adminDenied();
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        let sha = null;
        try {
          const commitRes = await ghFetch(
            `/repos/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}/commits/${encodeRefPath(project.defaultBranch)}`,
            { owner: project.owner, repo: project.repo },
          );
          if (!commitRes.ok) return json(res, 502, { error: ghMessage(commitRes, "Could not resolve branch") });
          sha = commitRes.data?.sha || null;
        } catch (err) {
          return json(res, 502, { error: err.message || String(err) });
        }
        if (!sha) return json(res, 502, { error: "Could not resolve branch head" });
        try {
          await downloadProjectSnapshot(project, sha);
        } catch (err) {
          return json(res, 502, { error: `Could not download repository snapshot: ${err.message}` });
        }
        project.baseSha = sha;
        project.updatedAt = Date.now();
        saveProjects();
        auditAction(user, "project.sync", project.id, project.id, { baseSha: sha }, req);
        return json(res, 200, projectPublic(project, user));
      }
      if (parts.length === 4 && parts[3] === "permissions" && (method === "GET" || method === "PUT")) {
        if (!isAdmin) return adminDenied();
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        if (method === "GET") {
          const list = permissions
            .filter((p) => p.projectId === projectId)
            .map((p) => ({
              userId: p.userId,
              username: users.find((u) => u.id === p.userId)?.username || "",
              paths: Array.isArray(p.paths) ? [...p.paths] : [],
              denyPaths: Array.isArray(p.denyPaths) ? [...p.denyPaths] : [],
              updatedAt: p.updatedAt,
            }));
          return json(res, 200, list);
        }
        const body = await readBody(req);
        const userId = typeof body.userId === "string" ? body.userId : "";
        const target = users.find((u) => u.id === userId);
        if (!target) return json(res, 400, { error: "Valid userId is required" });
        if (!Array.isArray(body.paths)) return json(res, 400, { error: "paths must be an array" });
        const cleanPaths = [];
        for (const raw of body.paths) {
          const pattern = validateAclPattern(raw);
          if (!pattern) return json(res, 400, { error: `Invalid path pattern: ${raw}` });
          cleanPaths.push(pattern);
        }
        const cleanDenied = [];
        let denyProvided = false;
        if (body.denyPaths !== undefined) {
          denyProvided = true;
          if (!Array.isArray(body.denyPaths)) return json(res, 400, { error: "denyPaths must be an array" });
          for (const raw of body.denyPaths) {
            const pattern = validateAclPattern(raw);
            if (!pattern) return json(res, 400, { error: `Invalid deny path pattern: ${raw}` });
            cleanDenied.push(pattern);
          }
        }
        const now = Date.now();
        let entry = permissions.find((p) => p.projectId === projectId && p.userId === userId);
        if (entry) {
          entry.paths = cleanPaths;
          if (denyProvided) entry.denyPaths = cleanDenied;
          else if (!Array.isArray(entry.denyPaths)) entry.denyPaths = [];
          entry.updatedAt = now;
        } else {
          entry = { projectId, userId, paths: cleanPaths, denyPaths: cleanDenied, createdAt: now, updatedAt: now };
          permissions.push(entry);
        }
        savePermissions();
        if (target.id !== user.id) {
          createNotification(target.id, {
            type: "permission.updated",
            title: "Layihə icazələri yeniləndi",
            body: `${project.name} üçün icazələriniz yeniləndi`,
            level: "info",
            link: "projects",
            meta: { projectId, paths: cleanPaths, denyPaths: entry.denyPaths },
          });
        }
        auditAction(user, "permission.update", projectId, userId, { paths: cleanPaths, denyPaths: entry.denyPaths }, req);
        return json(res, 200, {
          projectId,
          userId,
          username: target.username,
          paths: entry.paths,
          denyPaths: entry.denyPaths,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
        });
      }
      if (parts.length === 5 && parts[3] === "permissions" && method === "DELETE") {
        if (!isAdmin) return adminDenied();
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        const targetUserId = safeDecode(parts[4]);
        permissions = permissions.filter((p) => !(p.projectId === projectId && p.userId === targetUserId));
        savePermissions();
        auditAction(user, "permission.delete", projectId, targetUserId, null, req);
        return json(res, 200, { ok: true });
      }
      if (parts.length === 4 && parts[3] === "workspace" && (method === "POST" || method === "GET")) {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        if (method === "POST") {
          const w = ensureUserWorkspace(user, project);
          return json(res, 200, {
            project: projectPublic(project, user),
            workspace: publicWorkspace(w),
            allowedPaths: allowedPathsFor(user, project.id),
            deniedPaths: deniedPathsFor(user, project.id),
          });
        }
        const w = workspaceFor(user, project.id);
        if (!w || !fs.existsSync(w.dir)) {
          return json(res, 200, {
            project: projectPublic(project, user),
            workspace: null,
            allowedPaths: allowedPathsFor(user, project.id),
            deniedPaths: deniedPathsFor(user, project.id),
          });
        }
        const diff = computeWorkspaceDiff(user, project, w);
        return json(res, 200, {
          project: projectPublic(project, user),
          workspace: publicWorkspace(w),
          allowedPaths: allowedPathsFor(user, project.id),
          changes: { files: diff.summary.files, additions: diff.summary.additions, deletions: diff.summary.deletions },
        });
      }
      if (parts.length === 5 && parts[3] === "workspace" && parts[4] === "diff" && method === "GET") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const w = workspaceFor(user, project.id);
        if (!w || !fs.existsSync(w.dir)) {
          return json(res, 200, { files: [], summary: { files: 0, additions: 0, deletions: 0 }, unauthorized: [] });
        }
        return json(res, 200, computeWorkspaceDiff(user, project, w));
      }
      if (parts.length === 5 && parts[3] === "workspace" && parts[4] === "files" && method === "GET") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const w = ensureUserWorkspace(user, project);
        const policy = policyFor(user, project.id);
        const relDir = normalizeWorkspaceRelPath(url.searchParams.get("path") || "", { allowRoot: true });
        if (relDir && !policy.canReadDir(relDir)) {
          return json(res, 403, { error: "path not allowed", path: relDir });
        }
        const dirAbs = resolveWorkspaceFsPath(w.dir, relDir, { allowRoot: true });
        let stat;
        try {
          stat = fs.statSync(dirAbs);
        } catch {
          return json(res, 404, { error: "path not found" });
        }
        if (!stat.isDirectory()) return json(res, 400, { error: "not a directory" });
        let dirents = [];
        try {
          dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
        } catch {
          dirents = [];
        }
        const entries = [];
        let truncated = false;
        for (const entry of dirents) {
          if (IGNORED_DIRS.has(entry.name.toLowerCase()) || entry.name.toLowerCase() === ".git") continue;
          const childAbs = path.join(dirAbs, entry.name);
          let lstat;
          try {
            lstat = fs.lstatSync(childAbs);
          } catch {
            continue;
          }
          if (lstat.isSymbolicLink()) continue;
          const isDir = lstat.isDirectory();
          if (!isDir && !lstat.isFile()) continue;
          const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
          if (isDir ? !policy.canReadDir(rel) : !policy.canRead(rel)) continue;
          if (entries.length >= MAX_WORKSPACE_LIST_ENTRIES) {
            truncated = true;
            break;
          }
          entries.push({
            name: entry.name,
            path: rel,
            type: isDir ? "dir" : "file",
            size: isDir ? 0 : lstat.size,
            modifiedAt: lstat.mtimeMs,
            writable: isDir ? policy.canWriteDir(rel) : policy.canWrite(rel),
          });
        }
        entries.sort((a, b) => {
          if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name);
        });
        return json(res, 200, {
          path: relDir,
          allowedPaths: allowedPathsFor(user, project.id),
          deniedPaths: deniedPathsFor(user, project.id),
          entries,
          truncated,
        });
      }
      if (parts.length === 5 && parts[3] === "workspace" && parts[4] === "file" && (method === "GET" || method === "PUT" || method === "DELETE")) {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        if (method === "GET") {
          const w = ensureUserWorkspace(user, project);
          const policy = policyFor(user, project.id);
          const rel = normalizeWorkspaceRelPath(url.searchParams.get("path") || "");
          if (!policy.canRead(rel)) return json(res, 403, { error: "path not allowed", path: rel });
          const abs = resolveWorkspaceFsPath(w.dir, rel);
          let stat;
          try {
            stat = fs.lstatSync(abs);
          } catch {
            return json(res, 404, { error: "file not found" });
          }
          if (stat.isSymbolicLink()) return json(res, 400, { error: "symlinks are not allowed" });
          if (stat.isDirectory()) return json(res, 400, { error: "path is a directory" });
          if (!stat.isFile()) return json(res, 400, { error: "not a file" });
          if (stat.size > MAX_WORKSPACE_FILE_BYTES) return json(res, 413, { error: "file too large" });
          let buf;
          try {
            buf = fs.readFileSync(abs);
          } catch {
            return json(res, 404, { error: "file not found" });
          }
          const binary = isBinaryContentBuffer(buf);
          return json(res, 200, {
            path: rel,
            size: stat.size,
            modifiedAt: stat.mtimeMs,
            binary,
            encoding: binary ? null : "utf8",
            content: binary ? null : buf.toString("utf8"),
            writable: policy.canWrite(rel),
          });
        }
        if (method === "PUT") {
          const body = await readBody(req);
          const rel = normalizeWorkspaceRelPath(body.path);
          const policy = policyFor(user, project.id);
          if (!policy.canWrite(rel)) {
            return json(res, 403, { error: "path not allowed", path: rel });
          }
          if (typeof body.content !== "string") return json(res, 400, { error: "content must be a string" });
          if (body.content.includes("\0")) return json(res, 400, { error: "content contains invalid bytes" });
          const byteLength = Buffer.byteLength(body.content, "utf8");
          if (byteLength > MAX_WORKSPACE_FILE_BYTES) return json(res, 413, { error: "file too large" });
          const w = ensureUserWorkspace(user, project);
          const abs = resolveWorkspaceFsPath(w.dir, rel);
          let existing = null;
          try {
            existing = fs.lstatSync(abs);
          } catch {
            existing = null;
          }
          if (existing && existing.isSymbolicLink()) return json(res, 400, { error: "symlinks are not allowed" });
          if (existing && existing.isDirectory()) return json(res, 400, { error: "path is a directory" });
          workspaceFileWriteAtomic(abs, body.content);
          const stat = fs.statSync(abs);
          auditAction(user, "workspace.file.write", project.id, rel, { path: rel, size: stat.size }, req);
          return json(res, 200, {
            ok: true,
            file: { path: rel, size: stat.size, modifiedAt: stat.mtimeMs, writable: true },
          });
        }
        // DELETE
        const rel = normalizeWorkspaceRelPath(url.searchParams.get("path") || "");
        const delPolicy = policyFor(user, project.id);
        if (!delPolicy.canWrite(rel)) {
          return json(res, 403, { error: "path not allowed", path: rel });
        }
        const w = ensureUserWorkspace(user, project);
        const abs = resolveWorkspaceFsPath(w.dir, rel);
        let stat;
        try {
          stat = fs.lstatSync(abs);
        } catch {
          return json(res, 404, { error: "file not found" });
        }
        if (stat.isSymbolicLink()) return json(res, 400, { error: "symlinks are not allowed" });
        if (stat.isDirectory()) return json(res, 400, { error: "path is a directory" });
        fs.unlinkSync(abs);
        auditAction(user, "workspace.file.delete", project.id, rel, { path: rel }, req);
        return json(res, 200, { ok: true, path: rel });
      }
      if (parts.length === 6 && parts[3] === "workspace" && parts[4] === "file" && parts[5] === "revert" && method === "POST") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const body = await readBody(req);
        const rel = normalizeWorkspaceRelPath(body.path);
        const revertPolicy = policyFor(user, project.id);
        if (!revertPolicy.canWrite(rel)) {
          return json(res, 403, { error: "path not allowed", path: rel });
        }
        const w = ensureUserWorkspace(user, project);
        const wsAbs = resolveWorkspaceFsPath(w.dir, rel);
        let wsStat = null;
        try {
          wsStat = fs.lstatSync(wsAbs);
        } catch {
          wsStat = null;
        }
        if (wsStat && wsStat.isSymbolicLink()) return json(res, 400, { error: "symlinks are not allowed" });
        if (wsStat && wsStat.isDirectory()) return json(res, 400, { error: "path is a directory" });
        const baseRoot = path.resolve(projectBaseDir(project.id));
        const baseAbs = path.resolve(baseRoot, ...rel.split("/"));
        let baseStat = null;
        if (isPathInside(baseAbs, baseRoot)) {
          try {
            baseStat = fs.statSync(baseAbs);
          } catch {
            baseStat = null;
          }
        }
        if (baseStat && baseStat.isDirectory()) return json(res, 400, { error: "path is a directory" });
        let restored = false;
        let deleted = false;
        if (baseStat && baseStat.isFile()) {
          const buf = fs.readFileSync(baseAbs);
          workspaceFileWriteAtomic(wsAbs, buf);
          restored = true;
        } else if (wsStat && wsStat.isFile()) {
          fs.unlinkSync(wsAbs);
          deleted = true;
        }
        auditAction(user, "workspace.file.revert", project.id, rel, { path: rel, restored, deleted }, req);
        return json(res, 200, { ok: true, path: rel, restored, deleted });
      }
      if (parts.length === 4 && parts[3] === "branches" && method === "GET") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        let resBranches;
        try {
          resBranches = await ghFetch(
            `/repos/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}/branches?per_page=100`,
            { owner: project.owner, repo: project.repo },
          );
        } catch (err) {
          return json(res, 502, { error: err?.message || String(err) });
        }
        if (!resBranches.ok) return json(res, 502, { error: ghMessage(resBranches, "Could not list branches") });
        if (!Array.isArray(resBranches.data)) return json(res, 502, { error: "Unexpected GitHub branches response" });
        return json(res, 200, {
          defaultBranch: project.defaultBranch,
          branches: resBranches.data.map((b) => ({
            name: b.name,
            sha: b.commit?.sha || b.sha || "",
            protected: Boolean(b.protected),
          })),
        });
      }
      if (parts.length === 4 && parts[3] === "pulls" && method === "GET") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const state = url.searchParams.get("state") || "open";
        if (!["open", "closed", "all"].includes(state)) return json(res, 400, { error: "Invalid state" });
        let resPulls;
        try {
          resPulls = await ghFetch(
            `/repos/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}/pulls?state=${state}&per_page=30&sort=updated&direction=desc`,
            { owner: project.owner, repo: project.repo },
          );
        } catch (err) {
          return json(res, 502, { error: err?.message || String(err) });
        }
        if (!resPulls.ok) return json(res, 502, { error: ghMessage(resPulls, "Could not list pull requests") });
        if (!Array.isArray(resPulls.data)) return json(res, 502, { error: "Unexpected GitHub pulls response" });
        return json(res, 200, {
          pulls: resPulls.data.map((pr) => ({
            number: pr.number,
            title: pr.title || "",
            state: pr.state || null,
            draft: Boolean(pr.draft),
            merged: Boolean(pr.merged ?? pr.merged_at),
            htmlUrl: pr.html_url || pr.url || null,
            headRef: pr.head?.ref || (typeof pr.head === "string" ? pr.head : null),
            baseRef: pr.base?.ref || (typeof pr.base === "string" ? pr.base : null),
            author: pr.user?.login || pr.author || null,
            createdAt: pr.created_at || null,
            updatedAt: pr.updated_at || null,
          })),
        });
      }
      if (parts.length === 5 && parts[3] === "terminal" && parts[4] === "exec" && method === "POST") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const body = await readBody(req);
        const w = ensureUserWorkspace(user, project);
        const result = await terminalRuntime.runCommand({
          workspaceDir: w.dir,
          command: body.command,
          timeoutMs: body.timeoutMs,
        });
        if (!result.ok) return json(res, result.statusCode || 503, { error: result.error });
        auditAction(
          user,
          "terminal.exec",
          project.id,
          w.id,
          {
            commandChars: typeof body.command === "string" ? body.command.length : 0,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            durationMs: result.durationMs,
            provider: result.provider,
          },
          req,
        );
        return json(res, 200, result);
      }
      if (parts.length === 4 && parts[3] === "sessions" && method === "POST") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const w = ensureUserWorkspace(user, project);
        const created = await createSessionForCwd(w.dir, {
          ownerId: user.id,
          projectId: project.id,
          workspaceId: w.id,
        });
        auditAction(user, "session.create", project.id, created.sessionId, { workspaceId: w.id }, req);
        return json(res, 200, { ...created, workspace: publicWorkspace(w) });
      }
      if (parts.length === 4 && parts[3] === "submit" && method === "POST") {
        const project = findProject(projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        requireProjectAccess(user, project);
        const body = await readBody(req);
        const w = workspaceFor(user, project.id);
        if (!w || !fs.existsSync(w.dir)) return json(res, 400, { error: "No changes to submit" });
        const diff = computeWorkspaceDiff(user, project, w);
        if (!diff.files.length) return json(res, 400, { error: "No changes to submit" });
        if (!isAdmin) {
          const perm = permissionFor(user, project.id);
          if (!perm) return json(res, 403, { error: "project access denied" });
          if (diff.unauthorized.length) {
            return json(res, 403, { error: "Changes outside allowed paths", unauthorizedPaths: diff.unauthorized });
          }
        }
        const messageRaw = typeof body.message === "string" ? body.message.trim() : "";
        const message = messageRaw || `Changes by ${user.username}`;
        const crId = crypto.randomUUID();
        const baseDir = projectBaseDir(project.id);
        const snapshotFiles = [];
        for (const f of diff.files) {
          let oldBuf = Buffer.alloc(0);
          let newBuf = Buffer.alloc(0);
          if (f.status !== "added") {
            try {
              oldBuf = fs.readFileSync(path.join(baseDir, ...f.path.split("/")));
            } catch {
              oldBuf = Buffer.alloc(0);
            }
          }
          if (f.status !== "deleted") {
            try {
              newBuf = fs.readFileSync(path.join(w.dir, ...f.path.split("/")));
            } catch {
              newBuf = Buffer.alloc(0);
            }
          }
          snapshotFiles.push({
            path: f.path,
            status: f.status,
            oldBase64: oldBuf.toString("base64"),
            newBase64: newBuf.toString("base64"),
            additions: f.additions,
            deletions: f.deletions,
            binary: f.binary,
          });
        }
        const diffHashInput = snapshotFiles
          .map((f) => ({
            path: f.path,
            status: f.status,
            oldSha256: sha256Hex(Buffer.from(f.oldBase64, "base64")),
            newSha256: sha256Hex(Buffer.from(f.newBase64, "base64")),
          }))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const diffHash = sha256Hex(JSON.stringify(diffHashInput));
        if (computeSnapshotDiffHash(snapshotFiles) !== diffHash) {
          return json(res, 500, { error: "Could not hash change request snapshot" });
        }
        const validation = runValidationPreflight({
          files: snapshotFiles,
          expectedDiffHash: diffHash,
          baseSha: w.baseSha ?? project.baseSha ?? null,
          projectBaseSha: project.baseSha ?? null,
          unauthorizedPaths: diff.unauthorized || [],
        });
        if (!validation.ready) {
          auditAction(user, "change.validation_failed", project.id, null, {
            blockingFailures: validation.blockingFailures,
            reportHash: validation.reportHash,
          }, req);
          return json(res, 422, {
            error: "Validation failed",
            code: "VALIDATION_FAILED",
            validation,
          });
        }
        const duplicate = changeRequests.find(
          (c) => c.projectId === project.id && c.userId === user.id && c.diffHash === diffHash && c.status !== "rejected",
        );
        if (duplicate) return json(res, 400, { error: "No changes to submit" });
        const snapshot = { id: crId, files: snapshotFiles };
        writeJsonAtomic(snapshotPathFor(crId), snapshot);
        const now = Date.now();
        const meta = {
          id: crId,
          projectId: project.id,
          userId: user.id,
          username: user.username,
          message,
          status: "pending",
          baseSha: w.baseSha ?? project.baseSha ?? null,
          diffHash,
          files: diff.files.map((f) => ({
            path: f.path,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            binary: f.binary,
          })),
          additions: diff.summary.additions,
          deletions: diff.summary.deletions,
          validation,
          comment: null,
          reviewComment: null,
          pushed: null,
          pushError: null,
          createdAt: now,
          updatedAt: now,
          reviewedBy: null,
          reviewedAt: null,
        };
        changeRequests.push(meta);
        saveChangeRequests();
        notifyActiveAdmins({
          type: "change.submitted",
          title: "Yeni dəyişiklik sorğusu",
          body: `${user.username} ${project.name} üçün dəyişiklik sorğusu təqdim etdi`,
          level: "info",
          link: `review:${crId}`,
          meta: { changeRequestId: crId, projectId: project.id },
        });
        auditAction(user, "change.submit", project.id, crId, {
          files: diff.files.length,
          validation: validation.status,
          validationReportHash: validation.reportHash,
        }, req);
        return json(res, 201, meta);
      }
    }
  }

  // ---- Change requests -----------------------------------------------------
  if (parts[1] === "change-requests") {
    if (parts.length === 2 && method === "GET") {
      const statusFilter = url.searchParams.get("status");
      let list = isAdmin ? changeRequests : changeRequests.filter((c) => c.userId === user.id);
      if (statusFilter) list = list.filter((c) => c.status === statusFilter);
      list = [...list].sort((a, b) => b.createdAt - a.createdAt);
      return json(res, 200, list);
    }
    if (parts.length >= 3) {
      const id = safeDecode(parts[2]);
      const cr = changeRequests.find((c) => c.id === id);
      if (!cr) return json(res, 404, { error: "change request not found" });
      if (!isAdmin && cr.userId !== user.id) return json(res, 404, { error: "change request not found" });
      if (parts.length === 3 && method === "GET") {
        const snapshot = readJsonFile(snapshotPathFor(cr.id), { id: cr.id, files: [] });
        const files = changeRequestSnapshotToFiles(snapshot);
        return json(res, 200, { ...cr, files });
      }
      if (parts.length === 4 && parts[3] === "reject" && method === "POST") {
        if (!isAdmin) return adminDenied();
        if (cr.status === "pushed" || cr.status === "rejected") {
          return json(res, 409, { error: `Cannot reject a ${cr.status} change request` });
        }
        const body = await readBody(req);
        cr.status = "rejected";
        cr.reviewComment = typeof body.comment === "string" ? body.comment : "";
        cr.reviewedBy = user.username;
        cr.reviewedAt = Date.now();
        cr.updatedAt = Date.now();
        saveChangeRequests();
        if (cr.userId) {
          createNotification(cr.userId, {
            type: "change.rejected",
            title: "Dəyişiklik sorğusu rədd edildi",
            body: cr.reviewComment ? `Rədd edildi: ${cr.reviewComment}` : "Dəyişiklik sorğunuz rədd edildi",
            level: "warning",
            link: `review:${cr.id}`,
            meta: { changeRequestId: cr.id },
          });
        }
        auditAction(user, "change.reject", cr.projectId, cr.id, { comment: cr.reviewComment }, req);
        return json(res, 200, cr);
      }
      if (parts.length === 4 && parts[3] === "approve" && method === "POST") {
        if (!isAdmin) return adminDenied();
        if (cr.status !== "pending") return json(res, 409, { error: `Cannot approve a ${cr.status} change request` });
        const approveSnapshot = readJsonFile(snapshotPathFor(cr.id), null);
        if (!approveSnapshot || approveSnapshot.id !== cr.id || computeSnapshotDiffHash(approveSnapshot.files) !== cr.diffHash) {
          return json(res, 409, { error: "Change request snapshot integrity check failed" });
        }
        if (cr.validation && !verifyValidationReportHash(cr.validation)) {
          return json(res, 409, { error: "Validation report integrity check failed" });
        }
        const body = await readBody(req);
        const approvedAt = Date.now();
        const approval = {
          changeRequestId: cr.id,
          approvedBy: user.id,
          approvedByUsername: user.username,
          approvedAt,
          expiresAt: approvedAt + APPROVAL_TTL_MS,
          diffHash: cr.diffHash,
          validationReportHash: cr.validation?.reportHash ?? null,
          signatureAlgorithm: APPROVAL_SIGNING_KEY ? "HMAC-SHA256" : null,
          signature: null,
        };
        if (APPROVAL_SIGNING_KEY) {
          approval.signature = computeApprovalSignature(approval, cr.id, APPROVAL_SIGNING_KEY);
        }
        cr.status = "approved";
        cr.reviewComment = typeof body.comment === "string" ? body.comment : "";
        cr.reviewedBy = user.username;
        cr.reviewedAt = approvedAt;
        cr.updatedAt = approvedAt;
        cr.approval = approval;
        saveChangeRequests();
        if (cr.userId) {
          createNotification(cr.userId, {
            type: "change.approved",
            title: "Dəyişiklik sorğusu təsdiqləndi",
            body: cr.reviewComment ? `Təsdiqləndi: ${cr.reviewComment}` : "Dəyişiklik sorğunuz təsdiqləndi",
            level: "success",
            link: `review:${cr.id}`,
            meta: { changeRequestId: cr.id },
          });
        }
        auditAction(user, "change.approve", cr.projectId, cr.id, {
          comment: cr.reviewComment,
          diffHash: cr.diffHash,
          validationReportHash: cr.validation?.reportHash ?? null,
          approvalExpiresAt: approval.expiresAt,
          approvalSigned: Boolean(approval.signature),
        }, req);
        return json(res, 200, cr);
      }
      if (parts.length === 4 && parts[3] === "push" && method === "POST") {
        if (!isAdmin) return adminDenied();
        if (cr.status !== "approved" && cr.status !== "push_failed") {
          return json(res, 409, { error: `Cannot push a ${cr.status} change request` });
        }
        if (!isGitHubConfigured()) return json(res, 400, { error: "GitHub authentication is not configured" });
        const project = findProject(cr.projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        const snapshot = readJsonFile(snapshotPathFor(cr.id), null);
        if (!snapshot) return json(res, 500, { error: "change request snapshot is missing" });
        if (snapshot.id !== cr.id || computeSnapshotDiffHash(snapshot.files) !== cr.diffHash) {
          return json(res, 409, { error: "Change request snapshot integrity check failed" });
        }
        if (cr.validation && !verifyValidationReportHash(cr.validation)) {
          return json(res, 409, { error: "Validation report integrity check failed" });
        }
        if (
          cr.approval &&
          (cr.approval.diffHash !== cr.diffHash ||
            (cr.approval.validationReportHash !== null && cr.approval.validationReportHash !== (cr.validation?.reportHash ?? null)))
        ) {
          return json(res, 409, { error: "Approval is no longer valid for this change request" });
        }
        if (cr.approval && isApprovalExpired(cr.approval)) {
          return json(res, 409, { error: "Change approval has expired", code: "APPROVAL_EXPIRED" });
        }
        if (cr.approval?.signature) {
          if (!APPROVAL_SIGNING_KEY || !verifyApprovalSignature(cr.approval, cr.id, APPROVAL_SIGNING_KEY)) {
            return json(res, 409, { error: "Approval signature is invalid", code: "APPROVAL_SIGNATURE_INVALID" });
          }
        }
        try {
          const pushed = await pushChangeRequest(cr, project, snapshot);
          cr.status = "pushed";
          cr.pushed = { ...pushed, pushedAt: Date.now() };
          cr.pushError = null;
          cr.updatedAt = Date.now();
          saveChangeRequests();
          if (cr.userId) {
            createNotification(cr.userId, {
              type: "change.pushed",
              title: "Dəyişiklik sorğusu göndərildi",
              body: pushed.prUrl ? `${pushed.branch} göndərildi və ${pushed.prUrl} açıldı` : `${pushed.branch} budağı göndərildi`,
              level: "success",
              link: `review:${cr.id}`,
              meta: { changeRequestId: cr.id, branch: pushed.branch, prUrl: pushed.prUrl, prNumber: pushed.prNumber ?? null },
            });
          }
          auditAction(user, "change.push", cr.projectId, cr.id, pushed, req);
          return json(res, 200, cr);
        } catch (err) {
          if (err.statusCode === 409) {
            cr.status = "approved";
            cr.pushError = null;
            cr.updatedAt = Date.now();
            saveChangeRequests();
            return json(res, 409, { error: err.message, conflicts: err.conflicts || [] });
          }
          cr.status = "push_failed";
          cr.pushError = err.message || String(err);
          cr.updatedAt = Date.now();
          saveChangeRequests();
          auditAction(user, "change.push_failed", cr.projectId, cr.id, { error: cr.pushError }, req);
          if (cr.userId) {
            createNotification(cr.userId, {
              type: "change.push_failed",
              title: "Dəyişiklik sorğusunu göndərmək alınmadı",
              body: cr.pushError,
              level: "error",
              link: `review:${cr.id}`,
              meta: { changeRequestId: cr.id },
            });
          }
          return json(res, 502, { error: cr.pushError, changeRequest: cr });
        }
      }
    }
  }

  // ---- SSE events ----------------------------------------------------------
  if (parts[1] === "events" && method === "GET") {
    const rawToken = parseCookies(req).aether_session || null;
    const tokenHash = rawToken ? sha256Hex(rawToken) : null;
    const myClients = [...sseClients].filter((c) => (c.user?.id || "local") === (user.id || "local"));
    while (myClients.length >= MAX_SSE_CLIENTS_PER_USER) {
      const old = myClients.shift();
      try {
        old.res.end();
      } catch {
        /* ignore */
      }
      sseClients.delete(old);
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(
      `data: ${JSON.stringify({
        type: "ready",
        agentInfo: acpInfo?.agentInfo,
        workspace: MULTI_USER && user.role !== "admin" ? undefined : WORKSPACE,
        ready: childReady,
      })}\n\n`,
    );
    const lastEventHeader = req.headers["last-event-id"] ?? url.searchParams.get("lastEventId");
    if (lastEventHeader !== undefined && String(lastEventHeader).trim()) {
      const replay = sseHistory.replay({
        lastEventId: lastEventHeader,
        isAllowed: (record) => {
          const sessionId = record.payload && typeof record.payload.sessionId === "string" ? record.payload.sessionId : null;
          const sessionOwnerId = sessionId
            ? sessionsMeta.find((s) => s.id === sessionId)?.ownerId || null
            : null;
          return isSseEventAllowed({
            user,
            payload: record.payload,
            options: record.options,
            sessionOwnerId,
            multiUser: MULTI_USER,
          });
        },
      });
      if (replay.mode === "reset") {
        res.write(
          `data: ${JSON.stringify({ type: "events_reset", reason: replay.reason, latest: replay.latest })}\n\n`,
        );
      } else if (replay.mode === "replay") {
        for (const record of replay.records) res.write(formatSseFrame(record));
      }
    }
    const client = { res, user, tokenHash };
    sseClients.add(client);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 15000);
    req.on("close", () => {
      clearInterval(ping);
      sseClients.delete(client);
    });
    return;
  }

  // ---- State ---------------------------------------------------------------
  if (parts[1] === "state" && method === "GET") {
    const allSessions = [...sessionsMeta].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!MULTI_USER) {
      return json(res, 200, {
        workspace: WORKSPACE,
        ready: childReady,
        agentInfo: acpInfo?.agentInfo,
        sessions: allSessions,
      });
    }
    const visibleSessions = isAdmin ? allSessions : allSessions.filter((s) => s.ownerId === user.id);
    return json(res, 200, {
      multiUser: true,
      user: authUserSummary(user),
      workspace: WORKSPACE,
      ready: childReady,
      agentInfo: acpInfo?.agentInfo,
      sessions: visibleSessions,
    });
  }

  // ---- Sessions ------------------------------------------------------------
  if (parts[1] === "sessions" && parts.length === 2 && method === "POST") {
    const body = await readBody(req);
    if (!MULTI_USER) {
      let cwd = WORKSPACE;
      let explicitCwd = false;
      if (body.cwd !== undefined && body.cwd !== null) {
        cwd = validateWorkspaceDir(body.cwd, { label: "cwd" });
        explicitCwd = true;
      }
      const created = await createSessionForCwd(cwd);
      if (explicitCwd) recordWorkspace(cwd);
      return json(res, 200, created);
    }
    if (!isAdmin) {
      if (body.cwd !== undefined && body.cwd !== null) return json(res, 403, { error: "cwd is not allowed" });
      if (!body.projectId) return json(res, 400, { error: "projectId is required" });
      const project = findProject(String(body.projectId));
      if (!project) return json(res, 404, { error: "project not found" });
      requireProjectAccess(user, project);
      const w = ensureUserWorkspace(user, project);
      const created = await createSessionForCwd(w.dir, { ownerId: user.id, projectId: project.id, workspaceId: w.id });
      auditAction(user, "session.create", project.id, created.sessionId, { workspaceId: w.id }, req);
      return json(res, 200, { ...created, workspace: publicWorkspace(w) });
    }
    if (body.projectId) {
      const project = findProject(String(body.projectId));
      if (!project) return json(res, 404, { error: "project not found" });
      const w = ensureUserWorkspace(user, project);
      const created = await createSessionForCwd(w.dir, {
        ownerId: user.id,
        projectId: project.id,
        workspaceId: w.id,
      });
      auditAction(user, "session.create", project.id, created.sessionId, { workspaceId: w.id }, req);
      return json(res, 200, { ...created, workspace: publicWorkspace(w) });
    }
    let cwd = WORKSPACE;
    let explicitCwd = false;
    if (body.cwd !== undefined && body.cwd !== null) {
      cwd = validateWorkspaceDir(body.cwd, { label: "cwd" });
      explicitCwd = true;
    }
    const created = await createSessionForCwd(cwd, { ownerId: user.id });
    if (explicitCwd) recordWorkspace(cwd);
    return json(res, 200, created);
  }

  // ---- Admin workspace endpoints -------------------------------------------
  if (parts[1] === "workspaces" && parts.length === 2 && method === "GET") {
    if (MULTI_USER && !isAdmin) return adminDenied();
    return json(res, 200, {
      workspace: WORKSPACE,
      workspacesDir: WORKSPACES_DIR,
      home: os.homedir(),
      roots: workspaceRoots(),
      recent: recentWorkspaces,
    });
  }

  if (parts[1] === "fs" && parts[2] === "list" && parts.length === 3 && method === "GET") {
    if (MULTI_USER && !isAdmin) return adminDenied();
    const rawPath = url.searchParams.get("path");
    const input = rawPath == null || !rawPath.trim() ? os.homedir() : rawPath.trim();
    const abs = path.resolve(expandHome(input));
    if (!isAllowedWorkspacePath(abs)) {
      return json(res, 403, { error: "Folder is outside allowed workspace roots" });
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      return json(res, 404, { error: `Folder not found: ${abs}` });
    }
    if (!stat.isDirectory()) return json(res, 400, { error: `Not a directory: ${abs}` });
    let entries = [];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const dirs = [];
    for (const entry of entries) {
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(path.join(abs, entry.name)).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      dirs.push({ name: entry.name, path: path.join(abs, entry.name), hidden: entry.name.startsWith(".") });
    }
    dirs.sort((a, b) => {
      if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name);
    });
    const parentDir = path.dirname(abs);
    return json(res, 200, {
      path: abs,
      parent: parentDir === abs ? null : parentDir,
      roots: workspaceRoots(),
      isGitRepo: fs.existsSync(path.join(abs, ".git")),
      dirs,
    });
  }

  if (parts[1] === "workspaces" && parts[2] === "open" && parts.length === 3 && method === "POST") {
    if (MULTI_USER && !isAdmin) return adminDenied();
    const body = await readBody(req);
    const cwd = validateWorkspaceDir(body.path, { label: "path" });
    const created = await createSessionForCwd(cwd);
    recordWorkspace(cwd);
    return json(res, 200, { ...created, workspace: cwd });
  }

  if (parts[1] === "workspaces" && parts[2] === "clone" && parts.length === 3 && method === "POST") {
    if (MULTI_USER && !isAdmin) return adminDenied();
    const body = await readBody(req);
    const repoInfo = parseGitHubRepo(body.repo);
    if (!repoInfo) {
      return json(res, 400, { error: "Invalid GitHub repository (expected owner/repo or https://github.com/owner/repo)" });
    }
    const branch = normalizeBranch(body.branch);
    let parentDir;
    if (body.parentDir === undefined || body.parentDir === null || body.parentDir === "") {
      if (!isAllowedWorkspacePath(WORKSPACES_DIR)) {
        return json(res, 403, { error: "Folder is outside allowed workspace roots" });
      }
      try {
        fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
      } catch {
        /* validation below reports the failure */
      }
      parentDir = validateWorkspaceDir(WORKSPACES_DIR, { label: "parentDir" });
    } else {
      parentDir = validateWorkspaceDir(body.parentDir, { label: "parentDir" });
    }
    const folderName = sanitizeFolderName(repoInfo.repo);
    const target = path.join(parentDir, folderName);
    if (!isAllowedWorkspacePath(target)) {
      return json(res, 403, { error: "Folder is outside allowed workspace roots" });
    }
    let existingEmpty = false;
    if (fs.existsSync(target)) {
      let stat = null;
      try {
        stat = fs.statSync(target);
      } catch {
        stat = null;
      }
      if (!stat || !stat.isDirectory()) {
        return json(res, 409, { error: `Folder already exists: ${target}`, existing: true, cwd: target });
      }
      let existingEntries = [];
      try {
        existingEntries = fs.readdirSync(target);
      } catch {
        existingEntries = ["?"];
      }
      if (existingEntries.length > 0) {
        return json(res, 409, { error: `Folder already exists: ${target}`, existing: true, cwd: target });
      }
      existingEmpty = true;
    }

    res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (obj) => {
      try {
        res.write(JSON.stringify(obj) + "\n");
      } catch {
        /* client disconnected */
      }
    };
    let tempDir = null;
    try {
      const branchSegment = branch
        ? `refs/heads/${branch.split("/").map((part) => encodeURIComponent(part)).join("/")}`
        : "HEAD";
      const zipUrl = `${GITHUB_CODELOAD_BASE}/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/zip/${branchSegment}`;
      send({ type: "start", repo: repoInfo.slug, branch: branch || "HEAD", target });
      let lastDownloadAt = 0;
      let lastDownloadBytes = 0;
      const cloneToken = await getGitHubToken({ owner: repoInfo.owner, repo: repoInfo.repo });
      const zipBuf = await downloadZipBuffer(zipUrl, (received, total) => {
        const now = Date.now();
        if (now - lastDownloadAt < 200 && received - lastDownloadBytes < 1024 * 1024) return;
        lastDownloadAt = now;
        lastDownloadBytes = received;
        send({ type: "progress", phase: "download", received, total });
      }, cloneToken);
      tempDir = path.join(
        parentDir,
        `.${folderName}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      fs.mkdirSync(tempDir, { recursive: true });
      let lastExtractAt = 0;
      const files = extractZipBuffer(zipBuf, tempDir, (current, total) => {
        const now = Date.now();
        if (now - lastExtractAt < 200 && current !== total) return;
        lastExtractAt = now;
        send({ type: "progress", phase: "extract", current, total });
      });
      if (existingEmpty) {
        try {
          fs.rmSync(target, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      fs.renameSync(tempDir, target);
      tempDir = null;
      recordWorkspace(target);
      send({ type: "done", cwd: target, repo: repoInfo.slug, branch: branch || "HEAD", files });
      res.end();
    } catch (err) {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      if (existingEmpty) {
        try {
          if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      send({ type: "error", error: err?.message || String(err) });
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    return;
  }

  if (parts[1] === "workspaces" && parts[2] === "reveal" && parts.length === 3 && method === "POST") {
    if (MULTI_USER && !isAdmin) return adminDenied();
    const body = await readBody(req);
    if (typeof body.path !== "string" || !body.path.trim()) {
      return json(res, 400, { error: "path is required" });
    }
    const abs = path.resolve(expandHome(body.path.trim()));
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      return json(res, 404, { error: `Path not found: ${abs}` });
    }
    const isDir = stat.isDirectory();
    try {
      let cmd;
      let args;
      if (process.platform === "win32") {
        cmd = "explorer.exe";
        args = isDir ? [abs] : ["/select,", abs];
      } else if (process.platform === "darwin") {
        cmd = "open";
        args = isDir ? [abs] : ["-R", abs];
      } else {
        cmd = "xdg-open";
        args = [isDir ? abs : path.dirname(abs)];
      }
      const proc = spawn(cmd, args, { detached: true, stdio: "ignore" });
      proc.on("error", () => {});
      proc.unref();
    } catch {
      /* never throw from reveal */
    }
    return json(res, 200, { ok: true });
  }

  if (parts[1] === "sessions" && parts.length === 3 && method === "DELETE") {
    let id;
    try {
      id = decodeURIComponent(parts[2]);
    } catch {
      return json(res, 400, { error: "invalid session id" });
    }
    if (!isValidSessionId(id)) return json(res, 400, { error: "invalid session id" });
    if (!canAccessSession(id)) return json(res, 404, { error: "session not found" });
    sessionsMeta = sessionsMeta.filter((s) => s.id !== id);
    saveMeta();
    try {
      await rpc("session/close", { sessionId: id });
    } catch {
      /* session may not be loaded */
    }
    return json(res, 200, { ok: true });
  }

  if (parts[1] === "sessions" && parts.length === 4) {
    let id;
    try {
      id = decodeURIComponent(parts[2]);
    } catch {
      return json(res, 400, { error: "invalid session id" });
    }
    if (!isValidSessionId(id)) return json(res, 400, { error: "invalid session id" });
    if (!canAccessSession(id)) return json(res, 404, { error: "session not found" });
    const action = parts[3];

    if (action === "image" && method === "GET") {
      const url = new URL(req.url, "http://localhost");
      const mi = Number(url.searchParams.get("m"));
      const pi = Number(url.searchParams.get("p"));
      const session = readJcodeSession(id);
      const part = session?.messages?.[mi]?.content?.[pi];
      if (!part || part.type !== "image" || !part.data) {
        return json(res, 404, { error: "image not found" });
      }
      const buf = Buffer.from(String(part.data), "base64");
      res.writeHead(200, {
        "content-type": part.media_type || "image/png",
        "cache-control": "private, max-age=3600",
        "content-length": buf.length,
      });
      res.end(buf);
      return;
    }

    if (action === "history" && method === "GET") {
      const session = readJcodeSession(id);
      if (!session) return json(res, 404, { error: "session history not found" });
      return json(res, 200, normalizeJcodeHistory(session));
    }

    if (action === "load" && method === "POST") {
      const meta = sessionsMeta.find((s) => s.id === id);
      const existingSession = readJcodeSession(id);
      if (!meta && !existingSession) {
        return json(res, 404, { error: "session not found" });
      }
      const cwd = meta?.cwd || existingSession?.working_dir || WORKSPACE;
      const cap = { updates: [] };
      let waiters = loadCaptures.get(id);
      if (!waiters) {
        waiters = new Set();
        loadCaptures.set(id, waiters);
      }
      waiters.add(cap);
      let result;
      let replay = [];
      try {
        result = await rpc(
          "session/load",
          { sessionId: id, cwd, mcpServers: [] },
          {
            sessionId: id,
            cwd,
            ownerId: meta?.ownerId || user?.id || null,
            isolated: Boolean(meta?.jcodeHome),
            jcodeHome: meta?.jcodeHome || null,
          },
        );
        // ACP writes available_commands right after the reply; give it a beat
        // so the replay snapshot includes the command list.
        await new Promise((resolve) => setTimeout(resolve, 60));
        replay = cap.updates;
      } finally {
        waiters.delete(cap);
        if (!waiters.size) loadCaptures.delete(id);
      }
      if (!meta) touchSession(id, { cwd });
      const loadedHome = acpManager.homeForSession(id);
      const loadedMeta = sessionsMeta.find((s) => s.id === id);
      if (loadedHome && loadedMeta && loadedMeta.jcodeHome !== loadedHome) {
        loadedMeta.jcodeHome = loadedHome;
        saveMeta();
      }
      rememberModelOptions(result.configOptions || []);
      const configOptions = withCachedModelOptions(await applyPreferredModel(id, result.configOptions || [], { force: false }));
      const jcodeSession = readJcodeSession(id);
      const history = jcodeSession ? normalizeJcodeHistory(jcodeSession) : null;
      let metaOut = sessionsMeta.find((s) => s.id === id);
      if (history) {
        if (history.title && metaOut && metaOut.title.startsWith("Session ")) metaOut.title = history.title;
        if (history.cwd && metaOut) metaOut.cwd = history.cwd;
        if (metaOut) {
          metaOut.updatedAt = Date.now();
          saveMeta();
        }
      }
      return json(res, 200, {
        sessionId: id,
        configOptions,
        models: result.models,
        replay,
        history,
        meta: metaOut,
      });
    }

    if (action === "prompt" && method === "POST") {
      const body = await readBody(req);
      const text = String(body.text || "").trim();
      if (!text) return json(res, 400, { error: "empty prompt" });
      let budgetReservation = null;
      if (MULTI_USER) {
        const promptMeta = sessionsMeta.find((s) => s.id === id);
        const ownerId = promptMeta?.ownerId || user.id;
        const owner = users.find((u) => u.id === ownerId);
        if (owner) {
          const usageNow = computeUserUsage(owner.id, currentUtcMonth(), owner);
          if (usageNow.limit.exceeded) {
            return json(res, 402, {
              error: "AI usage budget exceeded",
              reason: usageNow.limit.reason,
              usage: usageNow,
            });
          }
          const reservedNow = budgetReservations.reservedFor(owner.id);
          const tokenLimit = owner.aiMonthlyTokenLimit;
          const tokenLimitActive = typeof tokenLimit === "number" && tokenLimit > 0;
          if (tokenLimitActive && usageNow.totals.totalTokens + reservedNow >= tokenLimit) {
            return json(res, 402, {
              error: "AI usage budget exceeded",
              reason: "tokens",
              reservedTokens: reservedNow,
              usage: usageNow,
            });
          }
          const costLimit = owner.aiMonthlyCostLimit;
          const costLimitActive = typeof costLimit === "number" && costLimit > 0;
          if (tokenLimitActive || costLimitActive) {
            budgetReservation = budgetReservations.reserve(owner.id, PROMPT_RESERVATION_TOKENS);
          }
        }
      }
      // Guard against stale or unknown session models: if the session is on an
      // OpenAI model (or we have no model state yet), switch to the preferred
      // route before sending the prompt.
      if (DEFAULT_MODEL) {
        const known = sessionModels.get(id);
        if (!known || isOpenAiModelName(known)) {
          try {
            const cfg = await rpc("session/set_config_option", {
              sessionId: id,
              configId: "model",
              value: DEFAULT_MODEL,
            });
            const options = cfg?.configOptions || [];
            sessionModels.set(id, modelFromOptions(options) || DEFAULT_MODEL);
            if (options.length) {
              broadcast({ type: "update", sessionId: id, update: { sessionUpdate: "config_option_update", configOptions: options } });
            }
          } catch (err) {
            console.error(`Could not select preferred model before prompt: ${err.message}`);
          }
        }
      }
      const meta = sessionsMeta.find((s) => s.id === id);
      if (meta && meta.title.startsWith("Session ") && !text.startsWith("/")) {
        touchSession(id, { title: text.replace(/\s+/g, " ").slice(0, 60) });
        broadcast({ type: "session_meta", sessionId: id, meta: sessionsMeta.find((s) => s.id === id) });
      } else {
        touchSession(id);
      }
      let promptPromise;
      try {
        promptPromise = rpc("session/prompt", {
          sessionId: id,
          prompt: [{ type: "text", text }],
        });
      } catch (err) {
        if (budgetReservation) budgetReservations.release(budgetReservation.id);
        throw err;
      }
      promptPromise
        .then((result) => {
          if (budgetReservation) budgetReservations.release(budgetReservation.id);
          try {
            recordUsageFromSession(id, { resultUsage: result?.usage || result?.result?.usage || null });
          } catch (err) {
            console.error(`Could not record usage: ${err.message}`);
          }
          broadcast({ type: "prompt_done", sessionId: id, result });
        })
        .catch((err) => {
          if (budgetReservation) budgetReservations.release(budgetReservation.id);
          try {
            recordUsageFromSession(id);
          } catch (usageErr) {
            console.error(`Could not record usage: ${usageErr.message}`);
          }
          broadcast({ type: "prompt_error", sessionId: id, message: err.message || String(err), code: err.code });
        });
      return json(res, 202, { accepted: true });
    }

    if (action === "cancel" && method === "POST") {
      // session/cancel is a notification; no reply is expected.
      notifyForSession(id, "session/cancel", { sessionId: id }).catch(() => {});
      return json(res, 200, { ok: true });
    }

    if (action === "config" && method === "POST") {
      const body = await readBody(req);
      const configId = body.configId;
      const value = body.value;
      if (typeof configId !== "string" || !configId.trim() || value === undefined || value === null || String(value) === "") {
        return json(res, 400, { error: "configId and value are required" });
      }
      let result;
      try {
        result = await rpc("session/set_config_option", {
          sessionId: id,
          configId,
          value: String(value),
        });
      } catch (err) {
        const message = err?.message || String(err);
        if (/Unknown ACP session id/i.test(message)) return json(res, 404, { error: message });
        if (/Unknown config option id|requires string configId|Failed to set|OPENROUTER_API_KEY|not found in environment/i.test(message)) {
          return json(res, 400, { error: message });
        }
        return json(res, 500, { error: message });
      }
      const options = result?.configOptions || [];
      rememberModelOptions(options);
      if (configId === "model") {
        const model = modelFromOptions(options) || String(value);
        if (model) sessionModels.set(id, model);
      }
      return json(res, 200, { configOptions: withCachedModelOptions(options) });
    }

    if (action === "fork" && method === "POST") {
      const meta = sessionsMeta.find((s) => s.id === id);
      const existingSession = readJcodeSession(id);
      if (!meta && !existingSession) return json(res, 404, { error: "session not found" });
      const cwd = meta?.cwd || existingSession?.working_dir || WORKSPACE;
      let result;
      try {
        result = await rpc("session/fork", { sessionId: id, cwd, mcpServers: [] });
      } catch (err) {
        const message = err?.message || String(err);
        if (/cannot find the file|os error 2/i.test(message)) {
          return json(res, 409, { error: "This session has no transcript yet. Send a message before forking." });
        }
        if (/Unknown ACP session id/i.test(message)) return json(res, 404, { error: message });
        return json(res, 500, { error: message });
      }
      rememberModelOptions(result.configOptions || []);
      const configOptions = withCachedModelOptions(await applyPreferredModel(result.sessionId, result.configOptions || [], { force: true }));
      const forkMeta = { cwd, title: `${meta?.title || "Session"} (fork)` };
      if (meta?.ownerId) forkMeta.ownerId = meta.ownerId;
      if (meta?.projectId) forkMeta.projectId = meta.projectId;
      if (meta?.workspaceId) forkMeta.workspaceId = meta.workspaceId;
      const forkHome = acpManager.homeForSession(result.sessionId);
      if (forkHome) forkMeta.jcodeHome = forkHome;
      const forkedMeta = touchSession(result.sessionId, forkMeta);
      return json(res, 200, {
        sessionId: result.sessionId,
        configOptions,
        models: result.models,
        meta: forkedMeta,
      });
    }

    if (action === "close" && method === "POST") {
      try {
        await rpc("session/close", { sessionId: id });
      } catch {
        /* ignore */
      }
      return json(res, 200, { ok: true });
    }
  }

  return json(res, 404, { error: "not found" });
}

function healthTokenState(req) {
  if (!HEALTH_TOKEN) return { configured: false, valid: true };
  let provided = req.headers?.["x-aether-health-token"];
  if (Array.isArray(provided)) provided = provided[0];
  if (!provided) {
    const auth = String(req.headers?.authorization || "");
    if (auth.toLowerCase().startsWith("bearer ")) provided = auth.slice(7).trim();
  }
  if (typeof provided !== "string" || !provided) return { configured: true, valid: false };
  const expected = Buffer.from(HEALTH_TOKEN);
  const actual = Buffer.from(provided.trim());
  if (expected.length !== actual.length) return { configured: true, valid: false };
  return { configured: true, valid: crypto.timingSafeEqual(expected, actual) };
}

function buildServerReadiness() {
  const storage = checkWritableDir(DATA_DIR);
  const chain = verifyAuditChain(auditLog);
  const checks = [
    { id: "storage_writable", required: true, ok: storage.ok, ...(storage.detail ? { detail: storage.detail } : {}) },
    { id: "audit_chain", required: true, ok: chain.ok, ...(chain.ok ? {} : { reason: chain.reason || null }) },
  ];
  if (AUDIT_ANCHOR_KEY) {
    const checkpoint = verifyAuditCheckpoints({
      checkpointsState: readAuditCheckpoints(AUDIT_CHECKPOINT_FILE),
      chain,
      entries: auditLog,
      key: AUDIT_ANCHOR_KEY,
    });
    checks.push({
      id: "audit_anchor",
      required: true,
      ok: checkpoint.ok,
      anchored: Boolean(checkpoint.anchored),
      ...(checkpoint.ok ? {} : { reason: checkpoint.reason || null }),
    });
  } else {
    checks.push({ id: "audit_anchor", required: false, ok: true, configured: false });
  }
  const mfaRequired = MULTI_USER && isAdminMfaRequired(process.env);
  const vaultConfigured = secretVault.isConfigured();
  checks.push({
    id: "mfa_vault",
    required: mfaRequired,
    ok: mfaRequired ? vaultConfigured : true,
    configured: vaultConfigured,
  });
  return buildReadiness(checks);
}

async function handleHealth(req, res, url) {
  const tokenState = healthTokenState(req);
  if (!tokenState.valid) return json(res, 401, { error: "authentication required" });
  if (url.pathname === "/health/live") return json(res, 200, buildLiveness());
  const readiness = buildServerReadiness();
  const status = readiness.ok ? 200 : 503;
  if (tokenState.configured) return json(res, status, readiness);
  const viewer = MULTI_USER ? authenticate(req) : localUser();
  if (viewer && viewer.role === "admin") return json(res, status, readiness);
  return json(res, status, summarizeReadiness(readiness));
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data: blob: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  try {
    if ((url.pathname === "/health/live" || url.pathname === "/health/ready") && (req.method || "GET") === "GET") {
      return await handleHealth(req, res, url);
    }
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return serveStatic(res, decodeURIComponent(url.pathname));
  } catch (err) {
    const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (!res.headersSent) json(res, status, { error: err?.message || String(err) });
    else res.end();
  }
});

boot()
  .then(() => {
    server.listen(PORT, HOST, () => {
      console.log(`Aether UI -> http://${HOST}:${PORT}`);
      console.log(`workspace: ${WORKSPACE}`);
      console.log(`backend: ${JCODE_BIN} acp`);
    });
  })
  .catch((err) => {
    console.error("Failed to start jcode acp:", err);
    process.exit(1);
  });

function shutdown() {
  try {
    acpManager.stopAll();
  } catch {
    /* ignore */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
