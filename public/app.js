// Aether UI: a custom front-end for the jcode agent runtime.
// Talks to the local Aether gateway (server.mjs), which speaks ACP to `jcode acp`.

const $ = (sel) => document.querySelector(sel);

const el = {
  newSession: $("#new-session"),
  openWorkspace: $("#open-workspace"),
  sessionList: $("#session-list"),
  sessionCount: $("#session-count"),
  attachSession: $("#attach-session"),
  connDot: $("#conn-dot"),
  connText: $("#conn-text"),
  workspaceLabel: $("#workspace-label"),
  revealWorkspace: $("#reveal-workspace"),
  workspaceModal: $("#workspace-modal"),
  workspaceClose: $("#workspace-close"),
  workspaceTabLocal: $("#workspace-tab-local"),
  workspaceTabClone: $("#workspace-tab-clone"),
  workspacePanelLocal: $("#workspace-panel-local"),
  workspacePanelClone: $("#workspace-panel-clone"),
  workspaceRoots: $("#workspace-roots"),
  workspacePath: $("#workspace-path"),
  workspaceUp: $("#workspace-up"),
  workspaceDirs: $("#workspace-dirs"),
  workspaceDirsCount: $("#workspace-dirs-count"),
  workspaceOpenBtn: $("#workspace-open-btn"),
  workspaceLocalStatus: $("#workspace-local-status"),
  workspaceRepo: $("#workspace-repo"),
  workspaceBranch: $("#workspace-branch"),
  workspaceParent: $("#workspace-parent"),
  workspaceParentPick: $("#workspace-parent-pick"),
  workspaceCloneBtn: $("#workspace-clone-btn"),
  workspaceCloneProgress: $("#workspace-clone-progress"),
  workspaceRecent: $("#workspace-recent"),
  sessionTitle: $("#session-title"),
  statusPill: $("#status-pill"),
  statusText: $("#status-text"),
  forkBtn: $("#fork-btn"),
  exportBtn: $("#export-btn"),
  panelToggle: $("#panel-toggle"),
  chat: $("#chat"),
  emptyState: $("#empty-state"),
  messages: $("#messages"),
  commandMenu: $("#command-menu"),
  prompt: $("#prompt"),
  sendBtn: $("#send-btn"),
  cancelBtn: $("#cancel-btn"),
  modelSelect: $("#model-select"),
  effortSelect: $("#effort-select"),
  presetRow: $(".preset-btn")?.parentElement || null,
  ringFill: $("#ring-fill"),
  ctxPct: $("#ctx-pct"),
  ctxFraction: $("#ctx-fraction"),
  ctxState: $("#ctx-state"),
  turnUsage: $("#turn-usage"),
  planList: $("#plan-list"),
  planCount: $("#plan-count"),
  subagentList: $("#subagent-list"),
  subagentCount: $("#subagent-count"),
  commandList: $("#command-list"),
  commandCount: $("#command-count"),
  accentRow: $("#accent-row"),
  themeToggle: $("#theme-toggle"),
  themeLabel: $("#theme-label"),
  toast: $("#toast"),
  // Multi-user UI
  authScreen: $("#auth-screen"),
  authForm: $("#auth-form"),
  authTitle: $("#auth-title"),
  authSubtitle: $("#auth-subtitle"),
  authUsername: $("#auth-username"),
  authPassword: $("#auth-password"),
  authConfirmRow: $("#auth-confirm-row"),
  authConfirm: $("#auth-confirm"),
  authError: $("#auth-error"),
  authSubmit: $("#auth-submit"),
  userFooter: $("#user-footer"),
  currentUser: $("#current-user"),
  logoutBtn: $("#logout-btn"),
  adminBtn: $("#admin-btn"),
  projectsSection: $("#projects-section"),
  projectList: $("#project-list"),
  projectCount: $("#project-count"),
  changesBtn: $("#changes-btn"),
  changesModal: $("#changes-modal"),
  changesClose: $("#changes-close"),
  changesProjectName: $("#changes-project-name"),
  changesSummary: $("#changes-summary"),
  changesFiles: $("#changes-files"),
  changesDiff: $("#changes-diff"),
  submitMessage: $("#submit-message"),
  submitBtn: $("#submit-btn"),
  submitStatus: $("#submit-status"),
  adminModal: $("#admin-modal"),
  adminClose: $("#admin-close"),
  adminTabUsers: $("#admin-tab-users"),
  adminTabProjects: $("#admin-tab-projects"),
  adminTabChanges: $("#admin-tab-changes"),
  adminTabAudit: $("#admin-tab-audit"),
  adminPanelUsers: $("#admin-panel-users"),
  adminPanelProjects: $("#admin-panel-projects"),
  adminPanelChanges: $("#admin-panel-changes"),
  adminPanelAudit: $("#admin-panel-audit"),
  adminUsers: $("#admin-users"),
  adminProjects: $("#admin-projects"),
  adminChanges: $("#admin-changes"),
  adminAudit: $("#admin-audit"),
  newUserUsername: $("#new-user-username"),
  newUserPassword: $("#new-user-password"),
  newUserRole: $("#new-user-role"),
  newUserBtn: $("#new-user-btn"),
  newProjectName: $("#new-project-name"),
  newProjectRepo: $("#new-project-repo"),
  newProjectBtn: $("#new-project-btn"),
  permissionProject: $("#permission-project"),
  permissionUser: $("#permission-user"),
  permissionPaths: $("#permission-paths"),
  permissionSave: $("#permission-save"),
  permissionList: $("#permission-list"),
  changeDetail: $("#change-detail"),
  changeReviewComment: $("#change-review-comment"),
  changeApproveBtn: $("#change-approve-btn"),
  changeRejectBtn: $("#change-reject-btn"),
  changePushBtn: $("#change-push-btn"),
  changeActionStatus: $("#change-action-status"),
};

const RING_C = 2 * Math.PI * 52;
el.ringFill.style.strokeDasharray = String(RING_C);

/** @type {Array<{id:string,title:string,cwd:string,createdAt:number,updatedAt:number}>} */
let metaSessions = [];
let activeId = null;
let nextItemId = 1;
let renderedId = null;
let syncScheduled = false;
let loadToken = 0;
let toastTimer = null;
let menuItems = [];
let menuIndex = 0;
let connected = false;
let creatingSession = false;

let globalWorkspace = "";
let workspaceInfo = { workspace: "", workspacesDir: "", home: "", roots: [], recent: [] };
let wsModalOpen = false;
let wsTab = "local";
let wsBrowserPath = "";
let wsBrowserParent = null;
let wsBrowserMode = "open";
let wsLoadToken = 0;
let wsOpenBusy = false;
let wsCloneBusy = false;

// Multi-user state
let eventSource = null;
let authState = { multiUser: false, user: null, needsSetup: false };
let authBusy = false;
let projects = [];
let activeProjectId = null;
let activeWorkspacePath = "";
let projectOpenBusy = false;
let changesOpen = false;
let changesData = null;
let changesSelectedPath = null;
let changesLoadToken = 0;
let submitBusy = false;

// Admin panel state
let adminOpen = false;
let adminTab = "users";
let adminUsersCache = [];
let adminProjectsCache = [];
let adminChangesCache = [];
let adminPermissionsCache = [];
let adminPermissionsProjectId = null;
let selectedChangeId = null;
let currentChangeDetail = null;
let adminBusy = false;

/** @type {Map<string, any>} */
const sessions = new Map();

function blankSession(id, meta = {}) {
  return {
    id,
    title: meta.title || `Session ${id.slice(-6)}`,
    cwd: meta.cwd || "",
    configOptions: [],
    models: null,
    commands: [],
    items: [],
    toolIndex: new Map(),
    plan: [],
    subagents: new Map(),
    usage: { used: 0, size: meta.contextSize || 0 },
    lastUsage: null,
    busy: false,
    stopReason: null,
    turnItemStart: 0,
    attemptItemStart: 0,
    _compactionEcho: false,
    loaded: false,
    openTools: new Set(),
    openThoughts: new Set(),
  };
}

function getSession(id) {
  let s = sessions.get(id);
  if (!s) {
    s = blankSession(id, metaSessions.find((m) => m.id === id));
    sessions.set(id, s);
  }
  return s;
}

function activeSession() {
  return activeId ? sessions.get(activeId) || null : null;
}

function saveActive() {
  try {
    localStorage.setItem("aether-active", activeId || "");
  } catch {
    /* ignore */
  }
}

