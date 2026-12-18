import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const META_FILE = path.join(DATA_DIR, "sessions.json");
const PORT = Number(process.env.PORT || 8787);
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
    entries.push({ rawName, parts, isDir, method, compSize, localOffset });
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
    const compressed = zipBuf.subarray(dataStart, dataEnd);
    let data;
    if (entry.compSize === 0) data = Buffer.alloc(0);
    else if (entry.method === 0) data = compressed;
    else if (entry.method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error(`Unsupported zip compression method ${entry.method}`);
    totalBytes += data.length;
    if (totalBytes > MAX_EXTRACT_BYTES) throw new Error("Extracted content exceeds 512 MB limit");
    fs.writeFileSync(destPath, data);
    files++;
    onProgress?.(processed, total);
  }
  return files;
}

async function createSessionForCwd(cwd) {
  const result = await rpc("session/new", { cwd, mcpServers: [] });
  rememberModelOptions(result.configOptions || []);
  const configOptions = withCachedModelOptions(
    await applyPreferredModel(result.sessionId, result.configOptions || [], { force: true }),
  );
  const meta = touchSession(result.sessionId, { cwd, title: `Session ${result.sessionId.slice(-6)}` });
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
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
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
  child = spawn(JCODE_BIN, ["--no-update", "acp", "-C", WORKSPACE], {
    cwd: WORKSPACE,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      JCODE_NO_AUTO_UPDATE: "1",
      // Extended profile adds `_jcode/server_event` notifications with the raw
      // Jcode event stream (reasoning duration, retries, compaction, swarm).
      JCODE_ACP_PROFILE: process.env.JCODE_ACP_PROFILE || "extended",
    },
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
// HTTP helpers
// ---------------------------------------------------------------------------
function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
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

  if (parts[1] === "events" && method === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(`data: ${JSON.stringify({ type: "ready", agentInfo: acpInfo?.agentInfo, workspace: WORKSPACE, ready: childReady })}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 15000);
    req.on("close", () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
    return;
  }

  if (parts[1] === "state" && method === "GET") {
    return json(res, 200, {
      workspace: WORKSPACE,
      ready: childReady,
      agentInfo: acpInfo?.agentInfo,
      sessions: [...sessionsMeta].sort((a, b) => b.updatedAt - a.updatedAt),
    });
  }

  if (parts[1] === "sessions" && parts.length === 2 && method === "POST") {
    const body = await readBody(req);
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

  if (parts[1] === "workspaces" && parts.length === 2 && method === "GET") {
    return json(res, 200, {
      workspace: WORKSPACE,
      workspacesDir: WORKSPACES_DIR,
      home: os.homedir(),
      roots: workspaceRoots(),
      recent: recentWorkspaces,
    });
  }

  if (parts[1] === "fs" && parts[2] === "list" && parts.length === 3 && method === "GET") {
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
    const body = await readBody(req);
    const cwd = validateWorkspaceDir(body.path, { label: "path" });
    const created = await createSessionForCwd(cwd);
    recordWorkspace(cwd);
    return json(res, 200, { ...created, workspace: cwd });
  }

  if (parts[1] === "workspaces" && parts[2] === "clone" && parts.length === 3 && method === "POST") {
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
      const zipUrl = `https://codeload.github.com/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/zip/${branchSegment}`;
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
      const forkedMeta = touchSession(result.sessionId, {
        cwd,
        title: `${meta?.title || "Session"} (fork)`,
      });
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
    server.listen(PORT, "127.0.0.1", () => {
      console.log(`Aether UI -> http://127.0.0.1:${PORT}`);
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
