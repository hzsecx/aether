import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const MULTI_USER = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_MULTI_USER || "").trim());
const DATA_DIR = path.resolve(process.env.AETHER_DATA_DIR || path.join(__dirname, "data"));
const META_FILE = path.join(DATA_DIR, "sessions.json");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const GITHUB_API_BASE = (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
const GITHUB_CODELOAD_BASE = (process.env.GITHUB_CODELOAD_BASE || "https://codeload.github.com").replace(/\/+$/, "");
const WORKSPACE = path.resolve(process.env.AETHER_CWD || __dirname);
const JCODE_BIN = process.env.JCODE_BINARY || "jcode";
const JCODE_HOME = process.env.JCODE_HOME || path.join(os.homedir(), ".jcode");
const JCODE_SESSIONS_DIR = path.join(JCODE_HOME, "sessions");

fs.mkdirSync(DATA_DIR, { recursive: true });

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

async function downloadZipBuffer(url, onProgress) {
  const headers = { "user-agent": "Aether" };
  const token = process.env.GITHUB_TOKEN;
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
  const result = await rpc("session/new", { cwd, mcpServers: [] });
  rememberModelOptions(result.configOptions || []);
  const configOptions = withCachedModelOptions(
    await applyPreferredModel(result.sessionId, result.configOptions || [], { force: true }),
  );
  const meta = touchSession(result.sessionId, { cwd, title: `Session ${result.sessionId.slice(-6)}`, ...extraMeta });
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
  const file = path.resolve(JCODE_SESSIONS_DIR, `${id}.json`);
  if (!file.startsWith(path.resolve(JCODE_SESSIONS_DIR) + path.sep)) return null;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const cached = sessionFileCache.get(id);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    sessionFileCache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, data });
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
function broadcast(payload) {
  const frame = `data: ${JSON.stringify(payload)}\n\n`;
  const sessionId = payload && typeof payload.sessionId === "string" ? payload.sessionId : null;
  const ownerId = sessionId ? sessionsMeta.find((s) => s.id === sessionId)?.ownerId : null;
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
    if (MULTI_USER && sessionId) {
      const isAdmin = !liveUser || liveUser.role === "admin";
      if (!isAdmin && (!ownerId || ownerId !== liveUser.id)) continue;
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
}

let child = null;
let childReady = false;
let nextId = 1;
const pending = new Map();
let stdoutBuf = "";
/** @type {Map<string, Set<{updates:any[]}>>} */
const loadCaptures = new Map();
let acpInfo = null;

function startAcp() {
  const allowSelfDev = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_ALLOW_SELFDEV || "").trim());
  const telemetryOptIn = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_JCODE_TELEMETRY || "").trim());
  const acpArgs = ["--no-update", ...(allowSelfDev ? [] : ["--no-selfdev"]), "acp", "-C", WORKSPACE];
  const acpEnv = {
    ...process.env,
    JCODE_NO_AUTO_UPDATE: "1",
    // Extended profile adds `_jcode/server_event` notifications with the raw
    // Jcode event stream (reasoning duration, retries, compaction, swarm).
    JCODE_ACP_PROFILE: process.env.JCODE_ACP_PROFILE || "extended",
  };
  // Never leak Aether's GitHub/admin secrets into the agent runtime.
  delete acpEnv.GITHUB_TOKEN;
  delete acpEnv.AETHER_ADMIN_PASSWORD;
  if (!telemetryOptIn) acpEnv.JCODE_NO_TELEMETRY = "1";
  child = spawn(JCODE_BIN, acpArgs, {
    cwd: WORKSPACE,
    stdio: ["pipe", "pipe", "pipe"],
    env: acpEnv,
  });
  let down = false;
  const rejectPending = (err) => {
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  };

  // Spawn failures (for example a missing JCODE_BINARY) emit "error" without
  // necessarily emitting "exit". Reject in-flight RPCs so boot() can report
  // the failure cleanly instead of crashing with an unhandled error event.
  child.on("error", (err) => {
    if (down) return;
    down = true;
    childReady = false;
    rejectPending(err);
    broadcast({ type: "acp_exit", code: null, signal: null, error: err.message });
  });

  // Avoid an unhandled stream error if the child disappears mid-write.
  child.stdin.on("error", () => {});

  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    if (process.env.AETHER_DEBUG) process.stderr.write(`[acp stderr] ${text}`);
  });

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString();
    let idx;
    while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      handleAcpMessage(msg);
    }
  });

  child.on("exit", (code, signal) => {
    if (down) return;
    down = true;
    childReady = false;
    rejectPending(new Error(`jcode acp exited (${code ?? signal})`));
    broadcast({ type: "acp_exit", code, signal });
  });
}