// Which reasoning panels the reader pinned open, per session. Item ids are
// rebuilt on reload, so panels are keyed by position + content hash.
const OPEN_THOUGHTS_KEY = "aether-open-thoughts";
function readOpenThoughtStore() {
  try {
    const parsed = JSON.parse(localStorage.getItem(OPEN_THOUGHTS_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function thoughtKey(s, item) {
  const text = item.text || "";
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const idx = s.items.filter((x) => x.type === "thought").indexOf(item);
  return `${idx}:${text.length}:${(h >>> 0).toString(36)}`;
}
function persistOpenThoughts(s) {
  try {
    const store = readOpenThoughtStore();
    const keys = [];
    for (const item of s.items) {
      if (item.type === "thought" && s.openThoughts.has(item.id)) keys.push(thoughtKey(s, item));
    }
    if (keys.length) store[s.id] = keys;
    else delete store[s.id];
    localStorage.setItem(OPEN_THOUGHTS_KEY, JSON.stringify(store));
  } catch {
    /* ignore */
  }
}

function toast(message, isError = false) {
  el.toast.textContent = message;
  el.toast.className = `toast${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3200);
}

// ---------------------------------------------------------------------------
// Markdown (small, safe, dependency-free)
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMd(text) {
  let s = escapeHtml(text);
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000IC${codes.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\u0000IC(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

function renderMarkdown(src) {
  const text = String(src ?? "").replace(/\r\n/g, "\n");
  const fences = [];
  let work = text.replace(/```([\w+-]*)[ \t]*\n([\s\S]*?)```/g, (_, lang, code) => {
    fences.push({ lang, code });
    return `\u0000FENCE${fences.length - 1}\u0000`;
  });
  const openFence = work.match(/```([\w+-]*)[ \t]*\n([\s\S]*)$/);
  if (openFence) {
    fences.push({ lang: openFence[1], code: openFence[2] });
    work = work.slice(0, openFence.index) + `\u0000FENCE${fences.length - 1}\u0000`;
  }

  const lines = work.split("\n");
  const out = [];
  let para = [];
  let list = null;

  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${para.map((l) => inlineMd(l)).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push(`</${list}>`);
    list = null;
  };
  const pushFence = (index) => {
    const f = fences[Number(index)];
    const lang = (f.lang || "text").trim() || "text";
    out.push(
      `<div class="code-block"><div class="code-head"><span>${escapeHtml(lang)}</span><button class="copy-code" type="button">Copy</button></div><pre><code>${escapeHtml(f.code)}</code></pre></div>`
    );
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\u0000FENCE(\d+)\u0000$/);
    if (fenceMatch) {
      flushPara();
      flushList();
      pushFence(fenceMatch[1]);
      continue;
    }
    const fenceInline = line.match(/^(.*?)\u0000FENCE(\d+)\u0000(.*)$/);
    if (fenceInline) {
      if (fenceInline[1].trim()) para.push(fenceInline[1]);
      flushPara();
      flushList();
      pushFence(fenceInline[2]);
      if (fenceInline[3].trim()) para.push(fenceInline[3]);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = Math.min(h[1].length, 4);
      out.push(`<h${level}>${inlineMd(h[2])}</h${level}>`);
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flushPara();
      flushList();
      out.push("<hr>");
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      flushList();
      out.push(`<blockquote>${inlineMd(line.replace(/^\s*>\s?/, ""))}</blockquote>`);
      continue;
    }
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (ul) {
      flushPara();
      if (list !== "ul") {
        flushList();
        out.push("<ul>");
        list = "ul";
      }
      out.push(`<li>${inlineMd(ul[1])}</li>`);
      continue;
    }
    if (ol) {
      flushPara();
      if (list !== "ol") {
        flushList();
        out.push("<ol>");
        list = "ol";
      }
      out.push(`<li>${inlineMd(ol[2])}</li>`);
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// ACP update reducer (state only; rendering is handled separately)
// ---------------------------------------------------------------------------
function contentText(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (content.type === "text") return content.text || "";
  if (content.type === "image") return "[image]";
  return "";
}

function toolContentText(content) {
  if (!Array.isArray(content)) return contentText(content);
  const parts = [];
  for (const block of content) {
    if (block?.type === "content") parts.push(toolContentText(block.content));
    else if (block?.type === "text") parts.push(block.text || "");
    else if (block?.type === "image") parts.push("[image]");
  }
  return parts.filter(Boolean).join("\n");
}

function markLiveClosed(s, type) {
  const last = s.items[s.items.length - 1];
  if (last && last.type === type && last.live) {
    last.live = false;
    last._dirty = true;
  }
}

function closeLive(s, types) {
  const set = new Set(Array.isArray(types) ? types : [types]);
  for (const item of s.items) {
    if (set.has(item.type) && item.live) {
      item.live = false;
      item._dirty = true;
    }
  }
}

function pushTextItem(s, type, text, live, replay) {
  if (!text) return;
  const last = s.items[s.items.length - 1];
  // Always fold consecutive chunks of the same kind. A chunk can arrive when
  // the UI is not marked busy (mid-turn reattach) or during history replay;
  // splitting those into one block per chunk is what caused reasoning loops.
  if (last && last.type === type) {
    last.text += text;
    last._dirty = true;
    return;
  }
  s.items.push({ id: nextItemId++, type, text, live, _dirty: true });
}

function applyUpdate(s, u, opts = {}) {
  if (!u || !u.sessionUpdate) return;
  const replay = Boolean(opts.replay);
  const live = opts.live !== undefined ? Boolean(opts.live) : !replay;
  switch (u.sessionUpdate) {
    case "user_message_chunk": {
      pushTextItem(s, "user", contentText(u.content), false, replay);
      break;
    }
    case "agent_message_chunk": {
      const content = u.content;
      if (content && content.type === "image" && content.data) {
        closeLive(s, ["thought", "assistant"]);
        const mediaType = content.mimeType || "image/png";
        s.items.push({
          id: nextItemId++,
          type: "image",
          mediaType,
          src: `data:${mediaType};base64,${content.data}`,
          alt: "Image",
          live: false,
          _dirty: true,
        });
        break;
      }
      const text = contentText(content);
      // Extended profile emits a raw compaction event (rendered as a notice);
      // drop the legacy text echo so it does not duplicate.
      if (s._compactionEcho) {
        s._compactionEcho = false;
        if (/^\s*\[Jcode compacted context:/i.test(text)) break;
      }
      closeLive(s, "thought");
      pushTextItem(s, "assistant", text, live, replay);
      break;
    }
    case "agent_thought_chunk": {
      closeLive(s, "assistant");
      pushTextItem(s, "thought", contentText(u.content), live, replay);
      break;
    }
    case "tool_call":
    case "tool_call_update": {
      if (u.sessionUpdate === "tool_call") {
        closeLive(s, ["thought", "assistant"]);
      }
      let item = s.toolIndex.get(u.toolCallId);
      if (!item) {
        item = {
          id: nextItemId++,
          type: "tool",
          toolId: u.toolCallId,
          title: u.title || "Tool",
          kind: u.kind || "other",
          status: u.status || "pending",
          rawInput: u.rawInput,
          rawOutput: u.rawOutput,
          content: u.content,
          _dirty: true,
        };
        s.items.push(item);
        s.toolIndex.set(u.toolCallId, item);
      } else {
        for (const key of ["title", "kind", "status", "rawInput", "rawOutput", "content"]) {
          if (u[key] !== undefined) item[key] = u[key];
        }
        item._dirty = true;
      }
      break;
    }
    case "plan": {
      s.plan = Array.isArray(u.entries) ? u.entries : [];
      break;
    }
    case "usage_update": {
      s.usage = { used: Number(u.used) || 0, size: Number(u.size) || 0 };
      break;
    }
    case "config_option_update": {
      if (Array.isArray(u.configOptions)) s.configOptions = u.configOptions;
      break;
    }
    case "available_commands_update": {
      if (Array.isArray(u.availableCommands)) s.commands = u.availableCommands;
      break;
    }
    case "session_info_update": {
      if (u.title) {
        s.title = u.title;
        const meta = metaSessions.find((m) => m.id === s.id);
        if (meta) {
          meta.title = u.title;
          meta.updatedAt = Date.now();
        }
      }
      break;
    }
    case "notice": {
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: u.title || "Notice",
        text: u.description || "",
        severity: u.severity || "info",
        live: false,
        _dirty: true,
      });
      break;
    }
    case "subagent_update": {
      const childId = u.sessionId || u.subagentId;
      if (!childId) break;
      const prev = s.subagents.get(childId) || { sessionId: childId };
      const next = { ...prev };
      if (u.title !== undefined) next.title = u.title;
      if (u.description !== undefined) next.description = u.description;
      if (u.state !== undefined) next.state = u.state;
      s.subagents.set(childId, next);
      break;
    }
    default:
      break;
  }
}

/**
 * Load structured history produced from Jcode's own session transcript.
 * ACP's `session/load` replay is plain text; the session JSON keeps reasoning,
 * tool calls, tool results, images and token usage grouped the way the TUI
 * shows them.
 */
function hydrateHistory(s, history) {
  s.items = [];
  s.toolIndex = new Map();
  s.openThoughts = new Set();
  for (const raw of history.items || []) {
    const item = { ...raw, id: nextItemId++, live: false, _dirty: true };
    if (item.type === "tool" && item.toolId) s.toolIndex.set(item.toolId, item);
    s.items.push(item);
  }
  const storedThoughts = readOpenThoughtStore()[s.id];
  if (Array.isArray(storedThoughts) && storedThoughts.length) {
    const wanted = new Set(storedThoughts);
    for (const item of s.items) {
      if (item.type === "thought" && wanted.has(thoughtKey(s, item))) s.openThoughts.add(item.id);
    }
  }
  if (history.lastUsage) s.lastUsage = history.lastUsage;
  if (history.title) s.title = history.title;
}

const HISTORY_META_UPDATES = new Set([
  "available_commands_update",
  "config_option_update",
  "usage_update",
  "plan",
  "session_info_update",
]);

/** Raw `_jcode/server_event` handler: the full Jcode event stream. */
function applyServerEvent(s, ev) {
  if (!ev || typeof ev !== "object") return;
  switch (ev.type) {
    case "reasoning_done": {
      for (const item of s.items) {
        if (item.type === "thought" && item.live) {
          if (ev.duration_secs != null) item.durationSecs = Number(ev.duration_secs);
          item.live = false;
          item._dirty = true;
        }
      }
      break;
    }
    case "tokens": {
      const next = {
        ...(s.lastUsage || {}),
        inputTokens: Number(ev.input) || 0,
        outputTokens: Number(ev.output) || 0,
      };
      if (ev.cache_read_input != null) next.cachedReadTokens = Number(ev.cache_read_input) || 0;
      if (ev.cache_creation_input != null) next.cachedWriteTokens = Number(ev.cache_creation_input) || 0;
      s.lastUsage = next;
      break;
    }
    case "retry_rollback": {
      // The provider retries the response from scratch. Discard partial output
      // from this attempt so the replayed response does not duplicate.
      const start = s.attemptItemStart || s.turnItemStart;
      if (s.items.length > start) {
        const removed = s.items.splice(start);
        for (const item of removed) {
          if (item._el) item._el.remove();
          if (item.type === "tool" && item.toolId) s.toolIndex.delete(item.toolId);
        }
      }
      closeLive(s, ["assistant", "thought"]);
      s._compactionEcho = false;
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: "Retry",
        text: `Provider retry ${ev.attempt || 1}/${ev.max || "?"} — partial output rolled back.`,
        live: false,
        _dirty: true,
      });
      s.attemptItemStart = s.items.length;
      break;
    }
    case "kv_cache_request": {
      // A new provider call started; retries may only roll back this attempt.
      s.attemptItemStart = s.items.length;
      break;
    }
    case "text_replace": {
      // Raw replace arrives before the mapped chunk; clear the live block so
      // the mapped replacement text renders cleanly instead of appending.
      const last = s.items[s.items.length - 1];
      if (last && last.type === "assistant") {
        last.text = "";
        last.live = true;
        last._dirty = true;
      }
      break;
    }
    case "compaction": {
      s._compactionEcho = true;
      const bits = [];
      if (ev.trigger) bits.push(String(ev.trigger).replace(/_/g, " "));
      if (ev.tokens_saved != null) bits.push(`${formatNumber(ev.tokens_saved)} tokens saved`);
      if (ev.messages_dropped != null) bits.push(`${ev.messages_dropped} messages dropped`);
      if (ev.summary_chars != null) bits.push(`${formatNumber(ev.summary_chars)} char summary`);
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: "Context compacted",
        text: bits.join(" · ") || "Context was compacted.",
        live: false,
        _dirty: true,
      });
      break;
    }
    case "turn_stopped": {
      s._turnStopNotice = true;
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: "Turn stopped",
        text: ev.message || String(ev.reason || "Stopped"),
        live: false,
        _dirty: true,
      });
      break;
    }
    case "provider_guardrail": {
      s._turnStopNotice = true;
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: "Provider guardrail",
        text: ev.message || "The provider ended the turn without visible output.",
        live: false,
        _dirty: true,
      });
      break;
    }
    case "peer_user_message": {
      if (ev.content) {
        s.items.push({ id: nextItemId++, type: "user", text: String(ev.content), live: false, _dirty: true });
      }
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Incremental message rendering (no full-DOM rebuilds while streaming)
// ---------------------------------------------------------------------------
function toolIconSvg(kind) {
  switch (kind) {
    case "read":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/></svg>`;
    case "edit":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5 13.5 5.5 6 13H3v-3z"/></svg>`;
    case "delete":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8"/></svg>`;
    case "move":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M3 8l2.5-2.5M3 8l2.5 2.5M13 8l-2.5-2.5M13 8l-2.5 2.5"/></svg>`;
    case "search":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/></svg>`;
    case "execute":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5 6.5 8 3 11.5M8 11.5h5"/></svg>`;
    case "think":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 9.5 6.5 13.5 8 9.5 9.5 8 13.5 6.5 9.5 2.5 8 6.5 6.5z"/></svg>`;
    case "fetch":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5"/><path d="M3 8h10M8 3c2 2 2 8 0 10M8 3c-2 2-2 8 0 10"/></svg>`;
    default:
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5a3 3 0 0 0-3.8 3.8L2.5 9.5l4 4 3.2-3.2a3 3 0 0 0 3.8-3.8l-2 2-2-2 2-2Z"/></svg>`;
  }
}

function toolOutput(item) {
  if (item.rawOutput && typeof item.rawOutput === "object") {
    const out = item.rawOutput.output ?? "";
    const err = item.rawOutput.error;
    return { output: out === "" ? "" : String(out), error: err ? String(err) : "" };
  }
  return { output: toolContentText(item.content), error: "" };
}

function makeAvatar() {
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = "A";
  return avatar;
}

function updateAssistantEl(item, root = item._el) {
  const md = root?.querySelector(".md");
  if (!md) return;
  if (item._mdText !== item.text || item._mdHtml === undefined) {
    item._mdHtml = renderMarkdown(item.text);
    item._mdText = item.text;
  }
  md.innerHTML = item._mdHtml;
  md.classList.toggle("streaming-caret", Boolean(item.live));
}

function createAssistantEl(item) {
  const wrap = document.createElement("div");
  wrap.className = "msg assistant";
  const body = document.createElement("div");
  body.className = "assistant-body";
  const md = document.createElement("div");
  md.className = "md";
  body.appendChild(md);
  wrap.append(makeAvatar(), body);
  updateAssistantEl(item, wrap);
  return wrap;
}

function updateThoughtEl(item, root = item._el, s = null) {
  const details = root?.querySelector("details.thought");
  if (!details) return;
  details.classList.toggle("live", Boolean(item.live));
  const summary = details.querySelector("summary");
  const label = item.live
    ? "Thinking…"
    : item.durationSecs != null
      ? `Reasoning · ${formatDuration(item.durationSecs)}`
      : "Reasoning";
  if (summary.textContent !== label) summary.textContent = label;
  const body = details.querySelector(".thought-body");
  // Collapsed reasoning bodies stay empty until opened: large transcripts
  // otherwise pay layout cost for hundreds of hidden text blocks.
  if (item.live || details.open) {
    if (body.textContent !== item.text) body.textContent = item.text;
  } else if (body.textContent) {
    body.textContent = "";
  }
  // Reasoning streams open, then tucks itself away when the thought finishes,
  // unless the reader deliberately pinned it open.
  if (item._wasLive && !item.live && s && !s.openThoughts.has(item.id)) {
    details.open = false;
  }
  item._wasLive = Boolean(item.live);
}

function createThoughtEl(item, s) {
  const wrap = document.createElement("div");
  wrap.className = "msg assistant";
  const body = document.createElement("div");
  body.className = "assistant-body";
  const details = document.createElement("details");
  details.className = "thought";
  details.dataset.thoughtId = String(item.id);
  const summary = document.createElement("summary");
  summary.textContent = item.live ? "Thinking…" : "Reasoning";
  const content = document.createElement("div");
  content.className = "thought-body";
  details.append(summary, content);
  details.addEventListener("toggle", () => updateThoughtEl(item, wrap, s));
  body.appendChild(details);
  wrap.append(makeAvatar(), body);
  const open = s.openThoughts.has(item.id) || (item.live && !s.openThoughts.has(`${item.id}:closed`));
  details.open = open;
  updateThoughtEl(item, wrap, s);
  return wrap;
}

function createToolEl(s, item) {
  const open = s.openTools.has(item.id);
  const status = item.status || "pending";
  const { output, error } = toolOutput(item);
  let inputText = "";
  if (item.rawInput !== undefined && item.rawInput !== null) {
    try {
      inputText = JSON.stringify(item.rawInput, null, 2);
    } catch {
      inputText = String(item.rawInput);
    }
  }
  const wrap = document.createElement("div");
  wrap.className = "msg assistant";
  const bodyWrap = document.createElement("div");
  bodyWrap.style.cssText = "flex:1;min-width:0";
  const card = document.createElement("div");
  card.className = `tool-card status-${status}${open ? " open" : ""}`;
  card.dataset.toolId = String(item.id);
  const head = document.createElement("button");
  head.className = "tool-head";
  head.type = "button";
  head.innerHTML = `<span class="tool-icon">${toolIconSvg(item.kind)}</span><span class="tool-name">${escapeHtml(item.title)}</span><span class="tool-kind">${escapeHtml(item.kind || "")}</span><span class="tool-status">${escapeHtml(status.replace("_", " "))}</span><span class="tool-chevron">▸</span>`;
  card.appendChild(head);
  if (open) {
    const body = document.createElement("div");
    body.className = "tool-body";
    const sections = [];
    if (inputText) sections.push(`<div><div class="tool-section-label">Input</div><pre class="tool-pre">${escapeHtml(inputText)}</pre></div>`);
    if (output) sections.push(`<div><div class="tool-section-label">Output</div><pre class="tool-pre">${escapeHtml(output)}</pre></div>`);
    if (error) sections.push(`<div><div class="tool-section-label">Error</div><pre class="tool-pre error">${escapeHtml(error)}</pre></div>`);
    if (!sections.length) sections.push(`<div class="muted small">No details reported.</div>`);
    body.innerHTML = sections.join("");
    card.appendChild(body);
  }
  bodyWrap.appendChild(card);
  wrap.append(makeAvatar(), bodyWrap);
  return wrap;
}

function createItemEl(s, item) {
  switch (item.type) {
    case "user": {
      const wrap = document.createElement("div");
      wrap.className = "msg user";
      const bubble = document.createElement("div");
      bubble.className = "bubble-user";
      bubble.textContent = item.text;
      wrap.appendChild(bubble);
      return wrap;
    }
    case "assistant":
      return createAssistantEl(item);
    case "thought":
      return createThoughtEl(item, s);
    case "tool":
      return createToolEl(s, item);
    case "notice": {
      const d = document.createElement("div");
      d.className = "notice";
      if (item.title) {
        const strong = document.createElement("strong");
        strong.textContent = item.title;
        d.appendChild(strong);
        if (item.text) {
          const body = document.createElement("div");
          body.className = "notice-body";
          body.innerHTML = renderMarkdown(item.text);
          d.appendChild(body);
        }
      } else {
        d.textContent = item.text;
      }
      return d;
    }
    case "image": {
      const wrap = document.createElement("div");
      wrap.className = "msg assistant";
      const body = document.createElement("div");
      body.className = "assistant-body";
      const img = document.createElement("img");
      img.className = "chat-image";
      img.loading = "lazy";
      img.src = item.src;
      img.alt = item.alt || "Image";
      img.title = item.alt ? `${item.alt} (click to open)` : "Open image";
      img.addEventListener("click", () => window.open(item.src, "_blank"));
      body.appendChild(img);
      wrap.append(makeAvatar(), body);
      return wrap;
    }
    case "error": {
      const d = document.createElement("div");
      d.className = "error-card";
      const strong = document.createElement("strong");
      strong.textContent = item.title || "Error";
      const span = document.createElement("span");
      span.textContent = item.text;
      d.append(strong, span);
      return d;
    }
    default: {
      const d = document.createElement("div");
      return d;
    }
  }
}

function syncMessages(forceRebuild = false) {
  const s = activeSession();
  if (!s) {
    el.messages.innerHTML = "";
    el.emptyState.classList.remove("hidden");
    renderedId = null;
    return false;
  }
  if (forceRebuild || renderedId !== s.id) {
    el.messages.innerHTML = "";
    for (const item of s.items) {
      item._el = null;
      item._mdText = undefined;
      item._mdHtml = undefined;
    }
    renderedId = s.id;
  }
  el.emptyState.classList.toggle("hidden", s.items.length > 0);
  if (!s.items.length) {
    el.messages.innerHTML = "";
    return false;
  }
  const chat = el.chat;
  const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120;
  const now = performance.now();
  let pending = false;

  for (const item of s.items) {
    if (!item._el) {
      item._el = createItemEl(s, item);
      if (!forceRebuild && s.busy) item._el.classList.add("enter");
      el.messages.appendChild(item._el);
      item._dirty = false;
      item._lastMdRender = now;
      continue;
    }
    if (!item._dirty) continue;
    if (item.type === "assistant") {
      // Markdown parsing is throttled while text streams in; the final render
      // happens immediately once the item stops being live.
      if (item.live && now - (item._lastMdRender || 0) < 60) {
        pending = true;
        continue;
      }
      updateAssistantEl(item);
      item._dirty = false;
      item._lastMdRender = now;
    } else if (item.type === "thought") {
      updateThoughtEl(item, item._el, s);
      item._dirty = false;
    } else if (item.type === "tool") {
      const nextEl = createToolEl(s, item);
      item._el.replaceWith(nextEl);
      item._el = nextEl;
      item._dirty = false;
    }
  }
  if (stick) chat.scrollTop = chat.scrollHeight;
  return pending;
}

function scheduleSync() {
  if (syncScheduled) return;
  syncScheduled = true;
  requestAnimationFrame(() => {
    syncScheduled = false;
    if (syncMessages()) setTimeout(scheduleSync, 35);
  });
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    el.chat.scrollTop = el.chat.scrollHeight;
  });
}

// ---------------------------------------------------------------------------
// Sidebar / topbar / inspector rendering (targeted)
// ---------------------------------------------------------------------------
function formatNumber(n) {
  const value = Number(n) || 0;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function formatDuration(secs) {
  const value = Number(secs);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 60) return `${Math.floor(value / 60)}m ${Math.round(value % 60)}s`;
  return `${value.toFixed(1)}s`;
}

function formatTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderSessionList() {
  const sorted = [...metaSessions].sort((a, b) => b.updatedAt - a.updatedAt);
  el.sessionCount.textContent = String(sorted.length);
  if (!sorted.length) {
    el.sessionList.innerHTML = `<div class="muted small" style="padding:8px 9px">No sessions yet.</div>`;
    return;
  }
  el.sessionList.innerHTML = sorted
    .map((m) => {
      const s = sessions.get(m.id);
      const active = m.id === activeId;
      return `<div class="session-item ${active ? "active" : ""}" data-session-id="${escapeHtml(m.id)}" role="button" tabindex="0">
        <div class="s-title">${s?.busy ? `<span class="live-dot"></span>` : ""}<span>${escapeHtml(m.title || "Session")}</span><button class="s-delete" data-delete-id="${escapeHtml(m.id)}" title="Forget session" type="button">✕</button></div>
        <div class="s-sub"><span>${escapeHtml(m.id.slice(-10))}</span><span>${formatTime(m.updatedAt)}</span></div>
      </div>`;
    })
    .join("");
}

function renderTopbar() {
  updateWorkspaceLabel();
  const s = activeSession();
  if (!s) return;
  el.sessionTitle.textContent = s.title || "Aether";
  const status = s.busy ? "working" : s.stopReason === "failure" ? "error" : "idle";
  el.statusPill.className = `status ${status === "working" ? "status-busy" : status === "error" ? "status-error" : "status-idle"}`;
  el.statusText.textContent = status;
  el.sendBtn.disabled = s.busy;
  el.cancelBtn.classList.toggle("hidden", !s.busy);
  el.forkBtn.disabled = !s.id || s.busy;
  document.title = `${s.title || "Aether"} · Aether`;
}

function getOption(s, id) {
  return (s.configOptions || []).find((o) => o.id === id);
}

function renderModelControls(s) {
  const modelOpt = getOption(s, "model");
  if (modelOpt) {
    const options = [...(modelOpt.options || [])];
    const preferred = el.presetRow?.querySelector("[data-model]")?.dataset.model;
    if (preferred && !options.some((o) => o.value === preferred)) {
      options.unshift({ value: preferred, name: `${preferred} (preferred)` });
    }
    const sig = JSON.stringify([modelOpt.currentValue, options.map((o) => o.value)]);
    if (el.modelSelect.dataset.signature !== sig) {
      el.modelSelect.dataset.signature = sig;
      el.modelSelect.innerHTML = options
        .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === modelOpt.currentValue ? "selected" : ""}>${escapeHtml(o.name || o.value)}</option>`)
        .join("");
    }
    el.modelSelect.disabled = s.busy;
    el.modelSelect.title = modelOpt.currentValue || "Model";
    for (const btn of el.presetRow?.querySelectorAll("[data-model]") || []) {
      btn.classList.toggle("active", btn.dataset.model === modelOpt.currentValue);
    }
  } else {
    el.modelSelect.innerHTML = `<option value="">No model</option>`;
    el.modelSelect.disabled = true;
  }

  const effortOpt = getOption(s, "reasoning_effort");
  if (effortOpt) {
    const options = effortOpt.options || [];
    const sig = JSON.stringify([effortOpt.currentValue, options.map((o) => o.value)]);
    if (el.effortSelect.dataset.signature !== sig) {
      el.effortSelect.dataset.signature = sig;
      el.effortSelect.innerHTML = options
        .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === effortOpt.currentValue ? "selected" : ""}>${escapeHtml(o.name || o.value)}</option>`)
        .join("");
    }
    el.effortSelect.disabled = s.busy;
    el.effortSelect.title = `Reasoning effort: ${effortOpt.currentValue || ""}`;
  } else {
    el.effortSelect.innerHTML = `<option value="">No effort control</option>`;
    el.effortSelect.disabled = true;
  }
}

function renderContextPanel(s) {
  const used = s.usage?.used || 0;
  const size = s.usage?.size || 0;
  const usage = s.lastUsage;
  const pct = size > 0 ? Math.max(0, Math.min(100, (used / size) * 100)) : 0;
  el.ringFill.style.strokeDashoffset = String(RING_C * (1 - pct / 100));
  el.ringFill.style.stroke = pct >= 90 ? "var(--err)" : pct >= 70 ? "var(--warn)" : "var(--accent)";
  el.ctxPct.textContent = size > 0 ? `${Math.round(pct)}%` : usage?.inputTokens != null ? "n/a" : "0%";
  el.ctxFraction.textContent =
    size > 0
      ? `${formatNumber(used)} / ${formatNumber(size)}`
      : s.lastUsage?.inputTokens != null
        ? `${formatNumber(s.lastUsage.inputTokens)} in`
        : "no usage yet";
  el.ctxState.textContent = size > 0 ? `${formatNumber(Math.max(0, size - used))} free` : "";

  if (usage && typeof usage === "object") {
    const rows = [];
    if (usage.inputTokens != null) rows.push(`<div class="usage-chip"><span>in</span><b>${formatNumber(usage.inputTokens)}</b></div>`);
    if (usage.outputTokens != null) rows.push(`<div class="usage-chip"><span>out</span><b>${formatNumber(usage.outputTokens)}</b></div>`);
    if (usage.cachedReadTokens != null) rows.push(`<div class="usage-chip"><span>cache</span><b>${formatNumber(usage.cachedReadTokens)}</b></div>`);
    if (usage.cachedWriteTokens != null) rows.push(`<div class="usage-chip"><span>write</span><b>${formatNumber(usage.cachedWriteTokens)}</b></div>`);
    el.turnUsage.innerHTML = rows.length ? rows.join("") : `<div class="muted small">No usage reported.</div>`;
  } else {
    el.turnUsage.innerHTML = `<div class="muted small">Usage appears after a reply.</div>`;
  }
}

function renderPlanPanel(s) {
  const plan = s.plan || [];
  el.planCount.textContent = plan.length ? `${plan.filter((p) => p.status === "completed").length}/${plan.length}` : "";
  if (!plan.length) {
    el.planList.innerHTML = `<div class="muted small">No plan yet.</div>`;
    return;
  }
  el.planList.innerHTML = plan
    .map((p) => {
      const status = p.status || "pending";
      return `<div class="plan-item ${escapeHtml(status)}"><span class="plan-dot"></span><span class="plan-text">${escapeHtml(p.content || "")}${p.priority ? `<span class="plan-prio">${escapeHtml(p.priority)}</span>` : ""}</span></div>`;
    })
    .join("");
}

function renderSubagentsPanel(s) {
  const list = [...(s.subagents?.values() || [])];
  const running = list.filter((a) => (a.state?.state || "") === "running").length;
  el.subagentCount.textContent = list.length ? `${running}/${list.length} running` : "";
  if (!list.length) {
    el.subagentList.innerHTML = `<div class="muted small">No subagents.</div>`;
    return;
  }
  el.subagentList.innerHTML = list
    .map((a) => {
      const state = a.state?.state || "unknown";
      const stop = a.state?.stopReason ? ` · ${a.state.stopReason}` : "";
      const name = a.title || (a.sessionId || "").slice(0, 8);
      return `<div class="subagent-row state-${escapeHtml(state)}"><span class="subagent-dot"></span><span class="subagent-info"><span class="subagent-name">${escapeHtml(name)}</span>${a.description ? `<span class="subagent-desc">${escapeHtml(a.description)}</span>` : ""}</span><span class="subagent-state">${escapeHtml(state.replace("_", " ") + stop)}</span></div>`;
    })
    .join("");
}

function renderCommandsPanel(s) {
  const cmds = s.commands || [];
  el.commandCount.textContent = cmds.length ? String(cmds.length) : "";
  if (!cmds.length) {
    el.commandList.innerHTML = `<div class="muted small">Commands appear once the session attaches.</div>`;
    return;
  }
  el.commandList.innerHTML = cmds
    .map((c) => `<button class="cmd-row" data-cmd="${escapeHtml(c.name)}" type="button"><span class="cmd-name">/${escapeHtml(c.name)}</span><span class="cmd-desc">${escapeHtml(c.description || "")}</span></button>`)
    .join("");
}

function renderInspectorAll(s) {
  renderModelControls(s);
  renderContextPanel(s);
  renderPlanPanel(s);
  renderSubagentsPanel(s);
  renderCommandsPanel(s);
}

function renderAllForActive(s, { rebuildMessages = false } = {}) {
  renderTopbar();
  renderSessionList();
  if (s) renderInspectorAll(s);
  syncMessages(rebuildMessages);
}

// ---------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function refreshState() {
  const data = await api("/api/state");
  metaSessions = data.sessions || [];
  if (data.workspace) {
    globalWorkspace = data.workspace;
    workspaceInfo.workspace = data.workspace;
  }
  updateWorkspaceLabel();
  renderSessionList();
  return data;
}

// ---------------------------------------------------------------------------
// Multi-user: auth, projects, changes, admin
// ---------------------------------------------------------------------------
function isMultiUser() {
  return Boolean(authState.multiUser);
}

function isAdmin() {
  return !authState.multiUser || authState.user?.role === "admin";
}

function isDeveloper() {
  return authState.multiUser && authState.user?.role !== "admin";
}

function formatTimestamp(value) {
  if (!value) return "";
  if (typeof value === "number") return formatTime(value);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function setAuthError(message) {
  if (!message) {
    el.authError.textContent = "";
    el.authError.classList.add("hidden");
    return;
  }
  el.authError.textContent = message;
  el.authError.classList.remove("hidden");
}

function showAuthScreen() {
  const setup = Boolean(authState.needsSetup);
  el.authTitle.textContent = setup ? "Set up Aether" : "Sign in to Aether";
  el.authSubtitle.textContent = setup ? "Create the first administrator account to get started." : "Sign in with your account to continue.";
  el.authSubmit.textContent = setup ? "Create admin account" : "Sign in";
  el.authConfirmRow.classList.toggle("hidden", !setup);
  if (!setup) el.authConfirm.value = "";
  el.authPassword.autocomplete = setup ? "new-password" : "current-password";
  el.authSubmit.disabled = false;
  setAuthError("");
  el.authScreen.classList.remove("hidden");
  setTimeout(() => el.authUsername.focus(), 0);
}

function hideAuthScreen() {
  el.authScreen.classList.add("hidden");
  setAuthError("");
}

async function handleAuthSubmit(event) {
  event?.preventDefault?.();
  if (authBusy) return;
  const setup = Boolean(authState.needsSetup);
  const username = el.authUsername.value.trim();
  const password = el.authPassword.value;
  const confirm = el.authConfirm.value;
  if (!username || !password) {
    setAuthError("Enter a username and password.");
    return;
  }
  if (setup && confirm && confirm !== password) {
    setAuthError("Passwords do not match.");
    return;
  }
  authBusy = true;
  el.authSubmit.disabled = true;
  setAuthError("");
  try {
    const path = setup ? "/api/auth/setup" : "/api/auth/login";
    const data = await api(path, { method: "POST", body: JSON.stringify({ username, password }) });
    authState.user = data.user || null;
    authState.needsSetup = false;
    el.authPassword.value = "";
    el.authConfirm.value = "";
    hideAuthScreen();
    await startApp();
  } catch (err) {
    setAuthError(err.message || "Authentication failed");
  } finally {
    authBusy = false;
    el.authSubmit.disabled = false;
  }
}

function applyUserUi() {
  const multi = isMultiUser();
  const user = authState.user;
  el.userFooter.classList.toggle("hidden", !multi);
  el.currentUser.textContent = multi && user ? `${user.username} · ${user.role}` : "";
  el.logoutBtn.classList.toggle("hidden", !multi);
  const admin = multi && user?.role === "admin";
  el.adminBtn.classList.toggle("hidden", !admin);
  el.openWorkspace.classList.toggle("hidden", !isAdmin());
  el.revealWorkspace.classList.toggle("hidden", !isAdmin());
  el.projectsSection.classList.toggle("hidden", !multi);
  updateProjectUi();
}

function resetClientState() {
  metaSessions = [];
  activeId = null;
  sessions.clear();
  projects = [];
  activeProjectId = null;
  activeWorkspacePath = "";
  renderedId = null;
  changesOpen = false;
  changesData = null;
  changesSelectedPath = null;
  el.changesModal.classList.add("hidden");
  adminOpen = false;
  adminUsersCache = [];
  adminProjectsCache = [];
  adminChangesCache = [];
  adminPermissionsCache = [];
  adminPermissionsProjectId = null;
  selectedChangeId = null;
  currentChangeDetail = null;
  el.adminModal.classList.add("hidden");
  closeWorkspaceModal();
  renderProjectList();
  renderSessionList();
  renderAllForActive(null, { rebuildMessages: true });
  updateWorkspaceLabel();
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
  } catch {
    /* ignore logout errors */
  }
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      /* ignore */
    }
    eventSource = null;
  }
  authState.user = null;
  resetClientState();
  applyUserUi();
  showAuthScreen();
  toast("Signed out");
}