function handleAcpMessage(msg) {
  if (msg.id != null && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(Object.assign(new Error(msg.error.message || "ACP error"), { code: msg.error.code }));
    else p.resolve(msg.result);
    return;
  }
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
  // Agent -> client requests (not used by the current ACP adapter, but keep
  // the protocol honest if a future adapter asks for something).
  if (msg.method && msg.id != null) {
    broadcast({ type: "agent_request", id: msg.id, method: msg.method, params: msg.params });
    sendRaw({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not supported by this client" } });
  }
}

function sendRaw(obj) {
  if (!child?.stdin?.writable) throw new Error("jcode acp is not running");
  child.stdin.write(JSON.stringify(obj) + "\n");
}

function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      sendRaw({ jsonrpc: "2.0", id, method, params });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

async function boot() {
  startAcp();
  acpInfo = await rpc("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      // Opt into Jcode's structured updates: subagent roster + notice cards.
      subagents: {},
      session: { notices: {} },
    },
  });
  childReady = true;
  broadcast({ type: "ready", agentInfo: acpInfo.agentInfo, workspace: WORKSPACE });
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
const WORKSPACES_META_DIR = path.join(DATA_DIR, "workspaces-meta");
const REPOS_DIR = path.resolve(process.env.AETHER_REPOS_DIR || path.join(DATA_DIR, "repos"));
const USER_WORKSPACES_DIR = path.resolve(
  process.env.AETHER_USER_WORKSPACES_DIR || path.join(WORKSPACES_DIR, "users"),
);
const ADMIN_USERNAME = process.env.AETHER_ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.AETHER_ADMIN_PASSWORD || "";
const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_ABS_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map();
const AUDIT_LIMIT = 5000;
const IGNORED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "__pycache__", ".venv", "venv"]);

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
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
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