function updateProjectUi() {
  el.changesBtn.classList.toggle("hidden", !activeProjectId);
  const proj = projects.find((p) => p.id === activeProjectId);
  if (el.changesProjectName) {
    el.changesProjectName.textContent = proj
      ? `${proj.name || `${proj.owner}/${proj.repo}`} · review and submit your workspace changes.`
      : "Review your workspace changes and submit them for approval.";
  }
  updateWorkspaceLabel();
}

async function loadProjects() {
  if (!isMultiUser()) {
    projects = [];
    renderProjectList();
    updateProjectUi();
    return;
  }
  const data = await api("/api/projects");
  projects = Array.isArray(data) ? data : [];
  if (activeProjectId && !projects.some((p) => p.id === activeProjectId)) {
    activeProjectId = null;
    activeWorkspacePath = "";
  }
  renderProjectList();
  updateProjectUi();
}

function renderProjectList() {
  el.projectCount.textContent = String(projects.length);
  if (!projects.length) {
    el.projectList.innerHTML = `<div class="muted small" style="padding:8px 9px">No projects available.</div>`;
    return;
  }
  el.projectList.innerHTML = projects
    .map((p) => {
      const active = p.id === activeProjectId;
      const label = p.name || `${p.owner}/${p.repo}`;
      const wsTag = p.workspace?.exists ? `<span class="p-ws">workspace</span>` : "";
      return `<button type="button" class="project-item ${active ? "active" : ""}" data-project-id="${escapeHtml(p.id)}" title="${escapeHtml(p.repoUrl || "")}">
        <span class="p-title"><span class="p-name">${escapeHtml(label)}</span>${wsTag}</span>
        <span class="p-repo">${escapeHtml(`${p.owner}/${p.repo}`)}</span>
      </button>`;
    })
    .join("");
}

function syncActiveProjectFromMeta(meta) {
  if (!isMultiUser()) return;
  if (meta?.projectId) {
    activeProjectId = meta.projectId;
    if (meta.cwd) activeWorkspacePath = meta.cwd;
    else {
      const proj = projects.find((p) => p.id === meta.projectId);
      activeWorkspacePath = proj?.workspace?.path || activeWorkspacePath || "";
    }
  } else {
    activeProjectId = null;
    activeWorkspacePath = "";
  }
  renderProjectList();
  updateProjectUi();
}

async function openProject(projectId) {
  if (!projectId || projectOpenBusy) return;
  const proj = projects.find((p) => p.id === projectId);
  if (!proj) return;
  const existing = [...metaSessions]
    .filter((m) => m.projectId === projectId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  if (existing) {
    activeProjectId = projectId;
    activeWorkspacePath = existing.cwd || proj.workspace?.path || activeWorkspacePath || "";
    renderProjectList();
    updateProjectUi();
    updateWorkspaceLabel();
    if (existing.id !== activeId) await switchSession(existing.id);
    return;
  }
  projectOpenBusy = true;
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions`, { method: "POST", body: "{}" });
    const wsPath = data.workspace?.path || data.workspace?.dir || data.meta?.cwd || "";
    const meta = data.meta || {
      id: data.sessionId,
      title: `Session ${String(data.sessionId || "").slice(-6)}`,
      cwd: wsPath,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    meta.projectId = meta.projectId || projectId;
    if (!meta.cwd && wsPath) meta.cwd = wsPath;
    if (data.workspace?.id) meta.workspaceId = meta.workspaceId || data.workspace.id;
    data.meta = meta;
    const s = adoptOpenedSession(data);
    activeProjectId = projectId;
    activeWorkspacePath = wsPath || s.cwd || proj.workspace?.path || "";
    proj.workspace = { ...(proj.workspace || {}), exists: true, path: activeWorkspacePath };
    renderProjectList();
    updateProjectUi();
    updateWorkspaceLabel();
    toast(`Opened ${proj.name || `${proj.owner}/${proj.repo}`}`);
  } catch (err) {
    toast(err.message || "Could not open project", true);
  } finally {
    projectOpenBusy = false;
  }
}

// ---- Changes panel --------------------------------------------------------
function setSubmitStatus(message, isError = false) {
  if (!message) {
    el.submitStatus.textContent = "";
    el.submitStatus.className = "ws-status hidden";
    return;
  }
  el.submitStatus.textContent = message;
  el.submitStatus.className = `ws-status${isError ? " error" : ""}`;
}

function renderPatchHtml(patch) {
  const text = String(patch || "");
  if (!text) return `<div class="muted small">No diff text.</div>`;
  const lines = text.split("\n");
  const html = lines
    .map((line) => {
      let cls = "diff-line";
      if (line.startsWith("+++") || line.startsWith("---")) cls += " diff-meta";
      else if (line.startsWith("@@")) cls += " diff-hunk";
      else if (line.startsWith("+")) cls += " diff-add";
      else if (line.startsWith("-")) cls += " diff-del";
      return `<span class="${cls}">${escapeHtml(line) || " "}</span>`;
    })
    .join("");
  return `<pre class="diff-view">${html}</pre>`;
}

function renderSelectedChangeDiff() {
  const files = Array.isArray(changesData?.files) ? changesData.files : [];
  const file = files.find((f) => f.path === changesSelectedPath) || null;
  if (!file) {
    el.changesDiff.innerHTML = `<div class="muted small">Select a file to view its diff.</div>`;
    return;
  }
  const head = `<div class="diff-file-head"><span class="badge badge-${escapeHtml(file.status)}">${escapeHtml(file.status)}</span> <span class="cf-path">${escapeHtml(file.path)}</span> <span class="cf-stats">${file.binary ? "binary" : `+${file.additions || 0} −${file.deletions || 0}`}</span></div>`;
  el.changesDiff.innerHTML = file.binary
    ? `${head}<div class="muted small" style="padding:10px">Binary file — diff not shown.</div>`
    : `${head}${renderPatchHtml(file.patch)}`;
}

function renderChanges() {
  const files = Array.isArray(changesData?.files) ? changesData.files : [];
  const summary = changesData?.summary || { files: files.length, additions: 0, deletions: 0 };
  const unauthorized = Array.isArray(changesData?.unauthorized) ? changesData.unauthorized : [];
  const count = summary.files ?? files.length;
  let summaryHtml = `<div>${count} file${count === 1 ? "" : "s"} changed · <span class="diff-add-stat">+${summary.additions || 0}</span> <span class="diff-del-stat">−${summary.deletions || 0}</span></div>`;
  if (unauthorized.length) {
    summaryHtml += `<div class="changes-warning">Outside your allowed paths: ${unauthorized.map((p) => escapeHtml(p)).join(", ")}</div>`;
  }
  el.changesSummary.innerHTML = summaryHtml;
  if (!files.length) {
    el.changesFiles.innerHTML = `<div class="muted small">No changes yet.</div>`;
    el.changesDiff.innerHTML = `<div class="muted small">Make edits in the workspace to see them here.</div>`;
    return;
  }
  if (!changesSelectedPath || !files.some((f) => f.path === changesSelectedPath)) {
    changesSelectedPath = files[0].path;
  }
  el.changesFiles.innerHTML = files
    .map(
      (f) =>
        `<button type="button" class="change-file ${f.path === changesSelectedPath ? "active" : ""}" data-change-path="${escapeHtml(f.path)}">
          <span class="badge badge-${escapeHtml(f.status)}">${escapeHtml(f.status)}</span>
          <span class="cf-path">${escapeHtml(f.path)}</span>
          <span class="cf-stats">${f.binary ? "bin" : `+${f.additions || 0} −${f.deletions || 0}`}</span>
        </button>`
    )
    .join("");
  renderSelectedChangeDiff();
}

async function refreshChanges() {
  if (!activeProjectId) return;
  const token = ++changesLoadToken;
  try {
    const data = await api(`/api/projects/${encodeURIComponent(activeProjectId)}/workspace/diff`);
    if (token !== changesLoadToken) return;
    changesData = data || {};
    if (changesSelectedPath && !(changesData.files || []).some((f) => f.path === changesSelectedPath)) {
      changesSelectedPath = null;
    }
    renderChanges();
  } catch (err) {
    if (token !== changesLoadToken) return;
    changesData = null;
    el.changesSummary.textContent = "";
    el.changesFiles.innerHTML = `<div class="muted small">Could not load changes.</div>`;
    el.changesDiff.innerHTML = `<div class="ws-status error">${escapeHtml(err.message || "Could not load changes")}</div>`;
  }
}

function refreshChangesIfOpen() {
  if (!changesOpen || !activeProjectId) return;
  refreshChanges().catch(() => {});
}

async function openChangesModal() {
  if (!activeProjectId) {
    toast("Select a project first", true);
    return;
  }
  changesOpen = true;
  changesSelectedPath = null;
  changesData = null;
  setSubmitStatus("");
  el.changesModal.classList.remove("hidden");
  el.changesSummary.textContent = "";
  el.changesFiles.innerHTML = `<div class="muted small">Loading…</div>`;
  el.changesDiff.innerHTML = `<div class="muted small">Loading…</div>`;
  await refreshChanges();
}

function closeChangesModal() {
  if (!changesOpen) return;
  changesOpen = false;
  el.changesModal.classList.add("hidden");
}

async function submitChanges() {
  if (!activeProjectId || submitBusy) return;
  const projectId = activeProjectId;
  const message = el.submitMessage.value.trim() || "Workspace changes";
  submitBusy = true;
  el.submitBtn.disabled = true;
  setSubmitStatus("Submitting…");
  try {
    const cr = await api(`/api/projects/${encodeURIComponent(projectId)}/submit`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    const id = cr?.id || cr?.changeRequest?.id || "";
    setSubmitStatus(`Submitted change request ${id} (pending review).`);
    el.submitMessage.value = "";
    toast("Change request submitted");
    await refreshChanges();
    if (adminOpen && adminTab === "changes") loadAdminChanges().catch(() => {});
  } catch (err) {
    const unauthorized = err.data?.unauthorizedPaths;
    let msg = err.message || "Submit failed";
    if (Array.isArray(unauthorized) && unauthorized.length) {
      msg = `${msg}: ${unauthorized.join(", ")}`;
    }
    setSubmitStatus(msg, true);
    toast(msg, true);
    refreshChanges().catch(() => {});
  } finally {
    submitBusy = false;
    el.submitBtn.disabled = false;
  }
}

// ---- Admin panel ----------------------------------------------------------
function setChangeActionStatus(message, isError = false) {
  if (!message) {
    el.changeActionStatus.textContent = "";
    el.changeActionStatus.className = "ws-status hidden";
    return;
  }
  el.changeActionStatus.textContent = message;
  el.changeActionStatus.className = `ws-status${isError ? " error" : ""}`;
}

function openAdminModal() {
  if (!isAdmin()) return;
  adminOpen = true;
  el.adminModal.classList.remove("hidden");
  setAdminTab(adminTab);
}

function closeAdminModal() {
  if (!adminOpen) return;
  adminOpen = false;
  el.adminModal.classList.add("hidden");
}

async function setAdminTab(tab) {
  const tabs = ["users", "projects", "changes", "audit"];
  adminTab = tabs.includes(tab) ? tab : "users";
  const map = {
    users: [el.adminTabUsers, el.adminPanelUsers],
    projects: [el.adminTabProjects, el.adminPanelProjects],
    changes: [el.adminTabChanges, el.adminPanelChanges],
    audit: [el.adminTabAudit, el.adminPanelAudit],
  };
  for (const key of tabs) {
    const [btn, panel] = map[key];
    const on = key === adminTab;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
    panel.classList.toggle("hidden", !on);
  }
  try {
    if (adminTab === "users") await loadAdminUsers();
    else if (adminTab === "projects") await loadAdminProjects();
    else if (adminTab === "changes") await loadAdminChanges();
    else await loadAdminAudit();
  } catch (err) {
    toast(err.message || "Could not load admin data", true);
  }
}

async function loadAdminUsers() {
  const users = await api("/api/users");
  adminUsersCache = Array.isArray(users) ? users : [];
  renderAdminUsers();
}

function renderAdminUsers() {
  if (!adminUsersCache.length) {
    el.adminUsers.innerHTML = `<div class="muted small">No users yet.</div>`;
    return;
  }
  el.adminUsers.innerHTML = adminUsersCache
    .map((u) => {
      const isSelf = authState.user && authState.user.id === u.id;
      return `<div class="admin-row" data-user-id="${escapeHtml(u.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(u.username)}${isSelf ? ` <span class="muted small">(you)</span>` : ""}</span>
          <span class="badge badge-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span>
          <span class="badge ${u.active ? "badge-active" : "badge-inactive"}">${u.active ? "active" : "inactive"}</span>
        </div>
        <div class="admin-row-actions">
          <button class="btn-ghost btn-sm" type="button" data-user-action="role">Make ${u.role === "admin" ? "developer" : "admin"}</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="active">${u.active ? "Deactivate" : "Activate"}</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="password">Reset password</button>
          <button class="btn-ghost btn-sm danger" type="button" data-user-action="delete" ${isSelf ? "disabled" : ""}>Delete</button>
        </div>
      </div>`;
    })
    .join("");
}

async function handleAdminUsersClick(event) {
  const btn = event.target.closest("[data-user-action]");
  if (!btn) return;
  const row = btn.closest("[data-user-id]");
  if (!row) return;
  const id = row.dataset.userId;
  const user = adminUsersCache.find((u) => u.id === id);
  if (!user) return;
  const action = btn.dataset.userAction;
  try {
    if (action === "role") {
      const role = user.role === "admin" ? "developer" : "admin";
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ role }) });
      toast("Role updated");
    } else if (action === "active") {
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ active: !user.active }) });
      toast(user.active ? "User deactivated" : "User activated");
    } else if (action === "password") {
      const password = window.prompt(`New password for ${user.username} (min 10 characters):`);
      if (!password) return;
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ password }) });
      toast("Password updated");
    } else if (action === "delete") {
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("User deleted");
    }
    await loadAdminUsers();
    if (adminProjectsCache.length) populatePermissionUserSelect();
  } catch (err) {
    toast(err.message || "Action failed", true);
  }
}

async function createAdminUser() {
  const username = el.newUserUsername.value.trim();
  const password = el.newUserPassword.value;
  const role = el.newUserRole.value || "developer";
  if (!username || !password) {
    toast("Enter a username and password", true);
    return;
  }
  try {
    await api("/api/users", { method: "POST", body: JSON.stringify({ username, password, role }) });
    el.newUserUsername.value = "";
    el.newUserPassword.value = "";
    toast("User created");
    await loadAdminUsers();
    if (adminProjectsCache.length) populatePermissionUserSelect();
  } catch (err) {
    toast(err.message || "Could not create user", true);
  }
}

async function loadAdminProjects() {
  const [users, projs] = await Promise.all([api("/api/users"), api("/api/projects")]);
  adminUsersCache = Array.isArray(users) ? users : [];
  adminProjectsCache = Array.isArray(projs) ? projs : [];
  if (!adminPermissionsProjectId || !adminProjectsCache.some((p) => p.id === adminPermissionsProjectId)) {
    adminPermissionsProjectId = adminProjectsCache[0]?.id || null;
  }
  renderAdminProjects();
  populatePermissionProjectSelect();
  populatePermissionUserSelect();
  if (adminPermissionsProjectId) await loadAdminPermissions();
  else {
    adminPermissionsCache = [];
    renderPermissionList();
    syncPermissionFields();
  }
}

function renderAdminProjects() {
  if (!adminProjectsCache.length) {
    el.adminProjects.innerHTML = `<div class="muted small">No projects yet.</div>`;
    return;
  }
  el.adminProjects.innerHTML = adminProjectsCache
    .map((p) => {
      const label = p.name || `${p.owner}/${p.repo}`;
      return `<div class="admin-row ${p.id === adminPermissionsProjectId ? "selected" : ""}" data-admin-project-id="${escapeHtml(p.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(label)}</span>
          <span class="admin-row-sub">${escapeHtml(`${p.owner}/${p.repo}`)} · ${escapeHtml(p.defaultBranch || "main")} · ${escapeHtml(String(p.baseSha || "no base").slice(0, 10))}</span>
        </div>
        <div class="admin-row-actions">
          <button class="btn-ghost btn-sm" type="button" data-project-action="permissions">Permissions</button>
          <button class="btn-ghost btn-sm" type="button" data-project-action="sync">Sync</button>
          <button class="btn-ghost btn-sm danger" type="button" data-project-action="delete">Delete</button>
        </div>
      </div>`;
    })
    .join("");
}

async function handleAdminProjectsClick(event) {
  const btn = event.target.closest("[data-project-action]");
  if (!btn) return;
  const row = btn.closest("[data-admin-project-id]");
  const id = row?.dataset.adminProjectId;
  if (!id) return;
  const action = btn.dataset.projectAction;
  try {
    if (action === "permissions") {
      adminPermissionsProjectId = id;
      renderAdminProjects();
      populatePermissionProjectSelect();
      await loadAdminPermissions();
      return;
    }
    if (action === "sync") {
      btn.disabled = true;
      toast("Syncing project…");
      await api(`/api/projects/${encodeURIComponent(id)}/sync`, { method: "POST", body: "{}" });
      toast("Project synced");
      await loadAdminProjects();
      await loadProjects().catch(() => {});
    } else if (action === "delete") {
      await api(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Project deleted");
      if (activeProjectId === id) {
        activeProjectId = null;
        activeWorkspacePath = "";
        renderProjectList();
        updateProjectUi();
      }
      await loadAdminProjects();
      await loadProjects().catch(() => {});
    }
  } catch (err) {
    toast(err.message || "Project action failed", true);
  }
}

function populatePermissionProjectSelect() {
  if (!adminProjectsCache.length) {
    el.permissionProject.innerHTML = `<option value="">No projects</option>`;
    el.permissionProject.disabled = true;
    return;
  }
  el.permissionProject.disabled = false;
  el.permissionProject.innerHTML = adminProjectsCache
    .map((p) => {
      const label = p.name || `${p.owner}/${p.repo}`;
      return `<option value="${escapeHtml(p.id)}" ${p.id === adminPermissionsProjectId ? "selected" : ""}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

function populatePermissionUserSelect() {
  const current = el.permissionUser.value;
  if (!adminUsersCache.length) {
    el.permissionUser.innerHTML = `<option value="">No users</option>`;
    el.permissionUser.disabled = true;
    el.permissionPaths.value = "";
    return;
  }
  el.permissionUser.disabled = false;
  el.permissionUser.innerHTML = adminUsersCache
    .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.username)} (${escapeHtml(u.role)})</option>`)
    .join("");
  if (adminUsersCache.some((u) => u.id === current)) el.permissionUser.value = current;
  syncPermissionFields();
}

function syncPermissionFields() {
  const userId = el.permissionUser.value;
  const entry = adminPermissionsCache.find((p) => p.userId === userId);
  el.permissionPaths.value = entry && Array.isArray(entry.paths) ? entry.paths.join("\n") : "";
}

async function loadAdminPermissions() {
  if (!adminPermissionsProjectId) {
    adminPermissionsCache = [];
    renderPermissionList();
    syncPermissionFields();
    return;
  }
  const list = await api(`/api/projects/${encodeURIComponent(adminPermissionsProjectId)}/permissions`);
  adminPermissionsCache = Array.isArray(list) ? list : [];
  renderPermissionList();
  syncPermissionFields();
}

function renderPermissionList() {
  if (!adminPermissionsCache.length) {
    el.permissionList.innerHTML = `<div class="muted small">No path permissions yet.</div>`;
    return;
  }
  el.permissionList.innerHTML = adminPermissionsCache
    .map((p) => {
      const paths = Array.isArray(p.paths) ? p.paths : [];
      return `<div class="permission-row" data-permission-user-id="${escapeHtml(p.userId)}">
        <div class="permission-main">
          <span class="permission-user">${escapeHtml(p.username || p.userId)}</span>
          <span class="permission-paths">${paths.length ? paths.map((x) => escapeHtml(x)).join(", ") : "(no writable paths)"}</span>
        </div>
        <button class="btn-ghost btn-sm danger" type="button" data-remove-permission-user="${escapeHtml(p.userId)}">Remove</button>
      </div>`;
    })
    .join("");
}

async function savePermissions() {
  const projectId = adminPermissionsProjectId;
  const userId = el.permissionUser.value;
  if (!projectId) {
    toast("Select a project first", true);
    return;
  }
  if (!userId) {
    toast("Select a user first", true);
    return;
  }
  const paths = el.permissionPaths.value
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    await api(`/api/projects/${encodeURIComponent(projectId)}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ userId, paths }),
    });
    toast("Permissions saved");
    await loadAdminPermissions();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "Could not save permissions", true);
  }
}

async function handlePermissionListClick(event) {
  const btn = event.target.closest("[data-remove-permission-user]");
  if (!btn || !adminPermissionsProjectId) return;
  const userId = btn.dataset.removePermissionUser;
  try {
    await api(`/api/projects/${encodeURIComponent(adminPermissionsProjectId)}/permissions/${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
    toast("Permission removed");
    await loadAdminPermissions();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "Could not remove permission", true);
  }
}

async function createAdminProject() {
  const repoUrl = el.newProjectRepo.value.trim();
  const name = el.newProjectName.value.trim();
  if (!repoUrl) {
    toast("Enter a repository (owner/repo)", true);
    return;
  }
  el.newProjectBtn.disabled = true;
  try {
    const body = { repoUrl };
    if (name) body.name = name;
    const created = await api("/api/projects", { method: "POST", body: JSON.stringify(body) });
    el.newProjectName.value = "";
    el.newProjectRepo.value = "";
    if (created?.id) adminPermissionsProjectId = created.id;
    toast("Project added");
    await loadAdminProjects();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "Could not add project", true);
  } finally {
    el.newProjectBtn.disabled = false;
  }
}

function projectLabel(projectId) {
  const p = adminProjectsCache.find((x) => x.id === projectId);
  return p ? p.name || `${p.owner}/${p.repo}` : projectId || "";
}

async function loadAdminChanges() {
  const [list, projs] = await Promise.all([
    api("/api/change-requests"),
    adminProjectsCache.length ? Promise.resolve(adminProjectsCache) : api("/api/projects").catch(() => []),
  ]);
  adminChangesCache = Array.isArray(list) ? list : [];
  if (Array.isArray(projs) && projs.length) adminProjectsCache = projs;
  renderAdminChanges();
  if (selectedChangeId && adminChangesCache.some((c) => c.id === selectedChangeId)) {
    await loadChangeDetail(selectedChangeId);
  } else if (selectedChangeId) {
    selectedChangeId = null;
    currentChangeDetail = null;
    el.changeDetail.innerHTML = `<div class="muted small">Select a change request to review.</div>`;
    updateChangeActionButtons(null);
  }
}

function renderAdminChanges() {
  if (!adminChangesCache.length) {
    el.adminChanges.innerHTML = `<div class="muted small">No change requests.</div>`;
    return;
  }
  el.adminChanges.innerHTML = adminChangesCache
    .map((cr) => {
      const files = Array.isArray(cr.files) ? cr.files : [];
      return `<button type="button" class="admin-row admin-row-btn ${cr.id === selectedChangeId ? "selected" : ""}" data-change-id="${escapeHtml(cr.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(cr.message || "(no message)")}</span>
          <span class="badge badge-${escapeHtml(cr.status)}">${escapeHtml(cr.status)}</span>
        </div>
        <div class="admin-row-sub">${escapeHtml(cr.username || "")} · ${escapeHtml(projectLabel(cr.projectId))} · ${files.length} file${files.length === 1 ? "" : "s"} · +${cr.additions || 0} −${cr.deletions || 0} · ${escapeHtml(formatTimestamp(cr.updatedAt || cr.createdAt))}</div>
      </button>`;
    })
    .join("");
}

function updateChangeActionButtons(detail) {
  const status = detail?.status || null;
  el.changeApproveBtn.disabled = !detail || status !== "pending";
  el.changeRejectBtn.disabled = !detail || status === "pushed" || status === "rejected";
  el.changePushBtn.disabled = !detail || !(status === "approved" || status === "push_failed");
}

async function loadChangeDetail(id) {
  try {
    const detail = await api(`/api/change-requests/${encodeURIComponent(id)}`);
    currentChangeDetail = detail;
    el.changeReviewComment.value = detail.reviewComment || "";
    renderChangeDetail(detail);
    updateChangeActionButtons(detail);
  } catch (err) {
    currentChangeDetail = null;
    el.changeDetail.innerHTML = `<div class="ws-status error">${escapeHtml(err.message || "Could not load change request")}</div>`;
    updateChangeActionButtons(null);
  }
}

function renderChangeDetail(detail) {
  const files = Array.isArray(detail.files) ? detail.files : [];
  const pushed = detail.pushed;
  const pushedHtml = pushed
    ? `<div class="change-pushed">Pushed branch <code>${escapeHtml(pushed.branch || "")}</code> · commit <code>${escapeHtml(String(pushed.commitSha || "").slice(0, 12))}</code>${pushed.prUrl ? ` · <a href="${escapeHtml(pushed.prUrl)}" target="_blank" rel="noopener noreferrer">Pull request</a>` : ""}</div>`
    : "";
  const errHtml = detail.pushError ? `<div class="ws-status error">Push error: ${escapeHtml(detail.pushError)}</div>` : "";
  const reviewHtml = detail.reviewComment
    ? `<div class="change-review-note"><strong>Review comment:</strong> ${escapeHtml(detail.reviewComment)}</div>`
    : "";
  const filesHtml = files.length
    ? files
        .map(
          (f) => `<div class="change-detail-file">
            <div class="change-detail-file-head"><span class="badge badge-${escapeHtml(f.status)}">${escapeHtml(f.status)}</span> <span class="cf-path">${escapeHtml(f.path)}</span> <span class="cf-stats">${f.binary ? "binary" : `+${f.additions || 0} −${f.deletions || 0}`}</span></div>
            ${f.binary ? `<div class="muted small" style="padding:6px 10px">Binary file</div>` : renderPatchHtml(f.patch)}
          </div>`
        )
        .join("")
    : `<div class="muted small">No files in this change request.</div>`;
  el.changeDetail.innerHTML = `
    <div class="change-detail-head">
      <div class="admin-row-main">
        <span class="admin-row-title">${escapeHtml(detail.message || "(no message)")}</span>
        <span class="badge badge-${escapeHtml(detail.status)}">${escapeHtml(detail.status)}</span>
      </div>
      <div class="admin-row-sub">${escapeHtml(detail.id)} · by ${escapeHtml(detail.username || "")} · ${escapeHtml(projectLabel(detail.projectId))} · ${escapeHtml(formatTimestamp(detail.createdAt))}</div>
    </div>
    ${pushedHtml}${errHtml}${reviewHtml}
    <div class="change-detail-stats muted small">${files.length} file${files.length === 1 ? "" : "s"} · +${detail.additions || 0} −${detail.deletions || 0}</div>
    <div class="change-detail-files">${filesHtml}</div>`;
}

async function runChangeAction(action) {
  const id = selectedChangeId;
  if (!id) return;
  const comment = el.changeReviewComment.value.trim();
  if (action !== "push") setChangeActionStatus("");
  const buttons = [el.changeApproveBtn, el.changeRejectBtn, el.changePushBtn];
  for (const b of buttons) b.disabled = true;
  try {
    if (action === "approve") {
      await api(`/api/change-requests/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        body: JSON.stringify(comment ? { comment } : {}),
      });
      toast("Change request approved");
      setChangeActionStatus("Approved. Ready to push.");
    } else if (action === "reject") {
      await api(`/api/change-requests/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        body: JSON.stringify(comment ? { comment } : {}),
      });
      toast("Change request rejected");
      setChangeActionStatus("Rejected.");
    } else if (action === "push") {
      setChangeActionStatus("Pushing to GitHub…");
      try {
        const data = await api(`/api/change-requests/${encodeURIComponent(id)}/push`, { method: "POST", body: "{}" });
        const cr = data.changeRequest || data;
        const pushed = cr.pushed || (data.branch ? data : null);
        const link = pushed?.prUrl ? ` Pull request: ${pushed.prUrl}` : "";
        toast("Pushed to GitHub");
        setChangeActionStatus(`Pushed${pushed?.branch ? ` branch ${pushed.branch}` : ""}${pushed?.commitSha ? ` (${String(pushed.commitSha).slice(0, 12)})` : ""}.${link}`);
      } catch (err) {
        const cr = err.data?.changeRequest;
        const conflicts = err.data?.conflicts;
        let msg = err.message || "Push failed";
        if (Array.isArray(conflicts) && conflicts.length) msg += `: ${conflicts.join(", ")}`;
        if (cr?.pushError && !msg.includes(cr.pushError)) msg += ` (${cr.pushError})`;
        toast(msg, true);
        setChangeActionStatus(msg, true);
      }
    }
    await loadAdminChanges();
  } catch (err) {
    toast(err.message || "Action failed", true);
    setChangeActionStatus(err.message || "Action failed", true);
    await loadAdminChanges().catch(() => {});
  } finally {
    updateChangeActionButtons(currentChangeDetail);
  }
}

async function loadAdminAudit() {
  const data = await api("/api/audit?limit=200");
  const list = Array.isArray(data) ? data : Array.isArray(data?.entries) ? data.entries : Array.isArray(data?.audit) ? data.audit : [];
  if (!list.length) {
    el.adminAudit.innerHTML = `<div class="muted small">No audit entries yet.</div>`;
    return;
  }
  el.adminAudit.innerHTML = list
    .map((e) => {
      const detail = typeof e.detail === "string" ? e.detail : e.detail ? JSON.stringify(e.detail) : "";
      const bits = [e.projectId, e.targetId, detail].filter(Boolean).join(" · ");
      return `<div class="audit-row">
        <span class="audit-time">${escapeHtml(formatTimestamp(e.at))}</span>
        <span class="badge badge-audit">${escapeHtml(e.action || "")}</span>
        <span class="audit-actor">${escapeHtml(e.actorUsername || "")}</span>
        <span class="audit-detail">${escapeHtml(bits)}</span>
      </div>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------
function currentWorkspacePath() {
  const s = activeSession();
  return (s && s.cwd) || activeWorkspacePath || globalWorkspace || workspaceInfo.workspace || "";
}

function updateWorkspaceLabel() {
  const path = currentWorkspacePath();
  el.workspaceLabel.textContent = path || "No workspace";
  el.workspaceLabel.title = path ? `Workspace: ${path}` : "Open workspace";
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

function setLocalStatus(message, isError = false) {
  const box = el.workspaceLocalStatus;
  if (!message) {
    box.textContent = "";
    box.classList.add("hidden");
    box.classList.remove("error");
    return;
  }
  box.textContent = message;
  box.classList.toggle("error", Boolean(isError));
  box.classList.remove("hidden");
}

function cloneProgressMarkup({ label, pct = null, spinner = true, error = false, ok = false, actions = "" }) {
  const cls = error ? "ws-progress-error" : ok ? "ws-progress-ok" : "";
  const spinnerHtml = spinner ? `<span class="ws-spinner"></span>` : "";
  const bar =
    pct != null
      ? `<div class="ws-progress-bar"><div class="ws-progress-fill" style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>`
      : "";
  return `<div class="ws-progress-line ${cls}">${spinnerHtml}<span>${escapeHtml(label)}</span></div>${bar}${actions}`;
}

function setCloneProgressHtml(html) {
  el.workspaceCloneProgress.innerHTML = html;
}

function applyWorkspaceInfo(data) {
  workspaceInfo = {
    workspace: data.workspace || workspaceInfo.workspace || globalWorkspace || "",
    workspacesDir: data.workspacesDir || workspaceInfo.workspacesDir || "",
    home: data.home || workspaceInfo.home || "",
    roots: Array.isArray(data.roots) ? data.roots : workspaceInfo.roots,
    recent: Array.isArray(data.recent) ? data.recent : workspaceInfo.recent,
  };
  if (workspaceInfo.workspace) globalWorkspace = workspaceInfo.workspace;
  updateWorkspaceLabel();
}

function renderWorkspaceRoots() {
  const roots = workspaceInfo.roots || [];
  if (!roots.length) {
    el.workspaceRoots.innerHTML = `<span class="muted small">No shortcuts.</span>`;
    return;
  }
  el.workspaceRoots.innerHTML = roots
    .map(
      (r) =>
        `<button class="ws-chip" type="button" data-ws-path="${escapeHtml(r.path)}" title="${escapeHtml(r.path)}">${escapeHtml(r.name || r.path)}</button>`
    )
    .join("");
}

function renderWorkspaceRecent() {
  const recent = workspaceInfo.recent || [];
  if (!recent.length) {
    el.workspaceRecent.innerHTML = `<div class="muted small">No recent workspaces yet.</div>`;
    return;
  }
  el.workspaceRecent.innerHTML = recent
    .map(
      (r) =>
        `<button class="ws-recent-item" type="button" data-ws-open="${escapeHtml(r.path)}" title="${escapeHtml(r.path)}"><span class="ws-recent-name">${escapeHtml(r.name || r.path)}</span><span class="ws-recent-path">${escapeHtml(r.path)}</span></button>`
    )
    .join("");
}

function renderWorkspaceDirs(dirs) {
  el.workspaceDirsCount.textContent = dirs.length ? `${dirs.length} folder${dirs.length === 1 ? "" : "s"}` : "";
  if (!dirs.length) {
    el.workspaceDirs.innerHTML = `<div class="ws-empty muted small">No subfolders here.</div>`;
    return;
  }
  const folderSvg = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>`;
  el.workspaceDirs.innerHTML = dirs
    .map(
      (d) =>
        `<button class="ws-dir" type="button" data-ws-path="${escapeHtml(d.path)}" title="${escapeHtml(d.path)}">${folderSvg}<span class="ws-dir-name">${escapeHtml(d.name)}</span>${d.hidden ? `<span class="ws-hidden-tag">hidden</span>` : ""}</button>`
    )
    .join("");
}

async function loadWorkspaceFolder(path) {
  const token = ++wsLoadToken;
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  try {
    const data = await api(`/api/fs/list${query}`);
    if (token !== wsLoadToken) return;
    wsBrowserPath = data.path || "";
    wsBrowserParent = data.parent ?? null;
    el.workspacePath.value = wsBrowserPath;
    el.workspaceUp.disabled = !wsBrowserParent;
    renderWorkspaceDirs(Array.isArray(data.dirs) ? data.dirs : []);
    setLocalStatus("");
  } catch (err) {
    if (token !== wsLoadToken) return;
    const message = err.message || "Could not open folder";
    setLocalStatus(message, true);
    toast(message, true);
  }
}

function setWorkspaceTab(tab, { keepPickMode = false } = {}) {
  wsTab = tab === "clone" ? "clone" : "local";
  const local = wsTab === "local";
  el.workspacePanelLocal.classList.toggle("hidden", !local);
  el.workspacePanelClone.classList.toggle("hidden", local);
  el.workspaceTabLocal.classList.toggle("active", local);
  el.workspaceTabClone.classList.toggle("active", !local);
  el.workspaceTabLocal.setAttribute("aria-selected", local ? "true" : "false");
  el.workspaceTabClone.setAttribute("aria-selected", local ? "false" : "true");
  if (!keepPickMode && wsBrowserMode !== "open") {
    wsBrowserMode = "open";
    el.workspaceOpenBtn.textContent = "Open folder";
  }
  if (!local && el.workspaceParent.dataset.edited !== "1" && workspaceInfo.workspacesDir) {
    el.workspaceParent.value = workspaceInfo.workspacesDir;
  }
}

async function refreshWorkspaceInfoInBackground() {
  try {
    const data = await api("/api/workspaces");
    applyWorkspaceInfo(data);
    renderWorkspaceRoots();
    renderWorkspaceRecent();
  } catch {
    /* ignore background refresh errors */
  }
}

async function openWorkspaceModal() {
  if (!isAdmin()) return;
  if (wsModalOpen) return;
  wsModalOpen = true;
  wsBrowserMode = "open";
  el.workspaceOpenBtn.textContent = "Open folder";
  setLocalStatus("");
  if (!wsCloneBusy) {
    setCloneProgressHtml(`<span class="muted small">No clone in progress.</span>`);
  }
  el.workspaceModal.classList.remove("hidden");
  setWorkspaceTab(wsCloneBusy ? "clone" : "local");
  try {
    const data = await api("/api/workspaces");
    applyWorkspaceInfo(data);
  } catch (err) {
    toast(err.message || "Could not load workspaces", true);
  }
  if (!wsModalOpen) return;
  renderWorkspaceRoots();
  renderWorkspaceRecent();
  if (el.workspaceParent.dataset.edited !== "1" && workspaceInfo.workspacesDir) {
    el.workspaceParent.value = workspaceInfo.workspacesDir;
  }
  const start = currentWorkspacePath() || workspaceInfo.home || "";
  await loadWorkspaceFolder(start);
}

function closeWorkspaceModal() {
  if (!wsModalOpen) return;
  wsModalOpen = false;
  el.workspaceModal.classList.add("hidden");
  if (wsBrowserMode !== "open") {
    wsBrowserMode = "open";
    el.workspaceOpenBtn.textContent = "Open folder";
  }
}

function adoptOpenedSession(data, { toastMessage } = {}) {
  const meta = data.meta || {
    id: data.sessionId,
    title: `Session ${String(data.sessionId || "").slice(-6)}`,
    cwd: data.workspace || "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  if (!meta.cwd && data.workspace) meta.cwd = data.workspace;
  const existing = metaSessions.findIndex((m) => m.id === meta.id);
  if (existing >= 0) metaSessions[existing] = { ...metaSessions[existing], ...meta };
  else metaSessions.unshift(meta);
  const prev = sessions.get(data.sessionId);
  const s = blankSession(data.sessionId, meta);
  s.configOptions = data.configOptions || prev?.configOptions || [];
  s.models = data.models || null;
  s.commands = prev?.commands || [];
  s.loaded = true;
  sessions.set(data.sessionId, s);
  activeId = data.sessionId;
  saveActive();
  syncActiveProjectFromMeta(meta);
  renderedId = null;
  renderAllForActive(s, { rebuildMessages: true });
  scrollToBottom();
  updateWorkspaceLabel();
  el.prompt.focus();
  if (toastMessage) toast(toastMessage);
  return s;
}

async function openWorkspace(path, { successToast } = {}) {
  const target = String(path || "").trim();
  if (!target) {
    const message = "Choose a folder first.";
    if (wsModalOpen) setLocalStatus(message, true);
    toast(message, true);
    return false;
  }
  if (wsOpenBusy) return false;
  wsOpenBusy = true;
  el.workspaceOpenBtn.disabled = true;
  if (wsModalOpen) setLocalStatus(`Opening ${target}…`);
  try {
    const data = await api("/api/workspaces/open", { method: "POST", body: JSON.stringify({ path: target }) });
    const where = data.meta?.cwd || data.workspace || target;
    adoptOpenedSession(data, { toastMessage: successToast || `Opened ${where}` });
    closeWorkspaceModal();
    refreshWorkspaceInfoInBackground();
    return true;
  } catch (err) {
    const message = err.message || "Could not open folder";
    if (wsModalOpen) {
      if (wsTab === "local") setLocalStatus(message, true);
      else setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true }));
    }
    toast(message, true);
    return false;
  } finally {
    wsOpenBusy = false;
    el.workspaceOpenBtn.disabled = false;
  }
}

async function handleWorkspaceOpenClick() {
  const typed = el.workspacePath.value.trim();
  if (wsBrowserMode === "pick-parent") {
    const chosen = typed || wsBrowserPath;
    if (!chosen) {
      setLocalStatus("Choose a folder first.", true);
      return;
    }
    el.workspaceParent.value = chosen;
    el.workspaceParent.dataset.edited = "1";
    wsBrowserMode = "open";
    el.workspaceOpenBtn.textContent = "Open folder";
    setLocalStatus("");
    setWorkspaceTab("clone");
    el.workspaceRepo.focus();
    return;
  }
  await openWorkspace(typed || wsBrowserPath);
}

async function revealWorkspace() {
  if (!isAdmin()) return;
  const path = currentWorkspacePath();
  if (!path) {
    toast("No workspace to reveal", true);
    return;
  }
  try {
    await api("/api/workspaces/reveal", { method: "POST", body: JSON.stringify({ path }) });
    toast("Opened in file manager");
  } catch (err) {
    toast(err.message || "Could not reveal workspace", true);
  }
}

async function cloneWorkspace() {
  if (wsCloneBusy) return;
  const repo = el.workspaceRepo.value.trim();
  const branch = el.workspaceBranch.value.trim();
  const parentDir = el.workspaceParent.value.trim();
  if (!repo) {
    const message = "Enter a GitHub repository (owner/repo).";
    setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true }));
    toast(message, true);
    el.workspaceRepo.focus();
    return;
  }
  wsCloneBusy = true;
  const originalLabel = el.workspaceCloneBtn.textContent;
  el.workspaceCloneBtn.disabled = true;
  el.workspaceCloneBtn.textContent = "Cloning…";
  setCloneProgressHtml(cloneProgressMarkup({ label: "Preparing clone…" }));
  try {
    const body = { repo };
    if (branch) body.branch = branch;
    if (parentDir) body.parentDir = parentDir;
    const res = await fetch("/api/workspaces/clone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      const message = data.error || "Folder already exists";
      const cwd = data.cwd || "";
      const actions = cwd
        ? `<div class="ws-progress-actions"><button class="btn-primary btn-sm" type="button" data-ws-open-existing="${escapeHtml(cwd)}">Open existing folder</button></div>`
        : "";
      setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true, actions }));
      toast(message, true);
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Clone failed (HTTP ${res.status})`);
    }
    if (!res.body) throw new Error("Streaming is not supported in this browser.");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let doneMsg = null;
    let streamError = null;
    const handleLine = (line) => {
      const text = line.trim();
      if (!text || streamError) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "start") {
        const who = msg.repo || repo;
        const ref = msg.branch ? ` @ ${msg.branch}` : "";
        setCloneProgressHtml(cloneProgressMarkup({ label: `Downloading ${who}${ref}…`, pct: 0 }));
      } else if (msg.type === "progress") {
        if (msg.phase === "download") {
          const received = Number(msg.received) || 0;
          const total = msg.total != null ? Number(msg.total) : null;
          const pct = total && total > 0 ? Math.min(100, (received / total) * 100) : null;
          const detail =
            total && total > 0
              ? `${formatBytes(received)} / ${formatBytes(total)} (${Math.round(pct)}%)`
              : `${formatBytes(received)} downloaded`;
          setCloneProgressHtml(cloneProgressMarkup({ label: `Downloading… ${detail}`, pct }));
        } else if (msg.phase === "extract") {
          const current = Number(msg.current) || 0;
          const total = Number(msg.total) || 0;
          const pct = total > 0 ? Math.min(100, (current / total) * 100) : null;
          const detail = total > 0 ? `${current} / ${total} files` : `${current} files`;
          setCloneProgressHtml(cloneProgressMarkup({ label: `Extracting… ${detail}`, pct }));
        }
      } else if (msg.type === "done") {
        doneMsg = msg;
      } else if (msg.type === "error") {
        streamError = new Error(msg.error || "Clone failed");
      }
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        if (streamError) break;
      }
      if (streamError) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        break;
      }
    }
    buffer += decoder.decode();
    if (!streamError && buffer.trim()) handleLine(buffer);
    if (streamError) throw streamError;
    if (!doneMsg) throw new Error("Clone finished without a completion message.");
    const cwd = doneMsg.cwd;
    if (!cwd) throw new Error("Clone did not return a destination folder.");
    const files = Number(doneMsg.files) || 0;
    const who = doneMsg.repo || repo;
    setCloneProgressHtml(
      cloneProgressMarkup({ label: `Cloned ${who} (${files} file${files === 1 ? "" : "s"}) into ${cwd}. Opening…`, pct: 100 })
    );
    await openWorkspace(cwd, { successToast: `Cloned ${who} into ${cwd}` });
  } catch (err) {
    const message = err?.message || "Clone failed";
    if (wsModalOpen) {
      setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true }));
    }
    toast(message, true);
  } finally {
    wsCloneBusy = false;
    el.workspaceCloneBtn.disabled = false;
    el.workspaceCloneBtn.textContent = originalLabel || "Clone repository";
  }
}