function localUser() {
  return { id: "local", username: "local", role: "admin", active: true };
}
function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}
function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  try {
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    const actual = crypto.scryptSync(String(password), salt, expected.length || 64);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, role: u.role, active: u.active !== false, createdAt: u.createdAt, updatedAt: u.updatedAt };
}
function authUserSummary(u) {
  return { id: u.id, username: u.username, role: u.role };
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
function clientIp(req) {
  const forwarded = req.headers?.["x-forwarded-for"];
  if (forwarded) {
    const first = String(forwarded).split(",")[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || "unknown";
}
function cookieAttrs(req) {
  let attrs = "HttpOnly; SameSite=Lax; Path=/";
  const forced = /^(1|true|on|yes)$/i.test(String(process.env.AETHER_COOKIE_SECURE || "").trim());
  const proto = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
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
    tokenHash: sha256Hex(token),
    userId: user.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_ABS_MS,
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
    for (const client of [...sseClients]) {
      if (client.tokenHash === hash) {
        try {
          client.res.end();
        } catch {
          /* ignore */
        }
        sseClients.delete(client);
      }
    }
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
  return user;
}

function auditAction(user, action, projectId = null, targetId = null, detail = null, req = null) {
  auditLog.unshift({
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
async function ghFetch(pathname, opts = {}) {
  const token = opts.token !== undefined ? opts.token : process.env.GITHUB_TOKEN;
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
async function downloadProjectSnapshot(project, sha) {
  const dest = projectBaseDir(project.id);
  const parent = path.dirname(dest);
  fs.mkdirSync(parent, { recursive: true });
  const zipUrl = `${GITHUB_CODELOAD_BASE}/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}/zip/${sha || "HEAD"}`;
  const zipBuf = await downloadZipBuffer(zipUrl);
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
function normalizeAclPath(value) {
  return String(value ?? "").trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "").replace(/\/+$/, "");
}
function validateAclPattern(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.trim().replace(/\\/g, "/");
  if (!s) return null;
  if (s.startsWith("/") || /^[A-Za-z]:/.test(s)) return null;
  while (s.startsWith("./")) s = s.slice(2);
  s = s.replace(/\/+$/, "");
  if (!s) return null;
  const segs = s.split("/");
  if (segs.some((seg) => seg === "" || seg === ".." || seg.includes("\0") || seg === ".")) return null;
  return s;
}
function globToRegExp(pattern) {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  re += "$";
  return new RegExp(re);
}
function pathMatchesPattern(relPath, rawPattern) {
  const rel = normalizeAclPath(relPath);
  const pattern = validateAclPattern(rawPattern);
  if (!pattern) return false;
  if (!/[*?]/.test(pattern)) return rel === pattern || rel.startsWith(pattern + "/");
  return globToRegExp(pattern).test(rel);
}
function permissionFor(user, projectId) {
  return permissions.find((p) => p.projectId === projectId && p.userId === user.id) || null;
}
function allowedPathsFor(user, projectId) {
  if (user.role === "admin") return ["**"];
  const perm = permissionFor(user, projectId);
  return perm ? [...perm.paths] : [];
}
function isPathAllowed(user, projectId, relPath) {
  if (user.role === "admin") return true;
  const perm = permissionFor(user, projectId);
  if (!perm || !Array.isArray(perm.paths) || perm.paths.length === 0) return false;
  return perm.paths.some((pat) => pathMatchesPattern(relPath, pat));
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
function walkFiles(root) {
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
        if (IGNORED_DIRS.has(entry.name)) continue;
        stack.push(childRel);
      } else if (entry.isFile()) {
        out.set(childRel, path.join(abs, entry.name));
      }
    }
  }
  return out;
}
function buildBaselineManifest(dir, baseSha) {
  const files = {};
  for (const [rel, abs] of walkFiles(dir)) {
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
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(baseDir, dir, { recursive: true });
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
  writeJsonAtomic(w.baselineFile, buildBaselineManifest(dir, project.baseSha));
  saveUserWorkspaces();
  auditAction(user, "workspace.create", project.id, w.id, { dir });
  return w;
}
function computeWorkspaceDiff(user, project, w) {
  const manifest = readJsonFile(w.baselineFile, { baseSha: w.baseSha, files: {} });
  const manifestFiles = manifest && typeof manifest.files === "object" && manifest.files ? manifest.files : {};
  const wsFiles = walkFiles(w.dir);
  const baseDir = projectBaseDir(project.id);
  const allPaths = new Set([...Object.keys(manifestFiles), ...wsFiles.keys()]);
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
  const unauthorized = files.filter((f) => !isPathAllowed(user, project.id, f.path)).map((f) => f.path);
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
  const token = process.env.GITHUB_TOKEN;
  const { owner, repo } = project;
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
  } else if (prRes.status === 422 && /already exists/i.test(String(prRes.data?.message || ""))) {
    const lookup = await api(
      `${repoPath}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=open`,
    );
    const found = Array.isArray(lookup.data) ? lookup.data[0] : null;
    prUrl = found?.html_url || found?.url || null;
  } else {
    throw new Error(ghMessage(prRes, "Could not create pull request"));
  }
  return { branch, commitSha, prUrl };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function json(res, status, body, extraHeaders) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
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

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!isPathInside(file, PUBLIC_DIR) || normalizeForCompare(file) === normalizeForCompare(PUBLIC_DIR)) {
    return json(res, 403, { error: "forbidden" });
  }
  fs.readFile(file, (err, data) => {
    if (err) {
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
// API
// ---------------------------------------------------------------------------
async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
  const method = req.method || "GET";

  if (parts[1] === "health" && parts.length === 2 && method === "GET") {
    return json(res, 200, { ok: true, multiUser: MULTI_USER });
  }

  // CSRF protection: mutating requests with an Origin header must match this host.
  if (MULTI_USER && !["GET", "HEAD", "OPTIONS"].includes(method)) {
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
      if (!originHost || originHost.toLowerCase() !== reqHost.toLowerCase()) {
        return json(res, 403, { error: "invalid origin" });
      }
    }
  }

  function validateUsername(raw) {
    if (typeof raw !== "string") return null;
    const s = raw.trim();
    return /^[A-Za-z0-9._-]{2,64}$/.test(s) ? s : null;
  }

  // ---- Auth endpoints (public) ---------------------------------------------
  if (parts[1] === "auth") {
    const action = parts[2];
    if (action === "status" && method === "GET") {
      if (!MULTI_USER) {
        return json(res, 200, { multiUser: false, authenticated: true, needsSetup: false, user: authUserSummary(localUser()) });
      }
      const current = authenticate(req);
      return json(res, 200, {
        multiUser: true,
        authenticated: Boolean(current),
        needsSetup: users.length === 0,
        user: current ? authUserSummary(current) : null,
      });
    }
    if (action === "setup" && method === "POST") {
      if (!MULTI_USER) return json(res, 200, { user: authUserSummary(localUser()) });
      if (users.length > 0) return json(res, 409, { error: "Setup already completed" });
      const body = await readBody(req);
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
    if (action === "login" && method === "POST") {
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
        return json(res, 429, { error: "Too many failed login attempts", retryAfter });
      }
      const found = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!found || !verifyPassword(password, found.passwordHash)) {
        attempts.push(now);
        loginAttempts.set(key, attempts);
        return json(res, 401, { error: "Invalid username or password" });
      }
      if (found.active === false) return json(res, 403, { error: "Account is disabled" });
      loginAttempts.delete(key);
      startWebSession(req, res, found);
      auditAction(found, "auth.login", null, found.id, null, req);
      return json(res, 200, { user: authUserSummary(found) });
    }
    if (action === "logout" && method === "POST") {
      if (!MULTI_USER) return json(res, 200, { ok: true });
      const current = authenticate(req);
      clearWebSession(req, res);
      if (current) auditAction(current, "auth.logout", null, current.id, null, req);
      return json(res, 200, { ok: true });
    }
  }

  // ---- Authentication required for everything below ------------------------
  const user = authenticate(req);
  if (!user) return json(res, 401, { error: "authentication required" });
  const isAdmin = user.role === "admin";
  const adminDenied = () => json(res, 403, { error: "admin required" });
  const canAccessSession = (id) => {
    if (!MULTI_USER || isAdmin) return true;
    const meta = sessionsMeta.find((s) => s.id === id);
    return Boolean(meta && meta.ownerId === user.id);
  };
  const isLastActiveAdmin = (target) =>
    users.filter((u) => u.id !== target.id && u.role === "admin" && u.active !== false).length === 0;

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
        createdAt: now,
        updatedAt: now,
      };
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
        if (body.password !== undefined) {
          if (typeof body.password !== "string" || body.password.length < 10) {
            return json(res, 400, { error: "Password must be at least 10 characters" });
          }
          target.passwordHash = hashPassword(body.password);
        }
        target.role = nextRole;
        target.active = nextActive;
        target.updatedAt = Date.now();
        saveUsers();
        if (!nextActive) {
          webSessions = webSessions.filter((s) => s.userId !== target.id);
          saveWebSessions();
        }
        auditAction(user, "user.update", null, target.id, { role: target.role, active: target.active }, req);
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
        permissions = permissions.filter((p) => p.userId !== target.id);
        savePermissions();
        auditAction(user, "user.delete", null, target.id, { username: target.username }, req);
        return json(res, 200, { ok: true });
      }
    }
  }

  // ---- Audit ---------------------------------------------------------------
  if (parts[1] === "audit" && parts.length === 2 && method === "GET") {
    if (!isAdmin) return adminDenied();
    const limitRaw = Number(url.searchParams.get("limit") || 200);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(AUDIT_LIMIT, Math.floor(limitRaw)) : 200;
    return json(res, 200, auditLog.slice(0, limit));
  }

  // ---- Projects ------------------------------------------------------------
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
      try {
        const repoRes = await ghFetch(`/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}`);
        if (repoRes.ok && repoRes.data?.default_branch && !branchOverride) defaultBranch = repoRes.data.default_branch;
      } catch {
        /* GitHub API unavailable: continue with default branch / HEAD */
      }
      try {
        const ref = branchOverride || defaultBranch;
        const commitRes = await ghFetch(
          `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/commits/${encodeRefPath(ref)}`,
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
        await downloadProjectSnapshot(project, baseSha);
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
      auditAction(user, "project.create", project.id, project.id, { owner: project.owner, repo: project.repo, baseSha }, req);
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
              paths: [...p.paths],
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
        const now = Date.now();
        let entry = permissions.find((p) => p.projectId === projectId && p.userId === userId);
        if (entry) {
          entry.paths = cleanPaths;
          entry.updatedAt = now;
        } else {
          entry = { projectId, userId, paths: cleanPaths, createdAt: now, updatedAt: now };
          permissions.push(entry);
        }
        savePermissions();
        auditAction(user, "permission.update", projectId, userId, { paths: cleanPaths }, req);
        return json(res, 200, {
          projectId,
          userId,
          username: target.username,
          paths: entry.paths,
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
          });
        }
        const w = workspaceFor(user, project.id);
        if (!w || !fs.existsSync(w.dir)) {
          return json(res, 200, {
            project: projectPublic(project, user),
            workspace: null,
            allowedPaths: allowedPathsFor(user, project.id),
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
        auditAction(user, "change.submit", project.id, crId, { files: diff.files.length }, req);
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
        auditAction(user, "change.reject", cr.projectId, cr.id, { comment: cr.reviewComment }, req);
        return json(res, 200, cr);
      }
      if (parts.length === 4 && parts[3] === "approve" && method === "POST") {
        if (!isAdmin) return adminDenied();
        if (cr.status !== "pending") return json(res, 409, { error: `Cannot approve a ${cr.status} change request` });
        const body = await readBody(req);
        cr.status = "approved";
        cr.reviewComment = typeof body.comment === "string" ? body.comment : "";
        cr.reviewedBy = user.username;
        cr.reviewedAt = Date.now();
        cr.updatedAt = Date.now();
        saveChangeRequests();
        auditAction(user, "change.approve", cr.projectId, cr.id, { comment: cr.reviewComment }, req);
        return json(res, 200, cr);
      }
      if (parts.length === 4 && parts[3] === "push" && method === "POST") {
        if (!isAdmin) return adminDenied();
        if (cr.status !== "approved" && cr.status !== "push_failed") {
          return json(res, 409, { error: `Cannot push a ${cr.status} change request` });
        }
        if (!process.env.GITHUB_TOKEN) return json(res, 400, { error: "GITHUB_TOKEN is not configured" });
        const project = findProject(cr.projectId);
        if (!project) return json(res, 404, { error: "project not found" });
        const snapshot = readJsonFile(snapshotPathFor(cr.id), null);
        if (!snapshot) return json(res, 500, { error: "change request snapshot is missing" });
        if (snapshot.id !== cr.id || computeSnapshotDiffHash(snapshot.files) !== cr.diffHash) {
          return json(res, 409, { error: "Change request snapshot integrity check failed" });
        }
        try {
          const pushed = await pushChangeRequest(cr, project, snapshot);
          cr.status = "pushed";
          cr.pushed = { ...pushed, pushedAt: Date.now() };
          cr.pushError = null;
          cr.updatedAt = Date.now();
          saveChangeRequests();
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
      const zipBuf = await downloadZipBuffer(zipUrl, (received, total) => {
        const now = Date.now();
        if (now - lastDownloadAt < 200 && received - lastDownloadBytes < 1024 * 1024) return;
        lastDownloadAt = now;
        lastDownloadBytes = received;
        send({ type: "progress", phase: "download", received, total });
      });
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
        result = await rpc("session/load", { sessionId: id, cwd, mcpServers: [] });
        // ACP writes available_commands right after the reply; give it a beat
        // so the replay snapshot includes the command list.
        await new Promise((resolve) => setTimeout(resolve, 60));
        replay = cap.updates;
      } finally {
        waiters.delete(cap);
        if (!waiters.size) loadCaptures.delete(id);
      }
      if (!meta) touchSession(id, { cwd });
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
      rpc("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text }],
      })
        .then((result) => broadcast({ type: "prompt_done", sessionId: id, result }))
        .catch((err) => broadcast({ type: "prompt_error", sessionId: id, message: err.message || String(err), code: err.code }));
      return json(res, 202, { accepted: true });
    }

    if (action === "cancel" && method === "POST") {
      // session/cancel is a notification; no reply is expected.
      sendRaw({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  try {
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
    child?.kill();
  } catch {
    /* ignore */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