function setConnection(kind) {
  el.connDot.className = `dot ${kind === "ok" ? "dot-ok" : kind === "off" ? "dot-off" : "dot-pending"}`;
  el.connText.textContent = kind === "ok" ? "runtime connected" : kind === "off" ? "runtime offline" : "connecting…";
}

async function createSession() {
  if (creatingSession) return;
  if (isDeveloper()) {
    if (!activeProjectId) {
      toast("Choose a project first", true);
      return;
    }
    creatingSession = true;
    el.newSession.disabled = true;
    try {
      const projectId = activeProjectId;
      const data = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions`, { method: "POST", body: "{}" });
      const wsPath = data.workspace?.path || data.workspace?.dir || data.meta?.cwd || "";
      const meta = data.meta || {
        id: data.sessionId,
        title: `Session ${String(data.sessionId || "").slice(-6)}`,
        cwd: wsPath,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      meta.projectId = meta.projectId || projectId;
      if (!meta.cwd && wsPath) meta.cwd = wsPath;
      data.meta = meta;
      adoptOpenedSession(data);
      activeProjectId = projectId;
      activeWorkspacePath = wsPath || meta.cwd || activeWorkspacePath || "";
      renderProjectList();
      updateProjectUi();
      updateWorkspaceLabel();
    } catch (err) {
      toast(err.message || "Could not create session", true);
    } finally {
      creatingSession = false;
      el.newSession.disabled = false;
    }
    return;
  }
  creatingSession = true;
  el.newSession.disabled = true;
  try {
    const data = await api("/api/sessions", { method: "POST", body: JSON.stringify({}) });
    const meta = data.meta || { id: data.sessionId, title: `Session ${data.sessionId.slice(-6)}`, cwd: "", createdAt: Date.now(), updatedAt: Date.now() };
    if (!metaSessions.some((m) => m.id === meta.id)) metaSessions.unshift(meta);
    const prev = sessions.get(data.sessionId);
    const s = blankSession(data.sessionId, meta);
    s.configOptions = data.configOptions || prev?.configOptions || [];
    s.models = data.models || null;
    s.commands = prev?.commands || [];
    s.loaded = true;
    sessions.set(data.sessionId, s);
    activeId = data.sessionId;
    saveActive();
    if (isMultiUser()) syncActiveProjectFromMeta(meta);
    renderedId = null;
    renderAllForActive(s, { rebuildMessages: true });
    scrollToBottom();
    el.prompt.focus();
  } catch (err) {
    toast(err.message || "Could not create session", true);
  } finally {
    creatingSession = false;
    el.newSession.disabled = false;
  }
}

async function loadSession(id, { silent = false } = {}) {
  const token = ++loadToken;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(id)}/load`, { method: "POST", body: "{}" });
    if (token !== loadToken) return;
    const meta = data.meta || metaSessions.find((m) => m.id === id) || { id, title: `Session ${id.slice(-6)}`, cwd: "", createdAt: Date.now(), updatedAt: Date.now() };
    if (!metaSessions.some((m) => m.id === meta.id)) metaSessions.unshift(meta);
    const prev = sessions.get(id);
    const s = blankSession(id, meta);
    s.configOptions = data.configOptions || [];
    s.models = data.models || null;
    s.commands = prev?.commands?.length ? prev.commands : s.commands;
    s.loaded = true;
    if (data.history && Array.isArray(data.history.items) && data.history.items.length) {
      hydrateHistory(s, data.history);
      if (s.usage.size > 0 && s.lastUsage?.inputTokens != null) s.usage.used = s.lastUsage.inputTokens;
      // Replay still carries session metadata (commands, config, plan).
      for (const update of data.replay || []) {
        if (HISTORY_META_UPDATES.has(update?.sessionUpdate)) applyUpdate(s, update, { replay: true });
      }
    } else {
      for (const update of data.replay || []) applyUpdate(s, update, { replay: true });
    }
    sessions.set(id, s);
    activeId = id;
    saveActive();
    syncActiveProjectFromMeta(meta);
    renderedId = null;
    renderAllForActive(s, { rebuildMessages: true });
    scrollToBottom();
  } catch (err) {
    if (!silent) toast(err.message || "Could not load session", true);
  }
}

async function switchSession(id) {
  if (!id || id === activeId) return;
  const existing = sessions.get(id);
  if (existing?.loaded) {
    activeId = id;
    saveActive();
    if (isMultiUser()) syncActiveProjectFromMeta(metaSessions.find((m) => m.id === id));
    renderedId = null;
    renderAllForActive(existing, { rebuildMessages: true });
    scrollToBottom();
    return;
  }
  activeId = id;
  saveActive();
  renderSessionList();
  await loadSession(id);
}

async function sendPrompt() {
  const s = activeSession();
  if (!s || s.busy) return;
  if (creatingSession) {
    toast("Creating session…");
    return;
  }
  const text = el.prompt.value.trim();
  if (!text) return;
  el.prompt.value = "";
  autoResize();
  hideCommandMenu();
  s.items.push({ id: nextItemId++, type: "user", text, live: false });
  s.turnItemStart = s.items.length;
  s.attemptItemStart = s.items.length;
  s._compactionEcho = false;
  s._turnStopNotice = false;
  s.busy = true;
  s.stopReason = null;
  renderTopbar();
  renderSessionList();
  scheduleSync();
  scrollToBottom();
  try {
    await api(`/api/sessions/${encodeURIComponent(s.id)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  } catch (err) {
    s.busy = false;
    s.stopReason = "failure";
    s.items.push({ id: nextItemId++, type: "error", title: "Send failed", text: err.message || String(err), live: false });
    renderTopbar();
    renderSessionList();
    scheduleSync();
    toast(err.message || "Send failed", true);
  }
}

async function cancelTurn() {
  const s = activeSession();
  if (!s || !s.busy) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(s.id)}/cancel`, { method: "POST", body: "{}" });
    toast("Stopping…");
  } catch (err) {
    toast(err.message || "Cancel failed", true);
  }
}

async function changeConfig(configId, value) {
  const s = activeSession();
  if (!s || !value) return;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(s.id)}/config`, {
      method: "POST",
      body: JSON.stringify({ configId, value }),
    });
    if (Array.isArray(data.configOptions) && data.configOptions.length) s.configOptions = data.configOptions;
    renderModelControls(s);
    renderTopbar();
  } catch (err) {
    toast(err.message || "Could not update setting", true);
    renderModelControls(s);
  }
}

async function forkSession() {
  const s = activeSession();
  if (!s) return;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(s.id)}/fork`, { method: "POST", body: "{}" });
    if (data.meta && !metaSessions.some((m) => m.id === data.meta.id)) metaSessions.unshift(data.meta);
    renderSessionList();
    await loadSession(data.sessionId);
    toast("Session forked");
  } catch (err) {
    toast(err.message || "Fork failed", true);
  }
}

async function deleteSession(id) {
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    metaSessions = metaSessions.filter((m) => m.id !== id);
    sessions.delete(id);
    if (activeId === id) {
      activeId = metaSessions[0]?.id || null;
      saveActive();
      if (activeId) await loadSession(activeId);
      else await createSession();
    } else {
      renderSessionList();
    }
  } catch (err) {
    toast(err.message || "Could not forget session", true);
  }
}

function exportTranscript() {
  const s = activeSession();
  if (!s) return;
  const lines = [`# ${s.title || "Session"}`, "", `- Session: \`${s.id}\``, `- Workspace: \`${s.cwd || ""}\``, ""];
  for (const item of s.items) {
    if (item.type === "user") lines.push("## User", "", item.text, "");
    else if (item.type === "assistant") lines.push("## Assistant", "", item.text, "");
    else if (item.type === "thought") lines.push("<details><summary>Reasoning</summary>", "", item.text, "", "</details>", "");
    else if (item.type === "tool") {
      const { output, error } = toolOutput(item);
      lines.push(`### Tool: ${item.title} (${item.status})`, "");
      if (item.rawInput !== undefined) lines.push("```json", JSON.stringify(item.rawInput, null, 2), "```", "");
      if (output) lines.push("```text", output, "```", "");
      if (error) lines.push("Error:", "```text", error, "```", "");
    } else if (item.type === "error") lines.push(`> **${item.title || "Error"}**: ${item.text}`, "");
    else if (item.type === "notice") lines.push(`> ${item.text}`, "");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `aether-${s.id.slice(-8)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------
function connectEvents() {
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      /* ignore */
    }
  }
  const es = new EventSource("/api/events");
  eventSource = es;
  es.onopen = () => {
    if (eventSource !== es) return;
    connected = true;
    setConnection("ok");
  };
  es.onerror = () => {
    if (eventSource !== es) return;
    connected = false;
    setConnection("pending");
  };
  es.onmessage = (event) => {
    if (eventSource !== es) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleEvent(msg);
  };
}

function handleEvent(msg) {
  switch (msg.type) {
    case "ready": {
      connected = true;
      setConnection(msg.ready === false ? "pending" : "ok");
      if (msg.workspace) {
        globalWorkspace = msg.workspace;
        workspaceInfo.workspace = msg.workspace;
        updateWorkspaceLabel();
      }
      break;
    }
    case "update": {
      const u = msg.update || {};
      let s = sessions.get(msg.sessionId);
      if (!s) {
        if (u.sessionUpdate === "subagent_update") {
          // Nested subagent updates arrive on the intermediate child envelope;
          // route them to the active root session instead of creating a phantom.
          s = activeSession();
          if (!s) break;
        } else {
          s = getSession(msg.sessionId);
        }
      }
      applyUpdate(s, u, { replay: false, live: s.busy });
      if (s.id === activeId) {
        scheduleSync();
        switch (u.sessionUpdate) {
          case "usage_update":
            renderContextPanel(s);
            break;
          case "plan":
            renderPlanPanel(s);
            break;
          case "subagent_update":
            renderSubagentsPanel(s);
            break;
          case "config_option_update":
            renderModelControls(s);
            renderTopbar();
            break;
          case "available_commands_update":
            renderCommandsPanel(s);
            break;
          case "session_info_update":
            renderTopbar();
            renderSessionList();
            break;
          default:
            break;
        }
      } else if (u.sessionUpdate === "session_info_update") {
        renderSessionList();
      }
      break;
    }
    case "server_event": {
      const s = sessions.get(msg.sessionId);
      if (!s) break;
      applyServerEvent(s, msg.event);
      if (s.id === activeId) {
        if (msg.event?.type === "tokens") renderContextPanel(s);
        scheduleSync();
      }
      break;
    }
    case "prompt_done": {
      const s = getSession(msg.sessionId);
      s.busy = false;
      s.stopReason = msg.result?.stopReason || null;
      s.lastUsage = msg.result?.usage || s.lastUsage;
      s.attemptItemStart = 0;
      s.turnItemStart = 0;
      s._compactionEcho = false;
      markLiveClosed(s, "assistant");
      markLiveClosed(s, "thought");
      closeLive(s, ["assistant", "thought"]);
      if (s._turnStopNotice) {
        s._turnStopNotice = false;
      } else if (s.stopReason && s.stopReason !== "end_turn" && s.stopReason !== "cancelled") {
        s.items.push({ id: nextItemId++, type: "notice", text: `Turn ended: ${s.stopReason}`, live: false });
      } else if (s.stopReason === "cancelled") {
        s.items.push({ id: nextItemId++, type: "notice", text: "Turn cancelled", live: false });
      }
      const meta = metaSessions.find((m) => m.id === msg.sessionId);
      if (meta) meta.updatedAt = Date.now();
      if (msg.sessionId === activeId) {
        renderTopbar();
        renderSessionList();
        renderContextPanel(s);
        scheduleSync();
      } else {
        renderSessionList();
      }
      refreshChangesIfOpen();
      break;
    }
    case "prompt_error": {
      const s = getSession(msg.sessionId);
      s.busy = false;
      s.stopReason = "failure";
      s.attemptItemStart = 0;
      s.turnItemStart = 0;
      s._compactionEcho = false;
      markLiveClosed(s, "assistant");
      markLiveClosed(s, "thought");
      closeLive(s, ["assistant", "thought"]);
      s.items.push({ id: nextItemId++, type: "error", title: "Turn failed", text: msg.message || "Unknown error", live: false });
      if (msg.sessionId === activeId) {
        renderTopbar();
        renderSessionList();
        scheduleSync();
        toast(msg.message || "Turn failed", true);
      } else {
        renderSessionList();
      }
      refreshChangesIfOpen();
      break;
    }
    case "session_meta": {
      const idx = metaSessions.findIndex((m) => m.id === msg.sessionId);
      if (idx >= 0) metaSessions[idx] = msg.meta;
      else metaSessions.unshift(msg.meta);
      const s = sessions.get(msg.sessionId);
      if (s) s.title = msg.meta.title;
      renderSessionList();
      if (msg.sessionId === activeId) renderTopbar();
      break;
    }
    case "acp_exit": {
      connected = false;
      setConnection("off");
      toast("jcode runtime exited. Restart the Aether server.", true);
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Composer + commands
// ---------------------------------------------------------------------------
function autoResize() {
  el.prompt.style.height = "auto";
  el.prompt.style.height = `${Math.min(el.prompt.scrollHeight, 200)}px`;
}

function hideCommandMenu() {
  el.commandMenu.classList.add("hidden");
  menuItems = [];
}

function showCommandMenu() {
  const s = activeSession();
  const value = el.prompt.value;
  if (!s || !value.startsWith("/") || value.includes(" ") || value.includes("\n")) {
    hideCommandMenu();
    return;
  }
  const prefix = value.slice(1).toLowerCase();
  menuItems = (s.commands || []).filter((c) => c.name.toLowerCase().startsWith(prefix));
  if (!menuItems.length) {
    hideCommandMenu();
    return;
  }
  menuIndex = Math.min(menuIndex, menuItems.length - 1);
  el.commandMenu.innerHTML = menuItems
    .map(
      (c, i) =>
        `<button class="command-item ${i === menuIndex ? "selected" : ""}" data-menu-index="${i}" type="button"><span class="c-name">/${escapeHtml(c.name)}</span><span class="c-desc">${escapeHtml(c.description || "")}</span></button>`
    )
    .join("");
  el.commandMenu.classList.remove("hidden");
}

function chooseCommand(name) {
  el.prompt.value = `/${name} `;
  autoResize();
  hideCommandMenu();
  el.prompt.focus();
}

// ---------------------------------------------------------------------------
// Theme / accent / layout
// ---------------------------------------------------------------------------
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("aether-theme", theme);
  } catch {
    /* ignore */
  }
  if (el.themeLabel) el.themeLabel.textContent = theme === "dark" ? "Dark" : "Light";
}

function setAccent(name) {
  document.documentElement.dataset.accent = name;
  try {
    localStorage.setItem("aether-accent", name);
  } catch {
    /* ignore */
  }
  for (const sw of el.accentRow.querySelectorAll(".swatch")) {
    sw.classList.toggle("active", sw.dataset.accent === name);
  }
}

function setPanelHidden(hidden) {
  document.body.classList.toggle("panel-hidden", hidden);
  try {
    localStorage.setItem("aether-panel-hidden", hidden ? "1" : "0");
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
el.newSession.addEventListener("click", () => createSession());
el.sendBtn.addEventListener("click", () => sendPrompt());
el.cancelBtn.addEventListener("click", () => cancelTurn());
el.forkBtn.addEventListener("click", () => forkSession());
el.exportBtn.addEventListener("click", () => exportTranscript());
el.panelToggle.addEventListener("click", () => setPanelHidden(!document.body.classList.contains("panel-hidden")));

el.openWorkspace.addEventListener("click", () => openWorkspaceModal());
        el.workspaceLabel.addEventListener("click", () => {
          if (isDeveloper()) {
            if (activeProjectId) openChangesModal();
            return;
          }
          openWorkspaceModal();
        });
el.revealWorkspace.addEventListener("click", () => revealWorkspace());
el.workspaceClose.addEventListener("click", () => closeWorkspaceModal());
el.workspaceModal.addEventListener("click", (event) => {
  if (event.target === el.workspaceModal) closeWorkspaceModal();
});
el.workspaceTabLocal.addEventListener("click", () => {
  if (wsBrowserMode === "pick-parent") {
    wsBrowserMode = "open";
    el.workspaceOpenBtn.textContent = "Open folder";
    setLocalStatus("");
  }
  setWorkspaceTab("local");
});
el.workspaceTabClone.addEventListener("click", () => {
  setWorkspaceTab("clone");
  el.workspaceRepo.focus();
});

el.workspaceRoots.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-ws-path]");
  if (!btn) return;
  loadWorkspaceFolder(btn.dataset.wsPath);
});
el.workspaceDirs.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-ws-path]");
  if (!btn) return;
  loadWorkspaceFolder(btn.dataset.wsPath);
});
el.workspacePath.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  loadWorkspaceFolder(el.workspacePath.value.trim());
});
el.workspaceUp.addEventListener("click", () => {
  if (wsBrowserParent) loadWorkspaceFolder(wsBrowserParent);
});
el.workspaceOpenBtn.addEventListener("click", () => handleWorkspaceOpenClick());
el.workspaceParentPick.addEventListener("click", () => {
  wsBrowserMode = "pick-parent";
  el.workspaceOpenBtn.textContent = "Use this folder";
  setWorkspaceTab("local", { keepPickMode: true });
  setLocalStatus("Browse to a folder, then click “Use this folder” as the clone destination parent.");
});
el.workspaceParent.addEventListener("input", () => {
  el.workspaceParent.dataset.edited = "1";
});
el.workspaceCloneBtn.addEventListener("click", () => cloneWorkspace());
for (const input of [el.workspaceRepo, el.workspaceBranch]) {
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    cloneWorkspace();
  });
}
el.workspaceCloneProgress.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-ws-open-existing]");
  if (!btn) return;
  openWorkspace(btn.getAttribute("data-ws-open-existing"));
});
el.workspaceRecent.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-ws-open]");
  if (!btn) return;
  openWorkspace(btn.dataset.wsOpen);
});

// ---- Multi-user UI wiring -------------------------------------------------
el.authForm.addEventListener("submit", (event) => handleAuthSubmit(event));
el.logoutBtn.addEventListener("click", () => logout());
el.adminBtn.addEventListener("click", () => openAdminModal());

el.projectList.addEventListener("click", (event) => {
  const row = event.target.closest("[data-project-id]");
  if (!row) return;
  openProject(row.dataset.projectId);
});

el.changesBtn.addEventListener("click", () => openChangesModal());
el.changesClose.addEventListener("click", () => closeChangesModal());
el.changesModal.addEventListener("click", (event) => {
  if (event.target === el.changesModal) closeChangesModal();
});
el.changesFiles.addEventListener("click", (event) => {
  const row = event.target.closest("[data-change-path]");
  if (!row) return;
  changesSelectedPath = row.dataset.changePath;
  for (const item of el.changesFiles.querySelectorAll("[data-change-path]")) {
    item.classList.toggle("active", item.dataset.changePath === changesSelectedPath);
  }
  renderSelectedChangeDiff();
});
el.submitBtn.addEventListener("click", () => submitChanges());
el.submitMessage.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  submitChanges();
});

el.adminClose.addEventListener("click", () => closeAdminModal());
el.adminModal.addEventListener("click", (event) => {
  if (event.target === el.adminModal) closeAdminModal();
});
el.adminTabUsers.addEventListener("click", () => setAdminTab("users"));
el.adminTabProjects.addEventListener("click", () => setAdminTab("projects"));
el.adminTabChanges.addEventListener("click", () => setAdminTab("changes"));
el.adminTabAudit.addEventListener("click", () => setAdminTab("audit"));

el.adminUsers.addEventListener("click", (event) => handleAdminUsersClick(event));
el.newUserBtn.addEventListener("click", () => createAdminUser());
for (const input of [el.newUserUsername, el.newUserPassword]) {
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    createAdminUser();
  });
}

el.adminProjects.addEventListener("click", (event) => handleAdminProjectsClick(event));
el.newProjectBtn.addEventListener("click", () => createAdminProject());
for (const input of [el.newProjectName, el.newProjectRepo]) {
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    createAdminProject();
  });
}
el.permissionProject.addEventListener("change", async () => {
  adminPermissionsProjectId = el.permissionProject.value || null;
  renderAdminProjects();
  try {
    await loadAdminPermissions();
  } catch (err) {
    toast(err.message || "Could not load permissions", true);
  }
});
el.permissionUser.addEventListener("change", () => syncPermissionFields());
el.permissionSave.addEventListener("click", () => savePermissions());
el.permissionList.addEventListener("click", (event) => handlePermissionListClick(event));

el.adminChanges.addEventListener("click", async (event) => {
  const row = event.target.closest("[data-change-id]");
  if (!row) return;
  selectedChangeId = row.dataset.changeId;
  setChangeActionStatus("");
  renderAdminChanges();
  try {
    await loadChangeDetail(selectedChangeId);
  } catch (err) {
    toast(err.message || "Could not load change request", true);
  }
});
el.changeApproveBtn.addEventListener("click", () => runChangeAction("approve"));
el.changeRejectBtn.addEventListener("click", () => runChangeAction("reject"));
el.changePushBtn.addEventListener("click", () => runChangeAction("push"));

el.attachSession.addEventListener("click", async () => {
  const id = window.prompt("Paste a jcode session id to attach:");
  if (!id) return;
  const trimmed = id.trim();
  if (!trimmed) return;
  await loadSession(trimmed);
});

el.sessionList.addEventListener("click", (event) => {
  const del = event.target.closest("[data-delete-id]");
  if (del) {
    event.stopPropagation();
    deleteSession(del.dataset.deleteId);
    return;
  }
  const row = event.target.closest("[data-session-id]");
  if (row) switchSession(row.dataset.sessionId);
});

el.sessionList.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    // Let the nested delete button handle its own activation.
    if (event.target.closest("[data-delete-id]")) return;
    const row = event.target.closest("[data-session-id]");
    if (row) {
      event.preventDefault();
      switchSession(row.dataset.sessionId);
    }
  }
});

el.prompt.addEventListener("input", () => {
  autoResize();
  menuIndex = 0;
  showCommandMenu();
});

el.prompt.addEventListener("keydown", (event) => {
  if (!el.commandMenu.classList.contains("hidden") && menuItems.length) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      menuIndex = (menuIndex + 1) % menuItems.length;
      showCommandMenu();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      menuIndex = (menuIndex - 1 + menuItems.length) % menuItems.length;
      showCommandMenu();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      chooseCommand(menuItems[menuIndex].name);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      hideCommandMenu();
      return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendPrompt();
  }
});

el.commandMenu.addEventListener("click", (event) => {
  const item = event.target.closest("[data-menu-index]");
  if (!item) return;
  chooseCommand(menuItems[Number(item.dataset.menuIndex)].name);
});

el.commandList.addEventListener("click", (event) => {
  const row = event.target.closest("[data-cmd]");
  if (!row) return;
  chooseCommand(row.dataset.cmd);
});

el.emptyState.addEventListener("click", (event) => {
  const btn = event.target.closest(".suggestion");
  if (!btn) return;
  el.prompt.value = btn.dataset.prompt || "";
  autoResize();
  el.prompt.focus();
});

el.messages.addEventListener("click", async (event) => {
  const toolHead = event.target.closest(".tool-head");
  if (toolHead) {
    const card = toolHead.closest("[data-tool-id]");
    const s = activeSession();
    if (!card || !s) return;
    const id = Number(card.dataset.toolId);
    const item = s.items.find((it) => it.type === "tool" && it.id === id);
    if (!item) return;
    if (s.openTools.has(id)) s.openTools.delete(id);
    else s.openTools.add(id);
    item._dirty = true;
    scheduleSync();
    return;
  }
  const copyBtn = event.target.closest(".copy-code");
  if (copyBtn) {
    const code = copyBtn.closest(".code-block")?.querySelector("code")?.textContent || "";
    try {
      await navigator.clipboard.writeText(code);
      copyBtn.textContent = "Copied";
      setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
    } catch {
      toast("Clipboard unavailable", true);
    }
  }
});

el.messages.addEventListener(
  "click",
  (event) => {
    const summary = event.target.closest?.("details.thought > summary");
    if (!summary) return;
    const details = summary.parentElement;
    const s = activeSession();
    if (!s) return;
    const id = Number(details.dataset.thoughtId);
    // Default action flips open after the click; record the reader's intent.
    requestAnimationFrame(() => {
      if (details.open) {
        s.openThoughts.add(id);
        s.openThoughts.delete(`${id}:closed`);
      } else {
        s.openThoughts.delete(id);
        s.openThoughts.add(`${id}:closed`);
      }
      persistOpenThoughts(s);
      const item = s.items.find((x) => x.id === id);
      if (item) updateThoughtEl(item, item._el, s);
    });
  },
  true
);

el.modelSelect.addEventListener("change", () => changeConfig("model", el.modelSelect.value));
el.effortSelect.addEventListener("change", () => changeConfig("reasoning_effort", el.effortSelect.value));
el.presetRow?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-model]");
  if (!btn) return;
  changeConfig("model", btn.dataset.model);
});

el.themeToggle.addEventListener("click", () => {
  const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  setTheme(current === "dark" ? "light" : "dark");
});

el.accentRow.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-accent]");
  if (!btn) return;
  setAccent(btn.dataset.accent);
});

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  if (event.key === "Escape" && adminOpen) {
    event.preventDefault();
    closeAdminModal();
    return;
  }
  if (event.key === "Escape" && changesOpen) {
    event.preventDefault();
    closeChangesModal();
    return;
  }
  if (event.key === "Escape" && wsModalOpen) {
    event.preventDefault();
    closeWorkspaceModal();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    el.prompt.focus();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
    event.preventDefault();
    createSession();
  } else if (event.key === "Escape") {
    if (!el.commandMenu.classList.contains("hidden")) hideCommandMenu();
    else if (activeSession()?.busy) cancelTurn();
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function readLocal(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

async function startApp() {
  applyUserUi();
  connectEvents();
  let state = null;
  try {
    state = await refreshState();
  } catch (err) {
    if (isMultiUser() && err?.status === 401) {
      authState.user = null;
      showAuthScreen();
      return;
    }
    toast("Could not reach Aether server", true);
  }
  if (isMultiUser()) {
    if (state?.user) authState.user = state.user;
    try {
      await loadProjects();
    } catch (err) {
      if (err?.status === 401) {
        authState.user = null;
        showAuthScreen();
        return;
      }
    }
  }

  const wanted = readLocal("aether-active", "");
  const existing = metaSessions.find((m) => m.id === wanted) || metaSessions[0];
  if (existing) {
    activeId = existing.id;
    saveActive();
    await loadSession(existing.id, { silent: true });
  } else if (!isDeveloper()) {
    await createSession();
  } else {
    activeId = null;
    saveActive();
    renderAllForActive(null, { rebuildMessages: true });
    updateWorkspaceLabel();
  }
}

async function boot() {
  setTheme(readLocal("aether-theme", "light"));
  setAccent(readLocal("aether-accent", "aurora"));
  setPanelHidden(readLocal("aether-panel-hidden", "0") === "1");

  let status = null;
  try {
    status = await api("/api/auth/status");
  } catch {
    status = null;
  }
  if (status && typeof status === "object") {
    authState.multiUser = Boolean(status.multiUser);
    authState.needsSetup = Boolean(status.needsSetup);
    authState.user = status.user || null;
    if (authState.multiUser && !status.authenticated) {
      showAuthScreen();
      return;
    }
    if (!authState.multiUser) authState.user = authState.user || { id: "local", username: "local", role: "admin" };
    authState.needsSetup = false;
  } else {
    // Legacy fallback: behave like single-user admin if status is unavailable.
    authState = { multiUser: false, user: { id: "local", username: "local", role: "admin" }, needsSetup: false };
  }
  await startApp();
}

boot();
