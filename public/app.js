// Aether UI: a custom front-end for the jcode agent runtime.
// Talks to the local Aether gateway (server.mjs), which speaks ACP to `jcode acp`.

import { createLayoutController } from "./layout-controller.js";
import { createApiClient } from "./api-client.js";
import { filterRuntimeCommands, runtimeCommandGroup } from "./command-policy.js";
import { createRouter } from "./router.js";
import { ADMIN_PAGES, ADMIN_PAGE_META, adminPathForTab, resolveAdminRoute } from "./admin-routes.js";
import { eventDetailText, formatStructuredDetail, parseAdminDetailRoute, projectDetailView, userDetailView } from "./admin-detail.js";
import {
  branchOptionList,
  filterRepoList,
  formatCommitProgress,
  normalizeRepoList,
  repoImportedLabel,
  repoPickerSummary,
  repoVisibilityLabel,
  sortedRepoList,
  wizardStepState,
} from "./github-picker.js";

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
  adminTabOverview: $("#admin-tab-overview"),
  adminPanelOverview: $("#admin-panel-overview"),
  adminOverview: $("#admin-overview"),
  adminPrimaryAction: $("#admin-primary-action"),
  adminPageSubtitle: $("#admin-page-subtitle"),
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
const layout = createLayoutController();
const appRouter = createRouter({
  win: window,
  routes: [
    { name: "admin-root", path: "/admin" },
    { name: "admin", path: "/admin/*" },
  ],
  fallback: { name: "app", path: "*" },
  onRoute: (route) => handleAppRoute(route),
});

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
let mfaState = { active: false, challengeToken: "", username: "" };
let projects = [];
let activeProjectId = null;
let activeWorkspacePath = "";
let projectOpenBusy = false;
let changesOpen = false;
let changesData = null;
let changesSelectedPath = null;
let changesCollapsed = false;
let changesLoadToken = 0;
let submitBusy = false;
let changesFilter = "";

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
    title: meta.title || `Sessiya ${id.slice(-6)}`,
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
      `<div class="code-block"><div class="code-head"><span>${escapeHtml(lang)}</span><button class="copy-code" type="button">Kopyala</button></div><pre><code>${escapeHtml(f.code)}</code></pre></div>`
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
  if (content.type === "image") return "[şəkil]";
  return "";
}

function toolContentText(content) {
  if (!Array.isArray(content)) return contentText(content);
  const parts = [];
  for (const block of content) {
    if (block?.type === "content") parts.push(toolContentText(block.content));
    else if (block?.type === "text") parts.push(block.text || "");
    else if (block?.type === "image") parts.push("[şəkil]");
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
          alt: "Şəkil",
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
          title: u.title || "Alət",
          kind: u.kind || "other",
          status: u.status || "pending",
          rawInput: u.rawInput,
          rawOutput: u.rawOutput,
          content: u.content,
          ts: Date.now(),
          startedAt: Date.now(),
          _dirty: true,
        };
        s.items.push(item);
        s.toolIndex.set(u.toolCallId, item);
      } else {
        for (const key of ["title", "kind", "status", "rawInput", "rawOutput", "content"]) {
          if (u[key] !== undefined) item[key] = u[key];
        }
        if (item.status === "completed" || item.status === "failed") {
          if (item.startedAt && !item.durationMs) item.durationMs = Math.max(0, Date.now() - item.startedAt);
        } else if (item.status === "in_progress" || item.status === "pending") {
          item.startedAt = item.startedAt || Date.now();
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
        title: u.title || "Qeyd",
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
        title: "Yenidən cəhd",
        text: `Provayder yenidən cəhdi ${ev.attempt || 1}/${ev.max || "?"}, qismən çıxış geri qaytarıldı.`,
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
      if (ev.tokens_saved != null) bits.push(`${formatNumber(ev.tokens_saved)} token qənaət edildi`);
      if (ev.messages_dropped != null) bits.push(`${ev.messages_dropped} mesaj atıldı`);
      if (ev.summary_chars != null) bits.push(`${formatNumber(ev.summary_chars)} simvol xülasə`);
      s.items.push({
        id: nextItemId++,
        type: "notice",
        title: "Kontekst sıxıldı",
        text: bits.join(" · ") || "Kontekst sıxıldı.",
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
        title: "Növbə dayandırıldı",
        text: ev.message || String(ev.reason || "Dayandırıldı"),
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
        title: "Provayder məhdudiyyəti",
        text: ev.message || "Provayder görünən çıxış olmadan növbəni bitirdi.",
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
    case "read_file":
    case "read":
    case "readfile":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/></svg>`;
    case "write":
    case "write_file":
    case "writefile":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M6 9h4M8 7v4"/></svg>`;
    case "edit":
    case "edit_file":
    case "editfile":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5 13.5 5.5 6 13H3v-3z"/></svg>`;
    case "delete":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8"/></svg>`;
    case "move":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M3 8l2.5-2.5M3 8l2.5 2.5M13 8l-2.5-2.5M13 8l-2.5 2.5"/></svg>`;
    case "search":
    case "grep":
    case "find":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/></svg>`;
    case "execute":
    case "bash":
    case "shell":
    case "terminal":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5 6.5 8 3 11.5M8 11.5h5"/></svg>`;
    case "git":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.4"/><circle cx="4.5" cy="12.5" r="1.4"/><circle cx="11.5" cy="5" r="1.4"/><path d="M4.5 5v6M11.5 6.4c0 2.4-2 2.9-4 3.1"/></svg>`;
    case "mcp":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2"/><path d="M8 2v4M8 10v4M2 8h4M10 8h4"/></svg>`;
    case "skill":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2 9.4 6.2 13.5 8 9.4 9.4 8 13.5 6.6 9.4 2.5 8l4.1-1.8z"/></svg>`;
    case "subagent":
    case "task":
      return `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="5" r="2"/><circle cx="11" cy="5" r="2"/><path d="M2.5 13c0-2 1.2-3 2.5-3s2.5 1 2.5 3M8.5 13c0-2 1.2-3 2.5-3s2.5 1 2.5 3"/></svg>`;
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
  const bodyWrap = document.createElement("div");
  bodyWrap.className = "assistant-body";
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  if (!item.ts) item.ts = Date.now();
  const s = activeSession();
  const modelName = s ? getOption(s, "model")?.currentValue || "" : "";
  meta.innerHTML = `<span class="msg-role">Aether</span>${modelName ? `<span class="msg-model">${escapeHtml(modelName)}</span>` : ""}<span>${escapeHtml(formatClock(item.ts))}</span><button class="msg-action" type="button" data-copy-msg="1" title="Mesajı kopyala">Kopyala</button>`;
  bodyWrap.appendChild(meta);
  const body = document.createElement("div");
  body.className = "assistant-content";
  const md = document.createElement("div");
  md.className = "md";
  body.appendChild(md);
  bodyWrap.appendChild(body);
  wrap.append(makeAvatar(), bodyWrap);
  updateAssistantEl(item, wrap);
  return wrap;
}

function updateThoughtEl(item, root = item._el, s = null) {
  const details = root?.querySelector("details.thought");
  if (!details) return;
  details.classList.toggle("live", Boolean(item.live));
  const summary = details.querySelector("summary");
  const label = item.live
    ? "Düşünür…"
    : item.durationSecs != null
      ? `Düşünmə · ${formatDuration(item.durationSecs)}`
      : "Düşünmə";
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
  summary.textContent = item.live ? "Düşünür…" : "Düşünmə";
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
  const effectiveKind = String(item.kind || "other").toLowerCase();
  const head = document.createElement("button");
  head.className = "tool-head";
  head.type = "button";
  head.setAttribute("aria-expanded", open ? "true" : "false");
  const dur = item.durationMs != null ? formatDuration(item.durationMs / 1000) : "";
  head.innerHTML = `<span class="tool-icon">${toolIconSvg(effectiveKind)}</span><span class="tool-name">${escapeHtml(item.title)}</span>${dur ? `<span class="tool-duration">${escapeHtml(dur)}</span>` : ""}<span class="tool-kind">${escapeHtml(item.kind || "")}</span><span class="tool-status">${escapeHtml(statusLabel(status))}</span><span class="tool-chevron">▸</span>`;
  card.appendChild(head);
  if (open) {
    const body = document.createElement("div");
    body.className = "tool-body";
    const sections = [];
    if (inputText) sections.push(`<div><div class="tool-section-label">Giriş<button class="tool-copy" type="button" data-copy-tool="1">Kopyala</button></div><pre class="tool-pre">${escapeHtml(inputText)}</pre></div>`);
    if (output) sections.push(`<div><div class="tool-section-label">Çıxış<button class="tool-copy" type="button" data-copy-tool="1">Kopyala</button></div><pre class="tool-pre">${escapeHtml(output)}</pre></div>`);
    if (error) sections.push(`<div><div class="tool-section-label">Xəta</div><pre class="tool-pre error">${escapeHtml(error)}</pre></div>`);
    if (!sections.length) sections.push(`<div class="muted small">Detal bildirilməyib.</div>`);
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
      if (!item.ts) item.ts = Date.now();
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
      img.alt = item.alt || "Şəkil";
      img.title = item.alt ? `${item.alt} (açmaq üçün klikləyin)` : "Şəkli aç";
      img.addEventListener("click", () => window.open(item.src, "_blank"));
      body.appendChild(img);
      wrap.append(makeAvatar(), body);
      return wrap;
    }
    case "error": {
      const d = document.createElement("div");
      d.className = "error-card";
      const strong = document.createElement("strong");
      strong.textContent = item.title || "Xəta";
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
  updateJumpLatest();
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
  if (value >= 60) return `${Math.floor(value / 60)}dəq ${Math.round(value % 60)}san`;
  return `${value.toFixed(1)}san`;
}

function formatTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("az-AZ", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("az-AZ", { month: "short", day: "numeric" });
}

function formatClock(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleTimeString("az-AZ", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function renderSessionList() {
  const sortedAll = [...metaSessions].sort((a, b) => b.updatedAt - a.updatedAt);
  el.sessionCount.textContent = String(sortedAll.length);
  const query = (el.sessionSearch?.value || "").trim().toLowerCase();
  const pins = readPins();
  const sorted = sortedAll.filter((m) => {
    if (!query) return true;
    return String(m.title || "").toLowerCase().includes(query) || String(m.id).toLowerCase().includes(query);
  });
  if (!sorted.length) {
    el.sessionList.innerHTML = `<div class="muted small" style="padding:8px 9px">${query ? "Axtarışınıza uyğun sessiya yoxdur." : "Hələ sessiya yoxdur."}</div>`;
    return;
  }
  const pinned = sorted.filter((m) => pins.has(m.id));
  const rest = sorted.filter((m) => !pins.has(m.id));
  const groups = [];
  if (pinned.length) groups.push({ label: "Sabitlənmiş", items: pinned });
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86400000;
  const buckets = { "Bu gün": [], "Dünən": [], "Son 7 gün": [], "Köhnə": [] };
  for (const m of rest) {
    const t = m.updatedAt || m.createdAt || 0;
    if (t >= startOfToday) buckets["Bu gün"].push(m);
    else if (t >= startOfToday - day) buckets["Dünən"].push(m);
    else if (t >= startOfToday - 7 * day) buckets["Son 7 gün"].push(m);
    else buckets["Köhnə"].push(m);
  }
  for (const [label, items] of Object.entries(buckets)) {
    if (items.length) groups.push({ label, items });
  }
  const renderItem = (m) => {
      const s = sessions.get(m.id);
      const active = m.id === activeId;
      const pinnedFlag = pins.has(m.id);
      let localTitle = "";
      try {
        localTitle = JSON.parse(localStorage.getItem("aether-session-titles") || "{}")[m.id] || "";
      } catch {
        localTitle = "";
      }
      const shownTitle = localTitle || m.title || "Sessiya";
      return `<div class="session-item ${active ? "active" : ""}" data-session-id="${escapeHtml(m.id)}" role="button" tabindex="0">
        <div class="s-title">${s?.busy ? `<span class="live-dot" title="Agent işləyir"></span>` : ""}${pinnedFlag ? `<span class="pin-mark" title="Sabitlənmiş">★</span>` : ""}<span>${escapeHtml(shownTitle)}</span>
          <button class="s-act" data-pin-id="${escapeHtml(m.id)}" title="${pinnedFlag ? "Sessiyanın sabitlənməsini ləğv et" : "Sessiyanı sabitlə"}" type="button" aria-label="${pinnedFlag ? "Sessiyanın sabitlənməsini ləğv et" : "Sessiyanı sabitlə"}">${pinnedFlag ? "★" : "☆"}</button>
          <button class="s-act" data-rename-id="${escapeHtml(m.id)}" title="Sessiyanı adlandır" type="button" aria-label="Sessiyanı adlandır">✎</button>
          <button class="s-act" data-fork-id="${escapeHtml(m.id)}" title="Sessiyanı budaqla" type="button" aria-label="Sessiyanı budaqla">⑂</button>
          <button class="s-delete" data-delete-id="${escapeHtml(m.id)}" title="Sessiyanı unut (bu serverdən silir)" type="button" aria-label="Sessiyanı unut">✕</button>
        </div>
        <div class="s-sub"><span>${escapeHtml(m.id.slice(-10))}</span>${m.projectId ? `<span>${escapeHtml(projectLabelSafe(m.projectId))}</span>` : ""}<span>${formatTime(m.updatedAt)}</span></div>
      </div>`;
  };
  el.sessionList.innerHTML = groups
    .map((g) => `<div class="session-group-label">${escapeHtml(g.label)}</div>${g.items.map(renderItem).join("")}`)
    .join("");
}

function readPins() {
  try {
    const arr = JSON.parse(localStorage.getItem("aether-pinned-sessions") || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function writePins(set) {
  try {
    localStorage.setItem("aether-pinned-sessions", JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

function projectLabelSafe(projectId) {
  const p = projects.find((x) => x.id === projectId) || adminProjectsCache.find((x) => x.id === projectId);
  return p ? p.name || `${p.owner}/${p.repo}` : "";
}

function renderTopbar() {
  updateWorkspaceLabel();
  const s = activeSession();
  if (!s) {
    updateChrome();
    return;
  }
  el.sessionTitle.textContent = s.title || "Aether";
  const activity = deriveAgentActivity(s);
  const status = s.busy ? "working" : s.stopReason === "failure" ? "error" : "idle";
  el.statusPill.className = `status ${status === "working" ? "status-busy" : status === "error" ? "status-error" : "status-idle"}`;
  el.statusText.textContent = activity;
  el.sendBtn.disabled = s.busy;
  el.cancelBtn.classList.toggle("hidden", !s.busy);
  el.forkBtn.disabled = !s.id || s.busy;
  if (!adminOpen) document.title = `${s.title || "Aether"} · Aether`;
  updateChrome();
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
      options.unshift({ value: preferred, name: `${preferred} (üstün tutulan)` });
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
    el.modelSelect.innerHTML = `<option value="">Model yoxdur</option>`;
    el.modelSelect.disabled = true;
  }

  const effortOpt = getOption(s, "reasoning_effort");
  if (effortOpt) {
    const options = effortOpt.options || [];
    const sig = JSON.stringify([effortOpt.currentValue, options.map((o) => o.value)]);
    if (el.effortSelect.dataset.signature !== sig) {
      el.effortSelect.dataset.signature = sig;
      el.effortSelect.innerHTML = options
        .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === effortOpt.currentValue ? "selected" : ""}>${escapeHtml(effortOptionLabel(o.name || o.value))}</option>`)
        .join("");
    }
    el.effortSelect.disabled = s.busy;
    el.effortSelect.title = `Düşünmə səyi: ${effortOptionLabel(effortOpt.currentValue || "")}`;
  } else {
    el.effortSelect.innerHTML = `<option value="">Səy tənzimləyicisi yoxdur</option>`;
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
        ? `${formatNumber(s.lastUsage.inputTokens)} giriş`
        : "hələ istifadə yoxdur";
  el.ctxState.textContent = size > 0 ? `${formatNumber(Math.max(0, size - used))} qalan` : "";

  if (usage && typeof usage === "object") {
    const rows = [];
    if (usage.inputTokens != null) rows.push(`<div class="usage-chip"><span>giriş</span><b>${formatNumber(usage.inputTokens)}</b></div>`);
    if (usage.outputTokens != null) rows.push(`<div class="usage-chip"><span>çıxış</span><b>${formatNumber(usage.outputTokens)}</b></div>`);
    if (usage.cachedReadTokens != null) rows.push(`<div class="usage-chip"><span>keş</span><b>${formatNumber(usage.cachedReadTokens)}</b></div>`);
    if (usage.cachedWriteTokens != null) rows.push(`<div class="usage-chip"><span>yazma</span><b>${formatNumber(usage.cachedWriteTokens)}</b></div>`);
    el.turnUsage.innerHTML = rows.length ? rows.join("") : `<div class="muted small">İstifadə bildirilməyib.</div>`;
  } else {
    el.turnUsage.innerHTML = `<div class="muted small">İstifadə cavabdan sonra görünür.</div>`;
  }
}

function renderPlanPanel(s) {
  const plan = s.plan || [];
  el.planCount.textContent = plan.length ? `${plan.filter((p) => p.status === "completed").length}/${plan.length}` : "";
  if (!plan.length) {
    el.planList.innerHTML = `<div class="muted small">Hələ plan yoxdur.</div>`;
    return;
  }
  el.planList.innerHTML = plan
    .map((p) => {
      const status = p.status || "pending";
      return `<div class="plan-item ${escapeHtml(status)}"><span class="plan-dot"></span><span class="plan-text">${escapeHtml(p.content || "")}${p.priority ? `<span class="plan-prio">${escapeHtml(priorityLabel(p.priority))}</span>` : ""}</span></div>`;
    })
    .join("");
}

function renderSubagentsPanel(s) {
  const list = [...(s.subagents?.values() || [])];
  const running = list.filter((a) => (a.state?.state || "") === "running").length;
  el.subagentCount.textContent = list.length ? `${running}/${list.length} işləyir` : "";
  if (!list.length) {
    el.subagentList.innerHTML = `<div class="muted small">Subagent yoxdur.</div>`;
    return;
  }
  el.subagentList.innerHTML = list
    .map((a) => {
      const state = a.state?.state || "unknown";
      const stop = a.state?.stopReason ? ` · ${a.state.stopReason}` : "";
      const name = a.title || (a.sessionId || "").slice(0, 8);
      return `<div class="subagent-row state-${escapeHtml(state)}"><span class="subagent-dot"></span><span class="subagent-info"><span class="subagent-name">${escapeHtml(name)}</span>${a.description ? `<span class="subagent-desc">${escapeHtml(a.description)}</span>` : ""}</span><span class="subagent-state">${escapeHtml(statusLabel(state) + stop)}</span></div>`;
    })
    .join("");
}

function renderInspectorAll(s) {
  renderModelControls(s);
  renderContextPanel(s);
  renderPlanPanel(s);
  renderSubagentsPanel(s);
}

function renderAllForActive(s, { rebuildMessages = false } = {}) {
  renderTopbar();
  renderSessionList();
  if (s) renderInspectorAll(s);
  syncMessages(rebuildMessages);
}


// ---------------------------------------------------------------------------
// Azerbaijani localization helpers (presentation only; stored/API values stay unchanged)
// ---------------------------------------------------------------------------
const SERVER_ERROR_AZ = {
  "Invalid username or password": "Yanlış istifadəçi adı və ya şifrə",
  "Invalid username": "Yanlış istifadəçi adı",
  "Invalid password": "Yanlış şifrə",
  "Invalid password or code": "Yanlış şifrə və ya kod",
  "Invalid code": "Yanlış kod",
  "Admin MFA is required": "İdarəçi hesabı üçün ikiaddımlı doğrulama tələb olunur. Tənzimləmələr → Hesab bölməsində MFA-nı aktivləşdirin.",
  "Validation failed": "Dəyişiklik yoxlamadan keçmədi",
  "Password change is not available in legacy mode": "Lokal (tək istifadəçili) rejimdə şifrə dəyişmək mümkün deyil",
  "New password must differ from current password": "Yeni şifrə cari şifrədən fərqli olmalıdır",
  "Validation report integrity check failed": "Yoxlama hesabatının bütövlüyü pozulub",
  "Approval is no longer valid for this change request": "Təsdiq bu dəyişiklik sorğusu üçün artıq etibarlı deyil",
  "Invalid secret": "Yanlış sirr",
  "Invalid state": "Yanlış vəziyyət",
  "Invalid role": "Yanlış rol",
  "Invalid status": "Yanlış status",
  "Invalid defaultTheme": "Yanlış defaultTheme",
  "Invalid GitHub repository URL": "Yanlış GitHub repozitoriya URL-i",
  "Invalid GitHub repository (expected owner/repo or https://github.com/owner/repo)": "Yanlış GitHub repozitoriyası (owner/repo və ya https://github.com/owner/repo gözlənilir)",
  "Invalid GitHub owner or repository": "Yanlış GitHub sahibi və ya repozitoriya adı",
  "GitHub repository not found or not accessible": "GitHub repozitoriyası tapılmadı və ya əlçatan deyil",
  "Repository not found on GitHub or access is denied": "Repository GitHub-da tapılmadı və ya çıxış yoxdur",
  "GitHub connection is no longer authorized. Reconnect your account.": "GitHub bağlantısının icazəsi etibarsızdır. Hesabı yenidən bağlayın.",
  "GitHub API rate limit exceeded. Try again later.": "GitHub API limiti tükəndi. Bir az sonra yenidən yoxlayın.",
  "GitHub denied this request. Check the granted scopes.": "GitHub bu əməliyyata icazə vermədi. Lazımi scope-ların verildiyini yoxlayın.",
  "Connect your personal GitHub account first.": "Əvvəlcə şəxsi GitHub hesabını bağlayın.",
  "GitHub connection could not be read. Reconnect your account.": "GitHub bağlantısı oxuna bilmədi. Hesabı yenidən bağlayın.",
  "GitHub did not respond (timeout)": "GitHub cavab vermədi (timeout)",
  "GitHub API request failed": "GitHub API sorğusu alınmadı",
  "Invalid or expired challenge": "Doğrulama sorğusu yanlışdır və ya vaxtı bitib",
  "Invalid JSON body": "Yanlış JSON məzmunu",
  "invalid JSON body": "Yanlış JSON məzmunu",
  "invalid origin": "Yanlış mənbə",
  "invalid payload": "Yanlış məzmun",
  "Challenge expired": "Doğrulama vaxtı bitib",
  "challengeToken is required": "Doğrulama tokeni tələb olunur",
  "AI usage budget exceeded": "AI istifadə büdcəsi aşıldı",
  "Account is disabled": "Hesab deaktivdir",
  "Setup already completed": "Qurulma artıq tamamlanıb",
  "Setup is disabled until AETHER_SETUP_TOKEN is configured": "Qurulma AETHER_SETUP_TOKEN təyin olunana qədər deaktivdir",
  "Invalid setup token": "Yanlış qurulma tokeni",
  "request body too large": "Sorğu məzmunu çox böyükdür",
  "MFA is not available in legacy mode": "MFA köhnə rejimdə əlçatan deyil",
  "MFA is not enabled": "MFA aktiv deyil",
  "Step-up authentication required": "Təkrar doğrulama tələb olunur",
  "Audit anchor key is not configured": "Audit anchor açarı konfiqurasiya edilməyib",
  "Audit chain verification failed": "Audit zəncirinin yoxlanılması uğursuz oldu",
  "Audit checkpoint verification failed": "Audit checkpoint yoxlanılması uğursuz oldu",
  "Change approval has expired": "Dəyişiklik təsdiqinin müddəti bitib",
  "Approval signature is invalid": "Təsdiq imzası yanlışdır",
  "Workspace is frozen": "İş sahəsi dondurulub",
  "GitHub push is disabled": "GitHub push söndürülüb",
  "AI access is disabled": "AI çıxışı söndürülüb",
  "Lockdown mode is active": "Lockdown rejimi aktivdir",
  "Invalid confirmation": "Yanlış təsdiq",
  "You cannot suspend your own account": "Öz hesabınızı dayandıra bilməzsiniz",
  "MFA secret encryption is not configured": "MFA sirrinin şifrələnməsi konfiqurasiya edilməyib",
  "file too large": "Fayl çox böyükdür",
  "File is too large": "Fayl çox böyükdür",
  "Path not allowed": "Yol icazəli deyil",
  "path not allowed": "Yol icazəli deyil",
  "paths must be an array": "Yollar massiv olmalıdır",
  "denyPaths must be an array": "Qadağan yollar massiv olmalıdır",
  "path is required": "Yol tələb olunur",
  "path not found": "Yol tapılmadı",
  "path is a directory": "Yol qovluqdur",
  "cwd is not allowed": "cwd icazəli deyil",
  "symlinks are not allowed": "Simvolik keçidlərə icazə verilmir",
  "empty prompt": "Boş sorğu",
  "content must be a string": "Məzmun sətir olmalıdır",
  "content contains invalid bytes": "Məzmun yanlış baytlar ehtiva edir",
  "month must be YYYY-MM": "Ay YYYY-MM formatında olmalıdır",
  "Username already exists": "İstifadəçi adı artıq mövcuddur",
  "Password must be at least 10 characters": "Şifrə ən azı 10 simvol olmalıdır",
  "Project for this repository already exists": "Bu repozitoriya üçün layihə artıq mövcuddur",
  "Setup already completed": "Qurulma artıq tamamlanıb",
  "No changes to submit": "Təqdim ediləcək dəyişiklik yoxdur",
  "Changes outside allowed paths": "Dəyişikliklər icazəli yollardan kənardır",
  "Cannot delete the last active admin": "Son aktiv admin silinə bilməz",
  "Cannot delete your own account": "Öz hesabınızı silə bilməzsiniz",
  "Cannot demote or deactivate the last active admin": "Son aktiv adminin rolunu dəyişmək və ya deaktiv etmək olmaz",
  "Cannot approve a change request": "Dəyişiklik sorğusunu təsdiqləmək olmaz",
  "only status can be changed": "Yalnız status dəyişdirilə bilər",
  "only the assignee can change status": "Statusu yalnız təyin olunmuş şəxs dəyişə bilər",
  "Valid userId is required": "Etibarlı userId tələb olunur",
  "announcement must be a string <=280 characters": "Elandırma 280 simvoldan çox olmayan mətn olmalıdır",
  "configId and value are required": "configId və value tələb olunur",
  "projectId is required": "projectId tələb olunur",
  "project access denied": "Layihəyə giriş qadağandır",
  "project not found": "Layihə tapılmadı",
  "task not found": "Tapşırıq tapılmadı",
  "user not found": "İstifadəçi tapılmadı",
  "notification not found": "Bildiriş tapılmadı",
  "session not found": "Sessiya tapılmadı",
  "session history not found": "Sessiya tarixçəsi tapılmadı",
  "change request not found": "Dəyişiklik sorğusu tapılmadı",
  "change request snapshot is missing": "Dəyişiklik sorğusunun snapshot-u yoxdur",
  "Change request snapshot integrity check failed": "Dəyişiklik sorğusu snapshot-unun bütövlük yoxlaması alınmadı",
  "change request snapshot integrity check failed": "Dəyişiklik sorğusu snapshot-unun bütövlük yoxlaması alınmadı",
  "file not found": "Fayl tapılmadı",
  "image not found": "Şəkil tapılmadı",
  "not found": "Tapılmadı",
  "Not found": "Tapılmadı",
  "not a directory": "Qovluq deyil",
  "not a file": "Fayl deyil",
  "Folder is outside allowed workspace roots": "Qovluq icazəli iş sahəsi köklərindən kənardadır",
  "Folder already exists": "Qovluq artıq mövcuddur",
  "Could not hash change request snapshot": "Dəyişiklik sorğusu snapshot-unun heşi hesablanmadı",
  "Could not resolve branch head": "Budaq başlığı tapılmadı",
  "GitHub authentication is not configured": "GitHub autentifikasiyası konfiqurasiya edilməyib",
  "GitHub authentication is not configured (set GitHub App credentials or GITHUB_TOKEN)": "GitHub autentifikasiyası konfiqurasiya edilməyib (GitHub App kredensiallarını və ya GITHUB_TOKEN təyin edin)",
  "webhook secret is not configured": "Webhook sirri konfiqurasiya edilməyib",
  "invalid webhook signature": "Yanlış webhook imzası",
  "invalid session id": "Yanlış sessiya ID-si",
  "Unexpected GitHub branches response": "GitHub budaqlarından gözlənilməz cavab",
  "Unexpected GitHub pulls response": "GitHub pull request-lərindən gözlənilməz cavab",
  "This session has no transcript yet. Send a message before forking.": "Bu sessiyanın hələ transkripti yoxdur. Budaqlamaq üçün əvvəlcə mesaj göndərin.",
  "Unauthorized": "İcazəsiz",
  "unauthorized": "İcazəsiz",
  "authentication required": "Doğrulama tələb olunur",
  "Forbidden": "Qadağandır",
  "forbidden": "Qadağandır",
  "admin required": "Admin icazəsi tələb olunur",
  "Too many attempts": "Çox sayda cəhd",
  "Too many failed login attempts": "Çox sayda uğursuz giriş cəhdi",
  "Terminal runtime is disabled (set AETHER_TERMINAL_RUNTIME=docker, podman or auto).": "Terminal mühiti deaktivdir (AETHER_TERMINAL_RUNTIME=docker, podman və ya auto təyin edin).",
  "No container runtime found.": "Konteyner mühiti tapılmadı.",
  "Configured terminal runtime binary does not exist.": "Konfiqurasiya edilmiş terminal mühiti binarlığı mövcud deyil.",
  "runtime CLI not found": "runtime CLI tapılmadı",
  "runtime daemon is not reachable": "runtime daemonuna çatmaq mümkün deyil",
  "runtime CLI failed": "runtime CLI uğursuz oldu",
  "runtime reachable": "runtime əlçatandır",
};

function translateServerError(message) {
  const raw = String(message ?? "");
  if (!raw) return raw;
  if (SERVER_ERROR_AZ[raw]) return SERVER_ERROR_AZ[raw];
  let m;
  if ((m = raw.match(/^Path not allowed: (.*)$/))) return "Yol icazəli deyil: " + m[1];
  if ((m = raw.match(/^Path not found: (.*)$/))) return "Yol tapılmadı: " + m[1];
  if ((m = raw.match(/^Folder not found: (.*)$/))) return "Qovluq tapılmadı: " + m[1];
  if ((m = raw.match(/^Not a directory: (.*)$/))) return "Qovluq deyil: " + m[1];
  if ((m = raw.match(/^Folder already exists: (.*)$/))) return "Qovluq artıq mövcuddur: " + m[1];
  if ((m = raw.match(/^Invalid path pattern: (.*)$/))) return "Yanlış yol şablonu: " + m[1];
  if ((m = raw.match(/^Invalid deny path pattern: (.*)$/))) return "Yanlış qadağan yol şablonu: " + m[1];
  if ((m = raw.match(/^Could not download repository snapshot: (.*)$/))) return "Repozitoriya snapshot-u yüklənə bilmədi: " + m[1];
  if ((m = raw.match(/^Cannot approve a (.+) change request$/))) return m[1] + " statuslu dəyişiklik sorğusunu təsdiqləmək olmaz";
  if ((m = raw.match(/^Cannot reject a (.+) change request$/))) return m[1] + " statuslu dəyişiklik sorğusunu rədd etmək olmaz";
  if ((m = raw.match(/^Cannot push a (.+) change request$/))) return m[1] + " statuslu dəyişiklik sorğusunu göndərmək olmaz";
  if ((m = raw.match(/^(.+) must be a positive number or null$/))) return m[1] + " müsbət ədəd və ya null olmalıdır";
  if ((m = raw.match(/^Unknown (.+)$/))) return "Naməlum: " + m[1];
  if ((m = raw.match(/^Missing (.+)$/))) return "Çatışmır: " + m[1];
  if ((m = raw.match(/^Rate limit(?:ed)?(.*)$/))) return "Çox sayda cəhd" + m[1];
  if ((m = raw.match(/^HTTP (\d+)$/))) return "Server xətası (HTTP " + m[1] + ")";
  return raw;
}

function githubMessageLabel(message) {
  const raw = String(message ?? "");
  if (!raw) return raw;
  if (SERVER_ERROR_AZ[raw]) return SERVER_ERROR_AZ[raw];
  const m = raw.match(/^GitHub authentication configured \((.*)\)$/);
  if (m) return "GitHub autentifikasiyası konfiqurasiya edilib (" + m[1] + ")";
  return raw;
}

function roleLabel(role) {
  const r = String(role ?? "");
  if (r === "admin") return "Admin";
  if (r === "developer") return "Tərtibatçı";
  if (r === "user") return "İstifadəçi";
  return r;
}
function statusLabel(status) {
  const v = String(status ?? "");
  const map = {
    backlog: "Ehtiyat", todo: "Görüləcək", in_progress: "İcradadır", review: "Rəy", done: "Hazır",
    cancelled: "Ləğv edildi", pending: "Gözləyir", completed: "Tamamlandı", failed: "Uğursuz",
    running: "İşləyir", active: "Aktiv", inactive: "Deaktiv", approved: "Təsdiqləndi",
    rejected: "Rədd edildi", pushed: "Göndərildi", push_failed: "Göndərmə uğursuz",
    merged: "Birləşdirildi", closed: "Bağlandı", open: "Açıq", unknown: "Naməlum",
  };
  return map[v] || v.replace(/_/g, " ");
}
function priorityLabel(priority) {
  const v = String(priority ?? "");
  const map = { low: "Aşağı", medium: "Orta", high: "Yüksək", urgent: "Təcili" };
  return map[v] || v;
}
function effortOptionLabel(name) {
  const raw = String(name ?? "");
  const map = { none: "Yoxdur", minimal: "Minimal", low: "Aşağı", medium: "Orta", high: "Yüksək", xhigh: "Çox yüksək", max: "Maksimum" };
  return map[raw.toLowerCase()] || raw;
}
function crStatusLabel(status) { return statusLabel(status); }
function severityLabel(sev) {
  const v = String(sev ?? "");
  const map = { info: "Məlumat", warning: "Xəbərdarlıq", critical: "Kritik" };
  return map[v] || v;
}
function eventTypeLabel(type) {
  const v = String(type ?? "");
  if (!v) return v;
  if (v === "auth.login") return "Giriş";
  if (v.startsWith("auth.login.failed")) return "Uğursuz giriş";
  if (v.startsWith("auth.login.mfa")) return "MFA ilə giriş";
  if (v.startsWith("auth.login")) return "Giriş";
  if (v.startsWith("auth.logout")) return "Çıxış";
  if (v.startsWith("auth.mfa")) return "MFA";
  if (v.startsWith("auth.password")) return "Şifrə dəyişikliyi";
  if (v.startsWith("auth.step_up")) return "Təkrar doğrulama";
  if (v.startsWith("emergency.")) return "Fövqəladə vəziyyət";
  if (v.startsWith("security.session")) return "Təhlükəsizlik sessiyası";
  if (v.startsWith("workspace.")) return "İş sahəsi";
  if (v.startsWith("change.")) return "Dəyişiklik";
  if (v.startsWith("permission.")) return "İcazə";
  if (v.startsWith("task.")) return "Tapşırıq";
  if (v.startsWith("user.")) return "İstifadəçi";
  return v;
}
function notificationTypeLabel(type) {
  const v = String(type ?? "");
  const map = {
    "change.pr_merged": "PR birləşdirildi", "change.pr_closed": "PR bağlandı",
    "task.assigned": "Tapşırıq təyin edildi", "permission.updated": "İcazələr yeniləndi",
    "change.rejected": "Dəyişiklik rədd edildi", "change.approved": "Dəyişiklik təsdiqləndi",
    "change.pushed": "Dəyişiklik göndərildi", "change.push_failed": "Göndərmə uğursuz",
    "change.submitted": "Yeni dəyişiklik sorğusu",
  };
  return map[v] || v;
}
function auditActionLabel(action) {
  const v = String(action ?? "");
  const map = {
    "auth.login": "Giriş", "auth.logout": "Çıxış", "auth.mfa.disable": "MFA deaktiv edildi",
    "auth.mfa.enable": "MFA aktiv edildi", "auth.mfa.recovery_regenerate": "Bərpa kodları yeniləndi", "auth.setup": "Hesab qurulması",
    "auth.password.change": "Şifrə dəyişdirildi",
    "auth.password.rehash": "Şifrə hash-i yeniləndi",
    "auth.step_up": "Təkrar doğrulama",
    "audit.checkpoint": "Audit anchor yaradıldı",
    "emergency.lockdown": "Lockdown rejimi aktivləşdirildi",
    "emergency.recover": "Fövqəladə vəziyyətdən bərpa",
    "emergency.stop_agents": "Agentlər dayandırıldı",
    "emergency.stop_runtimes": "Runtime-lar dayandırıldı",
    "emergency.freeze_workspace": "İş sahəsi donduruldu",
    "emergency.disable_github_push": "GitHub push söndürüldü",
    "emergency.disable_ai": "AI çıxışı söndürüldü",
    "emergency.suspend_user": "İstifadəçi dayandırıldı",
    "emergency.revoke_sessions": "Sessiyalar ləğv edildi",
    "change.approve": "Dəyişiklik təsdiqləndi", "change.push": "Dəyişiklik göndərildi",
    "change.push_failed": "Dəyişiklik göndərilmədi", "change.reject": "Dəyişiklik rədd edildi",
    "change.validation_failed": "Dəyişiklik yoxlamadan keçmədi",
    "change.submit": "Dəyişiklik təqdim edildi", "permission.delete": "İcazə silindi",
    "permission.update": "İcazə yeniləndi", "project.create": "Layihə yaradıldı",
    "project.delete": "Layihə silindi", "project.sync": "Layihə sinxronlaşdırıldı",
    "security.session.revoke": "Sessiya ləğv edildi", "session.create": "Sessiya yaradıldı",
    "settings.system.update": "Sistem tənzimləmələri yeniləndi", "task.create": "Tapşırıq yaradıldı",
    "task.delete": "Tapşırıq silindi", "task.update": "Tapşırıq yeniləndi",
    "terminal.exec": "Terminal əmri", "user.create": "İstifadəçi yaradıldı",
    "user.delete": "İstifadəçi silindi", "user.reset_mfa": "MFA sıfırlandı",
    "user.update": "İstifadəçi yeniləndi", "workspace.create": "İş sahəsi yaradıldı",
    "workspace.file.delete": "Fayl silindi", "workspace.file.revert": "Fayl geri qaytarıldı",
    "workspace.file.write": "Fayl yazıldı", "github.webhook.pull_request": "GitHub webhook (PR)",
  };
  if (map[v]) return map[v];
  if (v.startsWith("github.webhook.")) return "GitHub webhook (" + v.slice("github.webhook.".length) + ")";
  return v;
}
function workspaceAccessLabel(v) {
  const raw = String(v ?? "");
  if (raw === "read-only") return "yalnız oxu";
  if (raw === "read-write") return "oxu-yaz";
  return raw;
}
function budgetReasonLabel(reason) {
  const raw = String(reason ?? "");
  if (raw === "tokens") return "token";
  if (raw === "cost") return "xərc";
  return raw;
}
function fileStatusLabel(status) {
  const v = String(status ?? "");
  const map = { added: "Əlavə edildi", modified: "Dəyişdirildi", deleted: "Silindi", renamed: "Adı dəyişdirildi", copied: "Kopyalandı" };
  return map[v] || v;
}
function terminalReasonLabel(reason) {
  const raw = String(reason ?? "");
  if (!raw) return raw;
  if (SERVER_ERROR_AZ[raw]) return SERVER_ERROR_AZ[raw];
  return raw;
}

// ---------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------
let stepUpPromise = null;
function promptStepUp() {
  if (stepUpPromise) return stepUpPromise;
  stepUpPromise = new Promise((resolve) => {
    const modal = $("#stepup-modal");
    const form = $("#stepup-form");
    const passwordInput = $("#stepup-password");
    const codeInput = $("#stepup-code");
    const errorBox = $("#stepup-error");
    const submitBtn = $("#stepup-submit");
    if (!modal || !form) {
      stepUpPromise = null;
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      modal.classList.add("hidden");
      form.reset();
      errorBox?.classList.add("hidden");
      modal.onkeydown = null;
      restoreModalFocus();
      stepUpPromise = null;
      resolve(ok);
    };
    const showError = (message) => {
      if (!errorBox) return;
      errorBox.textContent = message;
      errorBox.classList.remove("hidden");
    };
    errorBox?.classList.add("hidden");
    modal.classList.remove("hidden");
    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
    };
    openModalFocus(modal, passwordInput);
    $("#stepup-close").onclick = () => finish(false);
    $("#stepup-cancel").onclick = () => finish(false);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const password = passwordInput?.value || "";
      const code = codeInput?.value || "";
      if (!password || !code.trim()) {
        showError("Parol və kod tələb olunur.");
        return;
      }
      if (submitBtn) submitBtn.disabled = true;
      try {
        await api("/api/auth/step-up", { method: "POST", body: JSON.stringify({ password, code }) }, false);
        toast("Təkrar doğrulama təsdiqləndi");
        finish(true);
      } catch (err) {
        showError(translateServerError(err.rawMessage || err.message || "Təkrar doğrulama uğursuz oldu"));
        if (submitBtn) submitBtn.disabled = false;
      }
    };
  });
  return stepUpPromise;
}

const apiClient = createApiClient({
  onStepUpRequired: promptStepUp,
  translateError: translateServerError,
});
async function api(path, options = {}, allowStepUp = true) {
  return apiClient.request(path, options, allowStepUp);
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
  return d.toLocaleString("az-AZ", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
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
  mfaState = { active: false, challengeToken: "", username: "" };
  el.authTitle.textContent = setup ? "Aether-i qur" : "Aether-ə daxil ol";
  el.authSubtitle.textContent = setup ? "Başlamaq üçün ilk administrator hesabını yaradın." : "Davam etmək üçün hesabınızla daxil olun.";
  el.authSubmit.textContent = setup ? "Admin hesabı yarat" : "Daxil ol";
  el.authConfirmRow.classList.toggle("hidden", !setup);
  const userRow = $("#auth-username-row");
  const passRow = $("#auth-password-row");
  if (userRow) userRow.classList.remove("hidden");
  if (passRow) passRow.classList.remove("hidden");
  const mfaRow = $("#auth-mfa-row");
  if (mfaRow) mfaRow.classList.add("hidden");
  const backBtn = $("#auth-back-btn");
  if (backBtn) backBtn.classList.add("hidden");
  const mfaCode = $("#auth-mfa-code");
  if (mfaCode) mfaCode.value = "";
  const announcement = $("#auth-announcement");
  if (announcement) {
    const msg = authState.system?.announcement || "";
    announcement.textContent = msg;
    announcement.classList.toggle("hidden", !msg);
  }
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
  if (mfaState.active) {
    await handleMfaSubmit();
    return;
  }
  const setup = Boolean(authState.needsSetup);
  const username = el.authUsername.value.trim();
  const password = el.authPassword.value;
  const confirm = el.authConfirm.value;
  if (!username || !password) {
    setAuthError("İstifadəçi adı və şifrə daxil edin.");
    return;
  }
  if (!setup && password.length < 1) {
    setAuthError("Şifrənizi daxil edin.");
    return;
  }
  if (setup && confirm && confirm !== password) {
    setAuthError("Şifrələr uyğun gəlmir.");
    return;
  }
  if (setup && password.length < 10) {
    // Still let the server validate authoritatively, but surface a clear inline message.
    setAuthError("Şifrə ən azı 10 simvol olmalıdır.");
    return;
  }
  authBusy = true;
  el.authSubmit.disabled = true;
  setAuthError("");
  try {
    const path = setup ? "/api/auth/setup" : "/api/auth/login";
    const data = await api(path, { method: "POST", body: JSON.stringify({ username, password }) });
    if (!setup && data && data.mfaRequired) {
      mfaState = { active: true, challengeToken: data.challengeToken || "", username };
      const userRow = $("#auth-username-row");
      const passRow = $("#auth-password-row");
      if (userRow) userRow.classList.add("hidden");
      if (passRow) passRow.classList.add("hidden");
      el.authConfirmRow.classList.add("hidden");
      const mfaRow = $("#auth-mfa-row");
      if (mfaRow) mfaRow.classList.remove("hidden");
      const backBtn = $("#auth-back-btn");
      if (backBtn) backBtn.classList.remove("hidden");
      el.authTitle.textContent = "İki addımlı doğrulama";
      el.authSubtitle.textContent = "6 rəqəmli kod və ya bərpa kodunu daxil edin.";
      el.authSubmit.textContent = "Kodu doğrula";
      el.authPassword.value = "";
      const mfaCode = $("#auth-mfa-code");
      if (mfaCode) setTimeout(() => mfaCode.focus(), 0);
      return;
    }
    authState.user = data.user || null;
    authState.needsSetup = false;
    el.authPassword.value = "";
    el.authConfirm.value = "";
    hideAuthScreen();
    await startApp();
  } catch (err) {
    const msg = err.status === 429 && err.data?.retryAfter ? `Çox sayda cəhd. ${err.data.retryAfter} saniyə sonra yenidən cəhd edin.` : err.message || "Doğrulama alınmadı";
    setAuthError(msg);
  } finally {
    authBusy = false;
    el.authSubmit.disabled = false;
  }
}

async function handleMfaSubmit() {
  const codeInput = $("#auth-mfa-code");
  const code = (codeInput?.value || "").trim();
  const recoveryNormalized = code.toUpperCase().replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(code) && !/^[A-HJ-NP-Z2-9]{10}$/.test(recoveryNormalized)) {
    setAuthError("6 rəqəmli kod və ya bərpa kodunu daxil edin.");
    return;
  }
  authBusy = true;
  el.authSubmit.disabled = true;
  setAuthError("");
  try {
    const data = await api("/api/auth/login/mfa", {
      method: "POST",
      body: JSON.stringify({ challengeToken: mfaState.challengeToken, code }),
    });
    authState.user = data.user || null;
    authState.needsSetup = false;
    mfaState = { active: false, challengeToken: "", username: "" };
    if (codeInput) codeInput.value = "";
    el.authPassword.value = "";
    hideAuthScreen();
    await startApp();
  } catch (err) {
    setAuthError(err.message || "Yanlış kod");
  } finally {
    authBusy = false;
    el.authSubmit.disabled = false;
  }
}

function resetMfaStep() {
  mfaState = { active: false, challengeToken: "", username: "" };
  showAuthScreen();
}

function applyUserUi() {
  const multi = isMultiUser();
  const user = authState.user;
  el.userFooter.classList.toggle("hidden", !multi);
  el.currentUser.textContent = multi && user ? `${user.username} · ${roleLabel(user.role)}` : "";
  el.logoutBtn.classList.toggle("hidden", !multi);
  const admin = multi && user?.role === "admin";
  el.adminBtn.classList.toggle("hidden", !admin);
  el.openWorkspace.classList.toggle("hidden", !isAdmin());
  el.revealWorkspace.classList.toggle("hidden", !isAdmin());
  el.projectsSection.classList.toggle("hidden", !multi);
  updateProjectUi();
  updateChrome();
  updateSettingsAccountUi();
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
  document.body.classList.remove("admin-open");
  el.adminModal.classList.add("hidden");
  closeWorkspaceModal();
  renderProjectList();
  renderSessionList();
  renderAllForActive(null, { rebuildMessages: true });
  updateWorkspaceLabel();
}

async function logout() {
  window.__aetherLoggedOut = true;
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
  } catch {
    /* ignore logout errors */
  }
  clearTimeout(connectEvents._retryTimer);
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      /* ignore */
    }
    eventSource = null;
  }
  authState.user = null;
  clearRecoveryCodePanel();
  resetFeatureState();
  resetClientState();
  applyUserUi();
  showAuthScreen();
  toast("Çıxış edildi");
}

function updateProjectUi() {
  el.changesBtn.classList.toggle("hidden", !activeProjectId);
  const proj = projects.find((p) => p.id === activeProjectId);
  if (el.changesProjectName) {
    el.changesProjectName.textContent = proj
      ? `${proj.name || `${proj.owner}/${proj.repo}`} · iş sahəsi dəyişikliklərinizə baxın və təsdiq üçün göndərin.`
      : "İş sahəsi dəyişikliklərinizə baxın və təsdiq üçün göndərin.";
  }
  updateWorkspaceLabel();
  updateChrome();
  syncFilesProjectSelect();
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
  refreshOverviewIfVisible();
}

function renderProjectList() {
  el.projectCount.textContent = String(projects.length);
  if (!projects.length) {
    el.projectList.innerHTML = `<div class="muted small" style="padding:8px 9px">Əlçatan layihə yoxdur.</div>`;
    return;
  }
  el.projectList.innerHTML = projects
    .map((p) => {
      const active = p.id === activeProjectId;
      const label = p.name || `${p.owner}/${p.repo}`;
      const wsTag = p.workspace?.exists ? `<span class="p-ws">iş sahəsi</span>` : "";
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
      title: `Sessiya ${String(data.sessionId || "").slice(-6)}`,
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
    toast(`Açıldı: ${proj.name || `${proj.owner}/${proj.repo}`}`);
  } catch (err) {
    toast(err.message || "Layihə açılmadı", true);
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
  if (!text) return `<div class="muted small">Fərq mətni yoxdur.</div>`;
  const lines = text.split("\n");
  let oldLn = 0;
  let newLn = 0;
  let truncated = false;
  let added = 0;
  let removed = 0;
  const maxRows = 2500;
  const rows = [];
  for (const line of lines) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLn = Number(hunk[1]) || 0;
      newLn = Number(hunk[2]) || 0;
      rows.push(`<div class="diff-line diff-hunk"><span class="ln"></span><span class="ln-b"></span><span class="marker">@@</span><span class="code">${escapeHtml(line)}</span></div>`);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file") || line.startsWith("similarity") || line.startsWith("rename ")) {
      rows.push(`<div class="diff-line diff-meta"><span class="ln"></span><span class="ln-b"></span><span class="marker"></span><span class="code">${escapeHtml(line)}</span></div>`);
      continue;
    }
    if (line.startsWith("+")) {
      added++;
      rows.push(`<div class="diff-line diff-add"><span class="ln">${oldLn || ""}</span><span class="ln-b">${newLn || ""}</span><span class="marker">+</span><span class="code">${escapeHtml(line.slice(1))}</span></div>`);
      newLn = newLn ? newLn + 1 : 0;
    } else if (line.startsWith("-")) {
      removed++;
      rows.push(`<div class="diff-line diff-del"><span class="ln">${oldLn || ""}</span><span class="ln-b">${newLn || ""}</span><span class="marker">−</span><span class="code">${escapeHtml(line.slice(1))}</span></div>`);
      oldLn = oldLn ? oldLn + 1 : 0;
    } else {
      rows.push(`<div class="diff-line"><span class="ln">${oldLn || ""}</span><span class="ln-b">${newLn || ""}</span><span class="marker"> </span><span class="code">${escapeHtml(line)}</span></div>`);
      if (oldLn) oldLn++;
      if (newLn) newLn++;
    }
  }
  const truncNote = truncated ? `<div class="unavailable-state" style="margin:8px 0">Fərq performans üçün ${maxRows} sətirdə kəsildi. Daha ${lines.length - maxRows} sətir göstərilmir.</div>` : "";
  return `<pre class="diff-view" data-added="${added}" data-removed="${removed}">${rows.join("")}</pre>${truncNote}`;
}

function renderSelectedChangeDiff() {
  const files = Array.isArray(changesData?.files) ? changesData.files : [];
  const file = files.find((f) => f.path === changesSelectedPath) || null;
  if (!file) {
    el.changesDiff.innerHTML = `<div class="muted small">Fərqinə baxmaq üçün fayl seçin.</div>`;
    return;
  }
  const head = `<div class="diff-file-head"><span class="badge badge-${escapeHtml(file.status)}">${escapeHtml(fileStatusLabel(file.status))}</span> <span class="cf-path">${escapeHtml(file.path)}</span> <span class="cf-stats">${file.binary ? "binar" : `+${file.additions || 0} −${file.deletions || 0}`}</span></div>`;
  el.changesDiff.innerHTML = file.binary
    ? `${head}<div class="muted small" style="padding:10px">Binar fayl, fərq göstərilmir.</div>`
    : `${head}${renderPatchHtml(file.patch)}`;
}

function renderChanges() {
  const files = Array.isArray(changesData?.files) ? changesData.files : [];
  const summary = changesData?.summary || { files: files.length, additions: 0, deletions: 0 };
  const unauthorized = Array.isArray(changesData?.unauthorized) ? changesData.unauthorized : [];
  const count = summary.files ?? files.length;
  let summaryHtml = `<div>${count} fayl dəyişdi · <span class="diff-add-stat">+${summary.additions || 0}</span> <span class="diff-del-stat">−${summary.deletions || 0}</span></div>`;
  if (unauthorized.length) {
    summaryHtml += `<div class="changes-warning">İcazəli yollarınızdan kənarda: ${unauthorized.map((p) => escapeHtml(p)).join(", ")}</div>`;
  }
  el.changesSummary.innerHTML = summaryHtml;
  if (!files.length) {
    el.changesFiles.innerHTML = `<div class="muted small">Hələ dəyişiklik yoxdur.</div>`;
    el.changesDiff.innerHTML = `<div class="muted small">Dəyişiklikləri burada görmək üçün iş sahəsində redaktə edin.</div>`;
    return;
  }
  if ((!changesSelectedPath && !changesCollapsed) || (changesSelectedPath && !files.some((f) => f.path === changesSelectedPath))) {
    changesSelectedPath = files[0].path;
  }
  const filter = (changesFilter || "").trim().toLowerCase();
  const visibleFiles = files.filter((f) => !filter || f.path.toLowerCase().includes(filter) || String(f.status || "").toLowerCase().includes(filter));
  if (!visibleFiles.length) {
    el.changesFiles.innerHTML = `<div class="muted small">“${escapeHtml(changesFilter)}” ilə uyğun fayl yoxdur.</div>`;
  } else {
    el.changesFiles.innerHTML = visibleFiles
    .map(
      (f) =>
        `<button type="button" class="change-file ${f.path === changesSelectedPath ? "active" : ""}" data-change-path="${escapeHtml(f.path)}">
          <span class="badge badge-${escapeHtml(f.status)}" title="${escapeHtml(fileStatusLabel(f.status || ""))}">${escapeHtml(fileStatusLabel(f.status || "").slice(0, 1).toUpperCase())}</span>
          <span class="cf-path">${escapeHtml(f.path)}</span>
          <span class="cf-stats">${f.binary ? "bin" : `+${f.additions || 0} −${f.deletions || 0}`}</span>
        </button>`
    )
    .join("");
  }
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
    el.changesFiles.innerHTML = `<div class="muted small">Dəyişikliklər yüklənmədi.</div>`;
    el.changesDiff.innerHTML = `<div class="ws-status error">${escapeHtml(err.message || "Dəyişikliklər yüklənmədi")}</div>`;
  }
}

function refreshChangesIfOpen() {
  if (!changesOpen || !activeProjectId) return;
  refreshChanges().catch(() => {});
}

async function openChangesModal() {
  if (!activeProjectId) {
    toast("Əvvəlcə layihə seçin", true);
    return;
  }
  changesOpen = true;
  changesSelectedPath = null;
  changesCollapsed = false;
  changesData = null;
  setSubmitStatus("");
  el.changesModal.classList.remove("hidden");
  el.changesSummary.textContent = "";
  el.changesFiles.innerHTML = `<div class="muted small">Yüklənir…</div>`;
  el.changesDiff.innerHTML = `<div class="muted small">Yüklənir…</div>`;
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
  const message = el.submitMessage.value.trim() || "İş sahəsi dəyişiklikləri";
  submitBusy = true;
  el.submitBtn.disabled = true;
  setSubmitStatus("Göndərilir…");
  try {
    const cr = await api(`/api/projects/${encodeURIComponent(projectId)}/submit`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    const id = cr?.id || cr?.changeRequest?.id || "";
    setSubmitStatus(`Dəyişiklik sorğusu ${id} təqdim edildi (rəy gözləyir).`);
    el.submitMessage.value = "";
    toast("Dəyişiklik sorğusu təqdim edildi");
    await refreshChanges();
    if (adminOpen && adminTab === "changes") loadAdminChanges().catch(() => {});
  } catch (err) {
    const unauthorized = err.data?.unauthorizedPaths;
    let msg = err.message || "Təqdimat alınmadı";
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

let routeApplying = false;
let routerStarted = false;

function updateAdminRouteUi(tab, title = null, subtitle = null) {
  const meta = ADMIN_PAGE_META[tab] || ADMIN_PAGE_META.overview;
  const label = title || meta.title;
  const crumb = $("#admin-breadcrumb-current");
  if (crumb) crumb.textContent = label;
  const heading = $("#admin-modal-title");
  if (heading) heading.textContent = label;
  if (el.adminPageSubtitle) el.adminPageSubtitle.textContent = subtitle || meta.subtitle || "";
  if (el.adminPrimaryAction) {
    const primary = meta.primary || { label: "Yenilə", action: "refresh" };
    el.adminPrimaryAction.textContent = primary.label;
    el.adminPrimaryAction.dataset.adminPrimary = primary.action;
  }
  document.title = `${label} · Aether Admin Center`;
}

function applyAdminRoute(route) {
  const match = resolveAdminRoute(route?.path || window.location.pathname);
  if (!match) {
    if (adminOpen) {
      routeApplying = true;
      try {
        closeAdminModal({ fromRoute: true });
      } finally {
        routeApplying = false;
      }
    }
    return;
  }
  if (!isAdmin()) {
    appRouter.replace("/");
    if (authState.user) toast("Admin Center üçün admin icazəsi tələb olunur", true);
    return;
  }
  routeApplying = true;
  let pending = null;
  try {
    adminOpen = true;
    document.body.classList.add("admin-open");
    el.adminModal.classList.remove("hidden");
    adminTab = match.tab;
    pending = setAdminTab(match.tab, { fromRoute: true, title: match.title, subtitle: match.subtitle });
  } finally {
    routeApplying = false;
  }
  pending?.catch((err) => toast(err.message || "Admin məlumatları yüklənmədi", true));
}

function handleAppRoute(route) {
  applyAdminRoute(route);
}

function startAppRouter() {
  if (routerStarted) return;
  routerStarted = true;
  appRouter.start();
}

function openAdminModal(tab = null) {
  if (!isAdmin()) return;
  adminOpen = true;
  document.body.classList.add("admin-open");
  el.adminModal.classList.remove("hidden");
  if (tab && ADMIN_PAGES.includes(tab)) adminTab = tab;
  else if (!ADMIN_PAGES.includes(adminTab) || adminTab === "pending") adminTab = "overview";
  return setAdminTab(adminTab).catch((err) => toast(err.message || "Admin məlumatları yüklənmədi", true));
}

function closeAdminModal({ fromRoute = false } = {}) {
  if (!adminOpen) return;
  adminOpen = false;
  document.body.classList.remove("admin-open");
  el.adminModal.classList.add("hidden");
  document.title = "Aether";
  if (!fromRoute && !routeApplying && resolveAdminRoute(window.location.pathname)) {
    appRouter.navigate("/");
  }
}

async function setAdminTab(tab, { fromRoute = false, title = null, subtitle = null } = {}) {
  adminTab = ADMIN_PAGES.includes(tab) ? tab : "overview";
  updateAdminRouteUi(adminTab, title, subtitle);
  if (!fromRoute && !routeApplying) {
    appRouter.navigate(adminPathForTab(adminTab));
  }
  const map = {
    overview: [el.adminTabOverview, el.adminPanelOverview],
    pending: [null, $("#admin-panel-pending")],
    "user-detail": [null, $("#admin-panel-user-detail")],
    "project-detail": [null, $("#admin-panel-project-detail")],
    users: [el.adminTabUsers, el.adminPanelUsers],
    projects: [el.adminTabProjects, el.adminPanelProjects],
    changes: [el.adminTabChanges, el.adminPanelChanges],
    audit: [el.adminTabAudit, el.adminPanelAudit],
    security: [$("#admin-tab-security"), $("#admin-panel-security")],
    github: [$("#admin-tab-github"), $("#admin-panel-github")],
    usage: [$("#admin-tab-usage"), $("#admin-panel-usage")],
    system: [$("#admin-tab-system"), $("#admin-panel-system")],
    settings: [$("#admin-tab-settings"), $("#admin-panel-settings")],
    emergency: [$("#admin-tab-emergency"), $("#admin-panel-emergency")],
  };
  for (const key of ADMIN_PAGES) {
    const [btn, panel] = map[key];
    if (!panel) continue;
    const on = key === adminTab;
    if (btn) {
      btn.classList.toggle("active", on);
      if (key === "overview") {
        if (on) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
      } else {
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
    }
    panel.classList.toggle("hidden", !on);
  }
  try {
    if (adminTab === "overview") await loadAdminOverview();
    else if (adminTab === "pending") renderAdminPending();
    else if (adminTab === "user-detail") await loadAdminUserDetail();
    else if (adminTab === "project-detail") await loadAdminProjectDetail();
    else if (adminTab === "users") await loadAdminUsers();
    else if (adminTab === "projects") await loadAdminProjects();
    else if (adminTab === "changes") await loadAdminChanges();
    else if (adminTab === "audit") await loadAdminAudit();
    else if (adminTab === "security") await loadAdminSecurity();
    else if (adminTab === "github") await loadAdminGithub();
    else if (adminTab === "usage") await loadAdminUsage();
    else if (adminTab === "system") await loadAdminSystem();
    else if (adminTab === "settings") await loadAdminSystemSettings();
    else if (adminTab === "emergency") await loadAdminEmergency();
  } catch (err) {
    toast(err.message || "Admin məlumatları yüklənmədi", true);
  }
}

function adminOverviewKpi(label, value, sub) {
  return `<div class="kpi"><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-value">${escapeHtml(String(value))}</div><div class="kpi-sub">${escapeHtml(String(sub))}</div></div>`;
}

function renderAdminPending() {
  const root = $("#admin-pending");
  if (!root) return;
  root.innerHTML = `<div class="unavailable-state">
    <div class="state-title">Bu bölmə hələ hazırlanmayıb</div>
    <div class="muted small">Planlaşdırılmış Admin Center route-u tanınır və ünvan qorunur, lakin funksionallıq sonrakı mərhələdə əlavə olunacaq.</div>
    <div class="state-actions"><button class="btn-primary btn-sm" type="button" data-admin-route="overview">İcmala qayıt</button></div>
  </div>`;
}

async function loadAdminOverview() {
  const root = el.adminOverview;
  if (!root) return;
  if (!root.querySelector(".admin-overview-content")) {
    root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  }
  const [usersR, projectsR, changesR, auditR, sessionsR, metricsR] = await Promise.allSettled([
    api("/api/users"),
    api("/api/projects"),
    api("/api/change-requests"),
    api("/api/audit?limit=12"),
    api("/api/security/sessions"),
    api("/api/system/metrics"),
  ]);
  const users = usersR.status === "fulfilled" && Array.isArray(usersR.value) ? usersR.value : null;
  const projects = projectsR.status === "fulfilled" && Array.isArray(projectsR.value) ? projectsR.value : null;
  const changes = changesR.status === "fulfilled" && Array.isArray(changesR.value) ? changesR.value : null;
  const auditValue = auditR.status === "fulfilled" ? auditR.value : null;
  const auditList = Array.isArray(auditValue)
    ? auditValue
    : Array.isArray(auditValue?.entries)
      ? auditValue.entries
      : Array.isArray(auditValue?.audit)
        ? auditValue.audit
        : [];
  const sessionsValue = sessionsR.status === "fulfilled" ? sessionsR.value : null;
  const sessions = Array.isArray(sessionsValue)
    ? sessionsValue
    : Array.isArray(sessionsValue?.sessions)
      ? sessionsValue.sessions
      : null;
  const metrics = metricsR.status === "fulfilled" ? metricsR.value : null;

  const activeUsers = users ? users.filter((u) => u.active).length : 0;
  const readyProjects = projects ? projects.filter((p) => p.workspace?.exists).length : 0;
  const pendingChanges = changes ? changes.filter((c) => c.status === "pending").length : 0;

  const kpis = [
    adminOverviewKpi("İstifadəçilər", users ? users.length : "—", users ? `${activeUsers} aktiv` : usersR.reason?.message || "əlçatan deyil"),
    adminOverviewKpi("Layihələr", projects ? projects.length : "—", projects ? `${readyProjects} iş sahəsi hazır` : projectsR.reason?.message || "əlçatan deyil"),
    adminOverviewKpi("Gözləyən rəylər", changes ? pendingChanges : "—", changes ? `${changes.length} cəmi sorğu` : changesR.reason?.message || "əlçatan deyil"),
    adminOverviewKpi("Aktiv sessiyalar", sessions ? sessions.length : "—", sessions ? "server tərəfindən bildirilib" : sessionsR.reason?.message || "əlçatan deyil"),
  ].join("");

  const activityHtml = auditR.status === "rejected"
    ? `<div class="unavailable-state"><div class="state-title">Audit əlçatan deyil</div><div>${escapeHtml(auditR.reason?.message || "Audit jurnalı yüklənmədi")}</div></div>`
    : auditList.length
      ? `<div class="timeline">${auditList.slice(0, 10).map((e) => `<div class="timeline-item"><span class="timeline-dot ${String(e.action || "").includes("failed") || String(e.action || "").includes("reject") ? "err" : "ok"}"></span><div class="timeline-body"><span>${escapeHtml(auditActionLabel(e.action || ""))} · ${escapeHtml(e.actorUsername || "")}</span><span class="timeline-time">${escapeHtml(formatTimestamp(e.at))}${e.targetId ? ` · ${escapeHtml(String(e.targetId).slice(0, 24))}` : ""}</span></div></div>`).join("")}</div>`
      : `<div class="empty-state-sm">Hələ audit aktivliyi yoxdur.</div>`;

  const quickLinks = [
    ["users", "İstifadəçilər", "Rol, status və filtr"],
    ["projects", "Layihələr", "Yol icazələri"],
    ["changes", "Kod rəyləri", "Təsdiq və GitHub push"],
    ["security", "Təhlükəsizlik", "Sessiya və hadisələr"],
  ];
  const quickHtml = `<div class="admin-overview-quick">${quickLinks.map(([tab, title, sub]) => `<button class="admin-quick-btn" type="button" data-admin-route="${escapeHtml(tab)}">${escapeHtml(title)}<span>${escapeHtml(sub)}</span></button>`).join("")}</div>`;

  const systemHtml = metrics
    ? `<div class="system-kv"><span>Host</span><span>${escapeHtml(metrics.hostname || "—")}</span></div>
       <div class="system-kv"><span>CPU</span><span>${metrics.cpu?.usagePct != null ? `${escapeHtml(String(Math.round(metrics.cpu.usagePct)))}%` : "—"}</span></div>
       <div class="system-kv"><span>Yaddaş</span><span>${metrics.memory?.usedPct != null ? `${escapeHtml(String(Math.round(metrics.memory.usedPct)))}%` : "—"}</span></div>
       <div class="system-kv"><span>Node</span><span>${escapeHtml(metrics.nodeVersion || "—")}</span></div>`
    : `<div class="empty-state-sm">${escapeHtml(metricsR.reason?.message || "Sistem metrikləri əlçatan deyil.")}</div>`;

  root.innerHTML = `<div class="admin-overview-content">
    <div class="kpi-strip">${kpis}</div>
    <div class="overview-grid" style="margin-top:var(--space-4)">
      <div class="overview-col">
        <div class="card">
          <div class="overview-panel-head"><h2>Son fəaliyyətlər</h2><button class="btn-ghost btn-sm" type="button" data-admin-route="audit">Audit jurnalı</button></div>
          ${activityHtml}
        </div>
      </div>
      <div class="overview-col">
        <div class="card">
          <div class="overview-panel-head"><h2>Sürətli keçidlər</h2></div>
          ${quickHtml}
        </div>
        <div class="card">
          <div class="overview-panel-head"><h2>Sistem vəziyyəti</h2><button class="btn-ghost btn-sm" type="button" data-admin-route="system">Sistem</button></div>
          ${systemHtml}
        </div>
      </div>
    </div>
  </div>`;
}

async function runAdminPrimaryAction() {
  const action = el.adminPrimaryAction?.dataset.adminPrimary || "";
  const focusField = (selector) => {
    const node = $(selector);
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
    node.focus();
  };
  try {
    if (action === "goto-changes") await setAdminTab("changes");
    else if (action === "goto-users") await setAdminTab("users");
    else if (action === "goto-projects") await setAdminTab("projects");
    else if (action === "focus-new-user") focusField("#new-user-username");
    else if (action === "focus-new-project") focusField("#new-project-name");
    else if (action === "refresh-changes") await loadAdminChanges();
    else if (action === "audit-verify") $("#admin-audit-verify-btn")?.click();
    else if (action === "refresh-security") await loadAdminSecurity();
    else if (action === "refresh-github") await loadAdminGithub({ resetRepos: true });
    else if (action === "refresh-usage") await loadAdminUsage();
    else if (action === "refresh-system") await loadAdminSystem();
    else if (action === "save-settings") $("#admin-settings-save")?.click();
    else if (action === "refresh-emergency") await loadAdminEmergency();
  } catch (err) {
    toast(err.message || "Admin əməliyyatı uğursuz oldu", true);
  }
}

function updateAdminDetailHeading(label, subtitle = null, crumb = label) {
  const heading = $("#admin-modal-title");
  if (heading) heading.textContent = label;
  const crumbNode = $("#admin-breadcrumb-current");
  if (crumbNode) crumbNode.textContent = crumb;
  if (el.adminPageSubtitle && subtitle !== null) el.adminPageSubtitle.textContent = subtitle;
  document.title = `${label} · Aether Admin Center`;
}

function navigateAdminPath(path) {
  const raw = String(path || "");
  const match = resolveAdminRoute(raw);
  if (!match) {
    toast("Admin route tanınmadı", true);
    return;
  }
  appRouter.navigate(raw);
  adminTab = match.tab;
  applyAdminRoute({ path: match.path });
}

function adminDetailPathList(values) {
  const list = Array.isArray(values) ? values.filter((v) => v != null && String(v) !== "") : [];
  if (!list.length) return `<span class="muted small">—</span>`;
  return list.map((v) => `<code class="admin-detail-code">${escapeHtml(String(v))}</code>`).join(" ");
}

async function loadAdminUserDetail() {
  const root = $("#admin-user-detail");
  if (!root) return;
  const detail = parseAdminDetailRoute(window.location.pathname);
  if (!detail || detail.kind !== "user") {
    root.innerHTML = `<div class="empty-state-sm">İstifadəçi detalı üçün route tanınmadı.</div>`;
    return;
  }
  const expectedPath = window.location.pathname;
  root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  const month = currentMonth();
  const [usersR, projectsR, changesR, usageR] = await Promise.allSettled([
    api("/api/users"),
    api("/api/projects"),
    api("/api/change-requests"),
    api(`/api/usage?month=${encodeURIComponent(month)}&userId=${encodeURIComponent(detail.id)}`),
  ]);
  if (window.location.pathname !== expectedPath || adminTab !== "user-detail") return;
  if (usersR.status === "rejected") {
    updateAdminDetailHeading("İstifadəçi detalı", "İstifadəçi məlumatları əlçatan deyil.", "İstifadəçi detalı");
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">İstifadəçi məlumatları əlçatan deyil</div><div>${escapeHtml(usersR.reason?.message || "İstifadəçilər yüklənmədi")}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-route="users">İstifadəçilərə qayıt</button></div></div>`;
    return;
  }
  const users = Array.isArray(usersR.value) ? usersR.value : [];
  const user = users.find((u) => u.id === detail.id);
  if (!user) {
    updateAdminDetailHeading("İstifadəçi tapılmadı", `“${detail.id}” ID-si ilə istifadəçi tapılmadı.`, "İstifadəçi tapılmadı");
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">İstifadəçi tapılmadı</div><div class="muted small">ID: ${escapeHtml(detail.id)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-route="users">İstifadəçilərə qayıt</button></div></div>`;
    return;
  }
  const projects = projectsR.status === "fulfilled" && Array.isArray(projectsR.value) ? projectsR.value : [];
  const changes = changesR.status === "fulfilled" && Array.isArray(changesR.value) ? changesR.value : [];
  let permissions = [];
  let permissionFailures = 0;
  if (projects.length) {
    const permissionResults = await Promise.allSettled(
      projects.map((p) => api(`/api/projects/${encodeURIComponent(p.id)}/permissions`)),
    );
    permissionResults.forEach((result, index) => {
      if (result.status === "fulfilled") {
        const entries = Array.isArray(result.value) ? result.value : [];
        for (const entry of entries) permissions.push({ ...entry, projectId: entry.projectId || projects[index].id });
      } else {
        permissionFailures++;
      }
    });
  }
  if (window.location.pathname !== expectedPath || adminTab !== "user-detail") return;
  const view = userDetailView({ user, users, permissions, projects, changes });
  updateAdminDetailHeading(view.username, `${roleLabel(view.role)} · ${view.active ? "aktiv" : "deaktiv"}`, view.username);

  const roleBadge = view.role === "admin" ? `<span class="badge badge-info">${escapeHtml(roleLabel(view.role))}</span>` : `<span class="badge">${escapeHtml(roleLabel(view.role))}</span>`;
  const statusBadge = view.active ? `<span class="badge badge-ok">aktiv</span>` : `<span class="badge badge-warn">deaktiv</span>`;
  const mfaBadge = view.mfaEnabled ? `<span class="badge badge-ok">aktiv</span>` : `<span class="badge badge-warn">aktiv deyil</span>`;
  const kpis = [
    adminOverviewKpi("İcazəli layihələr", view.accessibleProjectCount, `${view.permissionEntries.length} icazə qeydi`),
    adminOverviewKpi("Gözləyən rəylər", view.pendingChangeCount, "bu istifadəçinin sorğuları"),
    adminOverviewKpi("MFA", view.mfaEnabled ? "aktiv" : "deyil", view.mfaEnabled ? "TOTP qorunur" : "TOTP aktiv edilməyib"),
    adminOverviewKpi("Status", view.active ? "aktiv" : "deaktiv", view.lastLoginAt ? `son giriş ${formatTimestamp(view.lastLoginAt)}` : "son giriş yoxdur"),
  ].join("");

  const usageRow = usageR.status === "fulfilled" && Array.isArray(usageR.value?.users)
    ? usageR.value.users.find((row) => row.userId === detail.id)
    : null;
  const usageError = usageR.status === "rejected"
    ? usageR.reason?.message || "İstifadə məlumatı yüklənmədi"
    : usageR.status === "fulfilled" && !usageRow
      ? "Bu ay üçün istifadə qeydi tapılmadı"
      : "";
  const tokenLimit = usageRow?.limit?.aiMonthlyTokenLimit ?? user.aiMonthlyTokenLimit ?? null;
  const costLimit = usageRow?.limit?.aiMonthlyCostLimit ?? user.aiMonthlyCostLimit ?? null;
  const usageHtml = usageRow
    ? `<div class="system-grid">
        <div class="system-card">
          <div class="system-kv"><span>Cəmi token</span><span>${escapeHtml(formatNumber(usageRow.totalTokens || 0))}</span></div>
          <div class="system-kv"><span>Sorğular</span><span>${escapeHtml(String(usageRow.requests || 0))}</span></div>
          <div class="system-kv"><span>Giriş / çıxış</span><span>${escapeHtml(formatNumber(usageRow.inputTokens || 0))} / ${escapeHtml(formatNumber(usageRow.outputTokens || 0))}</span></div>
          <div class="system-kv"><span>Keş oxuma / yazma</span><span>${escapeHtml(formatNumber(usageRow.cachedReadTokens || 0))} / ${escapeHtml(formatNumber(usageRow.cachedWriteTokens || 0))}</span></div>
        </div>
        <div class="system-card">
          <div class="system-kv"><span>Ay</span><span>${escapeHtml(usageRow.month || month)}</span></div>
          <div class="system-kv"><span>Təxmini xərc</span><span>${usageRow.costUsd != null ? escapeHtml(fmtUsd(usageRow.costUsd)) : "—"}</span></div>
          <div class="system-kv"><span>Token limiti</span><span>${tokenLimit != null ? escapeHtml(formatNumber(tokenLimit)) : "təyin edilməyib"}</span></div>
          <div class="system-kv"><span>Xərc limiti</span><span>${costLimit != null ? escapeHtml(fmtUsd(costLimit)) : "təyin edilməyib"}</span></div>
        </div>
      </div>`
    : `<div class="empty-state-sm">${escapeHtml(usageError || "Bu ay üçün istifadə məlumatı yoxdur.")}</div>`;

  const permissionsHtml = view.permissionEntries.length
    ? `<div class="admin-detail-list">${view.permissionEntries.map((entry) => `<div class="admin-detail-card">
        <div class="admin-detail-card-head">
          <strong>${escapeHtml(entry.projectName || entry.projectId)}</strong>
          <button class="btn-ghost btn-sm" type="button" data-admin-path="/admin/projects/${encodeURIComponent(entry.projectId)}/permissions">Layihə icazələri</button>
        </div>
        <div class="admin-detail-row"><span class="muted small">İcazəli yollar</span><span>${adminDetailPathList(entry.paths)}</span></div>
        <div class="admin-detail-row"><span class="muted small">Qadağan yollar</span><span>${adminDetailPathList(entry.denyPaths)}</span></div>
      </div>`).join("")}</div>`
    : `<div class="empty-state-sm">${permissionFailures ? "Layihə icazələri yüklənmədi." : "Bu istifadəçi üçün yol icazəsi qeydə alınmayıb."}</div>`;

  root.innerHTML = `<div class="admin-detail-content">
    <div class="kpi-strip">${kpis}</div>
    <div class="admin-detail-grid">
      <div class="card">
        <div class="overview-panel-head"><h2>Profil</h2><button class="btn-ghost btn-sm" type="button" data-admin-route="users">İstifadəçilər siyahısı</button></div>
        <div class="system-grid">
          <div class="system-card">
            <div class="system-kv"><span>İstifadəçi adı</span><span>${escapeHtml(view.username)} ${roleBadge} ${statusBadge}</span></div>
            <div class="system-kv"><span>MFA</span><span>${mfaBadge}</span></div>
            <div class="system-kv"><span>ID</span><span class="mono small">${escapeHtml(view.userId)}</span></div>
            <div class="system-kv"><span>Yaradıldı</span><span>${escapeHtml(formatTimestamp(view.createdAt))}</span></div>
          </div>
          <div class="system-card">
            <div class="system-kv"><span>Son giriş</span><span>${view.lastLoginAt ? escapeHtml(formatTimestamp(view.lastLoginAt)) : "—"}</span></div>
            <div class="system-kv"><span>Token limiti</span><span>${tokenLimit != null ? escapeHtml(formatNumber(tokenLimit)) : "təyin edilməyib"}</span></div>
            <div class="system-kv"><span>Xərc limiti</span><span>${costLimit != null ? escapeHtml(fmtUsd(costLimit)) : "təyin edilməyib"}</span></div>
            <div class="system-kv"><span>İcazəli layihələr</span><span>${escapeHtml(String(view.accessibleProjectCount))}</span></div>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="overview-panel-head"><h2>${escapeHtml(month)} istifadəsi</h2></div>
        ${usageHtml}
      </div>
      <div class="card admin-detail-span">
        <div class="overview-panel-head"><h2>Layihə icazələri</h2><span class="muted small">${view.permissionEntries.length} qeyd</span></div>
        ${permissionFailures ? `<div class="settings-note">${permissionFailures} layihənin icazə məlumatı yüklənmədi.</div>` : ""}
        ${permissionsHtml}
      </div>
    </div>
  </div>`;
}

function renderAdminProjectMembers(view, { compact = false } = {}) {
  if (!view.members.length) return `<div class="empty-state-sm">Bu layihə üçün üzv icazəsi qeydə alınmayıb.</div>`;
  if (compact) {
    return `<div class="admin-detail-list">${view.members.slice(0, 4).map((member) => `<div class="admin-detail-row admin-detail-row-between">
      <span><strong>${escapeHtml(member.username || member.userId)}</strong></span>
      <span class="muted small">${member.paths.length} yol · ${member.denyPaths.length} qadağan</span>
    </div>`).join("")}</div>`;
  }
  return `<div class="data-table-wrap"><table class="data-table">
    <thead><tr><th>İstifadəçi</th><th>İcazəli yollar</th><th>Qadağan yollar</th><th></th></tr></thead>
    <tbody>${view.members.map((member) => `<tr>
      <td class="cell-main">${escapeHtml(member.username || "—")}<div class="mono small muted">${escapeHtml(member.userId)}</div></td>
      <td>${adminDetailPathList(member.paths)}</td>
      <td>${adminDetailPathList(member.denyPaths)}</td>
      <td class="cell-actions"><button class="btn-ghost btn-sm" type="button" data-admin-path="/admin/users/${encodeURIComponent(member.userId)}">İstifadəçiyə bax</button></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

async function loadAdminProjectDetail() {
  const root = $("#admin-project-detail");
  if (!root) return;
  const detail = parseAdminDetailRoute(window.location.pathname);
  if (!detail || detail.kind !== "project") {
    root.innerHTML = `<div class="empty-state-sm">Layihə detalı üçün route tanınmadı.</div>`;
    return;
  }
  const expectedPath = window.location.pathname;
  root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  const [projectsR, usersR, permissionsR] = await Promise.allSettled([
    api("/api/projects"),
    api("/api/users"),
    api(`/api/projects/${encodeURIComponent(detail.id)}/permissions`),
  ]);
  if (window.location.pathname !== expectedPath || adminTab !== "project-detail") return;
  if (projectsR.status === "rejected") {
    updateAdminDetailHeading("Layihə detalı", "Layihə məlumatları əlçatan deyil.", "Layihə detalı");
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">Layihə məlumatları əlçatan deyil</div><div>${escapeHtml(projectsR.reason?.message || "Layihələr yüklənmədi")}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-route="projects">Layihələrə qayıt</button></div></div>`;
    return;
  }
  const projects = Array.isArray(projectsR.value) ? projectsR.value : [];
  const project = projects.find((p) => p.id === detail.id);
  if (!project) {
    updateAdminDetailHeading("Layihə tapılmadı", `“${detail.id}” ID-si ilə layihə tapılmadı.`, "Layihə tapılmadı");
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">Layihə tapılmadı</div><div class="muted small">ID: ${escapeHtml(detail.id)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-route="projects">Layihələrə qayıt</button></div></div>`;
    return;
  }
  const users = usersR.status === "fulfilled" && Array.isArray(usersR.value) ? usersR.value : [];
  const rawPermissions = permissionsR.status === "fulfilled" && Array.isArray(permissionsR.value) ? permissionsR.value : [];
  const permissions = rawPermissions.map((entry) => ({ ...entry, projectId: entry.projectId || detail.id }));
  const view = projectDetailView({ project, permissions, users });
  const displayName = view.name || `${view.owner}/${view.repo}`;
  const sectionLabels = { overview: "", members: " · Üzvlər", permissions: " · İcazələr" };
  const heading = `${displayName}${sectionLabels[detail.section] || ""}`;
  updateAdminDetailHeading(heading, null, displayName);
  const basePath = `/admin/projects/${encodeURIComponent(detail.id)}`;
  const navItems = [
    ["overview", "Geniş baxış", basePath],
    ["members", "Üzvlər", `${basePath}/members`],
    ["permissions", "İcazələr", `${basePath}/permissions`],
  ];
  const nav = `<nav class="admin-detail-nav" aria-label="Layihə bölmələri">${navItems.map(([key, label, path]) => `<button class="admin-detail-nav-item ${detail.section === key ? "active" : ""}" type="button" data-admin-path="${path}"${detail.section === key ? ` aria-current="page"` : ""}>${label}</button>`).join("")}</nav>`;
  const workspaceReady = Boolean(view.workspaceReady);
  const kpis = [
    adminOverviewKpi("Üzvlər", view.memberCount, "icazə qeydi olan istifadəçilər"),
    adminOverviewKpi("İcazəli yollar", view.totalPathCount, "bütün üzvlər üzrə"),
    adminOverviewKpi("Qadağan yollar", view.totalDenyCount, "bütün üzvlər üzrə"),
    adminOverviewKpi("İş sahəsi", workspaceReady ? "hazır" : "yoxdur", workspaceReady ? "server tərəfindən bildirilib" : "yaradılmayıb"),
  ].join("");
  const headerCard = `<div class="card">
    <div class="overview-panel-head"><h2>${escapeHtml(displayName)}</h2><span class="badge ${workspaceReady ? "badge-ok" : "badge-warn"}">${workspaceReady ? "iş sahəsi hazır" : "iş sahəsi yoxdur"}</span></div>
    <div class="system-grid">
      <div class="system-card">
        <div class="system-kv"><span>Repo</span><span class="mono">${escapeHtml(`${view.owner || ""}/${view.repo || ""}`)}</span></div>
        <div class="system-kv"><span>Standart budaq</span><span>${escapeHtml(view.defaultBranch || "—")}</span></div>
        <div class="system-kv"><span>Base SHA</span><span class="mono small">${escapeHtml(view.baseSha ? String(view.baseSha).slice(0, 12) : "—")}</span></div>
      </div>
      <div class="system-card">
        <div class="system-kv"><span>Layihə ID</span><span class="mono small">${escapeHtml(view.projectId)}</span></div>
        <div class="system-kv"><span>İş sahəsi yolu</span><span class="mono small">${escapeHtml(project.workspace?.exists && project.workspace.path ? project.workspace.path : "—")}</span></div>
        <div class="system-kv"><span>Yaradıldı</span><span>${escapeHtml(formatTimestamp(project.createdAt))}</span></div>
        <div class="system-kv"><span>Yeniləndi</span><span>${escapeHtml(formatTimestamp(project.updatedAt))}</span></div>
      </div>
    </div>
  </div>`;
  let sectionHtml = "";
  if (detail.section === "members") {
    sectionHtml = `<div class="card"><div class="overview-panel-head"><h2>Layihə üzvləri</h2><span class="muted small">${view.memberCount}</span></div>${renderAdminProjectMembers(view)}</div>`;
  } else if (detail.section === "permissions") {
    const permissionCards = view.members.length
      ? `<div class="admin-detail-list">${view.members.map((member) => `<div class="admin-detail-card">
          <div class="admin-detail-card-head">
            <strong>${escapeHtml(member.username || member.userId)}</strong>
            <button class="btn-ghost btn-sm" type="button" data-admin-path="/admin/users/${encodeURIComponent(member.userId)}">İstifadəçiyə bax</button>
          </div>
          <div class="admin-detail-row"><span class="muted small">İcazəli yollar</span><span>${adminDetailPathList(member.paths)}</span></div>
          <div class="admin-detail-row"><span class="muted small">Qadağan yollar</span><span>${adminDetailPathList(member.denyPaths)}</span></div>
        </div>`).join("")}</div>`
      : `<div class="empty-state-sm">Bu layihə üçün yol icazəsi qeydə alınmayıb.</div>`;
    sectionHtml = `<div class="card"><div class="overview-panel-head"><h2>Layihə icazələri</h2><button class="btn-ghost btn-sm" type="button" data-admin-route="projects">Layihələr bölməsində redaktə et</button></div>
      <div class="settings-note">Bu detal səhifəsi real icazələri read-only göstərir. Dəyişikliklər üçün Layihələr bölməsindəki icazə formasından istifadə edin.</div>${permissionCards}</div>`;
  } else {
    sectionHtml = `<div class="overview-grid">
      <div class="card"><div class="overview-panel-head"><h2>Üzvlər</h2><button class="btn-ghost btn-sm" type="button" data-admin-path="${basePath}/members">Bütün üzvlər</button></div>${renderAdminProjectMembers(view, { compact: true })}</div>
      <div class="card"><div class="overview-panel-head"><h2>İcazə xülasəsi</h2><button class="btn-ghost btn-sm" type="button" data-admin-path="${basePath}/permissions">İcazələrə bax</button></div>
        <div class="system-kv"><span>İcazəli yol qaydaları</span><span>${escapeHtml(String(view.totalPathCount))}</span></div>
        <div class="system-kv"><span>Qadağan yol qaydaları</span><span>${escapeHtml(String(view.totalDenyCount))}</span></div>
        <div class="system-kv"><span>Üzv sayı</span><span>${escapeHtml(String(view.memberCount))}</span></div>
      </div>
    </div>`;
  }
  root.innerHTML = `<div class="admin-detail-content">
    <div class="kpi-strip">${kpis}</div>
    ${nav}
    ${headerCard}
    ${sectionHtml}
  </div>`;
}

function renderAdminEmergency(data) {
  const state = data?.state || data || {};
  const box = $("#emergency-status");
  if (!box) return;
  const counts = state.acp?.counts || {};
  box.textContent = `Lockdown: ${state.lockdown ? "aktiv" : "deaktiv"} · İş sahəsi: ${state.workspaceFrozen ? "dondurulub" : "açıq"} · GitHub push: ${state.githubPushDisabled ? "söndürülüb" : "aktiv"} · AI çıxışı: ${state.aiAccessDisabled ? "söndürülüb" : "aktiv"} · ACP runtime: ${counts.total ?? 0} · Aktiv sessiya: ${state.activeSessions ?? 0} · Dayandırılmış istifadəçi: ${state.suspendedUsers ?? 0}`;
  box.classList.toggle("error", Boolean(state.lockdown));
}

async function loadAdminEmergency() {
  const data = await api("/api/emergency/status");
  renderAdminEmergency(data);
}

async function runEmergencyAction(action) {
  if (action === "lockdown" && !window.confirm("Lockdown rejimi aktivləşdirilsin? Bütün sessiyalar (cari admin sessiyasından başqa) ləğv ediləcək.")) return;
  const box = $("#emergency-status");
  if (box) {
    box.textContent = "Əməliyyat icra olunur…";
    box.classList.remove("error");
  }
  try {
    const data = await api(`/api/emergency/${action}`, { method: "POST", body: "{}" });
    renderAdminEmergency(data.state || data);
    toast("Fövqəladə əməliyyat icra olundu");
  } catch (err) {
    if (box) {
      box.textContent = err.message || "Fövqəladə əməliyyat uğursuz oldu";
      box.classList.add("error");
    }
  }
}

async function recoverEmergency() {
  const box = $("#emergency-status");
  const input = $("#emergency-recover-confirm");
  const confirmation = input?.value || "";
  if (confirmation.trim() !== "RECOVER") {
    if (box) {
      box.textContent = "Bərpa üçün RECOVER yazın";
      box.classList.add("error");
    }
    return;
  }
  try {
    const data = await api("/api/emergency/recover", { method: "POST", body: JSON.stringify({ confirmation: confirmation.trim() }) });
    if (input) input.value = "";
    renderAdminEmergency(data.state || data);
    toast("Fövqəladə vəziyyətdən bərpa edildi");
  } catch (err) {
    if (box) {
      box.textContent = err.message || "Bərpa uğursuz oldu";
      box.classList.add("error");
    }
  }
}

async function loadAdminUsers() {
  const users = await api("/api/users");
  adminUsersCache = Array.isArray(users) ? users : [];
  renderAdminUsers();
}

const adminUiState = {
  users: { q: "", role: "", status: "", sortKey: "username", sortDir: 1, page: 1, pageSize: 25 },
  projects: { q: "", page: 1, pageSize: 25 },
  changes: { q: "", status: "", page: 1, pageSize: 50 },
  audit: { q: "", action: "", limit: 200, page: 1, pageSize: 50 },
};

function sortArrow(state, key) {
  if (state.sortKey !== key) return "";
  return `<span class="sort-ind">${state.sortDir > 0 ? "▲" : "▼"}</span>`;
}

function paginate(list, state) {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / state.pageSize));
  if (state.page > pages) state.page = pages;
  if (state.page < 1) state.page = 1;
  const start = (state.page - 1) * state.pageSize;
  return { total, pages, items: list.slice(start, start + state.pageSize), start };
}

function paginationHtml(state, total, pages) {
  if (pages <= 1) return `<div class="pagination"><span>${total} element</span></div>`;
  return `<div class="pagination">
    <span>${total} element · page ${state.page} of ${pages}</span>
    <button class="btn-ghost btn-sm" type="button" data-page-dir="-1" ${state.page <= 1 ? "disabled" : ""}>Əvvəlki</button>
    <button class="btn-ghost btn-sm" type="button" data-page-dir="1" ${state.page >= pages ? "disabled" : ""}>Növbəti</button>
  </div>`;
}

function renderAdminUsers() {
  const st = adminUiState.users;
  const q = st.q.trim().toLowerCase();
  let list = adminUsersCache.filter((u) => {
    if (q && !String(u.username || "").toLowerCase().includes(q)) return false;
    if (st.role && u.role !== st.role) return false;
    if (st.status === "active" && !u.active) return false;
    if (st.status === "inactive" && u.active) return false;
    return true;
  });
  list = [...list].sort((a, b) => {
    const key = st.sortKey;
    const av = key === "createdAt" ? a.createdAt || 0 : String(a[key] ?? "").toLowerCase();
    const bv = key === "createdAt" ? b.createdAt || 0 : String(b[key] ?? "").toLowerCase();
    if (av < bv) return -1 * st.sortDir;
    if (av > bv) return 1 * st.sortDir;
    return 0;
  });
  const pg = paginate(list, st);
  const countEl = $("#admin-users-count");
  if (countEl) countEl.textContent = `${pg.total} / ${adminUsersCache.length} istifadəçi`;
  if (!adminUsersCache.length) {
    el.adminUsers.innerHTML = `<div class="muted small">Hələ istifadəçi yoxdur.</div>`;
    return;
  }
  if (!list.length) {
    el.adminUsers.innerHTML = `<div class="empty-state-sm">Cari filtrlərə uyğun istifadəçi yoxdur.</div>`;
    return;
  }
  el.adminUsers.innerHTML =
    `<div class="admin-row" style="border-bottom:1px solid var(--line);padding:4px 10px;color:var(--faint);font-size:11px">
      <div class="row" style="gap:14px">
        <button class="btn-ghost btn-sm" type="button" data-user-sort="username" style="border:0;padding:0">İstifadəçi${sortArrow(st, "username")}</button>
        <button class="btn-ghost btn-sm" type="button" data-user-sort="role" style="border:0;padding:0">Rol${sortArrow(st, "role")}</button>
        <button class="btn-ghost btn-sm" type="button" data-user-sort="active" style="border:0;padding:0">Status${sortArrow(st, "active")}</button>
        <button class="btn-ghost btn-sm" type="button" data-user-sort="createdAt" style="border:0;padding:0">Yaradıldı${sortArrow(st, "createdAt")}</button>
      </div>
      <span>Əməliyyatlar</span>
    </div>` +
    pg.items
    .map((u) => {
      const isSelf = authState.user && authState.user.id === u.id;
      return `<div class="admin-row" data-user-id="${escapeHtml(u.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(u.username)}${isSelf ? ` <span class="muted small">(siz)</span>` : ""}</span>
          <span class="badge badge-${escapeHtml(u.role)}">${escapeHtml(roleLabel(u.role))}</span>
          <span class="badge ${u.active ? "badge-active" : "badge-inactive"}">${u.active ? "aktiv" : "deaktiv"}</span>
          ${u.mfaEnabled ? `<span class="badge badge-ok" title="MFA aktivdir">MFA</span>` : ""}
          ${u.lastLoginAt ? `<span class="muted small">son giriş ${escapeHtml(formatTimestamp(u.lastLoginAt))}</span>` : ""}
          <span class="muted small">yaradıldı ${escapeHtml(formatTimestamp(u.createdAt))}</span>
          ${u.aiMonthlyTokenLimit ? `<span class="muted small">token limiti ${escapeHtml(formatNumber(u.aiMonthlyTokenLimit))}</span>` : ""}
          ${u.aiMonthlyCostLimit ? `<span class="muted small">xərc limiti $${escapeHtml(String(u.aiMonthlyCostLimit))}</span>` : ""}
        </div>
        <div class="admin-row-actions">
          <button class="btn-ghost btn-sm" type="button" data-admin-path="/admin/users/${encodeURIComponent(u.id)}">Detallar</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="role">${u.role === "admin" ? "Tərtibatçı et" : "Admin et"}</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="active">${u.active ? "Deaktiv et" : "Aktivləşdir"}</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="password">Şifrəni sıfırla</button>
          <button class="btn-ghost btn-sm" type="button" data-user-action="mfa" ${u.mfaEnabled ? "" : "disabled"} title="MFA qeydiyyatını sıfırla">MFA-nı sıfırla</button>
          <button class="btn-ghost btn-sm danger" type="button" data-user-action="delete" ${isSelf ? "disabled" : ""}>Sil</button>
        </div>
      </div>`;
    })
    .join("") + paginationHtml(st, pg.total, pg.pages);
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
      toast("Rol yeniləndi");
    } else if (action === "active") {
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ active: !user.active }) });
      toast(user.active ? "İstifadəçi deaktiv edildi" : "İstifadəçi aktivləşdirildi");
    } else if (action === "password") {
      const password = window.prompt(`${user.username} üçün yeni şifrə (minimum 10 simvol):`);
      if (!password) return;
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ password }) });
      toast("Şifrə yeniləndi");
    } else if (action === "delete") {
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("İstifadəçi silindi");
    } else if (action === "mfa") {
      await api(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ resetMfa: true }) });
      toast("İstifadəçi üçün MFA sıfırlandı");
    }
    await loadAdminUsers();
    if (adminProjectsCache.length) populatePermissionUserSelect();
  } catch (err) {
    toast(err.message || "Əməliyyat alınmadı", true);
  }
}

async function createAdminUser() {
  const username = el.newUserUsername.value.trim();
  const password = el.newUserPassword.value;
  const role = el.newUserRole.value || "developer";
  if (!username || !password) {
    toast("İstifadəçi adı və şifrə daxil edin", true);
    return;
  }
  if (!/^[A-Za-z0-9._-]{2,64}$/.test(username)) {
    toast("İstifadəçi adı 2–64 simvol olmalıdır: hərf, rəqəm, nöqtə, alt xətt və ya defis", true);
    return;
  }
  if (password.length < 10) {
    toast("Şifrə ən azı 10 simvol olmalıdır", true);
    return;
  }
  try {
    await api("/api/users", { method: "POST", body: JSON.stringify({ username, password, role }) });
    el.newUserUsername.value = "";
    el.newUserPassword.value = "";
    toast("İstifadəçi yaradıldı");
    await loadAdminUsers();
    if (adminProjectsCache.length) populatePermissionUserSelect();
  } catch (err) {
    toast(err.message || "İstifadəçi yaradılmadı", true);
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
  const st = adminUiState.projects;
  const q = st.q.trim().toLowerCase();
  const list = adminProjectsCache.filter((p) => {
    if (!q) return true;
    const label = `${p.name || ""} ${p.owner || ""}/${p.repo || ""} ${p.defaultBranch || ""}`.toLowerCase();
    return label.includes(q);
  });
  const pg = paginate(list, st);
  const countEl = $("#admin-projects-count");
  if (countEl) countEl.textContent = `${pg.total} / ${adminProjectsCache.length} layihə`;
  if (!adminProjectsCache.length) {
    el.adminProjects.innerHTML = `<div class="muted small">Hələ layihə yoxdur.</div>`;
    return;
  }
  if (!list.length) {
    el.adminProjects.innerHTML = `<div class="empty-state-sm">Filtrə uyğun layihə yoxdur.</div>`;
    return;
  }
  el.adminProjects.innerHTML = pg.items
    .map((p) => {
      const label = p.name || `${p.owner}/${p.repo}`;
      return `<div class="admin-row ${p.id === adminPermissionsProjectId ? "selected" : ""}" data-admin-project-id="${escapeHtml(p.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(label)}</span>
          <span class="admin-row-sub">${escapeHtml(`${p.owner}/${p.repo}`)} · ${escapeHtml(p.defaultBranch || "main")} · ${escapeHtml(String(p.baseSha || "baza yoxdur").slice(0, 10))}</span>
        </div>
        <div class="admin-row-actions">
          <button class="btn-ghost btn-sm" type="button" data-admin-path="/admin/projects/${encodeURIComponent(p.id)}">Detallar</button>
          <button class="btn-ghost btn-sm" type="button" data-project-action="permissions">İcazələr</button>
          <button class="btn-ghost btn-sm" type="button" data-project-action="sync">Sinxronlaşdır</button>
          <button class="btn-ghost btn-sm danger" type="button" data-project-action="delete">Sil</button>
        </div>
      </div>`;
    })
    .join("") + paginationHtml(st, pg.total, pg.pages);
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
      toast("Layihə sinxronlaşdırılır…");
      await api(`/api/projects/${encodeURIComponent(id)}/sync`, { method: "POST", body: "{}" });
      toast("Layihə sinxronlaşdırıldı");
      await loadAdminProjects();
      await loadProjects().catch(() => {});
    } else if (action === "delete") {
      await api(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Layihə silindi");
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
    toast(err.message || "Layihə əməliyyatı alınmadı", true);
  }
}

function populatePermissionProjectSelect() {
  if (!adminProjectsCache.length) {
    el.permissionProject.innerHTML = `<option value="">Layihə yoxdur</option>`;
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
    el.permissionUser.innerHTML = `<option value="">İstifadəçi yoxdur</option>`;
    el.permissionUser.disabled = true;
    el.permissionPaths.value = "";
    return;
  }
  el.permissionUser.disabled = false;
  el.permissionUser.innerHTML = adminUsersCache
    .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.username)} (${escapeHtml(roleLabel(u.role))})</option>`)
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
    el.permissionList.innerHTML = `<div class="muted small">Hələ yol icazəsi yoxdur.</div>`;
    return;
  }
  el.permissionList.innerHTML = adminPermissionsCache
    .map((p) => {
      const paths = Array.isArray(p.paths) ? p.paths : [];
      return `<div class="permission-row" data-permission-user-id="${escapeHtml(p.userId)}">
        <div class="permission-main">
          <span class="permission-user">${escapeHtml(p.username || p.userId)}</span>
          <span class="permission-paths">${paths.length ? paths.map((x) => escapeHtml(x)).join(", ") : "(yazıla bilən yol yoxdur)"}</span>
        </div>
        <button class="btn-ghost btn-sm danger" type="button" data-remove-permission-user="${escapeHtml(p.userId)}">Sil</button>
      </div>`;
    })
    .join("");
}

async function savePermissions() {
  const projectId = adminPermissionsProjectId;
  const userId = el.permissionUser.value;
  if (!projectId) {
    toast("Əvvəlcə layihə seçin", true);
    return;
  }
  if (!userId) {
    toast("Əvvəlcə istifadəçi seçin", true);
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
    toast("İcazələr yadda saxlanıldı");
    await loadAdminPermissions();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "İcazələr yadda saxlanılmadı", true);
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
    toast("İcazə silindi");
    await loadAdminPermissions();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "İcazə silinmədi", true);
  }
}

async function createAdminProject() {
  const repoUrl = el.newProjectRepo.value.trim();
  const name = el.newProjectName.value.trim();
  if (!repoUrl) {
    toast("Repozitoriya daxil edin (owner/repo)", true);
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
    toast("Layihə əlavə edildi");
    await loadAdminProjects();
    await loadProjects().catch(() => {});
  } catch (err) {
    toast(err.message || "Layihə əlavə edilmədi", true);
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
    el.changeDetail.innerHTML = `<div class="muted small">Rəy üçün dəyişiklik sorğusu seçin.</div>`;
    updateChangeActionButtons(null);
  }
}

function renderAdminChanges() {
  const st = adminUiState.changes;
  const q = st.q.trim().toLowerCase();
  const list = adminChangesCache.filter((cr) => {
    if (st.status && cr.status !== st.status) return false;
    if (!q) return true;
    const hay = `${cr.message || ""} ${cr.username || ""} ${cr.status || ""} ${projectLabel(cr.projectId)} ${(cr.files || []).map((f) => f.path).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
  const pg = paginate(list, st);
  const countEl = $("#admin-changes-count");
  if (countEl) countEl.textContent = `${pg.total} / ${adminChangesCache.length} dəyişiklik sorğusu`;
  if (!adminChangesCache.length) {
    el.adminChanges.innerHTML = `<div class="muted small">Dəyişiklik sorğusu yoxdur.</div>`;
    return;
  }
  if (!list.length) {
    el.adminChanges.innerHTML = `<div class="empty-state-sm">Cari filtrlərə uyğun dəyişiklik sorğusu yoxdur.</div>`;
    return;
  }
  el.adminChanges.innerHTML = pg.items
    .map((cr) => {
      const files = Array.isArray(cr.files) ? cr.files : [];
      return `<button type="button" class="admin-row admin-row-btn ${cr.id === selectedChangeId ? "selected" : ""}" data-change-id="${escapeHtml(cr.id)}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(cr.message || "(mesaj yoxdur)")}</span>
          <span class="badge badge-${escapeHtml(cr.status)}">${escapeHtml(crStatusLabel(cr.status))}</span>
          ${cr.prMerged ? `<span class="badge badge-ok">birləşdirildi</span>` : cr.prState ? `<span class="badge badge-info">PR ${escapeHtml(statusLabel(cr.prState))}</span>` : ""}
        </div>
        <div class="admin-row-sub">${escapeHtml(cr.username || "")} · ${escapeHtml(projectLabel(cr.projectId))} · ${files.length} fayl · +${cr.additions || 0} −${cr.deletions || 0} · ${escapeHtml(formatTimestamp(cr.updatedAt || cr.createdAt))}</div>
      </button>`;
    })
    .join("") + paginationHtml(st, pg.total, pg.pages);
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
    el.changeDetail.innerHTML = `<div class="ws-status error">${escapeHtml(err.message || "Dəyişiklik sorğusu yüklənmədi")}</div>`;
    updateChangeActionButtons(null);
  }
}

function validationStatusLabel(status) {
  const map = { passed: "Keçdi", failed: "Uğursuz", warning: "Xəbərdarlıq", skipped: "Atlandı" };
  return map[String(status || "")] || "Naməlum";
}
function validationStatusBadge(status) {
  if (status === "passed") return "ok";
  if (status === "failed") return "err";
  if (status === "warning") return "warn";
  return "info";
}
function validationCheckLabel(check) {
  const map = {
    snapshot_integrity: "Snapshot bütövlüyü",
    base_commit: "Baza commit yoxlaması",
    path_permission: "Yol icazələri",
    file_size: "Fayl ölçüsü",
    protected_files: "Qorunan fayllar",
    secret_scanning: "Sirr taraması",
    static_analysis: "Statik analiz",
    dependency_analysis: "Asılılıq analizi",
    unit_tests: "Unit testlər",
    integration_tests: "İnteqrasiya testləri",
    build_verification: "Build yoxlaması",
    review_readiness: "Rəyə hazırlıq",
  };
  return map[String(check?.id || "")] || "Yoxlama";
}
function validationSecretRuleLabel(rule) {
  const map = {
    private_key: "şəxsi açar",
    aws_access_key: "AWS açarı",
    github_token: "GitHub tokeni",
    slack_token: "Slack tokeni",
    openai_key: "OpenAI açarı",
    google_api_key: "Google API açarı",
  };
  return map[String(rule || "")] || "sirr";
}
function renderValidationSummary(validation) {
  if (!validation || typeof validation !== "object") return "";
  const checks = Array.isArray(validation.checks) ? validation.checks : [];
  if (!checks.length) return "";
  const summary = validation.summary || {};
  const items = checks
    .map((check) => {
      const findingHtml = Array.isArray(check.findings) && check.findings.length
        ? `<div class="muted small">${check.findings.slice(0, 10).map((f) => `${escapeHtml(f.path)}:${escapeHtml(f.line)} (${escapeHtml(validationSecretRuleLabel(f.rule))})`).join(" · ")}</div>`
        : "";
      return `<li class="validation-check"><span class="badge badge-${validationStatusBadge(check.status)}">${escapeHtml(validationStatusLabel(check.status))}</span> <span class="validation-check-label">${escapeHtml(validationCheckLabel(check))}</span>${findingHtml}</li>`;
    })
    .join("");
  const reportHash = String(validation.reportHash || "");
  return `<div class="validation-summary">
    <div class="row-wrap">
      <strong>Yoxlama:</strong>
      <span class="badge badge-${validation.ready ? "ok" : "err"}">${validation.ready ? "Rəyə hazırdır" : "Bloklanıb"}</span>
      <span class="muted small">${Number(summary.passed) || 0} keçdi · ${Number(summary.failed) || 0} uğursuz · ${Number(summary.warning) || 0} xəbərdarlıq · ${Number(summary.skipped) || 0} atlandı</span>
      ${reportHash ? `<code class="validation-hash" title="Hesabat hash-i">${escapeHtml(reportHash.slice(0, 12))}</code>` : ""}
    </div>
    <details class="validation-details"><summary>Yoxlama addımları (${checks.length})</summary><ul class="validation-list">${items}</ul></details>
  </div>`;
}

function renderChangeDetail(detail) {
  const files = Array.isArray(detail.files) ? detail.files : [];
  const pushed = detail.pushed;
  const pushedHtml = pushed
    ? `<div class="change-pushed">Göndərilən budaq <code>${escapeHtml(pushed.branch || "")}</code> · commit <code>${escapeHtml(String(pushed.commitSha || "").slice(0, 12))}</code>${pushed.prUrl ? ` · <a href="${escapeHtml(pushed.prUrl)}" target="_blank" rel="noopener noreferrer">Pull request${detail.prNumber ? ` #${escapeHtml(detail.prNumber)}` : ""}</a>` : ""}${detail.prMerged ? " · <span class=\"badge badge-ok\">birləşdirildi</span>" : detail.prState ? ` · <span class="badge badge-info">PR ${escapeHtml(statusLabel(detail.prState))}</span>` : ""}</div>`
    : "";
  const errHtml = detail.pushError ? `<div class="ws-status error">Göndərmə xətası: ${escapeHtml(detail.pushError)}</div>` : "";
  const reviewHtml = detail.reviewComment
    ? `<div class="change-review-note"><strong>Rəy şərhi:</strong> ${escapeHtml(detail.reviewComment)}</div>`
    : "";
  const validationHtml = renderValidationSummary(detail.validation);
  const reviewMeta = `${detail.reviewedBy ? `Rəy verən: ${escapeHtml(detail.reviewedBy)}` : ""}${detail.reviewedAt ? ` · ${escapeHtml(formatTimestamp(detail.reviewedAt))}` : ""}`;
  const filesHtml = files.length
    ? files
        .map(
          (f) => `<div class="change-detail-file">
            <div class="change-detail-file-head"><span class="badge badge-${escapeHtml(f.status)}">${escapeHtml(fileStatusLabel(f.status))}</span> <span class="cf-path">${escapeHtml(f.path)}</span> <span class="cf-stats">${f.binary ? "binar" : `+${f.additions || 0} −${f.deletions || 0}`}</span></div>
            ${f.binary ? `<div class="muted small" style="padding:6px 10px">Binar fayl</div>` : renderPatchHtml(f.patch)}
          </div>`
        )
        .join("")
    : `<div class="muted small">Bu dəyişiklik sorğusunda fayl yoxdur.</div>`;
  el.changeDetail.innerHTML = `
    <div class="change-detail-head">
      <div class="admin-row-main">
        <span class="admin-row-title">${escapeHtml(detail.message || "(mesaj yoxdur)")}</span>
        <span class="badge badge-${escapeHtml(detail.status)}">${escapeHtml(crStatusLabel(detail.status))}</span>
      </div>
      <div class="admin-row-sub">${escapeHtml(detail.id)} · müəllif: ${escapeHtml(detail.username || "")} · ${escapeHtml(projectLabel(detail.projectId))} · ${escapeHtml(formatTimestamp(detail.createdAt))}</div>
      <div class="admin-row-sub">Baza commit: <code>${escapeHtml(String(detail.baseSha || "naməlum").slice(0, 12))}</code>${reviewMeta ? ` · ${reviewMeta}` : ""}</div>
    </div>
    ${pushedHtml}${errHtml}${reviewHtml}${validationHtml}
    <div class="change-detail-stats muted small">${files.length} fayl · +${detail.additions || 0} −${detail.deletions || 0}</div>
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
      toast("Dəyişiklik sorğusu təsdiqləndi");
      setChangeActionStatus("Təsdiqləndi. Göndərməyə hazırdır.");
    } else if (action === "reject") {
      await api(`/api/change-requests/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        body: JSON.stringify(comment ? { comment } : {}),
      });
      toast("Dəyişiklik sorğusu rədd edildi");
      setChangeActionStatus("Rədd edildi.");
    } else if (action === "push") {
      setChangeActionStatus("GitHub-a göndərilir…");
      try {
        const data = await api(`/api/change-requests/${encodeURIComponent(id)}/push`, { method: "POST", body: "{}" });
        const cr = data.changeRequest || data;
        const pushed = cr.pushed || (data.branch ? data : null);
        const link = pushed?.prUrl ? ` Pull request: ${pushed.prUrl}` : "";
        toast("GitHub-a göndərildi");
        setChangeActionStatus(`Göndərildi${pushed?.branch ? `: ${pushed.branch} budağı` : ""}${pushed?.commitSha ? ` (${String(pushed.commitSha).slice(0, 12)})` : ""}.${link}`);
      } catch (err) {
        const cr = err.data?.changeRequest;
        const conflicts = err.data?.conflicts;
        let msg = err.message || "Göndərmə alınmadı";
        if (Array.isArray(conflicts) && conflicts.length) msg += `: ${conflicts.join(", ")}`;
        if (cr?.pushError && !msg.includes(cr.pushError)) msg += ` (${cr.pushError})`;
        toast(msg, true);
        setChangeActionStatus(msg, true);
      }
    }
    await loadAdminChanges();
  } catch (err) {
    toast(err.message || "Əməliyyat alınmadı", true);
    setChangeActionStatus(err.message || "Əməliyyat alınmadı", true);
    await loadAdminChanges().catch(() => {});
  } finally {
    updateChangeActionButtons(currentChangeDetail);
  }
}

function auditChainReasonLabel(reason) {
  const map = {
    invalid_entry: "yanlış qeyd",
    invalid_sequence: "yanlış ardıcıllıq",
    invalid_hash: "yanlış hash",
    invalid_prev_hash: "yanlış əvvəlki hash",
    hash_mismatch: "hash uyğun deyil",
    prev_hash_mismatch: "əvvəlki hash uyğun deyil",
    sequence_gap: "ardıcıllıq boşluğu",
  };
  return map[String(reason || "")] || "naməlum səbəb";
}

function auditAnchorReasonLabel(reason) {
  const map = {
    audit_chain_invalid: "audit zənciri yanlışdır",
    chain_rollback: "zəncir checkpoint-dən geridədir",
    checkpoint_entry_missing: "checkpoint qeydi tapılmadı",
    checkpoint_head_mismatch: "checkpoint baş hash-i uyğun deyil",
    checkpoint_mac_invalid: "checkpoint imzası yanlışdır",
    checkpoint_sequence_invalid: "checkpoint ardıcıllığı yanlışdır",
    checkpoint_file_invalid: "anchor faylı yanlışdır",
  };
  return map[String(reason || "")] || "naməlum səbəb";
}

async function verifyAdminAuditChain() {
  const status = $("#admin-audit-verify-status");
  const btn = $("#admin-audit-verify-btn");
  if (status) {
    status.textContent = "Yoxlanılır…";
    status.classList.remove("error");
  }
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/audit/verify");
    if (!status) return;
    const cp = data?.checkpoint;
    let anchorText = "";
    let anchorBad = false;
    if (cp) {
      if (!cp.configured) anchorText = " · anchor konfiqurasiya edilməyib";
      else if (!cp.ok) {
        anchorText = ` · anchor pozulub: ${auditAnchorReasonLabel(cp.reason)}`;
        anchorBad = true;
      } else if (!cp.anchored) anchorText = " · anchor yaradılmayıb";
      else {
        const ahead = cp.chainAheadBy > 0 ? ` (+${cp.chainAheadBy} yeni qeyd)` : "";
        anchorText = ` · anchor seq ${cp.latest.seq}${ahead}`;
      }
    }
    if (data?.ok) {
      status.textContent = `Zəncir doğrudur: ${data.length} qeyd, seq ${data.firstSeq ?? "—"}–${data.headSeq ?? "—"}, baş hash ${String(data.headHash || "").slice(0, 12)}${anchorText}`;
      status.classList.toggle("error", anchorBad);
    } else {
      status.textContent = `Zəncir pozulub: ${auditChainReasonLabel(data?.reason)} (${data?.entryId || "qeyd"})${anchorText}`;
      status.classList.add("error");
    }
  } catch (err) {
    if (status) {
      status.textContent = err.message || "Audit zənciri yoxlanılmadı";
      status.classList.add("error");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function createAdminAuditCheckpoint() {
  const status = $("#admin-audit-verify-status");
  const btn = $("#admin-audit-checkpoint-btn");
  if (status) {
    status.textContent = "Anchor yaradılır…";
    status.classList.remove("error");
  }
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/audit/checkpoint", { method: "POST", body: "{}" });
    if (status) {
      status.textContent = data.appended
        ? `Anchor yaradıldı: seq ${data.checkpoint.seq}, baş hash ${String(data.checkpoint.headHash || "").slice(0, 12)} (${data.count} checkpoint)`
        : `Anchor aktualdır: seq ${data.checkpoint.seq}, baş hash ${String(data.checkpoint.headHash || "").slice(0, 12)}`;
      status.classList.remove("error");
    }
  } catch (err) {
    if (status) {
      status.textContent = err.message || "Anchor yaradılmadı";
      status.classList.add("error");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function loadAdminAudit() {
  const st = adminUiState.audit;
  const params = new URLSearchParams();
  params.set("limit", String(st.limit || 200));
  if (st.action.trim()) params.set("action", st.action.trim());
  if (st.q.trim()) params.set("q", st.q.trim());
  const data = await api(`/api/audit?${params.toString()}`);
  const list = Array.isArray(data) ? data : Array.isArray(data?.entries) ? data.entries : Array.isArray(data?.audit) ? data.audit : [];
  const pg = paginate(list, st);
  const countEl = $("#admin-audit-count");
  if (countEl) countEl.textContent = `${pg.total} qeyd`;
  if (!list.length) {
    el.adminAudit.innerHTML = `<div class="muted small">${st.q || st.action ? "Cari filtrlərə uyğun audit qeydi yoxdur." : "Hələ audit qeydi yoxdur."}</div>`;
    return;
  }
  el.adminAudit.innerHTML = pg.items
    .map((e) => {
      const detail = typeof e.detail === "string" ? e.detail : e.detail ? JSON.stringify(e.detail) : "";
      const bits = [e.projectId, e.targetId, detail].filter(Boolean).join(" · ");
      return `<div class="audit-row">
        <span class="audit-time">${escapeHtml(formatTimestamp(e.at))}</span>
        <span class="badge badge-audit">${escapeHtml(auditActionLabel(e.action || ""))}</span>
        <span class="audit-actor">${escapeHtml(e.actorUsername || "")}</span>
        <span class="audit-detail">${escapeHtml(bits)}</span>
      </div>`;
    })
    .join("") + paginationHtml(st, pg.total, pg.pages);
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
  el.workspaceLabel.textContent = path || "İş sahəsi yoxdur";
  el.workspaceLabel.title = path ? `İş sahəsi: ${path}` : "İş sahəsini aç";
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
    el.workspaceRoots.innerHTML = `<span class="muted small">Qısayol yoxdur.</span>`;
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
    el.workspaceRecent.innerHTML = `<div class="muted small">Hələ son iş sahəsi yoxdur.</div>`;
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
  el.workspaceDirsCount.textContent = dirs.length ? `${dirs.length} qovluq` : "";
  if (!dirs.length) {
    el.workspaceDirs.innerHTML = `<div class="ws-empty muted small">Burada alt qovluq yoxdur.</div>`;
    return;
  }
  const folderSvg = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>`;
  el.workspaceDirs.innerHTML = dirs
    .map(
      (d) =>
        `<button class="ws-dir" type="button" data-ws-path="${escapeHtml(d.path)}" title="${escapeHtml(d.path)}">${folderSvg}<span class="ws-dir-name">${escapeHtml(d.name)}</span>${d.hidden ? `<span class="ws-hidden-tag">gizli</span>` : ""}</button>`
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
    const message = err.message || "Qovluq açılmadı";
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
    el.workspaceOpenBtn.textContent = "Qovluğu aç";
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
  el.workspaceOpenBtn.textContent = "Qovluğu aç";
  setLocalStatus("");
  if (!wsCloneBusy) {
    setCloneProgressHtml(`<span class="muted small">Klonlama davam etmir.</span>`);
  }
  el.workspaceModal.classList.remove("hidden");
  setWorkspaceTab(wsCloneBusy ? "clone" : "local");
  try {
    const data = await api("/api/workspaces");
    applyWorkspaceInfo(data);
  } catch (err) {
    toast(err.message || "İş sahələri yüklənmədi", true);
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
    el.workspaceOpenBtn.textContent = "Qovluğu aç";
  }
}

function adoptOpenedSession(data, { toastMessage } = {}) {
  const meta = data.meta || {
    id: data.sessionId,
    title: `Sessiya ${String(data.sessionId || "").slice(-6)}`,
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
    const message = "Əvvəlcə qovluq seçin.";
    if (wsModalOpen) setLocalStatus(message, true);
    toast(message, true);
    return false;
  }
  if (wsOpenBusy) return false;
  wsOpenBusy = true;
  el.workspaceOpenBtn.disabled = true;
  if (wsModalOpen) setLocalStatus(`Açılır: ${target}…`);
  try {
    const data = await api("/api/workspaces/open", { method: "POST", body: JSON.stringify({ path: target }) });
    const where = data.meta?.cwd || data.workspace || target;
    adoptOpenedSession(data, { toastMessage: successToast || `Açıldı: ${where}` });
    closeWorkspaceModal();
    refreshWorkspaceInfoInBackground();
    return true;
  } catch (err) {
    const message = err.message || "Qovluq açılmadı";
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
      setLocalStatus("Əvvəlcə qovluq seçin.", true);
      return;
    }
    el.workspaceParent.value = chosen;
    el.workspaceParent.dataset.edited = "1";
    wsBrowserMode = "open";
    el.workspaceOpenBtn.textContent = "Qovluğu aç";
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
    toast("Göstəriləcək iş sahəsi yoxdur", true);
    return;
  }
  try {
    await api("/api/workspaces/reveal", { method: "POST", body: JSON.stringify({ path }) });
    toast("Fayl menecerində açıldı");
  } catch (err) {
    toast(err.message || "İş sahəsi göstərilmədi", true);
  }
}

async function cloneWorkspace() {
  if (wsCloneBusy) return;
  const repo = el.workspaceRepo.value.trim();
  const branch = el.workspaceBranch.value.trim();
  const parentDir = el.workspaceParent.value.trim();
  if (!repo) {
    const message = "GitHub repozitoriyası daxil edin (owner/repo).";
    setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true }));
    toast(message, true);
    el.workspaceRepo.focus();
    return;
  }
  wsCloneBusy = true;
  const originalLabel = el.workspaceCloneBtn.textContent;
  el.workspaceCloneBtn.disabled = true;
  el.workspaceCloneBtn.textContent = "Klonlanır…";
  setCloneProgressHtml(cloneProgressMarkup({ label: "Klonlama hazırlanır…" }));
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
      const message = translateServerError(data.error || "Qovluq artıq mövcuddur");
      const cwd = data.cwd || "";
      const actions = cwd
        ? `<div class="ws-progress-actions"><button class="btn-primary btn-sm" type="button" data-ws-open-existing="${escapeHtml(cwd)}">Mövcud qovluğu aç</button></div>`
        : "";
      setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true, actions }));
      toast(message, true);
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(translateServerError(data.error || `Klonlama alınmadı (HTTP ${res.status})`));
    }
    if (!res.body) throw new Error("Bu brauzer streaming-i dəstəkləmir.");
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
        setCloneProgressHtml(cloneProgressMarkup({ label: `Yüklənir ${who}${ref}…`, pct: 0 }));
      } else if (msg.type === "progress") {
        if (msg.phase === "download") {
          const received = Number(msg.received) || 0;
          const total = msg.total != null ? Number(msg.total) : null;
          const pct = total && total > 0 ? Math.min(100, (received / total) * 100) : null;
          const detail =
            total && total > 0
              ? `${formatBytes(received)} / ${formatBytes(total)} (${Math.round(pct)}%)`
              : `${formatBytes(received)} yükləndi`;
          setCloneProgressHtml(cloneProgressMarkup({ label: `Yüklənir… ${detail}`, pct }));
        } else if (msg.phase === "extract") {
          const current = Number(msg.current) || 0;
          const total = Number(msg.total) || 0;
          const pct = total > 0 ? Math.min(100, (current / total) * 100) : null;
          const detail = total > 0 ? `${current} / ${total} fayl` : `${current} fayl`;
          setCloneProgressHtml(cloneProgressMarkup({ label: `Çıxarılır… ${detail}`, pct }));
        }
      } else if (msg.type === "done") {
        doneMsg = msg;
      } else if (msg.type === "error") {
        streamError = new Error(translateServerError(msg.error || "Klonlama alınmadı"));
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
    if (!doneMsg) throw new Error("Klonlama tamamlanma mesajı olmadan bitdi.");
    const cwd = doneMsg.cwd;
    if (!cwd) throw new Error("Klonlama hədəf qovluğu qaytarmadı.");
    const files = Number(doneMsg.files) || 0;
    const who = doneMsg.repo || repo;
    setCloneProgressHtml(
      cloneProgressMarkup({ label: `${who} klonlandı (${files} fayl), hədəf: ${cwd}. Açılır…`, pct: 100 })
    );
    await openWorkspace(cwd, { successToast: `${who} klonlandı: ${cwd}` });
  } catch (err) {
    const message = err?.message || "Klonlama alınmadı";
    if (wsModalOpen) {
      setCloneProgressHtml(cloneProgressMarkup({ label: message, spinner: false, error: true }));
    }
    toast(message, true);
  } finally {
    wsCloneBusy = false;
    el.workspaceCloneBtn.disabled = false;
    el.workspaceCloneBtn.textContent = originalLabel || "Repozitoriyanı klonla";
  }
}

function setConnection(kind) {
  el.connDot.className = `dot ${kind === "ok" ? "dot-ok" : kind === "off" ? "dot-off" : "dot-pending"}`;
  el.connText.textContent = kind === "ok" ? "runtime qoşulub" : kind === "off" ? "runtime oflayn" : "qoşulur…";
  const pill = $("#topbar-conn");
  if (pill) {
    pill.className = `conn-pill ${kind === "ok" ? "ok" : kind === "off" ? "off" : "pending"}`;
    const label = $("#topbar-conn-label");
    if (label) label.textContent = kind === "ok" ? "qoşulub" : kind === "off" ? "oflayn" : "qoşulur";
  }
  const sbDot = $("#sb-conn-dot");
  if (sbDot) sbDot.className = `sb-dot ${kind === "ok" ? "ok" : kind === "off" ? "off" : "pending"}`;
  const sbText = $("#sb-conn-text");
  if (sbText) sbText.textContent = kind === "ok" ? "qoşulub" : kind === "off" ? "runtime oflayn" : "qoşulur";
}

async function createSession() {
  if (creatingSession) return;
  if (isDeveloper()) {
    if (!activeProjectId) {
      toast("Əvvəlcə layihə seçin", true);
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
        title: `Sessiya ${String(data.sessionId || "").slice(-6)}`,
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
      toast(err.message || "Sessiya yaradılmadı", true);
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
    const meta = data.meta || { id: data.sessionId, title: `Sessiya ${data.sessionId.slice(-6)}`, cwd: "", createdAt: Date.now(), updatedAt: Date.now() };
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
    toast(err.message || "Sessiya yaradılmadı", true);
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
    const meta = data.meta || metaSessions.find((m) => m.id === id) || { id, title: `Sessiya ${id.slice(-6)}`, cwd: "", createdAt: Date.now(), updatedAt: Date.now() };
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
    restoreDraft(id);
  } catch (err) {
    if (!silent) toast(err.message || "Sessiya yüklənmədi", true);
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
    restoreDraft(id);
    return;
  }
  activeId = id;
  saveActive();
  renderSessionList();
  await loadSession(id);
  restoreDraft(id);
}

async function sendPrompt() {
  const s = activeSession();
  if (!s || s.busy) return;
  if (creatingSession) {
    toast("Sessiya yaradılır…");
    return;
  }
  const text = el.prompt.value.trim();
  if (!text) return;
  el.prompt.value = "";
  clearDraft(s.id);
  autoResize();
  hideCommandMenu();
  s.items.push({ id: nextItemId++, type: "user", text, live: false, ts: Date.now() });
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
    const budget = err.status === 402;
    const msg = budget
      ? `${err.message || "AI istifadə büdcəsi aşıldı"}${err.data?.reason ? ` (${budgetReasonLabel(err.data.reason)} büdcəsi)` : ""}. Təfərrüat üçün İstifadə bölməsinə baxın.`
      : err.message || String(err);
    s.items.push({ id: nextItemId++, type: "error", title: budget ? "AI istifadə büdcəsi aşıldı" : "Göndərmə alınmadı", text: msg, live: false });
    renderTopbar();
    renderSessionList();
    scheduleSync();
    toast(msg, true);
  }
}

async function cancelTurn() {
  const s = activeSession();
  if (!s || !s.busy) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(s.id)}/cancel`, { method: "POST", body: "{}" });
    toast("Dayandırılır…");
  } catch (err) {
    toast(err.message || "Ləğv etmək alınmadı", true);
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
    toast(err.message || "Tənzimləmə yenilənmədi", true);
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
    toast("Sessiya budaqlandı");
  } catch (err) {
    toast(err.message || "Budaqlama alınmadı", true);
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
    toast(err.message || "Sessiya unudulmadı", true);
  }
}

function exportTranscript() {
  const s = activeSession();
  if (!s) return;
  const lines = [`# ${s.title || "Sessiya"}`, "", `- Sessiya: \`${s.id}\``, `- İş sahəsi: \`${s.cwd || ""}\``, ""];
  for (const item of s.items) {
    if (item.type === "user") lines.push("## İstifadəçi", "", item.text, "");
    else if (item.type === "assistant") lines.push("## Assistant", "", item.text, "");
    else if (item.type === "thought") lines.push("<details><summary>Düşünmə</summary>", "", item.text, "", "</details>", "");
    else if (item.type === "tool") {
      const { output, error } = toolOutput(item);
      lines.push(`### Alət: ${item.title} (${statusLabel(item.status)})`, "");
      if (item.rawInput !== undefined) lines.push("```json", JSON.stringify(item.rawInput, null, 2), "```", "");
      if (output) lines.push("```text", output, "```", "");
      if (error) lines.push("Xəta:", "```text", error, "```", "");
    } else if (item.type === "error") lines.push(`> **${item.title || "Xəta"}**: ${item.text}`, "");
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
  clearTimeout(connectEvents._retryTimer);
  connectEvents._failures = connectEvents._failures || 0;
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
    connectEvents._failures = 0;
    setConnection("ok");
  };
  es.onerror = () => {
    if (eventSource !== es) return;
    connected = false;
    connectEvents._failures = (connectEvents._failures || 0) + 1;
    setConnection("pending");
    if (es.readyState === 2) {
      const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(4, connectEvents._failures - 1)));
      clearTimeout(connectEvents._retryTimer);
      connectEvents._retryTimer = setTimeout(() => {
        if (window.__aetherLoggedOut) return;
        if (eventSource === es || eventSource === null) connectEvents();
      }, delay);
    }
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
        s.items.push({ id: nextItemId++, type: "notice", text: `Növbə bitdi: ${s.stopReason}`, live: false });
      } else if (s.stopReason === "cancelled") {
        s.items.push({ id: nextItemId++, type: "notice", text: "Növbə ləğv edildi", live: false });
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
      s.items.push({ id: nextItemId++, type: "error", title: "Növbə uğursuz oldu", text: msg.message || "Naməlum xəta", live: false });
      if (msg.sessionId === activeId) {
        renderTopbar();
        renderSessionList();
        scheduleSync();
        toast(msg.message || "Növbə uğursuz oldu", true);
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
      toast("jcode runtime-dan çıxdı. Aether serverini yenidən başladın.", true);
      break;
    }
    case "notification": {
      onNotificationEvent(msg.notification || msg.payload || msg);
      break;
    }
    case "change_request_updated": {
      onChangeRequestUpdated(msg.changeRequestId || msg.changeRequest?.id || "");
      break;
    }
    case "task_updated": {
      onTaskUpdatedEvent(msg);
      break;
    }
    case "events_reset": {
      refreshState().catch(() => {});
      loadChangeRequestSummary().catch(() => {});
      loadNotifications().catch(() => {});
      refreshChangesIfOpen();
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
  menuItems = filterRuntimeCommands(s.commands || [], { isAdmin: isAdmin() }).filter((c) =>
    c.name.toLowerCase().startsWith(prefix),
  );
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
  const THEMES = ["aether-dark", "aether-light", "midnight", "graphite", "emerald", "nord", "high-contrast"];
  if (theme === "dark") theme = "aether-dark";
  if (theme === "light") theme = "aether-light";
  if (!THEMES.includes(theme)) theme = "aether-dark";
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("aether-theme", theme);
  } catch {
    /* ignore */
  }
  const labels = {
    "aether-dark": "Aether Dark",
    "aether-light": "Aether Light",
    midnight: "Gecə yarısı",
    graphite: "Qrafit",
    emerald: "Zümrüd",
    nord: "Nord",
    "high-contrast": "Yüksək Kontrast",
  };
  if (el.themeLabel) el.themeLabel.textContent = labels[theme] || theme;
  const top = $("#theme-select-top");
  if (top && top.value !== theme) top.value = theme;
  const sel = $("#settings-theme");
  if (sel && sel.value !== theme) sel.value = theme;
  if (!settingsState.applying) persistPreference({ theme });
}

function setAccent(name) {
  const ACCENTS = ["iris", "aurora", "emerald", "mint", "amber", "ember", "rose", "violet", "cyan"];
  if (!ACCENTS.includes(name)) name = "iris";
  document.documentElement.dataset.accent = name;
  try {
    localStorage.setItem("aether-accent", name);
  } catch {
    /* ignore */
  }
  for (const sw of el.accentRow.querySelectorAll(".swatch")) {
    sw.classList.toggle("active", sw.dataset.accent === name);
    sw.setAttribute("aria-pressed", sw.dataset.accent === name ? "true" : "false");
  }
  const sel = $("#settings-accent");
  if (sel && sel.value !== name) sel.value = name;
  if (!settingsState.applying) persistPreference({ accent: name });
}

function setPanelHidden(hidden) {
  layout.setInspectorHidden(hidden);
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
    el.workspaceOpenBtn.textContent = "Qovluğu aç";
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
  el.workspaceOpenBtn.textContent = "Bu qovluqdan istifadə et";
  setWorkspaceTab("local", { keepPickMode: true });
  setLocalStatus("Klonlama hədəfi üçün qovluğa keçin və “Bu qovluqdan istifadə et” düyməsini basın.");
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
  changesCollapsed = false;
  for (const item of el.changesFiles.querySelectorAll("[data-change-path]")) {
    item.classList.toggle("active", item.dataset.changePath === changesSelectedPath);
  }
  renderSelectedChangeDiff();
});
$("#changes-filter")?.addEventListener("input", (event) => {
  changesFilter = event.target.value || "";
  renderChanges();
});
$("#changes-collapse-all")?.addEventListener("click", () => {
  changesSelectedPath = null;
  changesCollapsed = true;
  renderChanges();
});
el.submitBtn.addEventListener("click", () => submitChanges());
el.submitMessage.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  submitChanges();
});

el.adminClose.addEventListener("click", () => closeAdminModal());
el.adminModal.addEventListener("click", (event) => {
  if (event.target === el.adminModal) {
    closeAdminModal();
    return;
  }
  const routeBtn = event.target.closest("[data-admin-route]");
  if (routeBtn) setAdminTab(routeBtn.dataset.adminRoute).catch(() => {});
  const pathBtn = event.target.closest("[data-admin-path]");
  if (pathBtn) navigateAdminPath(pathBtn.dataset.adminPath);
});
el.adminTabOverview.addEventListener("click", () => setAdminTab("overview"));
el.adminTabUsers.addEventListener("click", () => setAdminTab("users"));
el.adminTabProjects.addEventListener("click", () => setAdminTab("projects"));
el.adminTabChanges.addEventListener("click", () => setAdminTab("changes"));
el.adminTabAudit.addEventListener("click", () => setAdminTab("audit"));
el.adminPrimaryAction?.addEventListener("click", () => runAdminPrimaryAction());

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
    toast(err.message || "İcazələr yüklənmədi", true);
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
    toast(err.message || "Dəyişiklik sorğusu yüklənmədi", true);
  }
});
el.changeApproveBtn.addEventListener("click", () => runChangeAction("approve"));
el.changeRejectBtn.addEventListener("click", () => runChangeAction("reject"));
el.changePushBtn.addEventListener("click", () => runChangeAction("push"));

el.attachSession.addEventListener("click", async () => {
  const id = window.prompt("Əlavə etmək üçün jcode sessiya ID-sini yapışdırın:");
  if (!id) return;
  const trimmed = id.trim();
  if (!trimmed) return;
  await loadSession(trimmed);
});

el.sessionList.addEventListener("click", (event) => {
  const pin = event.target.closest("[data-pin-id]");
  if (pin) {
    event.stopPropagation();
    const pins = readPins();
    const id = pin.dataset.pinId;
    if (pins.has(id)) pins.delete(id);
    else pins.add(id);
    writePins(pins);
    renderSessionList();
    return;
  }
  const rename = event.target.closest("[data-rename-id]");
  if (rename) {
    event.stopPropagation();
    const id = rename.dataset.renameId;
    const meta = metaSessions.find((m) => m.id === id);
    if (!meta) return;
    const next = window.prompt("Sessiyanı adlandır", meta.title || "");
    if (next === null) return;
    const title = next.trim();
    if (!title) return;
    meta.title = title;
    const s = sessions.get(id);
    if (s) s.title = title;
    try {
      const map = JSON.parse(localStorage.getItem("aether-session-titles") || "{}");
      map[id] = title;
      localStorage.setItem("aether-session-titles", JSON.stringify(map));
    } catch {
      /* ignore */
    }
    renderSessionList();
    if (id === activeId) renderTopbar();
    return;
  }
  const fork = event.target.closest("[data-fork-id]");
  if (fork) {
    event.stopPropagation();
    const id = fork.dataset.forkId;
    if (id !== activeId) switchSession(id).then(() => forkSession()).catch(() => {});
    else forkSession();
    return;
  }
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
  const s = activeSession();
  if (s) saveDraft(s.id, el.prompt.value);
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
      copyBtn.textContent = "Kopyalandı";
      setTimeout(() => (copyBtn.textContent = "Kopyala"), 1200);
    } catch {
      toast("Mübadilə buferi əlçatan deyil", true);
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

el.messages.addEventListener("click", async (event) => {
  const copyTool = event.target.closest("[data-copy-tool]");
  if (copyTool) {
    const pre = copyTool.closest("div")?.parentElement?.querySelector(".tool-pre") || copyTool.closest("div")?.querySelector(".tool-pre");
    const text = pre?.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      copyTool.textContent = "Kopyalandı";
      setTimeout(() => (copyTool.textContent = "Kopyala"), 1200);
    } catch {
      toast("Mübadilə buferi əlçatan deyil", true);
    }
    return;
  }
  const copyMsg = event.target.closest("[data-copy-msg]");
  if (copyMsg) {
    const msg = copyMsg.closest(".msg");
    const text = msg?.querySelector(".md")?.textContent || msg?.querySelector(".bubble-user")?.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      copyMsg.textContent = "Kopyalandı";
      setTimeout(() => (copyMsg.textContent = "Kopyala"), 1200);
    } catch {
      toast("Mübadilə buferi əlçatan deyil", true);
    }
  }
});

el.modelSelect.addEventListener("change", () => changeConfig("model", el.modelSelect.value));
el.effortSelect.addEventListener("change", () => changeConfig("reasoning_effort", el.effortSelect.value));
el.presetRow?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-model]");
  if (!btn) return;
  changeConfig("model", btn.dataset.model);
});

el.themeToggle.addEventListener("click", () => {
  const current = document.documentElement.dataset.theme || "aether-dark";
  const isLight = current === "aether-light" || current === "light";
  setTheme(isLight ? "aether-dark" : "aether-light");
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
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    togglePalette();
  } else if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    focusComposer();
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
  window.__aetherLoggedOut = false;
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
    toast("Aether serverinə çatmaq mümkün olmadı", true);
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
  await initFeatureData();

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
  startAppRouter();
}

async function boot() {
  setTheme(readLocal("aether-theme", "aether-dark"));
  setAccent(readLocal("aether-accent", "iris"));
  setPanelHidden(readLocal("aether-panel-hidden", "0") === "1");
  initFeatureUi();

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
    authState.system = status.system || null;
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

// ===========================================================================
// Option C feature layer: shell/navigation, settings, notifications, palette,
// global search, overview, files/editor, changes view, tasks, usage, terminal,
// and extended admin views.
// ===========================================================================

const ui = {
  sessionSearch: $("#session-search"),
  jumpLatest: $("#jump-latest"),
  settingsModal: $("#settings-modal"),
  settingsClose: $("#settings-close"),
  paletteOverlay: $("#palette-overlay"),
  paletteInput: $("#palette-input"),
  paletteList: $("#palette-list"),
  searchInput: $("#global-search-input"),
  searchResults: $("#global-search-results"),
  notifBadge: $("#notif-badge"),
  mobileBackdrop: $("#mobile-backdrop"),
  filesRoot: $("#files-root"),
  filesProjectSelect: $("#files-project-select"),
  tasksRoot: $("#tasks-root"),
  usageRoot: $("#usage-root"),
  changesViewRoot: $("#changes-view-root"),
  overviewRoot: $("#overview-root"),
  notificationsRoot: $("#notifications-root"),
  terminalRoot: $("#terminal-root"),
  terminalStatus: $("#terminal-status"),
};
if (ui.sessionSearch) el.sessionSearch = ui.sessionSearch;

const THEME_LABELS = {
  "aether-dark": "Aether Dark",
  "aether-light": "Aether Light",
  midnight: "Gecə yarısı",
  graphite: "Qrafit",
  emerald: "Zümrüd",
  nord: "Nord",
  "high-contrast": "Yüksək Kontrast",
};
const VIEW_NAMES = ["chat", "overview", "files", "changes", "tasks", "usage", "terminal", "notifications"];
const VIEW_LABELS = { chat: "Söhbət", overview: "İcmal", files: "Fayllar", changes: "Dəyişikliklər", tasks: "Tapşırıqlar", usage: "İstifadə", terminal: "Terminal", notifications: "Bildirişlər" };
function viewLabel(v) { return VIEW_LABELS[v] || v; }
let currentView = "chat";

// ---- Settings (server persisted via /api/settings) -------------------------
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
const settingsState = { loaded: false, ready: false, data: { ...SETTINGS_DEFAULTS }, serverAvailable: true, error: "" };
let settingsSaveTimer = null;

function setSettingsSaveState(text) {
  const node = $("#settings-save-state");
  if (node) node.textContent = text;
}

function applySettingsToDom() {
  const d = settingsState.data;
  settingsState.applying = true;
  try {
    setTheme(d.theme || "aether-dark");
    setAccent(d.accent || "iris");
  } finally {
    settingsState.applying = false;
  }
  document.documentElement.dataset.density = d.density || "comfortable";
  const fs = Math.max(11, Math.min(18, Number(d.fontSize) || 13));
  document.documentElement.style.setProperty("--font-ui", `${fs}px`);
  document.documentElement.style.setProperty("--editor-font-size", `${fs}px`);
  layout.setWidth("sidebarWidth", d.sidebarWidth);
  layout.setWidth("inspectorWidth", d.inspectorWidth);
  document.documentElement.dataset.reduceMotion = d.reduceMotion ? "1" : "0";
  const ta = $("#editor-textarea");
  if (ta) ta.classList.toggle("wrap", Boolean(d.wordWrap));
}

function syncSettingsControls() {
  const d = settingsState.data;
  const setVal = (id, val) => {
    const n = $(id);
    if (n && "value" in n) n.value = val;
  };
  const setCheck = (id, val) => {
    const n = $(id);
    if (n) n.checked = Boolean(val);
  };
  setVal("#settings-theme", d.theme || "aether-dark");
  setVal("#settings-accent", d.accent || "iris");
  setVal("#settings-density", d.density || "comfortable");
  setVal("#settings-font-size", d.fontSize || 13);
  setVal("#settings-sidebar-width", d.sidebarWidth || 264);
  setVal("#settings-inspector-width", d.inspectorWidth || 312);
  setVal("#settings-bottom-height", d.bottomPanelHeight || 220);
  setCheck("#settings-word-wrap", d.wordWrap);
  setCheck("#settings-reduce-motion", d.reduceMotion);
  setCheck("#settings-desktop-notif", d.notificationsDesktop);
  const themeTop = $("#theme-select-top");
  if (themeTop) themeTop.value = d.theme || "aether-dark";
  if (typeof Notification !== "undefined") {
    const perm = $("#settings-notif-perm");
    if (perm) perm.textContent = `Brauzer icazəsi: ${Notification.permission}. Masaüstü bildirişləri yalnız Aether bu brauzerdə açıq olduqda göstərilir.`;
  }
}

function persistPreference(patch) {
  if (!patch || typeof patch !== "object") return;
  Object.assign(settingsState.data, patch);
  applySettingsToDom();
  syncSettingsControls();
  if (!settingsState.ready) return;
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    saveSettings().catch(() => {});
  }, 350);
}

async function saveSettings() {
  try {
    const data = await api("/api/settings", { method: "PUT", body: JSON.stringify(settingsState.data) });
    if (data && data.settings && typeof data.settings === "object") {
      const merged = { ...settingsState.data };
      for (const key of Object.keys(SETTINGS_DEFAULTS)) {
        if (data.settings[key] !== undefined) merged[key] = data.settings[key];
      }
      settingsState.data = merged;
      applySettingsToDom();
      syncSettingsControls();
    }
    settingsState.serverAvailable = true;
    setSettingsSaveState("Yadda saxlanıldı");
  } catch (err) {
    settingsState.serverAvailable = false;
    setSettingsSaveState("Serverdə yadda saxlama alınmadı, tərcihlər bu brauzerdə lokal saxlanıldı");
  }
}

async function loadSettings() {
  try {
    const data = await api("/api/settings");
    const s = data && data.settings ? data.settings : {};
    settingsState.data = { ...SETTINGS_DEFAULTS, ...s };
    settingsState.serverAvailable = true;
    settingsState.error = "";
  } catch (err) {
    settingsState.serverAvailable = false;
    settingsState.error = err.message || "Tənzimləmələr xidməti əlçatan deyil";
    // keep local defaults; do not invent server values
  }
  settingsState.loaded = true;
  applySettingsToDom();
  syncSettingsControls();
  settingsState.ready = true;
  setSettingsSaveState(settingsState.serverAvailable ? "" : "Tənzimləmələr xidməti əlçatan deyil, lokal tərcihlər istifadə olunur");
  updateSettingsAccountUi();
}

function updateSettingsAccountUi() {
  const user = authState.user;
  const acc = $("#settings-account-text");
  if (acc) {
    acc.textContent = user ? `${user.username} · ${roleLabel(user.role)}${isMultiUser() ? "" : " (lokal rejim)"}` : "Daxil olunmayıb";
  }
  const mfaStatus = $("#settings-mfa-status");
  const setupBtn = $("#mfa-setup-btn");
  const disableBox = $("#mfa-disable-box");
  const enabled = Boolean(user?.mfaEnabled);
  if (mfaStatus) {
    mfaStatus.textContent = !isMultiUser()
      ? "Lokal (tək istifadəçili) rejimdə əlçatan deyil."
      : enabled
        ? `Bu hesab üçün aktivdir. Qalan bərpa kodları: ${Number.isFinite(user?.mfaRecoveryCodesRemaining) ? user.mfaRecoveryCodesRemaining : 0}.`
        : "Aktiv deyil. İkiaddımlı giriş üçün TOTP doğrulama proqramı əlavə edin.";
  }
  if (setupBtn) setupBtn.classList.toggle("hidden", enabled || !isMultiUser());
  if (disableBox) disableBox.classList.toggle("hidden", !enabled);
  if (setupBtn && !isMultiUser()) setupBtn.disabled = true;
  const passwordStatus = $("#settings-password-status");
  const passwordBox = $("#password-change-box");
  if (passwordStatus) {
    passwordStatus.textContent = isMultiUser()
      ? "Cari şifrənizi və yeni şifrəni daxil edin."
      : "Lokal (tək istifadəçili) rejimdə əlçatan deyil.";
  }
  if (passwordBox) passwordBox.classList.toggle("hidden", !isMultiUser());
}

function openSettingsModal(tab) {
  const modal = ui.settingsModal;
  if (!modal) return;
  openModalFocus(modal, $("#settings-close") || modal);
  modal.classList.remove("hidden");
  syncSettingsControls();
  updateSettingsAccountUi();
  setSettingsTab(tab || "appearance");
  clearMfaMessages();
}

function closeSettingsModal() {
  const modal = ui.settingsModal;
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  restoreModalFocus();
}

function setSettingsTab(tab) {
  const tabSafe = ["appearance", "layout", "editor", "notifications", "shortcuts", "account"].includes(tab) ? tab : "appearance";
  document.querySelectorAll(".settings-nav [data-settings-tab]").forEach((b) => b.classList.toggle("active", b.dataset.settingsTab === tabSafe));
  document.querySelectorAll(".settings-section").forEach((s) => s.classList.toggle("active", s.id === `settings-section-${tabSafe}`));
}

function clearMfaMessages() {
  const ok = $("#settings-mfa-success");
  const err = $("#settings-mfa-error");
  if (ok) { ok.textContent = ""; ok.classList.add("hidden"); }
  if (err) { err.textContent = ""; err.classList.add("hidden"); }
}

function showMfaMessage(text, isError) {
  const ok = $("#settings-mfa-success");
  const err = $("#settings-mfa-error");
  if (isError) {
    if (ok) { ok.textContent = ""; ok.classList.add("hidden"); }
    if (err) { err.textContent = text; err.classList.remove("hidden"); }
  } else {
    if (err) { err.textContent = ""; err.classList.add("hidden"); }
    if (ok) { ok.textContent = text; ok.classList.remove("hidden"); }
  }
}

let pendingMfaSecret = "";
function clearRecoveryCodePanel() {
  const box = $("#mfa-recovery-box");
  const list = $("#mfa-recovery-codes");
  if (box) box.classList.add("hidden");
  if (list) list.textContent = "";
}

async function startMfaSetup() {
  clearMfaMessages();
  clearRecoveryCodePanel();
  try {
    const data = await api("/api/auth/mfa/setup", { method: "POST", body: "{}" });
    pendingMfaSecret = data.secret || "";
    const box = $("#mfa-setup-box");
    if (box) box.classList.remove("hidden");
    const sec = $("#mfa-secret");
    if (sec) sec.textContent = data.secret || "";
    const uri = $("#mfa-uri");
    if (uri) uri.textContent = data.otpauthUri || "";
    const code = $("#mfa-code");
    if (code) { code.value = ""; code.focus(); }
  } catch (err) {
    showMfaMessage(err.status === 404 ? "MFA quraşdırma xidməti bu serverdə hələ əlçatan deyil." : err.message || "MFA quraşdırması başladılmadı", true);
  }
}

async function enableMfa() {
  clearMfaMessages();
  const code = ($("#mfa-code")?.value || "").trim();
  if (!/^\d{6}$/.test(code)) {
    showMfaMessage("Doğrulama proqramınızdakı 6 rəqəmli kodu daxil edin.", true);
    return;
  }
  const btn = $("#mfa-enable-btn");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/auth/mfa/enable", { method: "POST", body: JSON.stringify({ secret: pendingMfaSecret, code }) });
    if (data.user) authState.user = data.user;
    pendingMfaSecret = "";
    $("#mfa-setup-box")?.classList.add("hidden");
    const recoveryBox = $("#mfa-recovery-box");
    const recoveryList = $("#mfa-recovery-codes");
    if (Array.isArray(data.recoveryCodes) && data.recoveryCodes.length && recoveryBox && recoveryList) {
      recoveryList.textContent = data.recoveryCodes.join("\n");
      recoveryBox.classList.remove("hidden");
    } else {
      clearRecoveryCodePanel();
    }
    showMfaMessage("MFA aktivləşdirildi. Bərpa kodlarını təhlükəsiz yerdə saxlayın.", false);
    updateSettingsAccountUi();
    toast("İki addımlı doğrulama aktivləşdirildi");
  } catch (err) {
    showMfaMessage(err.message || "MFA aktivləşdirilmədi", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function disableMfa() {
  clearMfaMessages();
  const password = $("#mfa-disable-password")?.value || "";
  const code = ($("#mfa-disable-code")?.value || "").trim();
  if (!password || !/^\d{6}$/.test(code)) {
    showMfaMessage("Cari şifrənizi və 6 rəqəmli kodu daxil edin.", true);
    return;
  }
  const btn = $("#mfa-disable-btn");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/auth/mfa/disable", { method: "POST", body: JSON.stringify({ password, code }) });
    if (data.user) authState.user = data.user;
    const p = $("#mfa-disable-password");
    const c = $("#mfa-disable-code");
    if (p) p.value = "";
    if (c) c.value = "";
    clearRecoveryCodePanel();
    showMfaMessage("Bu hesab üçün MFA deaktiv edildi.", false);
    updateSettingsAccountUi();
    toast("İki addımlı doğrulama deaktiv edildi");
  } catch (err) {
    showMfaMessage(err.message || "MFA deaktiv edilmədi", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function regenerateMfaRecoveryCodes() {
  clearMfaMessages();
  const password = $("#mfa-disable-password")?.value || "";
  const code = ($("#mfa-disable-code")?.value || "").trim();
  if (!password || !/^\d{6}$/.test(code)) {
    showMfaMessage("Cari şifrənizi və 6 rəqəmli kodu daxil edin.", true);
    return;
  }
  const btn = $("#mfa-regenerate-btn");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/auth/mfa/recovery-codes/regenerate", { method: "POST", body: JSON.stringify({ password, code }) });
    if (data.user) authState.user = data.user;
    const recoveryBox = $("#mfa-recovery-box");
    const recoveryList = $("#mfa-recovery-codes");
    if (Array.isArray(data.recoveryCodes) && data.recoveryCodes.length && recoveryBox && recoveryList) {
      recoveryList.textContent = data.recoveryCodes.join("\n");
      recoveryBox.classList.remove("hidden");
    }
    const p = $("#mfa-disable-password");
    const c = $("#mfa-disable-code");
    if (p) p.value = "";
    if (c) c.value = "";
    showMfaMessage("Bərpa kodları yeniləndi. Köhnə kodlar etibarsızdır.", false);
    updateSettingsAccountUi();
    toast("Bərpa kodları yeniləndi");
  } catch (err) {
    showMfaMessage(err.message || "Bərpa kodları yenilənmədi", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function clearPasswordMessages() {
  const ok = $("#settings-password-success");
  const err = $("#settings-password-error");
  if (ok) { ok.textContent = ""; ok.classList.add("hidden"); }
  if (err) { err.textContent = ""; err.classList.add("hidden"); }
}

function showPasswordMessage(text, isError) {
  const ok = $("#settings-password-success");
  const err = $("#settings-password-error");
  if (isError) {
    if (ok) { ok.textContent = ""; ok.classList.add("hidden"); }
    if (err) { err.textContent = text; err.classList.remove("hidden"); }
  } else {
    if (err) { err.textContent = ""; err.classList.add("hidden"); }
    if (ok) { ok.textContent = text; ok.classList.remove("hidden"); }
  }
}

async function changePassword() {
  clearPasswordMessages();
  const currentPassword = $("#password-current")?.value || "";
  const newPassword = $("#password-new")?.value || "";
  const confirmPassword = $("#password-confirm")?.value || "";
  if (!currentPassword || newPassword.length < 10) {
    showPasswordMessage("Cari şifrənizi və ən azı 10 simvolluq yeni şifrəni daxil edin.", true);
    return;
  }
  if (newPassword !== confirmPassword) {
    showPasswordMessage("Yeni şifrə və təsdiq eyni deyil.", true);
    return;
  }
  if (newPassword === currentPassword) {
    showPasswordMessage("Yeni şifrə cari şifrədən fərqli olmalıdır.", true);
    return;
  }
  const btn = $("#password-change-btn");
  if (btn) btn.disabled = true;
  try {
    await api("/api/auth/password", { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) });
    for (const sel of ["#password-current", "#password-new", "#password-confirm"]) {
      const input = $(sel);
      if (input) input.value = "";
    }
    showPasswordMessage("Şifrə dəyişdirildi. Digər sessiyalar bağlandı və cari sessiya yeniləndi.", false);
    toast("Şifrə dəyişdirildi");
    if (typeof connectEvents === "function") connectEvents();
  } catch (err) {
    showPasswordMessage(err.message || "Şifrə dəyişdirilmədi", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---- Focus / modal helpers -------------------------------------------------
const modalFocusStack = [];
function openModalFocus(modal, focusTarget) {
  const prev = document.activeElement;
  modalFocusStack.push({ modal, prev });
  setTimeout(() => {
    try {
      (focusTarget || modal.querySelector("input, button, select, textarea, [tabindex]") || modal).focus();
    } catch {
      /* ignore */
    }
  }, 30);
}
function restoreModalFocus() {
  const entry = modalFocusStack.pop();
  if (entry?.prev && typeof entry.prev.focus === "function") {
    try { entry.prev.focus(); } catch { /* ignore */ }
  }
}
function topVisibleModal() {
  const order = ["#stepup-modal", "#palette-overlay", "#settings-modal", "#admin-modal", "#changes-modal", "#workspace-modal"];
  for (const sel of order) {
    const node = $(sel);
    if (node && !node.classList.contains("hidden")) return node;
  }
  return null;
}
function trapFocusKeydown(event) {
  if (event.key !== "Tab") return;
  const modal = topVisibleModal();
  if (!modal) return;
  const focusables = [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((n) => n.offsetParent !== null || n === document.activeElement);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey) {
    if (document.activeElement === first || !modal.contains(document.activeElement)) {
      event.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !modal.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
}

// ---- Chrome sync -----------------------------------------------------------
function deriveAgentActivity(s) {
  if (!s) return "boşda";
  if (s.busy) {
    const last = s.items[s.items.length - 1];
    if (last) {
      if (last.type === "notice" && /retry/i.test(last.title || "")) return "yenidən cəhd edilir…";
      if (last.type === "tool") {
        const st = last.status || "pending";
        if (st === "pending" || st === "in_progress") {
          const kind = String(last.kind || "tool").toLowerCase();
          if (kind.includes("read")) return "fayllar oxunur…";
          if (kind.includes("edit") || kind.includes("write")) return "fayllar redaktə olunur…";
          if (kind.includes("execute") || kind.includes("bash") || kind.includes("shell")) return "əmr icra olunur…";
          if (kind.includes("search")) return "axtarılır…";
          return "alət işləyir…";
        }
      }
      if (last.type === "thought" && last.live) return "düşünür…";
      if (last.type === "assistant" && last.live) return "yazılır…";
    }
    return "işlənir…";
  }
  if (s.stopReason === "cancelled") return "ləğv edildi";
  if (s.stopReason === "failure") return "uğursuz";
  return "boşda";
}

function updateJumpLatest() {
  const btn = ui.jumpLatest;
  if (!btn || !el.chat) return;
  const s = activeSession();
  const dist = el.chat.scrollHeight - el.chat.scrollTop - el.chat.clientHeight;
  const show = Boolean(s && s.items.length > 0 && dist > 180);
  btn.classList.toggle("hidden", !show);
}

function runningSessionCount() {
  let n = 0;
  for (const s of sessions.values()) if (s.busy) n++;
  return n;
}

function updateChrome() {
  const proj = projects.find((p) => p.id === activeProjectId) || null;
  const pname = $("#topbar-project-name");
  if (pname) pname.textContent = proj ? proj.name || `${proj.owner}/${proj.repo}` : "Layihə yoxdur";
  const sbtn = $("#topbar-session-btn");
  const s = activeSession();
  if (sbtn) sbtn.textContent = s && s.title ? `· ${s.title}` : "";
  const branch = $("#topbar-branch");
  if (branch) {
    if (proj && proj.defaultBranch) {
      branch.textContent = `⎇ ${proj.defaultBranch}`;
      branch.title = "Layihənin standart budağı";
      branch.classList.remove("hidden");
    } else {
      branch.classList.add("hidden");
    }
  }
  const agentCount = $("#agent-count");
  if (agentCount) {
    const n = runningSessionCount();
    agentCount.textContent = `${n} işləyir`;
    const chip = $("#agent-chip");
    if (chip) chip.classList.toggle("busy", n > 0);
  }
  const uname = authState.user?.username || "local";
  const tname = $("#topbar-username");
  if (tname) tname.textContent = uname;
  const tavatar = $("#topbar-avatar");
  if (tavatar) tavatar.textContent = uname.slice(0, 1).toUpperCase();
  const sbw = $("#sb-workspace");
  if (sbw) sbw.textContent = currentWorkspacePath() || "iş sahəsi yoxdur";
  const sbs = $("#sb-session");
  if (sbs) sbs.textContent = s ? `${s.id.slice(-10)}` : "";
  const adminNav = $("#admin-nav");
  if (adminNav) adminNav.classList.toggle("hidden", !isAdmin());
  const navNotif = $("#nav-notif-count");
  if (navNotif) {
    const n = notifState.unreadCount || 0;
    navNotif.textContent = n ? String(n) : "";
    navNotif.classList.toggle("hidden", !n);
  }
  const navReview = $("#nav-review-count");
  if (navReview) {
    const pending = (changesViewState.list || []).filter((c) => c.status === "pending").length;
    navReview.textContent = pending ? String(pending) : "";
    navReview.classList.toggle("hidden", !pending);
    navReview.classList.toggle("alert", pending > 0);
  }
  const navChanges = $("#nav-changes-count");
  if (navChanges) {
    const n = localDiffInfo.files || 0;
    navChanges.textContent = n ? String(n) : "";
    navChanges.classList.toggle("hidden", !n);
  }
  const banner = $("#overview-announcement");
  if (banner) {
    const msg = authState.system?.announcement || "";
    banner.textContent = msg;
    banner.classList.toggle("hidden", !msg);
  }
}

// ---- Drafts ----------------------------------------------------------------
function draftKey(id) { return `aether-draft:${id}`; }
function saveDraft(id, value) {
  if (!id) return;
  try {
    if (value) localStorage.setItem(draftKey(id), value);
    else localStorage.removeItem(draftKey(id));
  } catch { /* ignore */ }
}
function clearDraft(id) {
  if (!id) return;
  try { localStorage.removeItem(draftKey(id)); } catch { /* ignore */ }
}
function restoreDraft(id) {
  if (!id || !el.prompt) return;
  if (el.prompt.value.trim()) return;
  try {
    const draft = localStorage.getItem(draftKey(id));
    if (draft) {
      el.prompt.value = draft;
      autoResize();
    }
  } catch { /* ignore */ }
}

// ---- Navigation ------------------------------------------------------------
function closeMobileSidebar() {
  layout.closeMobileSidebar();
}
function switchView(name) {
  if (!VIEW_NAMES.includes(name)) name = "chat";
  currentView = name;
  for (const v of VIEW_NAMES) {
    const node = $(`#view-${v}`);
    if (node) node.classList.toggle("active", v === name);
  }
  document.querySelectorAll(".nav-item[data-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === name);
    if (b.dataset.view === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  closeMobileSidebar();
  try {
    if (name === "overview") renderOverview();
    else if (name === "files") ensureFilesLoaded();
    else if (name === "changes") loadChangesView();
    else if (name === "tasks") loadTasks();
    else if (name === "usage") loadUsage();
    else if (name === "notifications") loadNotifications();
    else if (name === "terminal") loadRuntimeStatus();
    else if (name === "chat") {
      syncMessages(true);
      scrollToBottom();
    }
  } catch { /* views handle their own errors */ }
}

function focusComposer() {
  switchView("chat");
  setTimeout(() => el.prompt?.focus(), 20);
}

// ---- Notifications ---------------------------------------------------------
const notifState = { list: [], unreadCount: 0, loading: false, error: "", loaded: false };
let notifLoadPromise = null;

async function loadNotifications() {
  notifState.loading = true;
  if (currentView === "notifications") renderNotifications();
  try {
    const data = await api("/api/notifications?limit=100");
    notifState.list = Array.isArray(data.notifications) ? data.notifications : [];
    notifState.unreadCount = Number(data.unreadCount) || notifState.list.filter((n) => !n.read).length;
    notifState.error = "";
    notifState.loaded = true;
  } catch (err) {
    notifState.error = err.status === 404 ? "Bildirişlər API-si bu serverdə hələ əlçatan deyil." : err.message || "Bildirişlər yüklənmədi";
    notifState.loaded = true;
  } finally {
    notifState.loading = false;
    updateNotifBadge();
    updateChrome();
    if (currentView === "notifications") renderNotifications();
  }
}

function updateNotifBadge() {
  const n = notifState.unreadCount || 0;
  if (ui.notifBadge) {
    ui.notifBadge.textContent = n > 99 ? "99+" : String(n);
    ui.notifBadge.classList.toggle("hidden", !n);
  }
  const nav = $("#nav-notif-count");
  if (nav) {
    nav.textContent = n ? String(n) : "";
    nav.classList.toggle("hidden", !n);
  }
}

function notifIcon(level) {
  if (level === "success") return "✓";
  if (level === "warning") return "!";
  if (level === "error") return "✕";
  return "i";
}

function renderNotifications() {
  const root = ui.notificationsRoot;
  if (!root) return;
  const head = `<div class="view-page-head">
    <div><h1>Bildirişlər</h1><p>İş sahəniz, rəylər, tapşırıqlar və təhlükəsizlik hadisələrindən real hadisələr.</p></div>
    <div class="row" style="margin-left:auto">
      <button id="notif-refresh-btn" class="btn-ghost btn-sm" type="button">Yenilə</button>
      <button id="notif-read-all-btn" class="btn-ghost btn-sm" type="button" ${notifState.unreadCount ? "" : "disabled"}>Hamısını oxundu işarələ</button>
    </div>
  </div>`;
  if (notifState.loading && !notifState.loaded) {
    root.innerHTML = head + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
    return;
  }
  if (notifState.error) {
    root.innerHTML = head + `<div class="unavailable-state"><div class="state-title">Bildirişlər əlçatan deyil</div><div>${escapeHtml(notifState.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-notif-retry="1">Yenidən cəhd et</button></div></div>`;
    return;
  }
  if (!notifState.list.length) {
    root.innerHTML = head + `<div class="empty-state-sm"><div class="state-title">Hələ bildiriş yoxdur</div>Rəy təsdiqləri, tapşırıq təyinatları, agent hadisələri və təhlükəsizlik xəbərdarlıqları burada görünəcək.</div>`;
    return;
  }
  const items = notifState.list.slice(0, 200).map((n) => {
    const level = ["success", "warning", "error", "info"].includes(n.level) ? n.level : "info";
    return `<div class="notif-item ${n.read ? "" : "unread"}" data-notif-id="${escapeHtml(n.id)}" role="button" tabindex="0">
      <span class="notif-icon ${level}" aria-hidden="true">${notifIcon(level)}</span>
      <div class="notif-body">
        <div class="notif-title">${escapeHtml(n.title || "Notification")}</div>
        ${n.body ? `<div class="notif-text">${escapeHtml(n.body)}</div>` : ""}
        <div class="notif-meta"><span>${escapeHtml(formatTimestamp(n.createdAt))}</span><span>${escapeHtml(notificationTypeLabel(n.type || ""))}</span>${n.link ? `<span>→ ${escapeHtml(n.link)}</span>` : ""}</div>
      </div>
      <div class="notif-actions">
        ${n.read ? "" : `<button class="btn-ghost btn-sm" type="button" data-notif-read="${escapeHtml(n.id)}">Oxundu işarələ</button>`}
      </div>
    </div>`;
  }).join("");
  root.innerHTML = head + `<div class="notif-list">${items}</div>`;
}

async function markNotificationRead(id) {
  const item = notifState.list.find((n) => n.id === id);
  if (!item || item.read) return;
  try {
    const data = await api(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "POST", body: "{}" });
    if (data.notification) Object.assign(item, data.notification);
    else item.read = true;
    notifState.unreadCount = Math.max(0, (notifState.unreadCount || 1) - 1);
    notifState.list = notifState.list.filter((n) => {
      if (n.id !== id) return true;
      return true;
    });
    updateNotifBadge();
    updateChrome();
    if (currentView === "notifications") renderNotifications();
  } catch (err) {
    toast(err.message || "Bildiriş oxundu işarələnmədi", true);
  }
}

async function markAllNotificationsRead() {
  if (!notifState.unreadCount) return;
  try {
    await api("/api/notifications/read-all", { method: "POST", body: "{}" });
    for (const n of notifState.list) n.read = true;
    notifState.unreadCount = 0;
    updateNotifBadge();
    updateChrome();
    if (currentView === "notifications") renderNotifications();
    toast("Bütün bildirişlər oxundu işarələndi");
  } catch (err) {
    toast(err.message || "Hamısını oxundu işarələmək alınmadı", true);
  }
}

function handleNotificationNavigation(link, id) {
  if (id) markNotificationRead(id).catch(() => {});
  if (!link) return;
  const l = String(link);
  if (l === "changes") {
    if (isAdmin()) { switchView("chat"); openAdminModal("changes"); }
    else switchView("changes");
  } else if (l === "tasks") switchView("tasks");
  else if (l === "usage") switchView("usage");
  else if (l.startsWith("review:")) {
    const crId = l.slice("review:".length);
    switchView("chat");
    if (isAdmin()) {
      openAdminModal("changes").then(() => {
        selectedChangeId = crId;
        renderAdminChanges();
        loadChangeDetail(crId).catch(() => {});
      }).catch(() => {});
    } else {
      selectedCrViewId = crId;
      switchView("changes");
    }
  } else if (l === "overview") switchView("overview");
  else if (l === "notifications") switchView("notifications");
  else if (l === "terminal") switchView("terminal");
  else if (l.startsWith("project:")) {
    const pid = l.slice("project:".length);
    switchView("chat");
    openProject(pid);
  }
}

function onNotificationEvent(n) {
  if (!n || !n.id) return;
  if (!notifState.list.some((x) => x.id === n.id)) {
    notifState.list.unshift(n);
    if (!n.read) notifState.unreadCount = (notifState.unreadCount || 0) + 1;
    updateNotifBadge();
    updateChrome();
    if (currentView === "notifications") renderNotifications();
    toast(`${n.title || "Bildiriş"}${n.body ? ` — ${n.body}` : ""}`, n.level === "error");
    if (settingsState.data.notificationsDesktop && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        new Notification(n.title || "Aether bildirişi", { body: n.body || "" });
      } catch { /* ignore */ }
    }
  }
}

function onChangeRequestUpdated() {
  if (currentView === "changes") loadChangesView();
  if (currentView === "overview") refreshOverviewIfVisible();
  if (adminOpen && adminTab === "changes") loadAdminChanges().catch(() => {});
  loadChangeRequestSummary();
}

function onTaskUpdatedEvent() {
  if (currentView === "tasks") loadTasks();
}

// ---- Change request summary (nav count + changes view) ---------------------
const changesViewState = { list: [], loading: false, error: "", loaded: false, selectedId: null, filter: "", status: "" };
let selectedCrViewId = null;
const localDiffInfo = { files: 0 };

async function loadChangeRequestSummary() {
  try {
    const list = await api("/api/change-requests");
    changesViewState.list = Array.isArray(list) ? list : [];
    changesViewState.loaded = true;
    changesViewState.error = "";
    updateChrome();
    if (currentView === "changes") renderChangesView();
  } catch (err) {
    changesViewState.error = err.message || "Dəyişiklik sorğuları yüklənmədi";
    changesViewState.loaded = true;
    if (currentView === "changes") renderChangesView();
  }
}

// ---- Global search ---------------------------------------------------------
const searchState = { q: "", results: [], index: -1, timer: null, sourcesLoaded: false, data: { changeRequests: [], tasks: [], users: [] } };

async function ensureSearchSources() {
  if (searchState.sourcesLoaded) return;
  const jobs = [
    api("/api/change-requests").then((list) => { searchState.data.changeRequests = Array.isArray(list) ? list : []; }).catch(() => {}),
    api("/api/tasks").then((list) => { searchState.data.tasks = Array.isArray(list) ? list : []; }).catch(() => {}),
  ];
  if (isAdmin()) jobs.push(api("/api/users").then((list) => { searchState.data.users = Array.isArray(list) ? list : []; }).catch(() => {}));
  await Promise.allSettled(jobs);
  searchState.sourcesLoaded = true;
}

function clearSearchResults() {
  if (ui.searchResults) ui.searchResults.classList.add("hidden");
  ui.searchResults && (ui.searchResults.innerHTML = "");
  searchState.results = [];
  searchState.index = -1;
}

function collectSearchResults(qRaw) {
  const q = qRaw.trim().toLowerCase();
  if (!q) return [];
  const results = [];
  const push = (group, label, sub, action) => results.push({ group, label, sub, action });
  for (const v of VIEW_NAMES) {
    const label = viewLabel(v);
    if (`${label} ${v} görünüşü aç`.toLowerCase().includes(q)) push("Görünüşlər", label, "Görünüşü aç", () => switchView(v));
  }
  if ("tənzimləmələr ayarlar settings".includes(q)) push("Görünüşlər", "Tənzimləmələr", "Tənzimləmələri aç", () => openSettingsModal());
  for (const m of metaSessions) {
    if (`${m.title || ""} ${m.id}`.toLowerCase().includes(q)) push("Sessiyalar", m.title || "Sessiya", m.id.slice(-10), () => { switchView("chat"); switchSession(m.id); });
  }
  for (const p of projects) {
    if (`${p.name || ""} ${p.owner || ""}/${p.repo || ""}`.toLowerCase().includes(q)) push("Layihələr", p.name || `${p.owner}/${p.repo}`, `${p.owner}/${p.repo}`, () => { openProject(p.id); switchView("chat"); });
  }
  for (const cr of searchState.data.changeRequests) {
    if (`${cr.message || ""} ${cr.status || ""} ${cr.username || ""}`.toLowerCase().includes(q)) {
      push("Dəyişiklik sorğuları", cr.message || "(mesaj yoxdur)", `${crStatusLabel(cr.status)} · ${cr.username || ""}`, () => {
        selectedCrViewId = cr.id;
        switchView("changes");
      });
    }
  }
  for (const t of searchState.data.tasks) {
    if (`${t.title || ""} ${t.status || ""} ${t.priority || ""}`.toLowerCase().includes(q)) {
      push("Tapşırıqlar", t.title || "Tapşırıq", `${statusLabel(t.status)} · ${priorityLabel(t.priority || "")}`, () => {
        selectedTaskId = t.id;
        switchView("tasks");
      });
    }
  }
  if (isAdmin()) {
    for (const u of searchState.data.users) {
      if (`${u.username || ""} ${u.role || ""}`.toLowerCase().includes(q)) {
        push("İstifadəçilər", u.username, `${roleLabel(u.role)}${u.active ? "" : " · deaktiv"}`, () => {
          adminUiState.users.q = u.username;
          switchView("chat");
          openAdminModal("users");
        });
      }
    }
  }
  return results.slice(0, 40);
}

function renderSearchResults() {
  const box = ui.searchResults;
  if (!box) return;
  const list = searchState.results;
  if (!searchState.q.trim()) {
    clearSearchResults();
    return;
  }
  if (!list.length) {
    box.innerHTML = `<div class="search-group-label">Nəticə yoxdur</div><div class="muted small" style="padding:6px 8px">“${escapeHtml(searchState.q)}” ilə heç nə uyğun gəlmir.</div>`;
    box.classList.remove("hidden");
    return;
  }
  let html = "";
  let lastGroup = "";
  list.forEach((r, i) => {
    if (r.group !== lastGroup) {
      html += `<div class="search-group-label">${escapeHtml(r.group)}</div>`;
      lastGroup = r.group;
    }
    html += `<button type="button" class="search-result ${i === searchState.index ? "selected" : ""}" data-search-index="${i}" role="option">
      <span class="truncate">${escapeHtml(r.label)}</span><span class="sr-sub">${escapeHtml(r.sub || "")}</span>
    </button>`;
  });
  box.innerHTML = html;
  box.classList.remove("hidden");
}

function onSearchInput() {
  searchState.q = ui.searchInput?.value || "";
  searchState.index = -1;
  clearTimeout(searchState.timer);
  searchState.timer = setTimeout(async () => {
    await ensureSearchSources();
    searchState.results = collectSearchResults(searchState.q);
    renderSearchResults();
  }, 180);
}

function runSearchResult(index) {
  const r = searchState.results[index];
  if (!r) return;
  clearSearchResults();
  if (ui.searchInput) {
    ui.searchInput.value = "";
    ui.searchInput.blur();
  }
  searchState.q = "";
  try { r.action(); } catch { /* ignore */ }
}

// ---- Command palette -------------------------------------------------------
const paletteState = { open: false, items: [], index: 0, query: "" };

function paletteRecentGet() {
  try {
    const arr = JSON.parse(localStorage.getItem("aether-palette-recent") || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function paletteRemember(id) {
  try {
    const arr = paletteRecentGet().filter((x) => x !== id);
    arr.unshift(id);
    localStorage.setItem("aether-palette-recent", JSON.stringify(arr.slice(0, 5)));
  } catch { /* ignore */ }
}

function buildPaletteCommands() {
  const cmds = [];
  const add = (id, group, label, sub, hint, run, visible = true) => {
    if (visible) cmds.push({ id, group, label, sub, hint, run });
  };
  add("new-session", "Əməliyyatlar", "Yeni sessiya", "Yeni agent sessiyası başlat", "Ctrl N", () => createSession());
  add("focus-composer", "Əməliyyatlar", "Yazma sahəsinə fokuslan", "Mesaj girişinə keç", "Alt K", () => focusComposer());
  add("open-settings", "Əməliyyatlar", "Tənzimləmələri aç", "Görünüş, düzüm, MFA", "", () => openSettingsModal());
  add("toggle-sidebar", "Düzüm", "Yan paneli aç/bağla", "Naviqasiyanı yığ və ya aç", "", () => { layout.toggleSidebarMode(); });
  add("toggle-inspector", "Düzüm", "İnspektoru aç/bağla", "Sağ paneli göstər və ya gizlət", "", () => layout.toggleInspector());
  add("toggle-focus-mode", "Düzüm", "Diqqəti yayındırmayan rejimi aç/bağla", "Söhbət ətrafındakı interfeysi gizlət", "", () => layout.toggleFocusMode());
  add("open-workspace", "Əməliyyatlar", "İş sahəsini aç…", "Lokal qovluq və ya klon", "", () => openWorkspaceModal(), isAdmin());
  add("workspace-changes", "Əməliyyatlar", "İş sahəsi dəyişiklikləri…", "Fərqi nəzərdən keçir və təqdim et", "", () => { if (activeProjectId) openChangesModal(); else toast("Əvvəlcə layihə seçin", true); }, Boolean(activeProjectId));
  add("open-admin", "İdarəetmə", "İdarəetmə panelini aç", "İstifadəçilər, layihələr, rəylər…", "", () => openAdminModal(), isAdmin());
  const adminPaletteTabs = { users: "İstifadəçilər", projects: "Layihələr", changes: "Rəylər", audit: "Audit", security: "Təhlükəsizlik", github: "GitHub", usage: "İstifadə", system: "Sistem", settings: "Sistem Tənzimləmələri", emergency: "Fövqəladə" };
  for (const tab of Object.keys(adminPaletteTabs)) {
    add(`admin-${tab}`, "İdarəetmə", `İdarəetmə · ${adminPaletteTabs[tab]}`, "İdarəetmə bölməsini aç", "", () => { openAdminModal(tab); }, isAdmin());
  }
  for (const v of VIEW_NAMES) {
    add(`view-${v}`, "Naviqasiya", viewLabel(v), "Görünüşü dəyiş", "", () => switchView(v));
  }
  for (const [theme, label] of Object.entries(THEME_LABELS)) {
    add(`theme-${theme}`, "Mövzu", `Mövzu: ${label}`, "Mövzunu dəyiş", "", () => { setTheme(theme); toast(`Mövzu: ${label}`); });
  }
  for (const m of [...metaSessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 30)) {
    add(`session-${m.id}`, "Sessiyalar", `Sessiyaya keç: ${m.title || "Sessiya"}`, m.id.slice(-10), "", () => { switchView("chat"); switchSession(m.id); });
  }
  for (const p of projects) {
    add(`project-${p.id}`, "Layihələr", `Layihəni aç: ${p.name || `${p.owner}/${p.repo}`}`, `${p.owner}/${p.repo}`, "", () => { openProject(p.id); switchView("chat"); });
  }
  const s = activeSession();
  for (const c of filterRuntimeCommands(s?.commands || [], { isAdmin: isAdmin() })) {
    add(`slash-${c.name}`, runtimeCommandGroup(c.name), `/${c.name}`, c.description || "Slash əmri əlavə et", "", () => { switchView("chat"); el.prompt.value = `/${c.name} `; autoResize(); el.prompt.focus(); });
  }
  return cmds;
}

function fuzzyScore(text, query) {
  const t = String(text).toLowerCase();
  const q = String(query).toLowerCase().trim();
  if (!q) return 1;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 800;
  if (t.includes(q)) return 500;
  // subsequence match
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    const idx = t.indexOf(ch, ti);
    if (idx === -1) return 0;
    score += idx === ti ? 2 : 1;
    ti = idx + 1;
  }
  return score;
}

function renderPalette() {
  const listEl = ui.paletteList;
  if (!listEl) return;
  const all = buildPaletteCommands();
  const q = paletteState.query;
  let items;
  if (!q.trim()) {
    const recent = paletteRecentGet();
    const recentItems = recent.map((id) => all.find((c) => c.id === id)).filter(Boolean).slice(0, 5);
    const rest = all.filter((c) => !recentItems.includes(c));
    items = [...recentItems.map((c) => ({ ...c, group: "Son istifadə edilənlər" })), ...rest];
  } else {
    items = all
      .map((c) => ({ ...c, _score: Math.max(fuzzyScore(c.label, q), fuzzyScore(`${c.group} ${c.label} ${c.sub || ""}`, q) * 0.6) }))
      .filter((c) => c._score > 0)
      .sort((a, b) => b._score - a._score);
  }
  paletteState.items = items;
  if (paletteState.index >= items.length) paletteState.index = Math.max(0, items.length - 1);
  if (!items.length) {
    listEl.innerHTML = `<div class="muted small" style="padding:14px 10px">“${escapeHtml(q)}” ilə uyğun əmr yoxdur.</div>`;
    return;
  }
  let html = "";
  let lastGroup = "";
  items.forEach((c, i) => {
    if (c.group !== lastGroup) {
      html += `<div class="palette-group-label">${escapeHtml(c.group)}</div>`;
      lastGroup = c.group;
    }
    html += `<button type="button" class="palette-item ${i === paletteState.index ? "selected" : ""}" data-palette-index="${i}" role="option" aria-selected="${i === paletteState.index}">
      <span class="pi-label">${escapeHtml(c.label)}</span>
      ${c.sub ? `<span class="pi-sub">${escapeHtml(c.sub)}</span>` : ""}
      ${c.hint ? `<kbd class="pi-key">${escapeHtml(c.hint)}</kbd>` : ""}
    </button>`;
  });
  listEl.innerHTML = html;
  listEl.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

function openPalette() {
  if (!ui.paletteOverlay) return;
  paletteState.open = true;
  paletteState.query = "";
  paletteState.index = 0;
  ui.paletteOverlay.classList.remove("hidden");
  if (ui.paletteInput) {
    ui.paletteInput.value = "";
    setTimeout(() => ui.paletteInput.focus(), 20);
  }
  openModalFocus(ui.paletteOverlay, ui.paletteInput);
  renderPalette();
}

function closePalette() {
  if (!ui.paletteOverlay || ui.paletteOverlay.classList.contains("hidden")) return;
  paletteState.open = false;
  ui.paletteOverlay.classList.add("hidden");
  restoreModalFocus();
}

function togglePalette() {
  if (paletteState.open) closePalette();
  else openPalette();
}

function runPaletteItem(index) {
  const item = paletteState.items[index];
  if (!item) return;
  paletteRemember(item.id);
  closePalette();
  try {
    item.run();
  } catch (err) {
    toast(err?.message || "Əmr alınmadı", true);
  }
}

// ---- Overview dashboard ----------------------------------------------------
const overviewState = { loading: false, data: null, errors: {}, loadedAt: 0 };

async function refreshOverviewIfVisible() {
  if (currentView === "overview") renderOverview();
}

async function fetchOverviewData() {
  const jobs = {
    changes: api("/api/change-requests").then((x) => (Array.isArray(x) ? x : [])),
    tasks: api("/api/tasks").then((x) => (Array.isArray(x) ? x : [])),
    usage: api("/api/usage/me").then((x) => x || null),
  };
  if (isAdmin()) {
    jobs.users = api("/api/users").then((x) => (Array.isArray(x) ? x : []));
    jobs.audit = api("/api/audit?limit=12").then((x) => (Array.isArray(x) ? x : []));
    jobs.metrics = api("/api/system/metrics").then((x) => x || null);
    jobs.security = api("/api/security/events?limit=8").then((x) => (Array.isArray(x) ? x : []));
    jobs.github = api("/api/github/status").then((x) => x || null);
  }
  const keys = Object.keys(jobs);
  const settled = await Promise.allSettled(keys.map((k) => jobs[k]));
  const data = {};
  const errors = {};
  settled.forEach((res, i) => {
    const key = keys[i];
    if (res.status === "fulfilled") data[key] = res.value;
    else errors[key] = res.reason?.status === 404 ? "Xidmət bu serverdə hələ əlçatan deyil." : res.reason?.message || "Sorğu alınmadı";
  });
  return { data, errors };
}

function fmtUsd(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  return `$${Number(v) < 0.01 && Number(v) > 0 ? Number(v).toFixed(4) : Number(v).toFixed(2)}`;
}

function overviewUsageBars(usage) {
  if (!usage || !Array.isArray(usage.byDay) || !usage.byDay.length) return `<div class="muted small">Bu ay istifadə qeydə alınmayıb.</div>`;
  const days = usage.byDay.slice(-14);
  const max = Math.max(1, ...days.map((d) => (d.inputTokens || 0) + (d.outputTokens || 0) + (d.cachedReadTokens || 0) + (d.cachedWriteTokens || 0)));
  return `<div class="bar-chart" role="img" aria-label="Gündəlik token istifadəsi">${days.map((d) => {
    const total = (d.inputTokens || 0) + (d.outputTokens || 0) + (d.cachedReadTokens || 0) + (d.cachedWriteTokens || 0);
    const pct = Math.max(2, Math.round((total / max) * 100));
    const label = String(d.date || "").slice(-2);
    return `<div class="bar-col" title="${escapeHtml(d.date || "")}: ${escapeHtml(formatNumber(total))} token"><div class="bar" style="height:${pct}%"></div><span class="bar-label">${escapeHtml(label)}</span></div>`;
  }).join("")}</div>`;
}

async function renderOverview() {
  const root = ui.overviewRoot;
  if (!root) return;
  if (overviewState.loading) return;
  const headHtml = () => `<div class="view-page-head">
      <div><h1>İcmal</h1><p>${isAdmin() ? "Canlı API-lərdən iş sahəsi aktivliyi, rəylər, təhlükəsizlik və sistem sağlamlığı." : "Layihələriniz, sessiyalarınız, tapşırıqlarınız və AI istifadəniz."}</p></div>
      <div class="row" style="margin-left:auto"><button class="btn-ghost btn-sm" type="button" id="overview-refresh-btn">Yenilə</button></div>
    </div>
    <div id="overview-announcement" class="announcement-banner hidden"></div>`;
  if (overviewState.loading && !overviewState.data) {
    root.innerHTML = headHtml() + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
    return;
  }
  overviewState.loading = true;
  if (!overviewState.data) root.innerHTML = headHtml() + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  try {
    const { data, errors } = await fetchOverviewData();
    overviewState.data = data;
    overviewState.errors = errors;
    overviewState.loadedAt = Date.now();
  } catch (err) {
    overviewState.errors = { all: err.message || "İcmal yüklənmədi" };
  } finally {
    overviewState.loading = false;
  }
  const data = overviewState.data || {};
  const errors = overviewState.errors || {};
  const running = runningSessionCount();
  const pendingReviews = (data.changes || []).filter((c) => c.status === "pending").length;
  const activeTasks = (data.tasks || []).filter((t) => t.status !== "done" && t.status !== "cancelled").length;

  const kpis = [];
  if (isAdmin()) {
    const users = data.users || [];
    kpis.push(["İstifadəçilər", String(users.length), `${users.filter((u) => u.active !== false).length} aktiv`, !errors.users]);
    kpis.push(["Layihələr", String(projects.length), `${projects.filter((p) => p.workspace?.exists).length} iş sahəli`, true]);
    kpis.push(["Gözləyən rəylər", String(pendingReviews), `${(data.changes || []).length} dəyişiklik sorğusu`, !errors.changes]);
    kpis.push(["İşləyən agentlər", String(running), `${sessions.size} sessiya yüklənib`, true]);
    kpis.push(["Aktiv tapşırıqlar", String(activeTasks), `${(data.tasks || []).length} cəmi`, !errors.tasks]);
  } else {
    kpis.push(["Təyin edilmiş layihələr", String(projects.length), `${projects.filter((p) => p.workspace?.exists).length} iş sahəli`, true]);
    kpis.push(["Mənim dəyişiklik sorğularım", String((data.changes || []).length), `${pendingReviews} rəy gözləyir`, !errors.changes]);
    kpis.push(["Təyin edilmiş tapşırıqlar", String((data.tasks || []).length), `${activeTasks} açıq`, !errors.tasks]);
    kpis.push(["İşləyən agentlər", String(running), `${sessions.size} sessiya yüklənib`, true]);
  }
  const usage = data.usage;
  if (usage?.totals) {
    kpis.push(["Bu ay tokenlər", formatNumber(usage.totals.totalTokens || 0), `${usage.totals.requests || 0} sorğu`, true]);
  }
  const kpiHtml = `<div class="kpi-strip">${kpis.map(([label, value, sub, ok]) => `<div class="kpi"><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-value">${escapeHtml(value)}</div><div class="kpi-sub">${ok ? escapeHtml(sub) : "əlçatan deyil"}</div></div>`).join("")}</div>`;

  const quickActions = `<div class="quick-actions">
      <button class="quick-action" type="button" data-overview-action="new-session">+ Yeni sessiya</button>
      ${isAdmin() ? `<button class="quick-action" type="button" data-overview-action="new-project">+ Layihə əlavə et</button>` : ""}
      <button class="quick-action" type="button" data-overview-action="changes">Dəyişiklikləri aç</button>
      <button class="quick-action" type="button" data-overview-action="tasks">Tapşırıq lövhəsi</button>
      <button class="quick-action" type="button" data-overview-action="usage">AI istifadəsi</button>
      <button class="quick-action" type="button" data-overview-action="settings">Tənzimləmələr</button>
    </div>`;

  const recentSessions = [...metaSessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6);
  const sessionsHtml = recentSessions.length
    ? `<div class="timeline">${recentSessions.map((m) => {
        const st = sessions.get(m.id);
        return `<button class="list-item-row" type="button" data-overview-session="${escapeHtml(m.id)}">
          <span class="timeline-dot ${st?.busy ? "ok" : ""}"></span>
          <span class="timeline-body"><span>${escapeHtml(m.title || "Sessiya")}</span><span class="timeline-time">${escapeHtml(formatTimestamp(m.updatedAt || m.createdAt))}${m.projectId ? ` · ${escapeHtml(projectLabelSafe(m.projectId))}` : ""}</span></span>
        </button>`;
      }).join("")}</div>`
    : `<div class="empty-state-sm">Hələ sessiya yoxdur. Aktivliyi burada görmək üçün yeni sessiya başladın.</div>`;

  const tasksHtml = errors.tasks
    ? `<div class="unavailable-state"><div class="state-title">Tapşırıqlar əlçatan deyil</div>${escapeHtml(errors.tasks)}</div>`
    : (data.tasks || []).filter((t) => t.status !== "done" && t.status !== "cancelled").slice(0, 6).length
      ? `<div class="timeline">${(data.tasks || []).filter((t) => t.status !== "done" && t.status !== "cancelled").slice(0, 6).map((t) => `<button class="list-item-row" type="button" data-overview-task="${escapeHtml(t.id)}">
          <span class="timeline-dot ${t.priority === "urgent" || t.priority === "high" ? "err" : "warn"}"></span>
          <span class="timeline-body"><span>${escapeHtml(t.title)}</span><span class="timeline-time">${escapeHtml(statusLabel(t.status))} · ${escapeHtml(priorityLabel(t.priority || ""))}${t.assigneeUsername ? ` · ${escapeHtml(t.assigneeUsername)}` : ""}</span></span>
        </button>`).join("")}</div>`
      : `<div class="empty-state-sm">Açıq tapşırıq yoxdur.</div>`;

  const changesHtml = errors.changes
    ? `<div class="unavailable-state"><div class="state-title">Dəyişiklik sorğuları əlçatan deyil</div>${escapeHtml(errors.changes)}</div>`
    : (data.changes || []).length
      ? `<div class="timeline">${(data.changes || []).slice(0, 6).map((c) => `<button class="list-item-row" type="button" data-overview-change="${escapeHtml(c.id)}">
          <span class="timeline-dot ${c.status === "pushed" ? "ok" : c.status === "rejected" || c.status === "push_failed" ? "err" : "warn"}"></span>
          <span class="timeline-body"><span>${escapeHtml(c.message || "(mesaj yoxdur)")}</span><span class="timeline-time">${escapeHtml(crStatusLabel(c.status))} · ${escapeHtml(c.username || "")} · ${escapeHtml(formatTimestamp(c.updatedAt || c.createdAt))}</span></span>
        </button>`).join("")}</div>`
      : `<div class="empty-state-sm">Hələ dəyişiklik sorğusu yoxdur.</div>`;

  const usageHtml = errors.usage
    ? `<div class="unavailable-state"><div class="state-title">İstifadə əlçatan deyil</div>${escapeHtml(errors.usage)}</div>`
    : usage
      ? `<div class="row-wrap" style="margin-bottom:8px"><span class="badge">${escapeHtml(usage.month || "")}</span><span class="muted small">${escapeHtml(formatNumber(usage.totals?.totalTokens || 0))} token · ${escapeHtml(String(usage.totals?.requests || 0))} sorğu${usage.totals?.costUsd != null ? ` · ${escapeHtml(fmtUsd(usage.totals.costUsd))}` : ""}</span></div>${overviewUsageBars(usage)}`
      : `<div class="empty-state-sm">İstifadə məlumatı yoxdur.</div>`;

  let adminPanels = "";
  if (isAdmin()) {
    const m = data.metrics;
    const metricsHtml = errors.metrics
      ? `<div class="unavailable-state"><div class="state-title">Sistem metrikləri əlçatan deyil</div>${escapeHtml(errors.metrics)}</div>`
      : m
        ? `<div class="system-grid">
            <div class="system-card"><div class="system-kv"><span>Host</span><span>${escapeHtml(m.hostname || "")}</span></div><div class="system-kv"><span>Platforma</span><span>${escapeHtml(m.platform || "")} ${escapeHtml(m.release || "")}</span></div><div class="system-kv"><span>İşləmə vaxtı</span><span>${escapeHtml(formatUptime(m.uptimeSec))}</span></div><div class="system-kv"><span>Node</span><span>${escapeHtml(m.nodeVersion || "")}</span></div></div>
            <div class="system-card"><div class="system-kv"><span>CPU</span><span>${m.cpu?.usagePct != null ? `${escapeHtml(String(Math.round(m.cpu.usagePct)))}%` : "ölçülür…"}</span></div><div class="meter ${m.cpu?.usagePct >= 85 ? "err" : m.cpu?.usagePct >= 65 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.cpu?.usagePct) || 0))}%"></span></div><div class="system-kv"><span>Nüvələr / yük</span><span>${escapeHtml(String(m.cpu?.cores ?? ""))} · ${escapeHtml(String(m.cpu?.load1 ?? ""))}</span></div></div>
            <div class="system-card"><div class="system-kv"><span>Yaddaş</span><span>${escapeHtml(String(Math.round(m.memory?.usedPct || 0)))}%</span></div><div class="meter ${m.memory?.usedPct >= 85 ? "err" : m.memory?.usedPct >= 70 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.memory?.usedPct) || 0))}%"></span></div><div class="system-kv"><span>İstifadə / cəmi</span><span>${escapeHtml(formatBytes(m.memory?.used))} / ${escapeHtml(formatBytes(m.memory?.total))}</span></div></div>
            ${m.disk ? `<div class="system-card"><div class="system-kv"><span>Disk (${escapeHtml(m.disk.path || "")})</span><span>${escapeHtml(String(Math.round(m.disk.usedPct || 0)))}%</span></div><div class="meter ${m.disk.usedPct >= 85 ? "err" : m.disk.usedPct >= 70 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.disk.usedPct) || 0))}%"></span></div><div class="system-kv"><span>İstifadə / cəmi</span><span>${escapeHtml(formatBytes(m.disk.used))} / ${escapeHtml(formatBytes(m.disk.total))}</span></div></div>` : ""}
          </div>`
        : `<div class="empty-state-sm">Metrik bildirilməyib.</div>`;
    const activity = errors.audit
      ? `<div class="unavailable-state"><div class="state-title">Audit əlçatan deyil</div>${escapeHtml(errors.audit)}</div>`
      : (data.audit || []).length
        ? `<div class="timeline">${(data.audit || []).slice(0, 10).map((e) => `<div class="timeline-item"><span class="timeline-dot ${String(e.action || "").includes("failed") || String(e.action || "").includes("reject") ? "err" : "ok"}"></span><div class="timeline-body"><span>${escapeHtml(auditActionLabel(e.action || ""))} · ${escapeHtml(e.actorUsername || "")}</span><span class="timeline-time">${escapeHtml(formatTimestamp(e.at))}${e.targetId ? ` · ${escapeHtml(String(e.targetId).slice(0, 18))}` : ""}</span></div></div>`).join("")}</div>`
        : `<div class="empty-state-sm">Audit aktivliyi yoxdur.</div>`;
    const sec = errors.security
      ? `<div class="unavailable-state"><div class="state-title">Təhlükəsizlik hadisələri əlçatan deyil</div>${escapeHtml(errors.security)}</div>`
      : (data.security || []).length
        ? `<div class="timeline">${(data.security || []).slice(0, 8).map((e) => `<div class="timeline-item"><span class="timeline-dot ${e.severity === "critical" ? "err" : e.severity === "warning" ? "warn" : ""}"></span><div class="timeline-body"><span>${escapeHtml(eventTypeLabel(e.type || ""))} · ${escapeHtml(e.username || "—")}</span><span class="timeline-time">${escapeHtml(formatTimestamp(e.at))}</span></div></div>`).join("")}</div>`
        : `<div class="empty-state-sm">Təhlükəsizlik hadisəsi qeydə alınmayıb.</div>`;
    const gh = errors.github
      ? `<div class="unavailable-state"><div class="state-title">GitHub statusu əlçatan deyil</div>${escapeHtml(errors.github)}</div>`
      : data.github
        ? `<div class="system-kv"><span>Autentifikasiya rejimi</span><span>${escapeHtml(data.github.authMode || "yoxdur")}</span></div><div class="system-kv"><span>Konfiqurasiya edilib</span><span>${data.github.configured ? "bəli" : "xeyr"}</span></div><div class="system-kv"><span>Webhook</span><span>${data.github.webhookConfigured ? "konfiqurasiya edilib" : "konfiqurasiya edilməyib"}</span></div><div class="muted small" style="margin-top:6px">${escapeHtml(githubMessageLabel(data.github.message || ""))}</div>`
        : `<div class="empty-state-sm">GitHub statusu yoxdur.</div>`;
    adminPanels = `<div class="card"><div class="overview-panel-head"><h2>Sistem sağlamlığı</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="system">Təfərrüatlar</button></div>${metricsHtml}</div>
      <div class="card"><div class="overview-panel-head"><h2>Son audit aktivliyi</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="audit">Audit jurnalı</button></div>${activity}</div>
      <div class="card"><div class="overview-panel-head"><h2>Təhlükəsizlik hadisələri</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="security">Təhlükəsizlik Mərkəzi</button></div>${sec}</div>
      <div class="card"><div class="overview-panel-head"><h2>GitHub inteqrasiyası</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="github">GitHub</button></div>${gh}</div>`;
  } else {
    const feedback = (data.changes || []).filter((c) => c.reviewComment || c.status === "rejected" || c.status === "approved").slice(0, 5);
    adminPanels = `<div class="card"><div class="overview-panel-head"><h2>Son rəy geri bildirişləri</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="changes">Bütün dəyişikliklər</button></div>${feedback.length ? `<div class="timeline">${feedback.map((c) => `<button class="list-item-row" type="button" data-overview-change="${escapeHtml(c.id)}"><span class="timeline-dot ${c.status === "rejected" || c.status === "push_failed" ? "err" : "ok"}"></span><span class="timeline-body"><span>${escapeHtml(c.message || "(mesaj yoxdur)")} · ${escapeHtml(crStatusLabel(c.status))}</span><span class="timeline-time">${escapeHtml(c.reviewComment || "")}</span></span></button>`).join("")}</div>` : `<div class="empty-state-sm">Hələ rəy geri bildirişi yoxdur.</div>`}</div>
      <div class="card"><div class="overview-panel-head"><h2>Son iş sahələri</h2></div>${projects.length ? `<div class="timeline">${projects.slice(0, 6).map((p) => `<button class="list-item-row" type="button" data-overview-project="${escapeHtml(p.id)}"><span class="timeline-dot ${p.workspace?.exists ? "ok" : ""}"></span><span class="timeline-body"><span>${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</span><span class="timeline-time">${p.workspace?.exists ? "iş sahəsi hazırdır" : "iş sahəsi yaradılmayıb"} · ${escapeHtml(p.owner || "")}/${escapeHtml(p.repo || "")}</span></span></button>`).join("")}</div>` : `<div class="empty-state-sm">Təyin edilmiş layihə yoxdur.</div>`}</div>`;
  }

  root.innerHTML = `${headHtml()}
    ${kpiHtml}
    <div style="height:16px"></div>
    <div class="overview-grid">
      <div class="overview-col">
        <div class="card"><div class="overview-panel-head"><h2>Sürətli əməliyyatlar</h2></div>${quickActions}</div>
        <div class="card"><div class="overview-panel-head"><h2>Sessiyanı davam etdir</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="new-session">Yeni sessiya</button></div>${sessionsHtml}</div>
        <div class="card"><div class="overview-panel-head"><h2>Dəyişiklik sorğuları</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="changes">Dəyişiklikləri aç</button></div>${changesHtml}</div>
      </div>
      <div class="overview-col">
        <div class="card"><div class="overview-panel-head"><h2>AI istifadəsi</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="usage">İstifadə</button></div>${usageHtml}</div>
        <div class="card"><div class="overview-panel-head"><h2>Açıq tapşırıqlar</h2><button class="btn-ghost btn-sm" type="button" data-overview-action="tasks">Tapşırıq lövhəsi</button></div>${tasksHtml}</div>
        ${adminPanels}
      </div>
    </div>`;
  updateChrome();
}

function formatUptime(sec) {
  const n = Number(sec) || 0;
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d) return `${d} gün ${h} saat ${m} dəq`;
  if (h) return `${h} saat ${m} dəq`;
  return `${m} dəq`;
}

// ---- Files / Editor view ---------------------------------------------------
const filesState = {
  projectId: null,
  dirs: new Map(),
  expanded: new Set(),
  tabs: [],
  activePath: null,
  filter: "",
  editorError: "",
  lastProjectId: null,
};

function filesProject() {
  return projects.find((p) => p.id === filesState.projectId) || null;
}

function syncFilesProjectSelect() {
  const sel = ui.filesProjectSelect;
  if (!sel) return;
  const opts = projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</option>`).join("");
  if (!opts) {
    sel.innerHTML = `<option value="">Layihə yoxdur</option>`;
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = opts;
  if (!filesState.projectId || !projects.some((p) => p.id === filesState.projectId)) {
    filesState.projectId = activeProjectId && projects.some((p) => p.id === activeProjectId) ? activeProjectId : projects[0].id;
  }
  sel.value = filesState.projectId;
}

function ensureFilesLoaded() {
  syncFilesProjectSelect();
  const root = ui.filesRoot;
  if (!root) return;
  if (!projects.length) {
    root.innerHTML = `<div class="editor-state" style="grid-column:1/-1"><div class="state-title">Layihə yoxdur</div><div>${isAdmin() ? "İş sahəsi fayllarına baxmaq üçün İdarəetmə → Layihələr bölməsindən layihə əlavə edin." : "Layihə təyin etmək üçün administratora müraciət edin."}</div></div>`;
    return;
  }
  if (filesState.projectId !== filesState.lastProjectId) {
    filesState.lastProjectId = filesState.projectId;
    filesState.dirs = new Map();
    filesState.expanded = new Set();
    filesState.tabs = [];
    filesState.activePath = null;
    filesState.editorError = "";
    filesState.filter = "";
  }
  renderFiles();
  if (!filesState.dirs.has("")) loadFilesDir("");
}

async function loadFilesDir(path, force = false) {
  const projectId = filesState.projectId;
  const key = path || "";
  if (!projectId) return;
  if (!force && filesState.dirs.has(key)) {
    const existing = filesState.dirs.get(key);
    if (!existing.error && !existing.loading) return;
  }
  filesState.dirs.set(key, { loading: true, entries: [] });
  if (filesState.projectId === projectId && key === "") renderFiles();
  try {
    const q = key ? `?path=${encodeURIComponent(key)}` : "";
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/files${q}`);
    if (filesState.projectId !== projectId) return;
    filesState.dirs.set(key, { entries: Array.isArray(data.entries) ? data.entries : [], truncated: Boolean(data.truncated), allowedPaths: data.allowedPaths || [] });
  } catch (err) {
    if (filesState.projectId !== projectId) return;
    filesState.dirs.set(key, {
      error: err.status === 404 ? "İş sahəsi faylları API-si bu serverdə hələ əlçatan deyil." : err.message || "Fayllar siyahıya alınmadı",
      status: err.status,
      entries: [],
    });
  }
  renderFiles();
}

function fileIconSvg() {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/></svg>`;
}

function treeEntriesMatch(entry, q) {
  if (!q) return true;
  if (String(entry.name || "").toLowerCase().includes(q)) return true;
  if (entry.type === "dir") {
    const children = filesState.dirs.get(entry.path);
    if (children?.entries?.some((c) => treeEntriesMatch(c, q))) return true;
  }
  return false;
}

function fileTreeHtml(dirPath, depth = 0) {
  const key = dirPath || "";
  const dir = filesState.dirs.get(key);
  const q = filesState.filter.trim().toLowerCase();
  if (!dir) return "";
  if (dir.loading) return `<div class="muted small" style="padding:6px 10px">Yüklənir…</div>`;
  if (dir.error) {
    return `<div class="unavailable-state" style="margin:6px"><div class="state-title">Fayllar əlçatan deyil</div><div>${escapeHtml(dir.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-ft-retry="${escapeHtml(key)}">Yenidən cəhd et</button></div></div>`;
  }
  let entries = dir.entries || [];
  if (q) entries = entries.filter((e) => treeEntriesMatch(e, q));
  if (!entries.length) {
    return depth === 0 ? `<div class="file-tree-empty">${q ? "Filtrə uyğun fayl yoxdur." : "Bu iş sahəsi boşdur."}</div>` : "";
  }
  let html = "";
  for (const entry of entries) {
    const safePath = escapeHtml(entry.path);
    if (entry.type === "dir") {
      const open = filesState.expanded.has(entry.path) || Boolean(q && treeEntriesMatch(entry, q));
      const children = filesState.dirs.get(entry.path);
      const canWrite = entry.writable !== false;
      html += `<button class="ft-node dir" type="button" data-ft-dir="${safePath}" style="padding-left:${5 + depth * 10}px" aria-expanded="${open}">
        <span class="ft-caret">${open ? "▾" : "▸"}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3L8 4.5h4.5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>
        <span class="ft-name">${escapeHtml(entry.name)}</span>
        ${canWrite ? "" : `<span class="ft-lock" title="Bu qovluq üçün yazıla bilən yollar məhduddur">kilid</span>`}
      </button>`;
      if (open && children) html += `<div class="ft-children">${fileTreeHtml(entry.path, depth + 1)}</div>`;
    } else {
      const active = entry.path === filesState.activePath ? " active" : "";
      const lock = entry.writable === false ? `<span class="ft-lock" title="İcazələrinizə görə yalnız oxu">YO</span>` : "";
      html += `<button class="ft-node${active}" type="button" data-ft-file="${safePath}" style="padding-left:${18 + depth * 10}px" title="${safePath}">
        ${fileIconSvg(entry.name)}
        <span class="ft-name">${escapeHtml(entry.name)}</span>
        ${lock}
      </button>`;
    }
  }
  return html;
}

function activeFileTab() {
  return filesState.tabs.find((t) => t.path === filesState.activePath) || null;
}

function renderFiles() {
  const root = ui.filesRoot;
  if (!root) return;
  if (!filesState.projectId) {
    ensureFilesLoaded();
    return;
  }
  const proj = filesProject();
  const treeHtml = `<div class="file-tree-pane">
      <div class="file-tree-head">
        <div class="row">
          <input id="file-tree-filter" class="input" type="search" placeholder="Faylları filtr et…" aria-label="İş sahəsi fayllarını filtr et" value="${escapeHtml(filesState.filter)}" autocomplete="off" />
          <button class="icon-btn icon-btn-sm" type="button" data-editor-action="refresh-tree" title="Fayl ağacını yenilə" aria-label="Fayl ağacını yenilə">R</button>
        </div>
        <div class="row">
          <button class="btn-ghost btn-sm" type="button" data-editor-action="new-file" title="İş sahəsində yeni fayl yarat">+ Yeni fayl</button>
          <span class="muted small truncate" style="margin-left:auto" title="${escapeHtml(proj?.workspace?.path || "")}">${escapeHtml(proj ? proj.name || `${proj.owner}/${proj.repo}` : "")}</span>
        </div>
      </div>
      <div class="file-tree" id="file-tree-body">${fileTreeHtml("")}</div>
    </div>`;
  const tabsHtml = filesState.tabs.length
    ? filesState.tabs.map((t) => {
        const name = t.path.split("/").pop();
        return `<button class="editor-tab ${t.path === filesState.activePath ? "active" : ""}" type="button" data-tab-path="${escapeHtml(t.path)}" title="${escapeHtml(t.path)}">
          ${t.dirty ? `<span class="dirty-dot" title="Yadda saxlanılmamış dəyişikliklər"></span>` : ""}
          <span class="truncate">${escapeHtml(name)}</span>
          <span class="tab-close" data-tab-close="${escapeHtml(t.path)}" role="button" aria-label="${escapeHtml(name)} faylını bağla">x</span>
        </button>`;
      }).join("")
    : `<span class="muted small" style="padding:8px 10px">Açıq fayl yoxdur</span>`;
  const tab = activeFileTab();
  let editorBody = "";
  let breadcrumb = "";
  let statusHtml = "";
  if (filesState.editorError) {
    editorBody = `<div class="editor-state"><div class="state-title" style="color:var(--err)">Fayl açılmadı</div><div>${escapeHtml(filesState.editorError)}</div></div>`;
  } else if (!tab) {
    editorBody = `<div class="editor-state"><div class="state-title">Redaktə etmək üçün fayl seçin</div><div>Fayllar icazə çərçivənizdəki iş sahəsindən yüklənir. Yadda saxlama server ACL tərəfindən tətbiq olunur.</div></div>`;
  } else if (tab.loading) {
    editorBody = `<div class="editor-state"><div class="skeleton skeleton-row" style="width:60%"></div><div class="skeleton skeleton-row" style="width:80%"></div><div class="skeleton skeleton-row" style="width:50%"></div></div>`;
  } else if (tab.binary) {
    editorBody = `<div class="editor-state"><div class="state-title">Binar fayl</div><div>Bu fayl mətn kimi göstərilə bilməz. Ölçü: ${escapeHtml(formatBytes(tab.size))}.</div></div>`;
  } else if (tab.error) {
    editorBody = `<div class="editor-state"><div class="state-title" style="color:var(--err)">Fayl açılmadı</div><div>${escapeHtml(tab.error)}</div></div>`;
  } else {
    const lineCount = Math.max(1, String(tab.content || "").split("\n").length);
    const numbers = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join("\n");
    editorBody = `<div class="editor-gutter" id="editor-gutter" aria-hidden="true">${numbers}</div>
      <textarea id="editor-textarea" class="editor-textarea ${settingsState.data.wordWrap ? "wrap" : ""}" spellcheck="false" wrap="${settingsState.data.wordWrap ? "soft" : "off"}" ${tab.writable ? "" : "readonly"} aria-label="Fayl redaktoru: ${escapeHtml(tab.path)}">${escapeHtml(tab.content || "")}</textarea>`;
    breadcrumb = tab.path.split("/").map((part, i, arr) => (i === arr.length - 1 ? `<b>${escapeHtml(part)}</b>` : escapeHtml(part))).join(" / ");
    statusHtml = `<span>${tab.dirty ? `<span class="dirty">● Yadda saxlanılmamış dəyişikliklər</span>` : `<span class="saved">Yadda saxlanıldı</span>`}</span>
      <span>${escapeHtml(tab.writable ? "Oxu və yaz" : "Yalnız oxu (icazə məhduddur)")}</span>
      <span>${tab.size != null ? escapeHtml(formatBytes(tab.size)) : ""}</span>`;
  }
  const toolbar = `<div class="editor-toolbar">
      <span class="editor-breadcrumb">${breadcrumb || "İş sahəsi redaktoru"}</span>
      ${tab ? `<button class="btn-ghost btn-sm" type="button" data-editor-action="save" ${tab.writable && tab.dirty && !tab.binary ? "" : "disabled"} title="Yadda saxla (Ctrl S)">Yadda saxla</button>
      <button class="btn-ghost btn-sm" type="button" data-editor-action="revert" ${tab.binary ? "disabled" : ""} title="Layihənin baza snapshot-undan bərpa et (bu fayla dəyişikliklərinizi silir)">Geri qaytar</button>
      <button class="btn-ghost btn-sm danger" type="button" data-editor-action="delete-file" ${tab.writable ? "" : "disabled"} title="Bu iş sahəsi faylını sil">Sil</button>` : ""}
      <button class="btn-ghost btn-sm" type="button" data-editor-action="open-changes" title="İş sahəsi fərqini aç">Fərqə bax</button>
    </div>`;
  root.innerHTML = `${treeHtml}
    <div class="editor-pane">
      <div class="editor-tabs" role="tablist" aria-label="Açıq fayllar">${tabsHtml}</div>
      ${toolbar}
      <div class="editor-body" id="editor-body">${editorBody}</div>
      <div class="editor-status" id="editor-status">${statusHtml || `<span>${escapeHtml(proj?.workspace?.path || "İş sahəsi faylları")}</span>`}</div>
    </div>`;
  const ta = $("#editor-textarea");
  if (ta) {
    ta.addEventListener("input", onEditorInput);
    ta.addEventListener("scroll", () => {
      const g = $("#editor-gutter");
      if (g) g.scrollTop = ta.scrollTop;
    });
    ta.addEventListener("keydown", (event) => {
      if (event.key === "Tab" && !event.shiftKey && !ta.readOnly) {
        event.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = ta.value.slice(0, start) + "  " + ta.value.slice(end);
        ta.selectionStart = ta.selectionEnd = start + 2;
        onEditorInput({ target: ta });
      }
    });
  }
}

function onEditorInput(event) {
  const ta = event.target;
  const tab = activeFileTab();
  if (!tab) return;
  tab.content = ta.value;
  tab.dirty = tab.content !== tab.original;
  const lines = String(ta.value).split("\n").length;
  const chars = String(ta.value).length;
  const cur = ta.value.slice(0, ta.selectionStart).split("\n");
  const lineNo = cur.length;
  const col = cur[cur.length - 1].length + 1;
  const g = $("#editor-gutter");
  if (g) {
    if (g.textContent.split("\n").length !== lines) g.textContent = Array.from({ length: lines }, (_, i) => String(i + 1)).join("\n");
    g.scrollTop = ta.scrollTop;
  }
  const status = $("#editor-status");
  if (status) {
    const writable = tab.writable ? "Oxu və yaz" : "Yalnız oxu (icazə məhduddur)";
    status.innerHTML = `<span>${tab.dirty ? `<span class="dirty">● Yadda saxlanılmamış dəyişikliklər</span>` : `<span class="saved">Yadda saxlanıldı</span>`}</span><span>${escapeHtml(writable)}</span><span>${escapeHtml(formatBytes(new Blob([ta.value]).size))}</span><span>Sətir ${lineNo}, Sütun ${col} · ${lines} sətir · ${chars} simvol</span>`;
  }
  const tabEl = [...document.querySelectorAll(".editor-tab")].find((n) => n.dataset.tabPath === tab.path);
  if (tabEl) {
    let dot = tabEl.querySelector(".dirty-dot");
    if (tab.dirty && !dot) {
      dot = document.createElement("span");
      dot.className = "dirty-dot";
      dot.title = "Yadda saxlanılmamış dəyişikliklər";
      tabEl.insertBefore(dot, tabEl.firstChild);
    } else if (!tab.dirty && dot) dot.remove();
  }
  const saveBtn = document.querySelector('[data-editor-action="save"]');
  if (saveBtn) saveBtn.disabled = !(tab.writable && tab.dirty && !tab.binary);
}

async function openFileTab(path) {
  const projectId = filesState.projectId;
  if (!projectId || !path) return;
  filesState.editorError = "";
  let tab = filesState.tabs.find((t) => t.path === path);
  if (!tab) {
    tab = { path, content: "", original: "", writable: false, binary: false, size: 0, modifiedAt: 0, dirty: false, loading: true, error: "" };
    filesState.tabs.push(tab);
  }
  filesState.activePath = path;
  if (tab._loaded) { renderFiles(); return; }
  tab.loading = true;
  tab.error = "";
  renderFiles();
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file?path=${encodeURIComponent(path)}`);
    if (filesState.projectId !== projectId) return;
    tab.loading = false;
    tab._loaded = true;
    tab.writable = Boolean(data.writable);
    tab.binary = Boolean(data.binary);
    tab.size = data.size || 0;
    tab.modifiedAt = data.modifiedAt || 0;
    tab.content = data.content ?? "";
    tab.original = tab.content;
    tab.dirty = false;
    tab.error = "";
  } catch (err) {
    if (filesState.projectId !== projectId) return;
    tab.loading = false;
    if (err.status === 413) tab.error = "Fayl açmaq üçün çox böyükdür (limit 1 MiB).";
    else if (err.status === 404) tab.error = "Fayl iş sahəsində tapılmadı.";
    else tab.error = err.status === 403 ? "Bu faylı oxumaq icazəniz yoxdur." : err.message || "Fayl oxunmadı";
    tab.binary = false;
  }
  if (filesState.activePath === path) renderFiles();
}

async function saveActiveFile() {
  const tab = activeFileTab();
  const projectId = filesState.projectId;
  if (!tab || !projectId || tab.binary || !tab.writable || tab.saving) return;
  tab.saving = true;
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file`, {
      method: "PUT",
      body: JSON.stringify({ path: tab.path, content: tab.content }),
    });
    tab.original = tab.content;
    tab.dirty = false;
    if (data.file) {
      tab.size = data.file.size ?? tab.size;
      tab.modifiedAt = data.file.modifiedAt ?? tab.modifiedAt;
    }
    toast(`Yadda saxlanıldı: ${tab.path}`);
    const dir = tab.path.includes("/") ? tab.path.slice(0, tab.path.lastIndexOf("/")) : "";
    await loadFilesDir(dir, true);
    renderFiles();
  } catch (err) {
    const msg = err.status === 403 ? "Yazma qadağandır: bu yol icazəli yazma yollarınızdan kənardır." : err.message || "Yadda saxlama alınmadı";
    toast(msg, true);
  } finally {
    tab.saving = false;
  }
}

async function revertActiveFile() {
  const tab = activeFileTab();
  const projectId = filesState.projectId;
  if (!tab || !projectId) return;
  if (!window.confirm(`${tab.path} geri qaytarılsın?\n\nBu, layihənin baza snapshot-unu bərpa edir və ya fayl yenidirsə iş sahəsi faylını silir. Bu fayl üzrə iş sahəsi dəyişiklikləriniz/yadda saxlanılmamış redaktələriniz itəcək.`)) return;
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file/revert`, {
      method: "POST",
      body: JSON.stringify({ path: tab.path }),
    });
    if (data.deleted) {
      toast(`Geri qaytarıldı (silindi): ${tab.path}`);
      filesState.tabs = filesState.tabs.filter((t) => t.path !== tab.path);
      if (filesState.activePath === tab.path) filesState.activePath = filesState.tabs[0]?.path || null;
    } else {
      toast(`Geri qaytarıldı: ${tab.path}`);
      const fresh = await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file?path=${encodeURIComponent(tab.path)}`);
      tab.content = fresh.content ?? "";
      tab.original = tab.content;
      tab.writable = Boolean(fresh.writable);
      tab.binary = Boolean(fresh.binary);
      tab.size = fresh.size || 0;
      tab.dirty = false;
      tab._loaded = true;
    }
    await loadFilesDir("", true);
    renderFiles();
  } catch (err) {
    toast(err.message || "Geri qaytarma alınmadı", true);
  }
}

async function deleteActiveFile() {
  const tab = activeFileTab();
  const projectId = filesState.projectId;
  if (!tab || !projectId) return;
  if (!window.confirm(`${tab.path} iş sahəsindən silinsin?\n\nYalnız iş sahəsi faylı silinir. Layihənin baza snapshot-u saxlanılır və silmə dəyişiklik kimi görünür.`)) return;
  try {
    await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file?path=${encodeURIComponent(tab.path)}`, { method: "DELETE" });
    toast(`Silindi: ${tab.path}`);
    filesState.tabs = filesState.tabs.filter((t) => t.path !== tab.path);
    if (filesState.activePath === tab.path) filesState.activePath = filesState.tabs[0]?.path || null;
    const dir = tab.path.includes("/") ? tab.path.slice(0, tab.path.lastIndexOf("/")) : "";
    await loadFilesDir(dir, true);
    renderFiles();
  } catch (err) {
    toast(err.message || "Silmə alınmadı", true);
  }
}

async function newWorkspaceFile() {
  const projectId = filesState.projectId;
  if (!projectId) return;
  const path = window.prompt("Yeni fayl yolu (iş sahəsinə nisbi, məs. src/new-file.js):", "");
  if (path === null) return;
  const clean = path.trim().replace(/^\/+/, "");
  if (!clean) return;
  try {
    await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/file`, {
      method: "PUT",
      body: JSON.stringify({ path: clean, content: "" }),
    });
    toast(`Yaradıldı: ${clean}`);
    const dir = clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/")) : "";
    await loadFilesDir("", true);
    if (dir) {
      filesState.expanded.add(dir);
      await loadFilesDir(dir, true);
    }
    await openFileTab(clean);
  } catch (err) {
    toast(err.status === 403 ? "Yazma qadağandır: bu yol icazəli yazma yollarınızdan kənardır." : err.message || "Fayl yaradılmadı", true);
  }
}

function filesDirty() {
  return filesState.tabs.some((t) => t.dirty);
}

// ---- Changes view ----------------------------------------------------------
const changesViewDetail = { id: null, data: null, error: "", loading: false };

async function loadChangesView() {
  changesViewState.loading = true;
  if (!changesViewState.loaded) renderChangesView();
  try {
    const list = await api("/api/change-requests");
    changesViewState.list = Array.isArray(list) ? list : [];
    changesViewState.error = "";
    changesViewState.loaded = true;
  } catch (err) {
    changesViewState.error = err.message || "Dəyişiklik sorğuları yüklənmədi";
    changesViewState.loaded = true;
  } finally {
    changesViewState.loading = false;
    if (currentView === "changes") renderChangesView();
    updateChrome();
  }
  if (selectedCrViewId) loadChangeViewDetail(selectedCrViewId).catch(() => {});
}

async function loadChangeViewDetail(id) {
  selectedCrViewId = id;
  changesViewDetail.id = id;
  changesViewDetail.loading = true;
  changesViewDetail.error = "";
  if (currentView === "changes") renderChangesView();
  try {
    const data = await api(`/api/change-requests/${encodeURIComponent(id)}`);
    if (selectedCrViewId !== id) return;
    changesViewDetail.data = data;
  } catch (err) {
    if (selectedCrViewId !== id) return;
    changesViewDetail.error = err.message || "Dəyişiklik sorğusu yüklənmədi";
    changesViewDetail.data = null;
  } finally {
    changesViewDetail.loading = false;
    if (currentView === "changes") renderChangesView();
  }
}

function renderChangesView() {
  const root = ui.changesViewRoot;
  if (!root) return;
  const head = `<div class="view-page-head">
    <div><h1>Dəyişikliklər və Rəylər</h1><p>${isAdmin() ? "İş sahəsi dəyişiklik sorğularına baxın və göndərin." : "Təqdim etdiyiniz dəyişiklik sorğularını və rəy geri bildirişlərini izləyin."}</p></div>
    <div class="row" style="margin-left:auto">
      <button class="btn-ghost btn-sm" type="button" data-changes-action="refresh">Yenilə</button>
      ${activeProjectId ? `<button class="btn-primary btn-sm" type="button" data-changes-action="open-workspace-changes">İş sahəsi dəyişiklikləri</button>` : ""}
    </div>
  </div>`;
  if (changesViewState.loading && !changesViewState.loaded) {
    root.innerHTML = head + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
    return;
  }
  if (changesViewState.error) {
    root.innerHTML = head + `<div class="unavailable-state"><div class="state-title">Dəyişiklik sorğuları əlçatan deyil</div><div>${escapeHtml(changesViewState.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-changes-action="refresh">Yenidən cəhd et</button></div></div>`;
    return;
  }
  const q = (changesViewState.filter || "").trim().toLowerCase();
  const list = (changesViewState.list || []).filter((c) => {
    if (changesViewState.status && c.status !== changesViewState.status) return false;
    if (!q) return true;
    return `${c.message || ""} ${c.username || ""} ${c.status || ""} ${projectLabelSafe(c.projectId)}`.toLowerCase().includes(q);
  });
  const listHtml = list.length
    ? list.map((c) => `<button type="button" class="cr-item ${c.id === selectedCrViewId ? "active" : ""}" data-cr-view-id="${escapeHtml(c.id)}">
        <div class="cr-item-top"><span class="cr-item-title">${escapeHtml(c.message || "(mesaj yoxdur)")}</span><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(crStatusLabel(c.status))}</span></div>
        <div class="cr-item-sub">${escapeHtml(c.username || "")} · ${escapeHtml(projectLabelSafe(c.projectId))} · +${c.additions || 0} −${c.deletions || 0} · ${escapeHtml(formatTimestamp(c.updatedAt || c.createdAt))}</div>
      </button>`).join("")
    : `<div class="empty-state-sm">${(changesViewState.list || []).length ? "Filtrə uyğun dəyişiklik sorğusu yoxdur." : "Hələ dəyişiklik sorğusu yoxdur."}</div>`;
  let detailHtml = `<div class="card muted small">Faylları, rəy geri bildirişini və göndərmə statusunu görmək üçün dəyişiklik sorğusu seçin.</div>`;
  const d = changesViewDetail;
  if (d.loading && selectedCrViewId) detailHtml = `<div class="card"><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div></div>`;
  else if (d.error && selectedCrViewId) detailHtml = `<div class="unavailable-state"><div class="state-title">Dəyişiklik sorğusu yüklənmədi</div>${escapeHtml(d.error)}</div>`;
  else if (d.data && d.data.id === selectedCrViewId) {
    const cr = d.data;
    const files = Array.isArray(cr.files) ? cr.files : [];
    const pushed = cr.pushed;
    detailHtml = `<div class="card cr-detail">
      <div class="section-head" style="flex-wrap:wrap">
        <h2>${escapeHtml(cr.message || "(mesaj yoxdur)")}</h2>
        <span class="badge badge-${escapeHtml(cr.status)}">${escapeHtml(crStatusLabel(cr.status))}</span>
        ${isAdmin() ? `<button class="btn-ghost btn-sm" type="button" data-changes-action="review-admin" data-cr-id="${escapeHtml(cr.id)}" style="margin-left:auto">Rəy panelində aç</button>` : ""}
      </div>
      <div class="muted small">Müəllif: ${escapeHtml(cr.username || "")} · ${escapeHtml(projectLabelSafe(cr.projectId))} · ${escapeHtml(formatTimestamp(cr.createdAt))} · ${files.length} fayl · +${cr.additions || 0} −${cr.deletions || 0}</div>
      ${cr.reviewComment ? `<div class="change-review-note" style="margin-top:10px"><strong>Rəy şərhi:</strong> ${escapeHtml(cr.reviewComment)}</div>` : ""}
      ${renderValidationSummary(cr.validation)}
      ${pushed ? `<div class="change-pushed" style="margin-top:10px">Göndərilən budaq <code>${escapeHtml(pushed.branch || "")}</code> · commit <code>${escapeHtml(String(pushed.commitSha || "").slice(0, 12))}</code>${pushed.prUrl ? ` · <a href="${escapeHtml(pushed.prUrl)}" target="_blank" rel="noopener noreferrer">Pull request</a>` : ""}${cr.prMerged ? ` · <span class="badge badge-ok">birləşdirildi</span>` : cr.prState ? ` · <span class="badge badge-info">PR ${escapeHtml(statusLabel(cr.prState))}</span>` : ""}</div>` : ""}
      ${cr.pushError ? `<div class="ws-status error" style="margin-top:10px">Göndərmə xətası: ${escapeHtml(cr.pushError)}</div>` : ""}
      <div style="margin-top:12px">${files.length ? files.map((f) => `<div class="change-detail-file">
          <div class="change-detail-file-head"><span class="badge badge-${escapeHtml(f.status)}">${escapeHtml(fileStatusLabel(f.status))}</span><span class="cf-path">${escapeHtml(f.path)}</span><span class="cf-stats">${f.binary ? "binar" : `+${f.additions || 0} −${f.deletions || 0}`}</span></div>
          ${f.binary ? `<div class="muted small" style="padding:8px 10px">Binar fayl, fərq göstərilmir.</div>` : renderPatchHtml(f.patch)}
        </div>`).join("") : `<div class="muted small">Bu dəyişiklik sorğusunda fayl yoxdur.</div>`}</div>
    </div>`;
  }
  root.innerHTML = `${head}
    <div class="table-toolbar">
      <input id="changes-view-filter" class="input input-sm" type="search" placeholder="Dəyişiklik sorğularını filtr et…" value="${escapeHtml(changesViewState.filter || "")}" aria-label="Dəyişiklik sorğularını filtr et" autocomplete="off" />
      <select id="changes-view-status" class="input input-sm" aria-label="Statusa görə filtr et" style="width:auto">
        <option value="">Bütün statuslar</option>
        ${["pending", "approved", "rejected", "pushed", "push_failed"].map((s) => `<option value="${s}" ${changesViewState.status === s ? "selected" : ""}>${crStatusLabel(s)}</option>`).join("")}
      </select>
      <span class="muted small">${list.length} / ${(changesViewState.list || []).length}</span>
    </div>
    <div class="changes-view-layout">
      <div class="cr-list">${listHtml}</div>
      <div>${detailHtml}</div>
    </div>`;
}

// ---- Tasks view ------------------------------------------------------------
const TASK_STATUSES = ["backlog", "todo", "in_progress", "review", "done", "cancelled"];
const TASK_PRIORITIES = ["low", "medium", "high", "urgent"];
const tasksState = {
  list: [],
  loading: false,
  error: "",
  loaded: false,
  filters: { q: "", projectId: "", assigneeId: "", status: "" },
  users: [],
  usersLoaded: false,
  mode: "board",
  formOpen: false,
  saving: false,
  statusMessage: "",
};
let selectedTaskId = null;

async function loadTasks() {
  tasksState.loading = true;
  if (!tasksState.loaded) renderTasks();
  const params = new URLSearchParams();
  if (tasksState.filters.projectId) params.set("projectId", tasksState.filters.projectId);
  if (tasksState.filters.assigneeId) params.set("assigneeId", tasksState.filters.assigneeId);
  if (tasksState.filters.status) params.set("status", tasksState.filters.status);
  try {
    const list = await api(`/api/tasks${params.toString() ? `?${params}` : ""}`);
    tasksState.list = Array.isArray(list) ? list : [];
    tasksState.error = "";
    tasksState.loaded = true;
  } catch (err) {
    tasksState.error = err.status === 404 ? "Tapşırıqlar API-si bu serverdə hələ əlçatan deyil." : err.message || "Tapşırıqlar yüklənmədi";
    tasksState.loaded = true;
  } finally {
    tasksState.loading = false;
    if (isAdmin() && !tasksState.usersLoaded) {
      try {
        const users = await api("/api/users");
        tasksState.users = Array.isArray(users) ? users : [];
        tasksState.usersLoaded = true;
      } catch { /* assignment list optional */ }
    }
    if (currentView === "tasks") renderTasks();
  }
}

function taskMatchesFilters(t) {
  const f = tasksState.filters;
  if (f.q.trim()) {
    const hay = `${t.title || ""} ${t.description || ""} ${(t.labels || []).join(" ")} ${t.assigneeUsername || ""} ${t.projectName || ""}`.toLowerCase();
    if (!hay.includes(f.q.trim().toLowerCase())) return false;
  }
  if (f.projectId && t.projectId !== f.projectId) return false;
  if (f.assigneeId && t.assigneeId !== f.assigneeId) return false;
  if (f.status && t.status !== f.status) return false;
  return true;
}

function formatDue(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleDateString("az-AZ", { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function toLocalInputValue(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function taskCardHtml(t) {
  const labels = Array.isArray(t.labels) ? t.labels : [];
  const selected = t.id === selectedTaskId ? " selected" : "";
  return `<button type="button" class="task-card${selected}" data-task-id="${escapeHtml(t.id)}">
    <span class="task-title">${escapeHtml(t.title || "(adsız)")}</span>
    <span class="task-meta">
      <span class="badge badge-${escapeHtml(t.priority || "medium")}">${escapeHtml(priorityLabel(t.priority || "medium"))}</span>
      ${t.projectName ? `<span class="truncate" title="${escapeHtml(t.projectName)}">${escapeHtml(t.projectName)}</span>` : ""}
      ${t.assigneeUsername ? `<span>@${escapeHtml(t.assigneeUsername)}</span>` : `<span>təyin edilməyib</span>`}
      ${t.dueDate ? `<span>son tarix ${escapeHtml(formatDue(t.dueDate))}</span>` : ""}
    </span>
    ${labels.length ? `<span class="task-labels">${labels.slice(0, 4).map((l) => `<span class="task-label">${escapeHtml(l)}</span>`).join("")}</span>` : ""}
    ${t.aiTokenBudget ? `<span class="task-meta">AI büdcəsi ${escapeHtml(formatNumber(t.aiTokenBudget))} token</span>` : ""}
  </button>`;
}

function taskFormHtml(task, isCreate) {
  const t = task || {};
  const isAdminUser = isAdmin();
  const canEditAll = isAdminUser;
  const canStatus = isAdminUser || (authState.user && t.assigneeId === authState.user.id);
  const projectsOpts = projects.map((p) => `<option value="${escapeHtml(p.id)}" ${t.projectId === p.id ? "selected" : ""}>${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</option>`).join("");
  const usersOpts = `<option value="">Təyin edilməyib</option>${tasksState.users.map((u) => `<option value="${escapeHtml(u.id)}" ${t.assigneeId === u.id ? "selected" : ""}>${escapeHtml(u.username)} (${escapeHtml(roleLabel(u.role))})</option>`).join("")}`;
  const dis = canEditAll ? "" : "disabled";
  return `<div class="card task-detail" id="task-detail">
    <div class="overview-panel-head"><h2>${isCreate ? "Yeni tapşırıq" : "Tapşırıq təfərrüatları"}</h2>${isCreate ? `<button class="btn-ghost btn-sm" type="button" data-task-action="cancel-form">Ləğv et</button>` : ""}</div>
    ${tasksState.statusMessage ? `<div class="ws-status error" style="margin-bottom:10px">${escapeHtml(tasksState.statusMessage)}</div>` : ""}
    ${!canEditAll && !isCreate ? `<div class="muted small" style="margin-bottom:10px">${canStatus ? "Sizə təyin edilmiş tapşırıqların statusunu yeniləyə bilərsiniz." : "Bu tapşırığı yalnız administratorlar redaktə edə bilər."}</div>` : ""}
    <div class="task-form-grid">
      <div class="field full"><label for="task-title">Başlıq</label><input id="task-title" class="input" type="text" maxlength="160" value="${escapeHtml(t.title || "")}" ${isCreate ? "" : dis} /></div>
      <div class="field full"><label for="task-description">Təsvir</label><textarea id="task-description" class="input" rows="3" maxlength="5000" ${isCreate ? "" : dis}>${escapeHtml(t.description || "")}</textarea></div>
      <div class="field"><label for="task-project">Layihə</label><select id="task-project" class="input" ${isCreate ? "" : dis}>${projectsOpts || `<option value="">Layihə yoxdur</option>`}</select></div>
      <div class="field"><label for="task-assignee">Təyin olunan</label><select id="task-assignee" class="input" ${isCreate ? "" : dis}>${usersOpts}</select></div>
      <div class="field"><label for="task-status">Status</label><select id="task-status" class="input" ${isCreate ? "" : canStatus ? "" : "disabled"}>${TASK_STATUSES.map((s) => `<option value="${s}" ${((t.status || (isCreate ? "todo" : "")) === s) ? "selected" : ""}>${statusLabel(s)}</option>`).join("")}</select></div>
      <div class="field"><label for="task-priority">Prioritet</label><select id="task-priority" class="input" ${isCreate ? "" : dis}>${TASK_PRIORITIES.map((p) => `<option value="${p}" ${((t.priority || (isCreate ? "medium" : "")) === p) ? "selected" : ""}>${priorityLabel(p)}</option>`).join("")}</select></div>
      <div class="field"><label for="task-due">Son tarix</label><input id="task-due" class="input" type="datetime-local" value="${escapeHtml(toLocalInputValue(t.dueDate))}" ${isCreate ? "" : dis} /></div>
      <div class="field"><label for="task-budget">AI token büdcəsi (istəyə bağlı)</label><input id="task-budget" class="input" type="number" min="1" step="1" value="${t.aiTokenBudget != null ? escapeHtml(String(t.aiTokenBudget)) : ""}" ${isCreate ? "" : dis} /></div>
      <div class="field full"><label for="task-labels">Etiketlər (vergüllə ayrılmış, maks. 20)</label><input id="task-labels" class="input" type="text" value="${escapeHtml((t.labels || []).join(", "))}" ${isCreate ? "" : dis} /></div>
    </div>
    <div class="admin-actions-row" style="margin-top:12px">
      ${isCreate
        ? `<button class="btn-primary" type="button" data-task-action="create" ${tasksState.saving ? "disabled" : ""}>Tapşırıq yarat</button>`
        : `${canStatus ? `<button class="btn-primary" type="button" data-task-action="save" data-task-id="${escapeHtml(t.id)}" ${tasksState.saving ? "disabled" : ""}>Yadda saxla</button>` : ""}
           ${isAdminUser ? `<button class="btn-ghost btn-sm danger" type="button" data-task-action="delete" data-task-id="${escapeHtml(t.id)}">Sil</button>` : ""}
           <button class="btn-ghost btn-sm" type="button" data-task-action="close-detail">Bağla</button>`}
    </div>
  </div>`;
}

function readTaskForm() {
  const title = ($("#task-title")?.value || "").trim();
  const description = $("#task-description")?.value || "";
  const projectId = $("#task-project")?.value || "";
  const assigneeId = $("#task-assignee")?.value || null;
  const status = $("#task-status")?.value || "todo";
  const priority = $("#task-priority")?.value || "medium";
  const dueRaw = $("#task-due")?.value || "";
  const dueDate = dueRaw ? new Date(dueRaw).getTime() : null;
  const budgetRaw = $("#task-budget")?.value;
  const aiTokenBudget = budgetRaw ? Number(budgetRaw) : null;
  const labels = ($("#task-labels")?.value || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
  return { title, description, projectId, assigneeId, status, priority, dueDate, aiTokenBudget, labels };
}

function renderTasks() {
  const root = ui.tasksRoot;
  if (!root) return;
  const head = `<div class="view-page-head">
    <div><h1>Tapşırıqlar</h1><p>${isAdmin() ? "Layihələr üzrə iş yaradın, təyin edin və izləyin." : "Sizə təyin edilmiş tapşırıqlar. Üzərində işləyərkən statusunu dəyişin."}</p></div>
    <div class="row" style="margin-left:auto">
      <button class="btn-ghost btn-sm" type="button" data-task-action="toggle-mode">${tasksState.mode === "board" ? "Siyahı görünüşü" : "Lövhə görünüşü"}</button>
      <button class="btn-ghost btn-sm" type="button" data-task-action="refresh">Yenilə</button>
      ${isAdmin() ? `<button class="btn-primary btn-sm" type="button" data-task-action="new">+ Yeni tapşırıq</button>` : ""}
    </div>
  </div>`;
  const toolbar = `<div class="task-toolbar">
      <input id="task-filter-q" class="input input-sm" type="search" placeholder="Tapşırıqlarda axtar…" value="${escapeHtml(tasksState.filters.q)}" aria-label="Tapşırıqlarda axtar" autocomplete="off" />
      <select id="task-filter-project" class="input input-sm" aria-label="Layihəyə görə filtr et">
        <option value="">Bütün layihələr</option>
        ${projects.map((p) => `<option value="${escapeHtml(p.id)}" ${tasksState.filters.projectId === p.id ? "selected" : ""}>${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</option>`).join("")}
      </select>
      <select id="task-filter-status" class="input input-sm" aria-label="Statusa görə filtr et">
        <option value="">Bütün statuslar</option>
        ${TASK_STATUSES.map((s) => `<option value="${s}" ${tasksState.filters.status === s ? "selected" : ""}>${statusLabel(s)}</option>`).join("")}
      </select>
      ${isAdmin() ? `<select id="task-filter-assignee" class="input input-sm" aria-label="Təyin olunana görə filtr et">
        <option value="">Bütün təyin olunanlar</option>
        ${tasksState.users.map((u) => `<option value="${escapeHtml(u.id)}" ${tasksState.filters.assigneeId === u.id ? "selected" : ""}>${escapeHtml(u.username)}</option>`).join("")}
      </select>` : ""}
      <span class="muted small">${tasksState.list.length} tapşırıq</span>
    </div>`;
  if (tasksState.loading && !tasksState.loaded) {
    root.innerHTML = head + toolbar + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
    return;
  }
  if (tasksState.error) {
    root.innerHTML = head + toolbar + `<div class="unavailable-state"><div class="state-title">Tapşırıqlar əlçatan deyil</div><div>${escapeHtml(tasksState.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-task-action="refresh">Yenidən cəhd et</button></div></div>`;
    return;
  }
  const list = tasksState.list.filter(taskMatchesFilters);
  let bodyHtml = "";
  if (!tasksState.list.length) {
    bodyHtml = `<div class="empty-state-sm"><div class="state-title">Hələ tapşırıq yoxdur</div>${isAdmin() ? "İşi izləməyə başlamaq üçün ilk tapşırığı yaradın." : "Hələ sizə tapşırıq təyin edilməyib."}</div>`;
  } else if (!list.length) {
    bodyHtml = `<div class="empty-state-sm">Cari filtrlərə uyğun tapşırıq yoxdur.</div>`;
  } else if (tasksState.mode === "board") {
    bodyHtml = `<div class="task-board">${TASK_STATUSES.map((status) => {
      const col = list.filter((t) => (t.status || "todo") === status);
      return `<div class="task-col" data-task-col="${status}">
        <div class="task-col-head"><span>${statusLabel(status)}</span><span class="count">${col.length}</span></div>
        ${col.map(taskCardHtml).join("")}
      </div>`;
    }).join("")}</div>`;
  } else {
    bodyHtml = `<div class="card" style="padding:0;overflow:hidden"><div class="tasks-list-view">
      <div class="task-row head"><span>Tapşırıq</span><span>Status</span><span>Layihə</span><span>Təyin olunan</span><span>Prioritet</span></div>
      ${list.map((t) => `<button type="button" class="task-row" data-task-id="${escapeHtml(t.id)}" style="border-left:0;border-right:0;border-top:0;background:transparent;text-align:left;color:var(--text);cursor:pointer">
        <span class="truncate">${escapeHtml(t.title || "(adsız)")}</span>
        <span><span class="badge badge-${escapeHtml(t.status)}">${escapeHtml(statusLabel(t.status || ""))}</span></span>
        <span class="truncate">${escapeHtml(t.projectName || "—")}</span>
        <span>${escapeHtml(t.assigneeUsername || "—")}</span>
        <span><span class="badge badge-${escapeHtml(t.priority || "medium")}">${escapeHtml(priorityLabel(t.priority || ""))}</span></span>
      </button>`).join("")}
    </div></div>`;
  }
  let detailHtml = "";
  if (tasksState.formOpen) {
    detailHtml = taskFormHtml(null, true);
  } else if (selectedTaskId) {
    const task = tasksState.list.find((t) => t.id === selectedTaskId);
    if (task) detailHtml = taskFormHtml(task, false);
  }
  root.innerHTML = head + toolbar + bodyHtml + detailHtml;
}

async function createTaskFromForm() {
  const payload = readTaskForm();
  if (!payload.title) {
    tasksState.statusMessage = "Başlıq tələb olunur.";
    renderTasks();
    return;
  }
  if (!payload.projectId) {
    tasksState.statusMessage = "Layihə tələb olunur.";
    renderTasks();
    return;
  }
  tasksState.saving = true;
  tasksState.statusMessage = "";
  try {
    await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
    tasksState.saving = false;
    tasksState.formOpen = false;
    toast("Tapşırıq yaradıldı");
    await loadTasks();
  } catch (err) {
    tasksState.saving = false;
    tasksState.statusMessage = err.message || "Tapşırıq yaradılmadı";
    renderTasks();
  }
}

async function saveTaskFromForm(id) {
  const payload = readTaskForm();
  const task = tasksState.list.find((t) => t.id === id);
  if (!task) return;
  if (!isAdmin()) {
    try {
      tasksState.saving = true;
      await api(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: payload.status }) });
      tasksState.saving = false;
      tasksState.statusMessage = "";
      toast("Tapşırıq yeniləndi");
      await loadTasks();
    } catch (err) {
      tasksState.saving = false;
      tasksState.statusMessage = err.message || "Tapşırıq yenilənmədi";
      renderTasks();
    }
    return;
  }
  if (!payload.title) {
    tasksState.statusMessage = "Başlıq tələb olunur.";
    renderTasks();
    return;
  }
  tasksState.saving = true;
  tasksState.statusMessage = "";
  try {
    await api(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
    tasksState.saving = false;
    toast("Tapşırıq yeniləndi");
    await loadTasks();
  } catch (err) {
    tasksState.saving = false;
    tasksState.statusMessage = err.message || "Tapşırıq yenilənmədi";
    renderTasks();
  }
}

async function deleteTask(id) {
  if (!window.confirm("Bu tapşırıq silinsin? Bu əməliyyat geri qaytarıla bilməz.")) return;
  try {
    await api(`/api/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
    toast("Tapşırıq silindi");
    if (selectedTaskId === id) selectedTaskId = null;
    await loadTasks();
  } catch (err) {
    tasksState.statusMessage = err.message || "Tapşırıq silinmədi";
    renderTasks();
  }
}

// ---- Usage view ------------------------------------------------------------
function currentMonth() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
const usageState = { month: currentMonth(), data: null, adminData: null, adminError: "", loading: false, error: "", loadedKey: "" };

function usageBarsHtml(byDay) {
  if (!Array.isArray(byDay) || !byDay.length) return `<div class="empty-state-sm">Bu ay üçün istifadə qeydə alınmayıb.</div>`;
  const days = byDay.slice(-31);
  const totalOf = (d) => (d.inputTokens || 0) + (d.outputTokens || 0) + (d.cachedReadTokens || 0) + (d.cachedWriteTokens || 0);
  const max = Math.max(1, ...days.map(totalOf));
  return `<div class="bar-chart" role="img" aria-label="Gündəlik token istifadəsi">${days.map((d) => {
    const total = totalOf(d);
    const pct = Math.max(2, Math.round((total / max) * 100));
    return `<div class="bar-col" title="${escapeHtml(d.date || "")}: ${escapeHtml(formatNumber(total))} token"><div class="bar" style="height:${pct}%"></div><span class="bar-label">${escapeHtml(String(d.date || "").slice(-2))}</span></div>`;
  }).join("")}</div>`;
}

function usageModelBarsHtml(byModel) {
  if (!Array.isArray(byModel) || !byModel.length) return `<div class="empty-state-sm">Model istifadəsi qeydə alınmayıb.</div>`;
  const totalOf = (m) => (m.inputTokens || 0) + (m.outputTokens || 0) + (m.cachedReadTokens || 0) + (m.cachedWriteTokens || 0);
  const max = Math.max(1, ...byModel.map(totalOf));
  return `<div class="hbar-list">${byModel.map((m) => {
    const total = totalOf(m);
    return `<div class="hbar-row"><span class="truncate" title="${escapeHtml(m.model || "")}">${escapeHtml(m.model || "(naməlum)")}</span><div class="hbar-track"><div class="hbar-fill" style="width:${Math.max(2, Math.round((total / max) * 100))}%"></div></div><span class="muted small">${escapeHtml(formatNumber(total))}${m.costUsd != null ? ` · ${escapeHtml(fmtUsd(m.costUsd))}` : ""}</span></div>`;
  }).join("")}</div>`;
}

function usageLimitsHtml(limits, pricing, totals) {
  const lim = limits || {};
  const rows = [];
  if (lim.aiMonthlyTokenLimit != null) {
    const used = totals?.totalTokens || 0;
    const pct = Math.min(100, (used / lim.aiMonthlyTokenLimit) * 100);
    rows.push(`<div class="limit-row"><div class="limit-head"><span>Aylıq token büdcəsi</span><span class="limit-val">${escapeHtml(formatNumber(used))} / ${escapeHtml(formatNumber(lim.aiMonthlyTokenLimit))}${lim.tokensRemaining != null ? ` · ${escapeHtml(formatNumber(lim.tokensRemaining))} qalıb` : ""}</span></div><div class="meter ${lim.exceeded && lim.reason === "tokens" ? "err" : pct >= 85 ? "warn" : ""}"><span style="width:${pct}%"></span></div></div>`);
  }
  if (lim.aiMonthlyCostLimit != null) {
    const used = totals?.costUsd;
    const pct = used != null ? Math.min(100, (used / lim.aiMonthlyCostLimit) * 100) : 0;
    rows.push(`<div class="limit-row"><div class="limit-head"><span>Aylıq xərc büdcəsi</span><span class="limit-val">${used != null ? `${escapeHtml(fmtUsd(used))} / ${escapeHtml(fmtUsd(lim.aiMonthlyCostLimit))}` : `limit ${escapeHtml(fmtUsd(lim.aiMonthlyCostLimit))} · xərc əlçatan deyil`}${lim.costRemaining != null ? ` · ${escapeHtml(fmtUsd(lim.costRemaining))} qalıb` : ""}</span></div><div class="meter ${lim.exceeded && lim.reason === "cost" ? "err" : pct >= 85 ? "warn" : ""}"><span style="width:${pct}%"></span></div></div>`);
  }
  if (!rows.length) rows.push(`<div class="muted small">Bu hesab üçün aylıq limit konfiqurasiya edilməyib.</div>`);
  if (lim.exceeded) rows.push(`<div class="ws-status error" style="margin-top:8px">Büdcə aşıldı (${escapeHtml(budgetReasonLabel(lim.reason || "limit"))}). Limit artırılmadək və ya ay yenilənmədək yeni sorğular rədd ediləcək.</div>`);
  if (pricing && pricing.configured === false) rows.push(`<div class="muted small" style="margin-top:8px">Serverdə model qiymətləri konfiqurasiya edilmədiyi üçün xərc təxminləri gizlədilib (AETHER_MODEL_PRICES). Token istifadəsi realdır.</div>`);
  return rows.join("");
}

async function loadUsage() {
  const monthInput = $("#usage-month");
  if (monthInput && /^\d{4}-\d{2}$/.test(monthInput.value)) usageState.month = monthInput.value;
  const key = `${usageState.month}|${isAdmin() ? "admin" : "me"}`;
  usageState.loading = true;
  if (!usageState.data || usageState.loadedKey !== key) renderUsage();
  const jobs = [api(`/api/usage/me?month=${encodeURIComponent(usageState.month)}`)];
  if (isAdmin()) jobs.push(api(`/api/usage?month=${encodeURIComponent(usageState.month)}`));
  const settled = await Promise.allSettled(jobs);
  const meRes = settled[0];
  if (meRes.status === "fulfilled") {
    usageState.data = meRes.value || null;
    usageState.error = "";
  } else {
    usageState.error = meRes.reason?.status === 404 ? "İstifadə API-si bu serverdə hələ əlçatan deyil." : meRes.reason?.message || "İstifadə yüklənmədi";
  }
  if (isAdmin() && settled[1]) {
    if (settled[1].status === "fulfilled") {
      usageState.adminData = settled[1].value || null;
      usageState.adminError = "";
    } else {
      usageState.adminData = null;
      usageState.adminError = settled[1].reason?.status === 404 ? "Admin istifadə API-si bu serverdə hələ əlçatan deyil." : settled[1].reason?.message || "Komanda istifadəsi yüklənmədi";
    }
  }
  usageState.loading = false;
  usageState.loadedKey = key;
  if (currentView === "usage") renderUsage();
}

function usageTotalsKpis(totals, pricing) {
  const t = totals || {};
  const kpis = [
    ["Giriş tokenləri", formatNumber(t.inputTokens || 0)],
    ["Çıxış tokenləri", formatNumber(t.outputTokens || 0)],
    ["Keşdən oxuma", formatNumber(t.cachedReadTokens || 0)],
    ["Keşə yazma", formatNumber(t.cachedWriteTokens || 0)],
    ["Cəmi tokenlər", formatNumber(t.totalTokens || 0)],
    ["Sorğular", String(t.requests || 0)],
  ];
  if (t.costUsd != null) kpis.push(["Təxmini xərc", fmtUsd(t.costUsd)]);
  else kpis.push(["Təxmini xərc", "—"]);
  return `<div class="kpi-strip">${kpis.map(([l, v]) => `<div class="kpi"><div class="kpi-label">${escapeHtml(l)}</div><div class="kpi-value">${escapeHtml(v)}</div>${l === "Təxmini xərc" && t.costUsd == null ? `<div class="kpi-sub">${pricing?.configured === false ? "qiymətlər konfiqurasiya edilməyib" : "qiymətləndirilən istifadə yoxdur"}</div>` : ""}</div>`).join("")}</div>`;
}

function renderUsage() {
  const root = ui.usageRoot;
  if (!root) return;
  const head = `<div class="view-page-head">
    <div><h1>AI İstifadəsi</h1><p>Jcode sessiyalarından qeydə alınmış real token istifadəsi. Xərclər yalnız serverdə qiymətlər konfiqurasiya edildikdə göstərilir.</p></div>
    <div class="row" style="margin-left:auto">
      <input id="usage-month" class="input input-sm" type="month" value="${escapeHtml(usageState.month)}" aria-label="Ay" lang="az" />
      <button class="btn-ghost btn-sm" type="button" id="usage-refresh-btn">Yenilə</button>
    </div>
  </div>`;
  if (usageState.loading && !usageState.data) {
    root.innerHTML = head + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
    return;
  }
  if (usageState.error) {
    root.innerHTML = head + `<div class="unavailable-state"><div class="state-title">İstifadə əlçatan deyil</div><div>${escapeHtml(usageState.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" id="usage-retry-btn">Yenidən cəhd et</button></div></div>`;
    return;
  }
  const data = usageState.data;
  if (!data) {
    root.innerHTML = head + `<div class="empty-state-sm">İstifadə məlumatı yoxdur.</div>`;
    return;
  }
  const totals = data.totals || {};
  const pricing = data.pricing || {};
  let html = `${head}
    ${usageTotalsKpis(totals, pricing)}
    <div style="height:16px"></div>
    <div class="usage-grid">
      <div class="card"><div class="card-title">Modelə görə</div>${usageModelBarsHtml(data.byModel)}</div>
      <div class="card"><div class="card-title">Günə görə</div>${usageBarsHtml(data.byDay)}</div>
      <div class="card usage-full"><div class="card-title">Limitlər və qiymətlər</div>${usageLimitsHtml(data.limit, pricing, totals)}</div>`;
  if (isAdmin()) {
    if (usageState.adminError) {
      html += `<div class="card usage-full"><div class="card-title">Komanda istifadəsi</div><div class="unavailable-state"><div class="state-title">Komanda istifadəsi əlçatan deyil</div>${escapeHtml(usageState.adminError)}</div></div>`;
    } else if (usageState.adminData) {
      const users = Array.isArray(usageState.adminData.users) ? usageState.adminData.users : [];
      html += `<div class="card usage-full"><div class="card-title">Komanda istifadəsi · ${escapeHtml(usageState.adminData.month || usageState.month)}</div>
        <div class="data-table-wrap"><table class="data-table"><thead><tr><th>İstifadəçi</th><th>Rol</th><th class="num">Giriş</th><th class="num">Çıxış</th><th class="num">Keş</th><th class="num">Cəmi</th><th class="num">Sorğular</th><th class="num">Xərc</th><th>Limitlər</th></tr></thead><tbody>
        ${users.length ? users.map((u) => `<tr>
          <td class="cell-main">${escapeHtml(u.username || u.userId || "")}</td>
          <td><span class="badge badge-${escapeHtml(u.role || "developer")}">${escapeHtml(roleLabel(u.role || ""))}</span></td>
          <td class="num">${escapeHtml(formatNumber(u.inputTokens || 0))}</td>
          <td class="num">${escapeHtml(formatNumber(u.outputTokens || 0))}</td>
          <td class="num">${escapeHtml(formatNumber((u.cachedReadTokens || 0) + (u.cachedWriteTokens || 0)))}</td>
          <td class="num">${escapeHtml(formatNumber(u.totalTokens || 0))}</td>
          <td class="num">${escapeHtml(String(u.requests || 0))}</td>
          <td class="num">${u.costUsd != null ? escapeHtml(fmtUsd(u.costUsd)) : "—"}</td>
          <td>${u.limit?.aiMonthlyTokenLimit != null ? `token ${escapeHtml(formatNumber(u.limit.aiMonthlyTokenLimit))}` : ""}${u.limit?.aiMonthlyCostLimit != null ? ` ${u.limit.aiMonthlyTokenLimit != null ? "·" : ""} xərc ${escapeHtml(fmtUsd(u.limit.aiMonthlyCostLimit))}` : ""}${u.limit?.exceeded ? ` <span class="badge badge-err">aşılıb</span>` : ""}</td>
        </tr>`).join("") : `<tr><td colspan="9" class="muted">Bu ay üçün istifadə qeydə alınmayıb.</td></tr>`}
        </tbody></table></div></div>`;
    }
  }
  html += `</div>`;
  root.innerHTML = html;
}

// ---- Terminal view (sandboxed command console, only when runtime available) --
const terminalState = { status: null, error: "", loading: false, entries: [], history: [], historyIndex: -1, busy: false, projectId: null };

async function loadRuntimeStatus() {
  terminalState.loading = true;
  if (!terminalState.status) renderTerminal();
  try {
    const data = await api("/api/runtime/status");
    terminalState.status = data?.terminal || null;
    terminalState.error = "";
    if (terminalState.status && !terminalState.projectId) {
      terminalState.projectId = activeProjectId || projects[0]?.id || null;
    }
  } catch (err) {
    terminalState.error = err.status === 404 ? "Runtime statusu API-si bu serverdə hələ əlçatan deyil. Terminal deaktiv qalır." : err.message || "Runtime statusu yüklənmədi";
  } finally {
    terminalState.loading = false;
    if (currentView === "terminal") renderTerminal();
  }
}

function terminalEntryHtml(e) {
  if (e.pending) return `<div class="terminal-entry"><div class="terminal-cmd">${escapeHtml(e.command)}</div><div class="terminal-meta">işləyir…</div></div>`;
  if (e.error) return `<div class="terminal-entry"><div class="terminal-cmd">${escapeHtml(e.command)}</div><div class="terminal-out err">${escapeHtml(e.error)}</div></div>`;
  const meta = `${e.exitCode != null ? `çıxış kodu ${e.exitCode}` : ""}${e.signal ? ` · siqnal ${e.signal}` : ""}${e.timedOut ? " · vaxt bitdi" : ""}${e.truncated ? " · çıxış kəsildi" : ""}${e.durationMs != null ? ` · ${e.durationMs} ms` : ""}${e.provider ? ` · ${e.provider}` : ""}`;
  return `<div class="terminal-entry">
    <div class="terminal-cmd">${escapeHtml(e.command)}</div>
    <div class="terminal-meta">${escapeHtml(meta)}</div>
    ${e.stdout ? `<div class="terminal-out">${escapeHtml(e.stdout)}</div>` : ""}
    ${e.stderr ? `<div class="terminal-out err">${escapeHtml(e.stderr)}</div>` : ""}
  </div>`;
}

function renderTerminal() {
  const root = ui.terminalRoot;
  if (!root) return;
  const setStatusBadge = (text, cls) => {
    if (!ui.terminalStatus) return;
    ui.terminalStatus.textContent = text;
    ui.terminalStatus.className = `badge ${cls || ""}`;
  };
  if (terminalState.loading && !terminalState.status) {
    setStatusBadge("yoxlanılır…", "");
    root.innerHTML = `<div class="editor-state"><div class="skeleton skeleton-row" style="width:50%"></div></div>`;
    return;
  }
  if (terminalState.error) {
    setStatusBadge("unavailable", "badge-err");
    root.innerHTML = `<div class="editor-state"><div class="state-title">Terminal əlçatan deyil</div><div>${escapeHtml(terminalState.error)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-terminal-action="refresh">Statusu yenidən yoxla</button></div></div>`;
    return;
  }
  const t = terminalState.status;
  if (!t || !t.available) {
    setStatusBadge("deaktiv", "badge-warn");
    const reason = terminalReasonLabel(t?.reason) || "Sandbox terminal mühiti bu serverdə əlçatan deyil.";
    root.innerHTML = `<div class="editor-state">
      <div class="state-title">Sandbox terminal əlçatan deyil</div>
      <div style="max-width:520px">${escapeHtml(reason)}</div>
      ${t ? `<div class="muted small">Konfiqurasiya: ${t.configured ? "bəli" : "xeyr"} · Provayder: ${escapeHtml(t.provider || "yoxdur")} · İş sahəsi girişi: ${escapeHtml(workspaceAccessLabel(t.workspaceAccess || "yoxdur"))}</div>` : ""}}
      <div class="muted small">Burada host shell açılmır. Əmr konsolu yalnız server <code>terminal.available</code> bildirdikdə aktivləşir.</div>
      <div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-terminal-action="refresh">Statusu yenidən yoxla</button></div>
    </div>`;
    return;
  }
  setStatusBadge("əlçatandır", "badge-ok");
  const projOptions = projects.map((p) => `<option value="${escapeHtml(p.id)}" ${terminalState.projectId === p.id ? "selected" : ""}>${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</option>`).join("");
  const limits = t.limits || {};
  root.innerHTML = `
    <div class="view-page-head" style="padding:8px 14px;margin:0;border-bottom:1px solid #23232b;background:var(--bg-panel)">
      <span class="muted small">Provayder: ${escapeHtml(t.provider || "konteyner")} · İmaj: <code>${escapeHtml(t.image || "")}</code> · Şəbəkə: ${escapeHtml(t.network || "")} · ${escapeHtml(workspaceAccessLabel(t.workspaceAccess || ""))}${limits.timeoutMs ? ` · timeout ${Math.round(limits.timeoutMs / 1000)}san` : ""}${limits.outputBytes ? ` · çıxış limiti ${escapeHtml(formatBytes(limits.outputBytes))}` : ""}</span>
      <select id="terminal-project" class="input input-sm" aria-label="Terminal layihəsi" style="width:auto;margin-left:auto">${projOptions || `<option value="">Layihə yoxdur</option>`}</select>
    </div>
    <div class="terminal-log" id="terminal-log" role="log" aria-live="polite">${terminalState.entries.length ? terminalState.entries.map(terminalEntryHtml).join("") : `<span class="muted small">Hələ əmr yoxdur. İş sahənizə qarşı izolyasiya edilmiş konteynerdə işləyir; standart iş sahəsi girişi yalnız oxudur.</span>`}</div>
    <div class="terminal-input-row">
      <span class="prompt-char" aria-hidden="true">$</span>
      <input id="terminal-input" type="text" placeholder="${terminalState.projectId ? "Əmr daxil edin…" : "Əvvəlcə layihə seçin"}" aria-label="Terminal əmri" autocomplete="off" spellcheck="false" ${terminalState.busy || !terminalState.projectId ? "disabled" : ""} />
      <button class="btn-primary btn-sm" type="button" data-terminal-action="run" ${terminalState.busy || !terminalState.projectId ? "disabled" : ""}>${terminalState.busy ? "İşləyir…" : "İcra et"}</button>
    </div>`;
  const log = $("#terminal-log");
  if (log && terminalState.entries.length) log.scrollTop = log.scrollHeight;
  const input = $("#terminal-input");
  if (input) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        runTerminalCommand();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (!terminalState.history.length) return;
        terminalState.historyIndex = Math.min(terminalState.history.length - 1, terminalState.historyIndex + 1);
        input.value = terminalState.history[terminalState.history.length - 1 - terminalState.historyIndex] || "";
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        terminalState.historyIndex = Math.max(-1, terminalState.historyIndex - 1);
        input.value = terminalState.historyIndex < 0 ? "" : terminalState.history[terminalState.history.length - 1 - terminalState.historyIndex] || "";
      }
    });
  }
}

async function runTerminalCommand() {
  if (terminalState.busy) return;
  const input = $("#terminal-input");
  const command = (input?.value || "").trim();
  if (!command) return;
  const t = terminalState.status;
  if (!t?.available) return;
  const projectId = terminalState.projectId;
  if (!projectId) {
    toast("Əvvəlcə layihə seçin", true);
    return;
  }
  terminalState.history.push(command);
  terminalState.historyIndex = -1;
  terminalState.busy = true;
  const pending = { command, pending: true };
  terminalState.entries.push(pending);
  renderTerminal();
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/terminal/exec`, {
      method: "POST",
      body: JSON.stringify({ command }),
    });
    const idx = terminalState.entries.indexOf(pending);
    const entry = { command, stdout: data.stdout || "", stderr: data.stderr || "", exitCode: data.exitCode, signal: data.signal, timedOut: data.timedOut, truncated: data.truncated, durationMs: data.durationMs, provider: data.provider };
    if (idx >= 0) terminalState.entries[idx] = entry;
    else terminalState.entries.push(entry);
  } catch (err) {
    const idx = terminalState.entries.indexOf(pending);
    const entry = { command, error: err.message || "İcra alınmadı" };
    if (idx >= 0) terminalState.entries[idx] = entry;
    else terminalState.entries.push(entry);
  } finally {
    terminalState.busy = false;
    if (currentView === "terminal") renderTerminal();
  }
}

// ---- Admin: Security / GitHub / Usage / System / System settings ------------
const adminSecurityState = { events: [], sessions: [], eventsError: "", sessionsError: "", loading: false, filterType: "", filterSeverity: "", q: "", expanded: null };

async function loadAdminSecurity() {
  const root = $("#admin-security");
  if (!root) return;
  adminSecurityState.loading = true;
  root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  const params = new URLSearchParams();
  params.set("limit", "200");
  if (adminSecurityState.filterType) params.set("type", adminSecurityState.filterType);
  const [ev, sess] = await Promise.allSettled([
    api(`/api/security/events?${params.toString()}`),
    api("/api/security/sessions"),
  ]);
  if (ev.status === "fulfilled") {
    adminSecurityState.events = Array.isArray(ev.value) ? ev.value : [];
    adminSecurityState.eventsError = "";
  } else {
    adminSecurityState.events = [];
    adminSecurityState.eventsError = ev.reason?.status === 404 ? "Təhlükəsizlik hadisələri API-si bu serverdə hələ əlçatan deyil." : ev.reason?.message || "Təhlükəsizlik hadisələri yüklənmədi";
  }
  if (sess.status === "fulfilled") {
    adminSecurityState.sessions = Array.isArray(sess.value?.sessions) ? sess.value.sessions : [];
    adminSecurityState.sessionsError = "";
  } else {
    adminSecurityState.sessions = [];
    adminSecurityState.sessionsError = sess.reason?.status === 404 ? "Təhlükəsizlik sessiyaları API-si bu serverdə hələ əlçatan deyil." : sess.reason?.message || "Aktiv sessiyalar yüklənmədi";
  }
  adminSecurityState.loading = false;
  renderAdminSecurity();
}

function renderAdminSecurity() {
  const root = $("#admin-security");
  if (!root) return;
  const st = adminSecurityState;
  const q = st.q.trim().toLowerCase();
  const events = st.events.filter((e) => {
    if (st.filterSeverity && e.severity !== st.filterSeverity) return false;
    if (st.filterType && !String(e.type || "").startsWith(st.filterType)) return false;
    if (q && !`${e.type || ""} ${e.username || ""} ${e.ip || ""} ${formatStructuredDetail(e.detail)}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const eventHtml = st.eventsError
    ? `<div class="unavailable-state"><div class="state-title">Təhlükəsizlik hadisələri əlçatan deyil</div><div>${escapeHtml(st.eventsError)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-action="security-refresh">Yenidən cəhd et</button></div></div>`
    : events.length
      ? `<div class="sec-event-list">${events.slice(0, 200).map((e, i) => `<div>
          <div class="sec-event" data-sec-idx="${i}" role="button" tabindex="0">
            <span class="audit-time">${escapeHtml(formatTimestamp(e.at))}</span>
            <span class="sec-sev ${escapeHtml(e.severity || "info")}">${escapeHtml(severityLabel(e.severity || "info"))}</span>
            <span class="truncate"><strong>${escapeHtml(eventTypeLabel(e.type || ""))}</strong> · ${escapeHtml(e.username || "—")}</span>
            <span class="truncate muted">${escapeHtml(eventDetailText(e))}</span>
          </div>
          ${st.expanded === i ? `<div class="card" style="margin:4px 0 8px">
            <div class="system-kv"><span>Hadisə</span><span>${escapeHtml(eventTypeLabel(e.type || ""))}</span></div>
            <div class="system-kv"><span>İcraçı</span><span>${escapeHtml(e.username || "—")}${e.userId ? ` · ${escapeHtml(e.userId)}` : ""}</span></div>
            <div class="system-kv"><span>Ciddilik</span><span>${escapeHtml(severityLabel(e.severity || "info"))}</span></div>
            <div class="system-kv"><span>IP</span><span>${escapeHtml(e.ip || "—")}</span></div>
            <div class="system-kv"><span>Brauzer agenti</span><span>${escapeHtml(e.userAgent || "—")}</span></div>
            <div class="system-kv"><span>Vaxt</span><span>${escapeHtml(formatTimestamp(e.at))} (${escapeHtml(String(e.at || ""))})</span></div>
            <div class="system-kv"><span>Detal</span><span>${escapeHtml(formatStructuredDetail(e.detail))}</span></div>
            <div class="system-kv"><span>Hadisə ID</span><span>${escapeHtml(e.id || "—")}</span></div>
          </div>` : ""}
        </div>`).join("")}</div>`
      : `<div class="empty-state-sm">Filtrlərə uyğun təhlükəsizlik hadisəsi yoxdur.</div>`;
  const sessionsHtml = st.sessionsError
    ? `<div class="unavailable-state"><div class="state-title">Aktiv sessiyalar əlçatan deyil</div><div>${escapeHtml(st.sessionsError)}</div></div>`
    : st.sessions.length
      ? `<div class="data-table-wrap"><table class="data-table"><thead><tr><th>İstifadəçi</th><th>Rol</th><th>IP</th><th>Yaradıldı</th><th>Son görünmə</th><th>Bitir</th><th></th></tr></thead><tbody>
        ${st.sessions.map((s) => `<tr>
          <td class="cell-main">${escapeHtml(s.username || s.userId || "")}${s.current ? ` <span class="badge badge-info">bu sessiya</span>` : ""}</td>
          <td>${escapeHtml(roleLabel(s.role || ""))}</td>
          <td class="mono small">${escapeHtml(s.ip || "—")}</td>
          <td class="small">${escapeHtml(formatTimestamp(s.createdAt))}</td>
          <td class="small">${escapeHtml(formatTimestamp(s.lastSeenAt))}</td>
          <td class="small">${escapeHtml(formatTimestamp(s.expiresAt))}</td>
          <td class="cell-actions"><button class="btn-ghost btn-sm danger" type="button" data-revoke-session="${escapeHtml(s.id)}">Ləğv et</button></td>
        </tr>`).join("")}
        </tbody></table></div>`
      : `<div class="empty-state-sm">Aktiv sessiya bildirilməyib.</div>`;
  const mfa = authState.user?.mfaEnabled ? `<span class="badge badge-ok">MFA aktivdir</span>` : `<span class="badge badge-warn">MFA aktiv deyil</span>`;
  root.innerHTML = `
    <div class="card" style="margin-bottom:12px"><div class="row-wrap"><span class="muted small">Hesabınız:</span> <strong>${escapeHtml(authState.user?.username || "local")}</strong> ${mfa} <span class="muted small">MFA-nı Tənzimləmələr → Hesab və Təhlükəsizlik bölməsində idarə edin.</span><button class="btn-ghost btn-sm" type="button" data-admin-action="security-refresh" style="margin-left:auto">Yenilə</button></div></div>
    <div class="card" style="margin-bottom:12px">
      <div class="overview-panel-head"><h2>Təhlükəsizlik hadisələri</h2><span class="muted small">${events.length} / ${st.events.length}</span></div>
      <div class="table-toolbar">
        <input id="sec-filter-q" class="ws-input" type="search" placeholder="Tip, istifadəçi, IP, detal axtar…" value="${escapeHtml(st.q)}" aria-label="Təhlükəsizlik hadisələrində axtar" autocomplete="off" />
        <select id="sec-filter-type" class="ws-input" aria-label="Hadisə tipinə görə filtr et" style="width:auto">
          <option value="">Bütün tiplər</option>
          ${["auth.login", "auth.login.failed", "auth.login.mfa", "auth.mfa", "security.session", "workspace.", "change.", "permission."].map((t) => `<option value="${t}" ${st.filterType === t ? "selected" : ""}>${eventTypeLabel(t)}</option>`).join("")}
        </select>
        <select id="sec-filter-severity" class="ws-input" aria-label="Ciddiliyə görə filtr et" style="width:auto">
          <option value="">Bütün ciddiliklər</option>
          ${["info", "warning", "critical"].map((s) => `<option value="${s}" ${st.filterSeverity === s ? "selected" : ""}>${severityLabel(s)}</option>`).join("")}
        </select>
        <span class="muted small">Uğursuz girişlər autentifikasiya uğursuzluqlarıdır, təsdiqlənmiş hücumlar deyil.</span>
      </div>
      ${eventHtml}
    </div>
    <div class="card">
      <div class="overview-panel-head"><h2>Aktiv sessiyalar</h2><span class="muted small">${st.sessions.length}</span></div>
      ${sessionsHtml}
    </div>`;
}

function createAdminGithubWizard() {
  return {
    open: false,
    step: 2,
    repo: null,
    branches: null,
    branchesError: "",
    branchesLoading: false,
    name: "",
    branch: "",
    permissionPaths: "**",
    users: null,
    usersError: "",
    selectedUsers: new Set(),
    submitting: false,
    progress: null,
    error: "",
    created: null,
    permissionFailures: [],
  };
}

const adminGithubState = {
  status: null,
  statusError: "",
  projects: [],
  projectId: null,
  branches: null,
  branchesError: "",
  pulls: null,
  pullsError: "",
  loading: false,
  connection: null,
  connectionError: "",
  oauth: null,
  serverIntegration: null,
  capabilities: null,
  repoQuery: "",
  repoSearchQuery: "",
  repos: [],
  repoPage: 1,
  perPage: 50,
  repoHasMore: false,
  repoTotal: null,
  repoSource: null,
  repoRateLimit: null,
  repoLoading: false,
  repoError: "",
  repoLoaded: false,
  repoRequestId: 0,
  wizard: createAdminGithubWizard(),
  oauthNoticeFor: "",
};

function resetAdminGithubState() {
  adminGithubState.status = null;
  adminGithubState.statusError = "";
  adminGithubState.projects = [];
  adminGithubState.projectId = null;
  adminGithubState.branches = null;
  adminGithubState.branchesError = "";
  adminGithubState.pulls = null;
  adminGithubState.pullsError = "";
  adminGithubState.loading = false;
  adminGithubState.connection = null;
  adminGithubState.connectionError = "";
  adminGithubState.oauth = null;
  adminGithubState.serverIntegration = null;
  adminGithubState.capabilities = null;
  adminGithubState.repoQuery = "";
  adminGithubState.repoSearchQuery = "";
  adminGithubState.repos = [];
  adminGithubState.repoPage = 1;
  adminGithubState.repoHasMore = false;
  adminGithubState.repoTotal = null;
  adminGithubState.repoSource = null;
  adminGithubState.repoRateLimit = null;
  adminGithubState.repoLoading = false;
  adminGithubState.repoError = "";
  adminGithubState.repoLoaded = false;
  adminGithubState.repoRequestId = 0;
  adminGithubState.wizard = createAdminGithubWizard();
  adminGithubState.oauthNoticeFor = "";
}

function consumeGithubOAuthNotice() {
  const search = window.location.search || "";
  const params = new URLSearchParams(search);
  const result = params.get("github");
  if (!result) return;
  if (adminGithubState.oauthNoticeFor === search) return;
  adminGithubState.oauthNoticeFor = search;
  const reason = params.get("reason") || "";
  if (result === "connected") toast("GitHub hesabı bağlandı");
  else if (result === "denied") toast("GitHub icazəsi ləğv edildi", true);
  else if (result === "not_configured") toast("GitHub OAuth serverdə konfiqurasiya edilməyib", true);
  else if (result === "invalid_state") toast("OAuth state yoxlaması uğursuz oldu. Yenidən cəhd edin.", true);
  else toast(`GitHub bağlantısı alınmadı${reason ? ` (${reason})` : ""}`, true);
  try {
    window.history.replaceState({}, "", window.location.pathname + (window.location.hash || ""));
  } catch {
    /* ignore history failures */
  }
}

function isSafeGitHubAvatar(url) {
  return typeof url === "string" && /^https:\/\/avatars\.githubusercontent\.com\//.test(url);
}

function githubConnectionCardHtml() {
  const st = adminGithubState;
  if (st.connectionError) {
    return `<div class="card" style="margin-bottom:12px">
      <div class="overview-panel-head"><h2>Şəxsi GitHub hesabı</h2><button class="btn-ghost btn-sm" type="button" data-admin-action="github-refresh">Yenilə</button></div>
      <div class="unavailable-state"><div class="state-title">GitHub bağlantısı əlçatan deyil</div><div>${escapeHtml(st.connectionError)}</div></div>
    </div>`;
  }
  const conn = st.connection;
  const oauth = st.oauth || {};
  if (conn?.connected) {
    const avatar = isSafeGitHubAvatar(conn.avatarUrl)
      ? `<img class="github-account-avatar" src="${escapeHtml(conn.avatarUrl)}" alt="" width="40" height="40" loading="lazy" />`
      : `<span class="github-account-avatar github-account-avatar-fallback" aria-hidden="true">${escapeHtml((conn.login || "?").slice(0, 1).toUpperCase())}</span>`;
    const scopes = Array.isArray(conn.scopes) && conn.scopes.length ? conn.scopes.join(", ") : "göstərilməyib";
    return `<div class="card github-connect-card" style="margin-bottom:12px">
      <div class="overview-panel-head"><h2>Şəxsi GitHub hesabı</h2><div class="row-wrap"><span class="badge badge-ok">Bağlıdır</span><button class="btn-ghost btn-sm" type="button" data-github-action="disconnect">Bağlantını kəs</button></div></div>
      <div class="github-account">
        ${avatar}
        <div class="github-account-main">
          <div class="row-wrap"><strong>@${escapeHtml(conn.login || "")}</strong>${conn.name ? `<span class="muted small">${escapeHtml(conn.name)}</span>` : ""}</div>
          <div class="muted small">Bağlandı: ${conn.connectedAt ? escapeHtml(formatTimestamp(conn.connectedAt)) : "məlum deyil"} · Scope-lar: ${escapeHtml(scopes)}</div>
        </div>
      </div>
      <div class="muted small" style="margin-top:8px">Şəxsi hesab yalnız repository kəşfi və oxuma üçün istifadə olunur. Push və sinxronizasiya server GitHub App/token axını ilə aparılır; bu bağlantı admin hüququ və ya avtomatik push icazəsi vermir.</div>
    </div>`;
  }
  const missing = Array.isArray(oauth.missing) && oauth.missing.length ? oauth.missing.join(", ") : "GITHUB_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_SECRET, GITHUB_OAUTH_REDIRECT_URI";
  const configured = Boolean(oauth.configured);
  return `<div class="card github-connect-card" style="margin-bottom:12px">
    <div class="overview-panel-head"><h2>Şəxsi GitHub hesabı</h2><span class="badge">Bağlanmayıb</span></div>
    ${configured
      ? `<div class="muted small" style="margin-bottom:10px">Repository siyahısını görmək və layihə idxal etmək üçün şəxsi GitHub hesabınızı bağlayın.</div>
         <div class="admin-actions-row"><button class="btn-primary btn-sm" type="button" data-github-action="connect">GitHub hesabını bağla</button></div>`
      : `<div class="unavailable-state"><div class="state-title">GitHub OAuth serverdə konfiqurasiya edilməyib</div><div>Lazımi mühit dəyişənləri: <code>${escapeHtml(missing)}</code></div><div class="muted small" style="margin-top:6px">Konfiqurasiya olmadan bağlantı düyməsi göstərilmir və saxta "bağlıdır" vəziyyəti yaradılmır.</div></div>`}
  </div>`;
}

function renderGithubRepoCard(repo) {
  return `<div class="github-repo-card${repo.imported ? " is-imported" : ""}">
    <div class="github-repo-head">
      <div class="github-repo-title"><strong>${escapeHtml(repo.fullName)}</strong>${repo.archived ? ` <span class="badge">Arxivləşdirilib</span>` : ""}</div>
      <span class="badge ${repo.private ? "badge-warn" : "badge-info"}">${escapeHtml(repoVisibilityLabel(repo))}</span>
    </div>
    <div class="muted small github-repo-desc">${escapeHtml(repo.description || "Təsvir yoxdur.")}</div>
    <div class="github-repo-meta muted small">
      ${repo.language ? `<span>${escapeHtml(repo.language)}</span>` : ""}
      <span>Budaq: ${escapeHtml(repo.defaultBranch || "məlum deyil")}</span>
      ${repo.updatedAt ? `<span>Yeniləndi: ${escapeHtml(formatTimestamp(repo.updatedAt))}</span>` : ""}
    </div>
    <div class="github-repo-actions">
      <span class="muted small">${escapeHtml(repoImportedLabel(repo))}</span>
      ${repo.imported ? "" : `<button class="btn-primary btn-sm" type="button" data-github-repo-import="${escapeHtml(repo.fullName)}">İdxal et</button>`}
    </div>
  </div>`;
}

function renderGithubRepoResults() {
  const st = adminGithubState;
  const importedSet = new Set(st.projects.map((p) => `${p.owner}/${p.repo}`.toLowerCase()));
  const repos = st.repos.map((repo) => ({
    ...repo,
    imported: importedSet.has(String(repo.fullName || "").toLowerCase()) || repo.imported,
  }));
  const filtered = sortedRepoList(filterRepoList(repos, st.repoQuery), "updated");
  const summary = repoPickerSummary(repos);
  const meta = `<div class="github-repo-summary muted small" role="status">Yükləndi: ${summary.total} repo · ${summary.imported} artıq layihədədir · ${summary.privateCount} şəxsi · ${summary.publicCount} ictimai${st.repoQuery.trim() ? ` · Filtr nəticəsi: ${filtered.length}` : ""}${st.repoSource === "search" && st.repoTotal !== null ? ` · GitHub axtarışı: ${st.repoTotal} nəticə` : ""}${st.repoRateLimit && st.repoRateLimit.remaining !== null ? ` · GitHub API limiti: ${st.repoRateLimit.remaining}` : ""}</div>`;
  if (st.repoLoading && !repos.length) {
    return meta + `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  }
  if (st.repoError) {
    return meta + `<div class="unavailable-state"><div class="state-title">Repolar yüklənmədi</div><div>${escapeHtml(st.repoError)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-github-action="repo-refresh">Yenidən cəhd et</button></div></div>`;
  }
  if (!repos.length) {
    const searched = Boolean(st.repoSearchQuery.trim() || st.repoQuery.trim());
    return meta + `<div class="empty-state-sm">${searched ? "Axtarış üzrə repository tapılmadı." : "Bağlı hesabda əlçatan repository tapılmadı."}</div>`;
  }
  if (!filtered.length) {
    return meta + `<div class="empty-state-sm">Yüklənmiş repolarda nəticə yoxdur. <button class="btn-ghost btn-sm" type="button" data-github-action="repo-search">GitHub-da axtar</button></div>`;
  }
  const more = st.repoHasMore
    ? `<div class="admin-actions-row"><button class="btn-ghost btn-sm" type="button" data-github-action="repo-more" ${st.repoLoading ? "disabled" : ""}>${st.repoLoading ? "Yüklənir..." : "Daha çox yüklə"}</button></div>`
    : "";
  return `${meta}<div class="github-repo-list">${filtered.map(renderGithubRepoCard).join("")}</div>${st.repoLoading ? `<div class="skeleton skeleton-row"></div>` : ""}${more}<div class="muted small" style="margin-top:6px">Axtarış yüklənmiş repolar üzrə işləyir. Bütün GitHub repolarında axtarmaq üçün "GitHub-da axtar" düyməsindən istifadə edin.</div>`;
}

function renderGithubRepoPicker() {
  const st = adminGithubState;
  if (!st.connection?.connected) return "";
  return `<div class="card github-repo-picker" id="github-repo-picker" style="margin-bottom:12px">
    <div class="overview-panel-head"><h2>Repository seçimi</h2><button class="btn-ghost btn-sm" type="button" data-github-action="repo-refresh">Yenilə</button></div>
    <div class="github-repo-toolbar">
      <input id="github-repo-search" class="ws-input" type="search" placeholder="Ad, təsvir və ya dil üzrə axtar" value="${escapeHtml(st.repoQuery)}" aria-label="Repository axtar" />
      <button class="btn-primary btn-sm" type="button" data-github-action="repo-search">GitHub-da axtar</button>
    </div>
    <div id="github-repo-results">${renderGithubRepoResults()}</div>
  </div>`;
}

function renderGithubWizard() {
  const w = adminGithubState.wizard;
  if (!w.open || !w.repo) return "";
  const repo = w.repo;
  const repoSelected = Boolean(repo);
  const branchSelected = Boolean(w.branch);
  const steps = [1, 2, 3, 4]
    .map((n) => {
      const info = wizardStepState(n, { repoSelected, branchSelected });
      const done = Boolean(w.created) || n < w.step;
      const active = !w.created && n === w.step;
      return `<li class="github-wizard-step${done ? " done" : ""}${active ? " active" : ""}"${active ? ` aria-current="step"` : ""}><span class="github-wizard-step-num">${done ? "✓" : n}</span><span>${escapeHtml(info.label)}</span></li>`;
    })
    .join("");
  let body = "";
  if (w.created) {
    const failures = Array.isArray(w.permissionFailures) ? w.permissionFailures : [];
    body = `<div class="github-wizard-success">
      <div class="state-title">Layihə yaradıldı</div>
      <div class="muted small">${escapeHtml(repo.fullName)} repository-si üçün "${escapeHtml(w.created.name || w.name)}" layihəsi yaradıldı.</div>
      ${failures.length ? `<div class="ws-status error" role="alert">Bəzi icazələr tətbiq olunmadı: ${escapeHtml(failures.join("; "))}</div>` : ""}
      <div class="admin-actions-row"><button class="btn-primary btn-sm" type="button" data-admin-path="/admin/projects/${encodeURIComponent(w.created.id)}">Layihəyə bax</button><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-close">Bağla</button></div>
    </div>`;
  } else if (w.step === 2) {
    const branches = Array.isArray(w.branches) ? w.branches : branchOptionList(w.branches);
    const branchOptions = branches
      .map((b) => `<option value="${escapeHtml(b.value)}"${w.branch === b.value ? " selected" : ""}>${escapeHtml(b.label)}${b.protected ? " (qorunur)" : ""}</option>`)
      .join("");
    const branchField = w.branchesLoading
      ? `<div class="skeleton skeleton-row"></div>`
      : w.branchesError
        ? `<div class="unavailable-state"><div class="state-title">Budaqlar yüklənmədi</div><div>${escapeHtml(w.branchesError)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-branches-retry">Yenidən cəhd et</button></div></div>`
        : branchOptions
          ? `<select id="github-wizard-branch" class="ws-input" aria-label="Budaq">${branchOptions}</select>`
          : `<div class="empty-state-sm">Bu repository-də budaq tapılmadı.</div>`;
    const nextState = wizardStepState(2, { repoSelected, branchSelected });
    const canNext = nextState.canNext && Boolean(w.name.trim());
    body = `<div class="github-wizard-body">
      <div class="github-wizard-selected"><strong>${escapeHtml(repo.fullName)}</strong><span class="muted small">${escapeHtml(repoVisibilityLabel(repo))}${repo.defaultBranch ? ` · default: ${escapeHtml(repo.defaultBranch)}` : ""}</span></div>
      <div class="field"><label for="github-wizard-name">Layihə adı</label><input id="github-wizard-name" class="ws-input" type="text" maxlength="120" value="${escapeHtml(w.name)}" autocomplete="off" /></div>
      <div class="field"><label for="github-wizard-branch">Budaq</label>${branchField}<span class="field-hint">Budaqlar bağlı GitHub hesabınızdan real olaraq yüklənir.</span></div>
      ${w.error ? `<div class="ws-status error" role="alert">${escapeHtml(w.error)}</div>` : ""}
      <div class="admin-actions-row"><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-back">Repo seçiminə qayıt</button><button id="github-wizard-next" class="btn-primary btn-sm" type="button" data-github-action="wizard-next"${canNext ? "" : " disabled"}>Növbəti</button></div>
    </div>`;
  } else if (w.step === 3) {
    const usersHtml = w.usersError
      ? `<div class="unavailable-state"><div class="state-title">İstifadəçilər yüklənmədi</div><div>${escapeHtml(w.usersError)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-users-retry">Yenidən cəhd et</button></div></div>`
      : w.users == null
        ? `<div class="skeleton skeleton-row"></div>`
        : !w.users.length
          ? `<div class="empty-state-sm">Seçilə bilən istifadəçi yoxdur.</div>`
          : `<div class="github-user-list">${w.users
              .map((u) => `<label class="github-user-option"><input type="checkbox" data-github-wizard-user="${escapeHtml(u.id)}"${w.selectedUsers.has(u.id) ? " checked" : ""} /><span><strong>${escapeHtml(u.username || u.id)}</strong> <span class="muted small">${escapeHtml(roleLabel(u.role || ""))}</span></span></label>`)
              .join("")}</div>
             <div class="muted small" id="github-wizard-team-count">Seçildi: ${w.selectedUsers.size}</div>`;
    body = `<div class="github-wizard-body">
      <div class="github-wizard-selected"><strong>${escapeHtml(repo.fullName)}</strong><span class="muted small">${escapeHtml(w.name)} · ${escapeHtml(w.branch || "")}</span></div>
      <div class="field"><label>Komanda seçimi (istəyə bağlı)</label>${usersHtml}</div>
      <div class="field"><label for="github-wizard-paths">İcazəli yollar (hər sətirdə bir pattern)</label><textarea id="github-wizard-paths" class="ws-input" rows="2" placeholder="**">${escapeHtml(w.permissionPaths)}</textarea><span class="field-hint">Seçilmiş istifadəçilərə yalnız bu yollar üzrə icazə veriləcək. <code>**</code> bütün repository faylları deməkdir; sonra Layihələr bölməsində dəyişə bilərsiniz.</span></div>
      ${w.error ? `<div class="ws-status error" role="alert">${escapeHtml(w.error)}</div>` : ""}
      <div class="admin-actions-row"><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-back">Geri</button><button class="btn-primary btn-sm" type="button" data-github-action="wizard-next">Növbəti</button></div>
    </div>`;
  } else {
    const selectedNames = [...w.selectedUsers].map((id) => {
      const found = (w.users || []).find((u) => u.id === id);
      return found ? found.username || id : id;
    });
    const paths = String(w.permissionPaths || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    body = `<div class="github-wizard-body">
      <div class="github-wizard-selected"><strong>${escapeHtml(repo.fullName)}</strong><span class="muted small">${escapeHtml(repo.htmlUrl || "")}</span></div>
      <div class="github-review-grid">
        <div><span class="muted small">Layihə adı</span><strong>${escapeHtml(w.name)}</strong></div>
        <div><span class="muted small">Budaq</span><strong>${escapeHtml(w.branch || "")}</strong></div>
        <div><span class="muted small">Komanda</span><strong>${selectedNames.length ? escapeHtml(selectedNames.join(", ")) : "Seçilməyib"}</strong></div>
        <div><span class="muted small">İcazə yolları</span><strong>${paths.length ? escapeHtml(paths.join(", ")) : "Yoxdur"}</strong></div>
      </div>
      <div class="muted small" style="margin-top:8px">Yaratma zamanı server GitHub-dan repository snapshot-ı endirəcək. GitHub push/sync üçün server inteqrasiyası tələb olunur və bu sehrbaz heç bir admin hüququ və ya avtomatik push icazəsi vermir.</div>
      ${w.progress ? `<div class="github-wizard-progress" role="status">${escapeHtml(w.progress.label)}</div>` : ""}
      ${w.error ? `<div class="ws-status error" role="alert">${escapeHtml(w.error)}</div>` : ""}
      <div class="admin-actions-row"><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-back"${w.submitting ? " disabled" : ""}>Geri</button><button class="btn-primary btn-sm" type="button" data-github-action="wizard-create"${w.submitting ? " disabled" : ""}>${w.submitting ? "Yaradılır..." : "Layihəni yarat"}</button></div>
    </div>`;
  }
  return `<section class="card github-import-wizard" id="github-import-wizard" aria-label="GitHub layihə idxal sehrbazı" style="margin-bottom:12px">
    <div class="overview-panel-head"><h2>Layihə idxalı</h2><button class="btn-ghost btn-sm" type="button" data-github-action="wizard-close"${w.submitting ? " disabled" : ""}>Bağla</button></div>
    <ol class="github-wizard-steps">${steps}</ol>
    ${body}
  </section>`;
}

async function loadAdminGithub(opts = {}) {
  const root = $("#admin-github");
  if (!root) return;
  consumeGithubOAuthNotice();
  adminGithubState.loading = true;
  if (!adminGithubState.connection && !adminGithubState.connectionError) {
    root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  }
  const [st, projs, conn] = await Promise.allSettled([
    api("/api/github/status"),
    api("/api/projects"),
    api("/api/github/connection"),
  ]);
  if (st.status === "fulfilled") {
    adminGithubState.status = st.value || null;
    adminGithubState.statusError = "";
  } else {
    adminGithubState.status = null;
    adminGithubState.statusError =
      st.reason?.status === 404
        ? "GitHub statusu API-si bu serverdə hələ əlçatan deyil."
        : st.reason?.message || "GitHub statusu yüklənmədi";
  }
  if (projs.status === "fulfilled") adminGithubState.projects = Array.isArray(projs.value) ? projs.value : [];
  if (!adminGithubState.projectId || !adminGithubState.projects.some((p) => p.id === adminGithubState.projectId)) {
    adminGithubState.projectId = adminGithubState.projects[0]?.id || null;
  }
  let connectionConnected = false;
  if (conn.status === "fulfilled") {
    const payload = conn.value || {};
    adminGithubState.connection =
      payload.connection && typeof payload.connection === "object"
        ? payload.connection
        : { connected: false };
    adminGithubState.oauth = payload.oauth && typeof payload.oauth === "object" ? payload.oauth : null;
    adminGithubState.serverIntegration = payload.serverIntegration || null;
    adminGithubState.capabilities = payload.capabilities || null;
    adminGithubState.connectionError = "";
    connectionConnected = Boolean(adminGithubState.connection.connected);
  } else {
    adminGithubState.connection = null;
    adminGithubState.oauth = null;
    adminGithubState.serverIntegration = null;
    adminGithubState.capabilities = null;
    adminGithubState.connectionError =
      conn.reason?.status === 404
        ? "GitHub bağlantı API-si bu serverdə hələ əlçatan deyil."
        : conn.reason?.message || "GitHub bağlantısı yüklənmədi";
  }
  if (!connectionConnected) {
    adminGithubState.repos = [];
    adminGithubState.repoLoaded = false;
    adminGithubState.repoError = "";
    adminGithubState.repoQuery = "";
    adminGithubState.repoSearchQuery = "";
    adminGithubState.repoPage = 1;
    adminGithubState.repoHasMore = false;
    adminGithubState.repoTotal = null;
    adminGithubState.repoSource = null;
    adminGithubState.repoRateLimit = null;
    adminGithubState.repoRequestId++;
  }
  adminGithubState.loading = false;
  renderAdminGithub();
  if (connectionConnected) {
    await loadAdminGithubRepos({ reset: opts.resetRepos || !adminGithubState.repoLoaded });
  }
  if (adminGithubState.projectId) loadAdminGithubProject(adminGithubState.projectId);
}

async function loadAdminGithubRepos({ reset = false, page = null } = {}) {
  const st = adminGithubState;
  if (!st.connection?.connected) return;
  if (reset) {
    st.repoPage = 1;
    st.repos = [];
    st.repoHasMore = false;
    st.repoTotal = null;
    st.repoError = "";
    st.repoLoaded = false;
  }
  const targetPage = page ?? (reset ? 1 : st.repoPage);
  const requestId = ++st.repoRequestId;
  st.repoLoading = true;
  st.repoError = "";
  if (reset) renderAdminGithub();
  else {
    const results = $("#github-repo-results");
    if (results) results.innerHTML = renderGithubRepoResults();
  }
  try {
    const params = new URLSearchParams({ page: String(targetPage), perPage: String(st.perPage) });
    const q = st.repoSearchQuery.trim();
    if (q) params.set("q", q);
    const data = await api(`/api/github/repos?${params.toString()}`);
    if (requestId !== st.repoRequestId) return;
    const importedSet = new Set(st.projects.map((p) => `${p.owner}/${p.repo}`.toLowerCase()));
    const incoming = normalizeRepoList(Array.isArray(data?.items) ? data.items : [], importedSet);
    st.repos = reset ? incoming : normalizeRepoList([...st.repos, ...incoming], importedSet);
    st.repoPage = Number.isFinite(Number(data?.page)) ? Number(data.page) : targetPage;
    st.repoHasMore = Boolean(data?.hasMore);
    st.repoTotal = typeof data?.total === "number" ? data.total : null;
    st.repoSource = typeof data?.source === "string" ? data.source : null;
    st.repoRateLimit = data?.rateLimit && typeof data.rateLimit === "object" ? data.rateLimit : null;
    st.repoLoaded = true;
  } catch (err) {
    if (requestId !== st.repoRequestId) return;
    st.repoError = err.message || "Repository siyahısı yüklənmədi";
  } finally {
    if (requestId === st.repoRequestId && st.connection?.connected) {
      st.repoLoading = false;
      renderAdminGithub();
    }
  }
}

function openAdminGithubWizard(repo) {
  if (!repo) return;
  adminGithubState.wizard = {
    ...createAdminGithubWizard(),
    open: true,
    step: 2,
    repo,
    name: repo.name || repo.fullName || "",
    branch: repo.defaultBranch || "",
  };
  renderAdminGithub();
  try {
    $("#github-import-wizard")?.scrollIntoView({ block: "nearest" });
  } catch {
    /* ignore scroll failures */
  }
  loadAdminGithubWizardBranches();
}

function closeAdminGithubWizard() {
  const w = adminGithubState.wizard;
  if (w.submitting) return;
  const created = Boolean(w.created);
  adminGithubState.wizard = createAdminGithubWizard();
  renderAdminGithub();
  if (created) loadAdminGithubRepos({ reset: true });
}

async function loadAdminGithubWizardBranches() {
  const w = adminGithubState.wizard;
  const repo = w.repo;
  if (!w.open || !repo) return;
  w.branchesLoading = true;
  w.branchesError = "";
  w.branches = null;
  renderAdminGithub();
  try {
    const data = await api(
      `/api/github/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/branches`,
    );
    if (adminGithubState.wizard !== w || !w.open || w.repo !== repo) return;
    const options = branchOptionList(data?.branches || []);
    w.branches = options;
    if (!w.branch || !options.some((o) => o.value === w.branch)) {
      w.branch =
        repo.defaultBranch && options.some((o) => o.value === repo.defaultBranch)
          ? repo.defaultBranch
          : options[0]?.value || "";
    }
  } catch (err) {
    if (adminGithubState.wizard !== w || !w.open || w.repo !== repo) return;
    w.branchesError = err.message || "Budaqlar yüklənmədi";
  } finally {
    if (adminGithubState.wizard === w && w.open) {
      w.branchesLoading = false;
      renderAdminGithub();
    }
  }
}

async function loadAdminGithubWizardUsers() {
  const w = adminGithubState.wizard;
  if (!w.open) return;
  w.usersError = "";
  w.users = null;
  renderAdminGithub();
  try {
    const list = await api("/api/users");
    if (adminGithubState.wizard !== w || !w.open) return;
    w.users = Array.isArray(list) ? list.filter((u) => u && u.active !== false) : [];
  } catch (err) {
    if (adminGithubState.wizard !== w || !w.open) return;
    w.users = [];
    w.usersError = err.message || "İstifadəçilər yüklənmədi";
  }
  if (adminGithubState.wizard === w && w.open) renderAdminGithub();
}

function syncGithubWizardNextButton() {
  const w = adminGithubState.wizard;
  const btn = $("#github-wizard-next");
  if (!btn || !w.open) return;
  const state = wizardStepState(w.step, { repoSelected: Boolean(w.repo), branchSelected: Boolean(w.branch) });
  const ok = w.step === 2 ? state.canNext && Boolean(w.name.trim()) : state.canNext;
  btn.disabled = !ok || w.submitting;
}

async function adminGithubWizardNext() {
  const w = adminGithubState.wizard;
  if (!w.open || w.created || w.submitting) return;
  if (w.step === 2) {
    if (!String(w.name || "").trim()) {
      w.error = "Layihə adı boş ola bilməz.";
      renderAdminGithub();
      return;
    }
    if (!w.branch) {
      w.error = "Budaq seçin.";
      renderAdminGithub();
      return;
    }
    w.error = "";
    w.step = 3;
    renderAdminGithub();
    if (w.users == null && !w.usersError) await loadAdminGithubWizardUsers();
    return;
  }
  if (w.step === 3) {
    w.error = "";
    w.step = 4;
    renderAdminGithub();
  }
}

function adminGithubWizardBack() {
  const w = adminGithubState.wizard;
  if (!w.open || w.submitting) return;
  w.error = "";
  if (w.step <= 2) {
    closeAdminGithubWizard();
    return;
  }
  w.step -= 1;
  renderAdminGithub();
}

async function createAdminGithubWizardProject() {
  const w = adminGithubState.wizard;
  if (!w.open || w.submitting || w.created) return;
  const repo = w.repo;
  const name = String(w.name || "").trim();
  if (!repo || !name) {
    w.error = "Repository və layihə adı tələb olunur.";
    renderAdminGithub();
    return;
  }
  if (!w.branch) {
    w.error = "Budaq seçilməyib.";
    renderAdminGithub();
    return;
  }
  w.submitting = true;
  w.error = "";
  w.permissionFailures = [];
  w.progress = formatCommitProgress("creating_project");
  renderAdminGithub();
  try {
    const body = {
      repoUrl: repo.htmlUrl || `https://github.com/${repo.owner}/${repo.name}`,
      name,
      defaultBranch: w.branch,
    };
    const created = await api("/api/projects", { method: "POST", body: JSON.stringify(body) });
    w.created = created;
    adminGithubState.projects = [
      ...adminGithubState.projects.filter((p) => p.id !== created.id),
      created,
    ];
    if (w.selectedUsers.size) {
      w.progress = formatCommitProgress("applying_permissions");
      renderAdminGithub();
      const paths = String(w.permissionPaths || "")
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!paths.length) {
        w.permissionFailures.push("İcazə yolları boşdur; istifadəçilərə icazə verilmədi.");
      } else {
        for (const userId of [...w.selectedUsers]) {
          try {
            await api(`/api/projects/${encodeURIComponent(created.id)}/permissions`, {
              method: "PUT",
              body: JSON.stringify({ userId, paths }),
            });
          } catch (err) {
            w.permissionFailures.push(`${userId}: ${err.message || "icazə verilmədi"}`);
          }
        }
      }
    }
    w.progress = formatCommitProgress(w.permissionFailures.length ? "failed" : "completed");
    const fullName = String(repo.fullName || `${repo.owner}/${repo.name}`).toLowerCase();
    adminGithubState.repos = adminGithubState.repos.map((r) =>
      String(r.fullName || "").toLowerCase() === fullName ? { ...r, imported: true } : r,
    );
    await loadAdminProjects().catch(() => {});
    await loadProjects().catch(() => {});
    if (w.permissionFailures.length) toast("Layihə yaradıldı, bəzi icazələr tətbiq olunmadı", true);
    else toast("Layihə yaradıldı");
  } catch (err) {
    w.error = err.message || "Layihə yaradılmadı";
    w.progress = formatCommitProgress("failed");
    toast(w.error, true);
  } finally {
    w.submitting = false;
    renderAdminGithub();
  }
}

async function loadAdminGithubProject(projectId) {
  adminGithubState.projectId = projectId;
  adminGithubState.branches = null;
  adminGithubState.pulls = null;
  adminGithubState.branchesError = "";
  adminGithubState.pullsError = "";
  renderAdminGithub();
  const [br, pr] = await Promise.allSettled([
    api(`/api/projects/${encodeURIComponent(projectId)}/branches`),
    api(`/api/projects/${encodeURIComponent(projectId)}/pulls?state=open`),
  ]);
  if (adminGithubState.projectId !== projectId) return;
  if (br.status === "fulfilled") adminGithubState.branches = Array.isArray(br.value?.branches) ? br.value.branches : [];
  else adminGithubState.branchesError = br.reason?.message || "Budaqlar yüklənmədi";
  if (pr.status === "fulfilled") adminGithubState.pulls = Array.isArray(pr.value?.pulls) ? pr.value.pulls : [];
  else adminGithubState.pullsError = pr.reason?.message || "Pull request-lər yüklənmədi";
  renderAdminGithub();
}

function renderAdminGithub() {
  const root = $("#admin-github");
  if (!root) return;
  const st = adminGithubState;
  const statusCard = st.statusError
    ? `<div class="unavailable-state"><div class="state-title">GitHub statusu əlçatan deyil</div><div>${escapeHtml(st.statusError)}</div></div>`
    : st.status
      ? `<div class="system-grid">
          <div class="system-card"><div class="system-kv"><span>Konfiqurasiya edilib</span><span>${st.status.configured ? "bəli" : "xeyr"}</span></div><div class="system-kv"><span>Autentifikasiya rejimi</span><span>${escapeHtml(st.status.authMode || "yoxdur")}</span></div><div class="system-kv"><span>API bazası</span><span>${escapeHtml(st.status.apiBase || "—")}</span></div></div>
          <div class="system-card"><div class="system-kv"><span>GitHub App</span><span>${st.status.capabilities?.app ? "dəstəklənir" : "konfiqurasiya edilməyib"}</span></div><div class="system-kv"><span>Webhook</span><span>${st.status.webhookConfigured ? "konfiqurasiya edilib" : "konfiqurasiya edilməyib"}</span></div><div class="system-kv"><span>Budaq qoruması API-si</span><span>${st.status.capabilities?.branchProtection ? "dəstəklənir" : "dəstəklənmir"}</span></div></div>
          <div class="system-card"><div class="muted small">${escapeHtml(githubMessageLabel(st.status.message || ""))}</div></div>
        </div>`
      : `<div class="empty-state-sm">GitHub statusu bildirilməyib.</div>`;
  const projectOpts = st.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${st.projectId === p.id ? "selected" : ""}>${escapeHtml(p.name || `${p.owner}/${p.repo}`)}</option>`).join("");
  const branchesHtml = !st.projectId
    ? `<div class="empty-state-sm">Budaqlara baxmaq üçün layihə seçin.</div>`
    : st.branchesError
      ? `<div class="unavailable-state"><div class="state-title">Budaqlar əlçatan deyil</div><div>${escapeHtml(st.branchesError)}</div></div>`
      : st.branches == null
        ? `<div class="skeleton skeleton-row"></div>`
        : st.branches.length
          ? `<div class="data-table-wrap"><table class="data-table"><thead><tr><th>Budaq</th><th>Commit</th><th>Qorunur</th></tr></thead><tbody>${st.branches.map((b) => `<tr><td class="cell-main">${escapeHtml(b.name)}</td><td class="mono small">${escapeHtml(String(b.sha || "").slice(0, 12))}</td><td>${b.protected ? `<span class="badge badge-ok">qorunur</span>` : `<span class="muted small">xeyr</span>`}</td></tr>`).join("")}</tbody></table></div>`
          : `<div class="empty-state-sm">Budaq qaytarılmadı.</div>`;
  const pullsHtml = !st.projectId
    ? `<div class="empty-state-sm">Pull request-lərə baxmaq üçün layihə seçin.</div>`
    : st.pullsError
      ? `<div class="unavailable-state"><div class="state-title">Pull request-lər əlçatan deyil</div><div>${escapeHtml(st.pullsError)}</div></div>`
      : st.pulls == null
        ? `<div class="skeleton skeleton-row"></div>`
        : st.pulls.length
          ? `<div class="stack">${st.pulls.map((p) => `<div class="card" style="padding:10px">
              <div class="row-wrap"><strong>#${escapeHtml(String(p.number))} ${escapeHtml(p.title || "")}</strong>${p.draft ? `<span class="badge">qaralama</span>` : ""}${p.merged ? `<span class="badge badge-ok">birləşdirildi</span>` : `<span class="badge badge-info">${escapeHtml(statusLabel(p.state || ""))}</span>`}</div>
              <div class="muted small">${escapeHtml(p.headRef || "")} → ${escapeHtml(p.baseRef || "")} · ${escapeHtml(p.author || "")} · yeniləndi ${escapeHtml(formatTimestamp(p.updatedAt))}</div>
              ${p.htmlUrl ? `<a href="${escapeHtml(p.htmlUrl)}" target="_blank" rel="noopener noreferrer" class="small">GitHub-da aç</a>` : ""}
            </div>`).join("")}</div>`
          : `<div class="empty-state-sm">Açıq pull request yoxdur.</div>`;
  root.innerHTML = `
    ${githubConnectionCardHtml()}
    ${renderGithubWizard()}
    ${renderGithubRepoPicker()}
    <div class="card" style="margin-bottom:12px"><div class="overview-panel-head"><h2>GitHub inteqrasiyası statusu</h2><button class="btn-ghost btn-sm" type="button" data-admin-action="github-refresh">Yenilə</button></div>${statusCard}
      <div class="muted small" style="margin-top:8px">Birləşdirmə və ya yenidən açma əməliyyatları təqdim olunmur, çünki onlar üçün API mövcud deyil. Pull request-lər dəyişiklik sorğusunun göndərmə axını ilə açılır.</div>
    </div>
    <div class="github-grid">
      <div class="card"><div class="overview-panel-head"><h2>Budaqlar</h2><select id="github-project-select" class="ws-input" aria-label="Layihə" style="width:auto;margin-left:auto">${projectOpts || `<option value="">Layihə yoxdur</option>`}</select></div>${branchesHtml}</div>
      <div class="card"><div class="overview-panel-head"><h2>Açıq pull request-lər</h2></div>${pullsHtml}</div>
    </div>`;
}

const adminUsageState = { month: currentMonth(), data: null, error: "", loading: false };

async function loadAdminUsage() {
  const root = $("#admin-usage");
  if (!root) return;
  const monthInput = $("#admin-usage-month");
  if (monthInput && /^\d{4}-\d{2}$/.test(monthInput.value)) adminUsageState.month = monthInput.value;
  adminUsageState.loading = true;
  if (!adminUsageState.data) root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  try {
    const data = await api(`/api/usage?month=${encodeURIComponent(adminUsageState.month)}`);
    adminUsageState.data = data || null;
    adminUsageState.error = "";
  } catch (err) {
    adminUsageState.data = null;
    adminUsageState.error = err.status === 404 ? "Admin istifadə API-si bu serverdə hələ əlçatan deyil." : err.message || "Komanda istifadəsi yüklənmədi";
  } finally {
    adminUsageState.loading = false;
    renderAdminUsage();
  }
}

function renderAdminUsage() {
  const root = $("#admin-usage");
  if (!root) return;
  const head = `<div class="table-toolbar"><input id="admin-usage-month" class="ws-input" type="month" value="${escapeHtml(adminUsageState.month)}" aria-label="İstifadə ayı" lang="az" style="width:auto" /><button class="btn-ghost btn-sm" type="button" data-admin-action="usage-refresh">Yenilə</button></div>`;
  if (adminUsageState.loading && !adminUsageState.data) {
    root.innerHTML = head + `<div class="skeleton skeleton-row"></div>`;
    return;
  }
  if (adminUsageState.error) {
    root.innerHTML = head + `<div class="unavailable-state"><div class="state-title">Komanda istifadəsi əlçatan deyil</div><div>${escapeHtml(adminUsageState.error)}</div></div>`;
    return;
  }
  const data = adminUsageState.data;
  if (!data) { root.innerHTML = head + `<div class="empty-state-sm">İstifadə məlumatı yoxdur.</div>`; return; }
  const users = Array.isArray(data.users) ? data.users : [];
  const totals = data.totals || {};
  const pricing = data.pricing || {};
  root.innerHTML = `${head}
    <div class="row-wrap" style="margin-bottom:10px"><span class="badge">${escapeHtml(data.month || adminUsageState.month)}</span><span class="muted small">${escapeHtml(formatNumber(totals.totalTokens || 0))} token · ${escapeHtml(String(totals.requests || 0))} sorğu${totals.costUsd != null ? ` · ${escapeHtml(fmtUsd(totals.costUsd))}` : ""}</span>${pricing.configured ? `<span class="badge badge-ok">qiymətlər konfiqurasiya edilib</span>` : `<span class="badge badge-warn">qiymətlər konfiqurasiya edilməyib</span>`}${Array.isArray(pricing.models) && pricing.models.length ? `<span class="muted small">modellər: ${escapeHtml(pricing.models.join(", "))}</span>` : ""}</div>
    <div class="data-table-wrap"><table class="data-table"><thead><tr><th>İstifadəçi</th><th>Rol</th><th class="num">Giriş</th><th class="num">Çıxış</th><th class="num">Keşdən oxuma</th><th class="num">Keşə yazma</th><th class="num">Cəmi</th><th class="num">Sorğular</th><th class="num">Xərc</th><th>Büdcə statusu</th></tr></thead><tbody>
    ${users.length ? users.map((u) => `<tr>
      <td class="cell-main">${escapeHtml(u.username || u.userId || "")}</td>
      <td><span class="badge badge-${escapeHtml(u.role || "developer")}">${escapeHtml(roleLabel(u.role || ""))}</span></td>
      <td class="num">${escapeHtml(formatNumber(u.inputTokens || 0))}</td>
      <td class="num">${escapeHtml(formatNumber(u.outputTokens || 0))}</td>
      <td class="num">${escapeHtml(formatNumber(u.cachedReadTokens || 0))}</td>
      <td class="num">${escapeHtml(formatNumber(u.cachedWriteTokens || 0))}</td>
      <td class="num">${escapeHtml(formatNumber(u.totalTokens || 0))}</td>
      <td class="num">${escapeHtml(String(u.requests || 0))}</td>
      <td class="num">${u.costUsd != null ? escapeHtml(fmtUsd(u.costUsd)) : "—"}</td>
      <td>${u.limit?.aiMonthlyTokenLimit != null ? `token ${escapeHtml(formatNumber(u.limit.aiMonthlyTokenLimit))}` : ""}${u.limit?.aiMonthlyCostLimit != null ? ` ${u.limit?.aiMonthlyTokenLimit != null ? "·" : ""} xərc ${escapeHtml(fmtUsd(u.limit.aiMonthlyCostLimit))}` : ""}${u.limit?.exceeded ? ` <span class="badge badge-err">aşılıb (${escapeHtml(u.limit.reason || "")})</span>` : ""}${!u.limit?.aiMonthlyTokenLimit && !u.limit?.aiMonthlyCostLimit ? `<span class="muted small">limitsiz</span>` : ""}</td>
    </tr>`).join("") : `<tr><td colspan="10" class="muted">Bu ay üçün istifadə qeydə alınmayıb.</td></tr>`}
    </tbody></table></div>`;
}

function systemMetricsHtml(m) {
  if (!m) return `<div class="empty-state-sm">Metrik bildirilməyib.</div>`;
  return `<div class="system-grid">
    <div class="system-card"><div class="overview-panel-head"><h2>Host</h2></div>
      <div class="system-kv"><span>Host adı</span><span>${escapeHtml(m.hostname || "")}</span></div>
      <div class="system-kv"><span>Platforma</span><span>${escapeHtml(m.platform || "")} ${escapeHtml(m.release || "")}</span></div>
      <div class="system-kv"><span>Node</span><span>${escapeHtml(m.nodeVersion || "")}</span></div>
      <div class="system-kv"><span>İşləmə vaxtı</span><span>${escapeHtml(formatUptime(m.uptimeSec))}</span></div>
      <div class="system-kv"><span>Nümunə vaxtı</span><span>${escapeHtml(formatTimestamp(m.at))}</span></div>
    </div>
    <div class="system-card"><div class="overview-panel-head"><h2>CPU</h2></div>
      <div class="system-kv"><span>Model</span><span class="truncate" title="${escapeHtml(m.cpu?.model || "")}">${escapeHtml(m.cpu?.model || "")}</span></div>
      <div class="system-kv"><span>İstifadə</span><span>${m.cpu?.usagePct != null ? `${escapeHtml(String(Math.round(m.cpu.usagePct)))}%` : "ölçülür… (ilk nümunə)"}</span></div>
      <div class="meter ${m.cpu?.usagePct >= 85 ? "err" : m.cpu?.usagePct >= 65 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.cpu?.usagePct) || 0))}%"></span></div>
      <div class="system-kv"><span>Nüvələr</span><span>${escapeHtml(String(m.cpu?.cores ?? ""))}</span></div>
      <div class="system-kv"><span>Yük 1 / 5 / 15</span><span>${escapeHtml(String(m.cpu?.load1 ?? ""))} / ${escapeHtml(String(m.cpu?.load5 ?? ""))} / ${escapeHtml(String(m.cpu?.load15 ?? ""))}</span></div>
    </div>
    <div class="system-card"><div class="overview-panel-head"><h2>Yaddaş</h2></div>
      <div class="system-kv"><span>İstifadə</span><span>${escapeHtml(formatBytes(m.memory?.used))} / ${escapeHtml(formatBytes(m.memory?.total))}</span></div>
      <div class="system-kv"><span>İstifadə %</span><span>${escapeHtml(String(Math.round(m.memory?.usedPct || 0)))}%</span></div>
      <div class="meter ${m.memory?.usedPct >= 85 ? "err" : m.memory?.usedPct >= 70 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.memory?.usedPct) || 0))}%"></span></div>
      <div class="system-kv"><span>Boş</span><span>${escapeHtml(formatBytes(m.memory?.free))}</span></div>
    </div>
    <div class="system-card"><div class="overview-panel-head"><h2>Proses</h2></div>
      <div class="system-kv"><span>PID</span><span>${escapeHtml(String(m.process?.pid ?? ""))}</span></div>
      <div class="system-kv"><span>RSS</span><span>${escapeHtml(formatBytes(m.process?.rss))}</span></div>
      <div class="system-kv"><span>Yığın yaddaşı</span><span>${escapeHtml(formatBytes(m.process?.heapUsed))} / ${escapeHtml(formatBytes(m.process?.heapTotal))}</span></div>
    </div>
    <div class="system-card"><div class="overview-panel-head"><h2>Disk</h2></div>
      ${m.disk ? `<div class="system-kv"><span>Yol</span><span class="truncate" title="${escapeHtml(m.disk.path || "")}">${escapeHtml(m.disk.path || "")}</span></div>
        <div class="system-kv"><span>İstifadə / cəmi</span><span>${escapeHtml(formatBytes(m.disk.used))} / ${escapeHtml(formatBytes(m.disk.total))}</span></div>
        <div class="system-kv"><span>İstifadə %</span><span>${escapeHtml(String(Math.round(m.disk.usedPct || 0)))}%</span></div>
        <div class="meter ${m.disk.usedPct >= 85 ? "err" : m.disk.usedPct >= 70 ? "warn" : ""}"><span style="width:${Math.min(100, Math.max(0, Number(m.disk.usedPct) || 0))}%"></span></div>` : `<div class="muted small">Disk metrikləri bu platformada əlçatan deyil.</div>`}
    </div>
  </div>`;
}

async function loadAdminSystem() {
  const root = $("#admin-system");
  if (!root) return;
  root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  try {
    const data = await api("/api/system/metrics");
    root.innerHTML = `<div class="overview-panel-head"><h2>Sistem metrikləri</h2><button class="btn-ghost btn-sm" type="button" data-admin-action="system-refresh">Yenilə</button></div>${systemMetricsHtml(data)}`;
  } catch (err) {
    const msg = err.status === 404 ? "Sistem metrikləri API-si bu serverdə hələ əlçatan deyil." : err.message || "Sistem metrikləri yüklənmədi";
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">Sistem metrikləri əlçatan deyil</div><div>${escapeHtml(msg)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-action="system-refresh">Yenidən cəhd et</button></div></div>`;
  }
}

async function loadAdminSystemSettings() {
  const root = $("#admin-settings");
  if (!root) return;
  root.innerHTML = `<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>`;
  try {
    const data = await api("/api/admin/settings");
    const s = data?.settings || {};
    root.innerHTML = `<div class="card">
      <div class="overview-panel-head"><h2>Sistem tənzimləmələri</h2><span class="muted small">${s.updatedAt ? `yeniləndi ${escapeHtml(formatTimestamp(s.updatedAt))}` : "hələ yenilənməyib"}</span></div>
      <div class="field" style="margin-bottom:12px"><label for="admin-announcement">Elandırma banneri (maks. 280 simvol)</label>
        <textarea id="admin-announcement" class="input" rows="2" maxlength="280" placeholder="Bütün istifadəçilərə giriş ekranında və icmalda göstərilir.">${escapeHtml(s.announcement || "")}</textarea>
        <span class="field-hint">Giriş ekranında hamıya görünür. Sirr məlumatı əlavə etməyin.</span>
      </div>
      <div class="field" style="margin-bottom:12px;max-width:260px"><label for="admin-default-theme">Yeni istifadəçilər üçün standart mövzu</label>
        <select id="admin-default-theme" class="input">${Object.entries(THEME_LABELS).map(([v, l]) => `<option value="${v}" ${(s.defaultTheme || "aether-dark") === v ? "selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>
      </div>
      <div class="admin-actions-row"><button id="admin-settings-save" class="btn-primary" type="button">Sistem tənzimləmələrini yadda saxla</button></div>
      <div id="admin-settings-status" class="ws-status hidden" role="status" style="margin-top:10px"></div>
      <div class="muted small" style="margin-top:10px">Qlobal tənzimləmələr bütün istifadəçilərə təsir edir və auditə yazılır (<code>settings.system.update</code>).</div>
    </div>`;
  } catch (err) {
    const msg = err.status === 404 ? "Sistem tənzimləmələri API-si bu serverdə hələ əlçatan deyil." : err.message || "Sistem tənzimləmələri yüklənmədi";
    root.innerHTML = `<div class="unavailable-state"><div class="state-title">Sistem tənzimləmələri əlçatan deyil</div><div>${escapeHtml(msg)}</div><div class="state-actions"><button class="btn-ghost btn-sm" type="button" data-admin-action="system-settings-refresh">Yenidən cəhd et</button></div></div>`;
  }
}

async function saveAdminSystemSettings() {
  const status = $("#admin-settings-status");
  const announcement = $("#admin-announcement")?.value || "";
  const defaultTheme = $("#admin-default-theme")?.value || "aether-dark";
  if (announcement.length > 280) {
    if (status) { status.textContent = "Elandırma 280 simvoldan çox olmamalıdır."; status.className = "ws-status error"; status.classList.remove("hidden"); }
    return;
  }
  const btn = $("#admin-settings-save");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: JSON.stringify({ announcement, defaultTheme }) });
    if (data?.settings) authState.system = { ...(authState.system || {}), announcement: data.settings.announcement, defaultTheme: data.settings.defaultTheme };
    if (status) { status.textContent = "Sistem tənzimləmələri yadda saxlanıldı."; status.className = "ws-status"; status.classList.remove("hidden"); }
    toast("Sistem tənzimləmələri yadda saxlanıldı");
  } catch (err) {
    if (status) { status.textContent = err.message || "Sistem tənzimləmələri yadda saxlanılmadı"; status.className = "ws-status error"; status.classList.remove("hidden"); }
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---- Feature state init / reset --------------------------------------------
async function initFeatureData() {
  await loadSettings();
  await Promise.allSettled([loadChangeRequestSummary(), loadNotifications()]);
  updateChrome();
}

function resetFeatureState() {
  closePalette();
  closeSettingsModal();
  notifState.list = [];
  notifState.unreadCount = 0;
  notifState.loaded = false;
  notifState.error = "";
  changesViewState.list = [];
  changesViewState.loaded = false;
  changesViewState.error = "";
  selectedCrViewId = null;
  searchState.sourcesLoaded = false;
  searchState.data = { changeRequests: [], tasks: [], users: [] };
  clearSearchResults();
  tasksState.list = [];
  tasksState.loaded = false;
  tasksState.error = "";
  selectedTaskId = null;
  filesState.projectId = null;
  filesState.lastProjectId = null;
  filesState.dirs = new Map();
  filesState.tabs = [];
  filesState.activePath = null;
  usageState.data = null;
  usageState.adminData = null;
  usageState.loadedKey = "";
  overviewState.data = null;
  adminSecurityState.events = [];
  adminSecurityState.sessions = [];
  resetAdminGithubState();
  adminUsageState.data = null;
  terminalState.status = null;
  terminalState.entries = [];
  terminalState.error = "";
  updateNotifBadge();
  switchView("chat");
}

// ---- Feature event wiring --------------------------------------------------
function initFeatureUi() {
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.querySelectorAll("[data-open-settings]").forEach((btn) => btn.addEventListener("click", () => openSettingsModal("appearance")));
  $("#inspector-settings-btn")?.addEventListener("click", () => openSettingsModal("appearance"));
  $("#topbar-user")?.addEventListener("click", () => openSettingsModal("account"));
  $("#sb-shortcuts")?.addEventListener("click", () => openSettingsModal("shortcuts"));
  document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.adminTab;
      closeMobileSidebar();
      if (tab === "overview") {
        switchView("overview");
        return;
      }
      switchView("chat");
      openAdminModal(tab);
    });
  });
  $("#notif-btn")?.addEventListener("click", () => switchView("notifications"));

  for (const [id, tab] of [["#admin-tab-security", "security"], ["#admin-tab-github", "github"], ["#admin-tab-usage", "usage"], ["#admin-tab-system", "system"], ["#admin-tab-settings", "settings"], ["#admin-tab-emergency", "emergency"]]) {
    $(id)?.addEventListener("click", () => setAdminTab(tab).catch(() => {}));
  }
  $("#admin-panel-emergency")?.addEventListener("click", (event) => {
    const actionBtn = event.target.closest("[data-emergency-action]");
    if (actionBtn) {
      runEmergencyAction(actionBtn.dataset.emergencyAction).catch(() => {});
      return;
    }
    if (event.target.closest("#emergency-recover-btn")) recoverEmergency().catch(() => {});
  });
  const debounce = (fn, ms) => {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  };
  $("#admin-users-filter")?.addEventListener("input", (e) => { adminUiState.users.q = e.target.value; adminUiState.users.page = 1; renderAdminUsers(); });
  $("#admin-users-role-filter")?.addEventListener("change", (e) => { adminUiState.users.role = e.target.value; adminUiState.users.page = 1; renderAdminUsers(); });
  $("#admin-users-status-filter")?.addEventListener("change", (e) => { adminUiState.users.status = e.target.value; adminUiState.users.page = 1; renderAdminUsers(); });
  el.adminUsers?.addEventListener("click", (event) => {
    const sortBtn = event.target.closest("[data-user-sort]");
    if (sortBtn) {
      const key = sortBtn.dataset.userSort;
      const st = adminUiState.users;
      if (st.sortKey === key) st.sortDir *= -1;
      else { st.sortKey = key; st.sortDir = 1; }
      renderAdminUsers();
      return;
    }
    const pageBtn = event.target.closest("[data-page-dir]");
    if (pageBtn) {
      adminUiState.users.page += Number(pageBtn.dataset.pageDir) || 0;
      renderAdminUsers();
    }
  });
  $("#admin-projects-filter")?.addEventListener("input", (e) => { adminUiState.projects.q = e.target.value; adminUiState.projects.page = 1; renderAdminProjects(); });
  el.adminProjects?.addEventListener("click", (event) => {
    const pageBtn = event.target.closest("[data-page-dir]");
    if (pageBtn) {
      adminUiState.projects.page += Number(pageBtn.dataset.pageDir) || 0;
      renderAdminProjects();
    }
  });
  $("#admin-changes-filter")?.addEventListener("input", (e) => { adminUiState.changes.q = e.target.value; adminUiState.changes.page = 1; renderAdminChanges(); });
  $("#admin-changes-status-filter")?.addEventListener("change", (e) => { adminUiState.changes.status = e.target.value; adminUiState.changes.page = 1; renderAdminChanges(); });
  el.adminChanges?.addEventListener("click", (event) => {
    const pageBtn = event.target.closest("[data-page-dir]");
    if (pageBtn) {
      adminUiState.changes.page += Number(pageBtn.dataset.pageDir) || 0;
      renderAdminChanges();
    }
  });
  const reloadAudit = debounce(() => loadAdminAudit().catch(() => {}), 250);
  $("#admin-audit-filter")?.addEventListener("input", (e) => { adminUiState.audit.q = e.target.value; adminUiState.audit.page = 1; reloadAudit(); });
  $("#admin-audit-action-filter")?.addEventListener("input", (e) => { adminUiState.audit.action = e.target.value; adminUiState.audit.page = 1; reloadAudit(); });
  $("#admin-audit-limit")?.addEventListener("change", (e) => { adminUiState.audit.limit = Number(e.target.value) || 200; adminUiState.audit.page = 1; loadAdminAudit().catch(() => {}); });
  $("#admin-audit-verify-btn")?.addEventListener("click", verifyAdminAuditChain);
  $("#admin-audit-checkpoint-btn")?.addEventListener("click", createAdminAuditCheckpoint);
  el.adminAudit?.addEventListener("click", (event) => {
    const pageBtn = event.target.closest("[data-page-dir]");
    if (pageBtn) {
      adminUiState.audit.page += Number(pageBtn.dataset.pageDir) || 0;
      loadAdminAudit().catch(() => {});
    }
  });

  el.adminModal?.addEventListener("click", async (event) => {
    const act = event.target.closest("[data-admin-action]")?.dataset.adminAction;
    if (act === "security-refresh") return loadAdminSecurity();
    if (act === "github-refresh") return loadAdminGithub({ resetRepos: true });
    if (act === "usage-refresh") return loadAdminUsage();
    if (act === "system-refresh") return loadAdminSystem();
    if (act === "system-settings-refresh") return loadAdminSystemSettings();
    if (event.target.closest("#admin-settings-save")) return saveAdminSystemSettings();
    const githubBtn = event.target.closest("[data-github-action]");
    if (githubBtn) {
      const action = githubBtn.dataset.githubAction;
      if (action === "connect") {
        window.location.href = adminGithubState.oauth?.authorizePath || "/api/github/oauth/start";
        return;
      }
      if (action === "disconnect") {
        if (!window.confirm("Şəxsi GitHub hesabının bağlantısı kəsiləcək. Davam edilsin?")) return;
        try {
          await api("/api/github/oauth/disconnect", { method: "POST" });
          adminGithubState.wizard = createAdminGithubWizard();
          adminGithubState.connection = { connected: false };
          adminGithubState.repos = [];
          toast("GitHub bağlantısı kəsildi");
          await loadAdminGithub({ resetRepos: true });
        } catch (err) {
          toast(err.message || "GitHub bağlantısı kəsilmədi", true);
        }
        return;
      }
      if (action === "repo-refresh") {
        adminGithubState.repoSearchQuery = adminGithubState.repoQuery.trim();
        return loadAdminGithubRepos({ reset: true });
      }
      if (action === "repo-search") {
        adminGithubState.repoSearchQuery = adminGithubState.repoQuery.trim();
        return loadAdminGithubRepos({ reset: true });
      }
      if (action === "repo-more") return loadAdminGithubRepos({ page: adminGithubState.repoPage + 1 });
      if (action === "wizard-branches-retry") return loadAdminGithubWizardBranches();
      if (action === "wizard-users-retry") return loadAdminGithubWizardUsers();
      if (action === "wizard-next") return adminGithubWizardNext();
      if (action === "wizard-back") return adminGithubWizardBack();
      if (action === "wizard-close") return closeAdminGithubWizard();
      if (action === "wizard-create") return createAdminGithubWizardProject();
    }
    const repoImportBtn = event.target.closest("[data-github-repo-import]");
    if (repoImportBtn) {
      const fullName = String(repoImportBtn.dataset.githubRepoImport || "").toLowerCase();
      const repo = adminGithubState.repos.find((r) => String(r.fullName || "").toLowerCase() === fullName);
      if (!repo) return;
      if (repo.imported) {
        toast("Bu repository artıq layihədədir", true);
        return;
      }
      openAdminGithubWizard(repo);
      return;
    }
    const secRow = event.target.closest("[data-sec-idx]");
    if (secRow) {
      const idx = Number(secRow.dataset.secIdx);
      adminSecurityState.expanded = adminSecurityState.expanded === idx ? null : idx;
      renderAdminSecurity();
      return;
    }
    const revoke = event.target.closest("[data-revoke-session]");
    if (revoke) {
      const id = revoke.dataset.revokeSession;
      if (!window.confirm("Bu sessiya ləğv edilsin? İstifadəçi həmin brauzerdən çıxarılacaq.")) return;
      try {
        await api(`/api/security/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast("Sessiya ləğv edildi");
        await loadAdminSecurity();
      } catch (err) {
        toast(err.message || "Sessiya ləğv edilmədi", true);
      }
    }
  });
  $("#admin-security")?.addEventListener("input", (event) => {
    if (event.target.id === "sec-filter-q") {
      adminSecurityState.q = event.target.value;
      renderAdminSecurity();
      const n = $("#sec-filter-q");
      if (n) { n.focus(); try { n.setSelectionRange(n.value.length, n.value.length); } catch { /* ignore */ } }
    }
  });
  $("#admin-security")?.addEventListener("change", (event) => {
    if (event.target.id === "sec-filter-type") { adminSecurityState.filterType = event.target.value; loadAdminSecurity(); }
    else if (event.target.id === "sec-filter-severity") { adminSecurityState.filterSeverity = event.target.value; renderAdminSecurity(); }
  });
  $("#admin-github")?.addEventListener("change", (event) => {
    const target = event.target;
    if (target.id === "github-project-select") {
      loadAdminGithubProject(target.value);
    } else if (target.id === "github-wizard-branch") {
      adminGithubState.wizard.branch = target.value;
      adminGithubState.wizard.error = "";
      renderAdminGithub();
    } else if (target.matches?.("[data-github-wizard-user]")) {
      const wizard = adminGithubState.wizard;
      const userId = target.dataset.githubWizardUser;
      if (target.checked) wizard.selectedUsers.add(userId);
      else wizard.selectedUsers.delete(userId);
      const count = $("#github-wizard-team-count");
      if (count) count.textContent = `Seçildi: ${wizard.selectedUsers.size}`;
    }
  });
  $("#admin-github")?.addEventListener("input", (event) => {
    const target = event.target;
    if (target.id === "github-repo-search") {
      adminGithubState.repoQuery = target.value;
      const results = $("#github-repo-results");
      if (results) results.innerHTML = renderGithubRepoResults();
    } else if (target.id === "github-wizard-name") {
      adminGithubState.wizard.name = target.value;
      syncGithubWizardNextButton();
    } else if (target.id === "github-wizard-paths") {
      adminGithubState.wizard.permissionPaths = target.value;
    }
  });
  $("#admin-github")?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const target = event.target;
    if (target.id === "github-repo-search") {
      event.preventDefault();
      adminGithubState.repoSearchQuery = target.value.trim();
      loadAdminGithubRepos({ reset: true }).catch(() => {});
    } else if (target.id === "github-wizard-name") {
      event.preventDefault();
      if (!$("#github-wizard-next")?.disabled) adminGithubWizardNext().catch(() => {});
    }
  });
  $("#admin-usage")?.addEventListener("change", (event) => {
    if (event.target.id === "admin-usage-month") loadAdminUsage();
  });

  // Settings modal
  ui.settingsClose?.addEventListener("click", closeSettingsModal);
  ui.settingsModal?.addEventListener("click", (event) => { if (event.target === ui.settingsModal) closeSettingsModal(); });
  document.querySelectorAll(".settings-nav [data-settings-tab]").forEach((b) => b.addEventListener("click", () => setSettingsTab(b.dataset.settingsTab)));
  $("#settings-theme")?.addEventListener("change", (e) => setTheme(e.target.value));
  $("#settings-accent")?.addEventListener("change", (e) => setAccent(e.target.value));
  $("#settings-density")?.addEventListener("change", (e) => persistPreference({ density: e.target.value }));
  $("#settings-font-size")?.addEventListener("change", (e) => persistPreference({ fontSize: Math.max(11, Math.min(18, Number(e.target.value) || 13)) }));
  $("#settings-sidebar-width")?.addEventListener("change", (e) => { const v = Math.max(180, Math.min(420, Number(e.target.value) || 264)); layout.setWidth("sidebarWidth", v); persistPreference({ sidebarWidth: v }); });
  $("#settings-inspector-width")?.addEventListener("change", (e) => { const v = Math.max(220, Math.min(560, Number(e.target.value) || 312)); layout.setWidth("inspectorWidth", v); persistPreference({ inspectorWidth: v }); });
  $("#settings-bottom-height")?.addEventListener("change", (e) => persistPreference({ bottomPanelHeight: Math.max(120, Math.min(500, Number(e.target.value) || 220)) }));
  $("#settings-word-wrap")?.addEventListener("change", (e) => persistPreference({ wordWrap: e.target.checked }));
  $("#settings-reduce-motion")?.addEventListener("change", (e) => persistPreference({ reduceMotion: e.target.checked }));
  $("#settings-desktop-notif")?.addEventListener("change", async (e) => {
    const want = e.target.checked;
    if (want && typeof Notification !== "undefined" && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* ignore */ }
    }
    persistPreference({ notificationsDesktop: want && typeof Notification !== "undefined" && Notification.permission === "granted" });
    syncSettingsControls();
  });
  $("#settings-logout-btn")?.addEventListener("click", () => { closeSettingsModal(); logout(); });
  $("#mfa-setup-btn")?.addEventListener("click", startMfaSetup);
  $("#mfa-enable-btn")?.addEventListener("click", enableMfa);
  $("#mfa-setup-cancel")?.addEventListener("click", () => { $("#mfa-setup-box")?.classList.add("hidden"); pendingMfaSecret = ""; clearMfaMessages(); });
  $("#mfa-disable-btn")?.addEventListener("click", disableMfa);
  $("#mfa-regenerate-btn")?.addEventListener("click", regenerateMfaRecoveryCodes);
  $("#password-change-btn")?.addEventListener("click", changePassword);
  $("#theme-select-top")?.addEventListener("change", (e) => setTheme(e.target.value));
  $("#palette-btn")?.addEventListener("click", openPalette);

  // Auth extras
  $("#auth-toggle-password")?.addEventListener("click", () => {
    const input = el.authPassword;
    const btn = $("#auth-toggle-password");
    if (!input) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    if (btn) {
      btn.textContent = show ? "Gizlət" : "Göstər";
      btn.setAttribute("aria-label", show ? "Şifrəni gizlət" : "Şifrəni göstər");
      btn.setAttribute("aria-pressed", show ? "true" : "false");
    }
  });
  $("#auth-back-btn")?.addEventListener("click", resetMfaStep);
  $("#auth-mfa-code")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); handleMfaSubmit(); }
  });

  // Chat extras
  ui.jumpLatest?.addEventListener("click", () => { scrollToBottom(); updateJumpLatest(); });
  el.chat?.addEventListener("scroll", updateJumpLatest, { passive: true });
  $("#chat-fullscreen-btn")?.addEventListener("click", () => layout.toggleFocusMode());

  // Chrome / mobile
  $("#mobile-menu-btn")?.addEventListener("click", () => layout.openMobileSidebar());
  $("#mobile-close-sidebar")?.addEventListener("click", closeMobileSidebar);
  ui.mobileBackdrop?.addEventListener("click", () => { layout.closeMobileSidebar(); layout.setMobileInspectorOpen(false); });
  $("#mobile-inspector-btn")?.addEventListener("click", () => layout.toggleMobileInspector());
  $("#sidebar-toggle")?.addEventListener("click", () => layout.toggleSidebarMode());

  // Global search
  ui.searchInput?.addEventListener("input", onSearchInput);
  ui.searchInput?.addEventListener("focus", () => { if (ui.searchInput.value.trim()) onSearchInput(); });
  ui.searchInput?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!searchState.results.length) return;
      searchState.index = (searchState.index + 1) % searchState.results.length;
      renderSearchResults();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!searchState.results.length) return;
      searchState.index = (searchState.index - 1 + searchState.results.length) % searchState.results.length;
      renderSearchResults();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (searchState.index >= 0) runSearchResult(searchState.index);
      else if (searchState.results.length) runSearchResult(0);
    } else if (event.key === "Escape") {
      clearSearchResults();
      ui.searchInput.blur();
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".topbar-search")) clearSearchResults();
  });
  ui.searchResults?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-search-index]");
    if (btn) runSearchResult(Number(btn.dataset.searchIndex));
  });

  // Palette
  ui.paletteInput?.addEventListener("input", () => {
    paletteState.query = ui.paletteInput.value || "";
    paletteState.index = 0;
    renderPalette();
  });
  ui.paletteInput?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!paletteState.items.length) return;
      paletteState.index = (paletteState.index + 1) % paletteState.items.length;
      renderPalette();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!paletteState.items.length) return;
      paletteState.index = (paletteState.index - 1 + paletteState.items.length) % paletteState.items.length;
      renderPalette();
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPaletteItem(paletteState.index);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePalette();
    }
  });
  ui.paletteList?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-palette-index]");
    if (btn) runPaletteItem(Number(btn.dataset.paletteIndex));
  });
  ui.paletteOverlay?.addEventListener("click", (event) => { if (event.target === ui.paletteOverlay) closePalette(); });

  // Notifications view
  ui.notificationsRoot?.addEventListener("click", (event) => {
    if (event.target.closest("#notif-refresh-btn") || event.target.closest("[data-notif-retry]")) { loadNotifications(); return; }
    if (event.target.closest("#notif-read-all-btn")) { markAllNotificationsRead(); return; }
    const readBtn = event.target.closest("[data-notif-read]");
    if (readBtn) { event.stopPropagation(); markNotificationRead(readBtn.dataset.notifRead); return; }
    const item = event.target.closest("[data-notif-id]");
    if (item) {
      const n = notifState.list.find((x) => x.id === item.dataset.notifId);
      if (n) handleNotificationNavigation(n.link, n.id);
    }
  });

  // Overview view
  ui.overviewRoot?.addEventListener("click", (event) => {
    if (event.target.closest("#overview-refresh-btn")) { overviewState.data = null; renderOverview(); return; }
    const actBtn = event.target.closest("[data-overview-action]");
    if (actBtn) {
      const act = actBtn.dataset.overviewAction;
      if (act === "new-session") { switchView("chat"); createSession(); }
      else if (act === "new-project") { openAdminModal("projects"); }
      else if (act === "changes") { if (isAdmin()) { openAdminModal("changes"); } else switchView("changes"); }
      else if (act === "tasks") switchView("tasks");
      else if (act === "usage") switchView("usage");
      else if (act === "settings") openSettingsModal();
      else if (act === "system") { openAdminModal("system"); }
      else if (act === "audit") { openAdminModal("audit"); }
      else if (act === "security") { openAdminModal("security"); }
      else if (act === "github") { openAdminModal("github"); }
      return;
    }
    const sessBtn = event.target.closest("[data-overview-session]");
    if (sessBtn) { switchView("chat"); switchSession(sessBtn.dataset.overviewSession); return; }
    const taskBtn = event.target.closest("[data-overview-task]");
    if (taskBtn) { selectedTaskId = taskBtn.dataset.overviewTask; switchView("tasks"); return; }
    const changeBtn = event.target.closest("[data-overview-change]");
    if (changeBtn) { selectedCrViewId = changeBtn.dataset.overviewChange; switchView("changes"); return; }
    const projBtn = event.target.closest("[data-overview-project]");
    if (projBtn) { openProject(projBtn.dataset.overviewProject); switchView("chat"); }
  });

  // Files view
  ui.filesProjectSelect?.addEventListener("change", (e) => {
    filesState.projectId = e.target.value || null;
    filesState.lastProjectId = null;
    ensureFilesLoaded();
  });
  $("#files-refresh")?.addEventListener("click", () => { if (filesState.projectId) { filesState.dirs = new Map(); loadFilesDir(""); renderFiles(); } });
  $("#files-open-changes")?.addEventListener("click", () => { if (activeProjectId) openChangesModal(); else toast("Əvvəlcə layihə seçin", true); });
  ui.filesRoot?.addEventListener("click", async (event) => {
    const retry = event.target.closest("[data-ft-retry]");
    if (retry) { loadFilesDir(retry.dataset.ftRetry, true); return; }
    const dirBtn = event.target.closest("[data-ft-dir]");
    if (dirBtn) {
      const path = dirBtn.dataset.ftDir;
      if (filesState.expanded.has(path)) filesState.expanded.delete(path);
      else {
        filesState.expanded.add(path);
        if (!filesState.dirs.has(path)) loadFilesDir(path);
      }
      renderFiles();
      return;
    }
    const fileBtn = event.target.closest("[data-ft-file]");
    if (fileBtn) { openFileTab(fileBtn.dataset.ftFile); return; }
    const closeTab = event.target.closest("[data-tab-close]");
    if (closeTab) {
      event.stopPropagation();
      const path = closeTab.dataset.tabClose;
      const tab = filesState.tabs.find((t) => t.path === path);
      if (tab?.dirty && !window.confirm(`${path} yadda saxlanmadan bağlansın? Yadda saxlanılmamış dəyişikliklər itəcək.`)) return;
      filesState.tabs = filesState.tabs.filter((t) => t.path !== path);
      if (filesState.activePath === path) filesState.activePath = filesState.tabs[0]?.path || null;
      filesState.editorError = "";
      renderFiles();
      return;
    }
    const tabBtn = event.target.closest("[data-tab-path]");
    if (tabBtn) {
      filesState.activePath = tabBtn.dataset.tabPath;
      filesState.editorError = "";
      renderFiles();
      return;
    }
    const actionBtn = event.target.closest("[data-editor-action]");
    if (actionBtn) {
      const act = actionBtn.dataset.editorAction;
      if (act === "save") saveActiveFile();
      else if (act === "revert") revertActiveFile();
      else if (act === "delete-file") deleteActiveFile();
      else if (act === "new-file") newWorkspaceFile();
      else if (act === "refresh-tree" || act === "refresh") { filesState.dirs = new Map(); loadFilesDir(""); renderFiles(); }
      else if (act === "open-changes") { if (activeProjectId) openChangesModal(); else toast("Əvvəlcə layihə seçin", true); }
    }
  });
  ui.filesRoot?.addEventListener("input", (event) => {
    if (event.target.id === "file-tree-filter") {
      filesState.filter = event.target.value || "";
      const tree = $("#file-tree-body");
      if (tree) tree.innerHTML = fileTreeHtml("");
    }
  });

  // Changes view
  ui.changesViewRoot?.addEventListener("click", (event) => {
    const refresh = event.target.closest('[data-changes-action="refresh"]');
    if (refresh) { loadChangesView(); return; }
    const openWs = event.target.closest('[data-changes-action="open-workspace-changes"]');
    if (openWs) { openChangesModal(); return; }
    const review = event.target.closest('[data-changes-action="review-admin"]');
    if (review) {
      const id = review.dataset.crId;
      openAdminModal("changes").then(() => {
        selectedChangeId = id;
        renderAdminChanges();
        loadChangeDetail(id).catch(() => {});
      }).catch(() => {});
      return;
    }
    const item = event.target.closest("[data-cr-view-id]");
    if (item) loadChangeViewDetail(item.dataset.crViewId);
  });
  ui.changesViewRoot?.addEventListener("input", (event) => {
    if (event.target.id === "changes-view-filter") {
      changesViewState.filter = event.target.value || "";
      renderChangesView();
      const input = $("#changes-view-filter");
      if (input) { input.focus(); try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ } }
    }
  });
  ui.changesViewRoot?.addEventListener("change", (event) => {
    if (event.target.id === "changes-view-status") {
      changesViewState.status = event.target.value || "";
      renderChangesView();
    }
  });

  // Tasks view
  ui.tasksRoot?.addEventListener("click", (event) => {
    const action = event.target.closest("[data-task-action]")?.dataset.taskAction;
    if (action) {
      if (action === "refresh") { tasksState.statusMessage = ""; loadTasks(); }
      else if (action === "toggle-mode") { tasksState.mode = tasksState.mode === "board" ? "list" : "board"; renderTasks(); }
      else if (action === "new") { tasksState.formOpen = true; tasksState.statusMessage = ""; selectedTaskId = null; renderTasks(); setTimeout(() => $("#task-title")?.focus(), 30); }
      else if (action === "cancel-form") { tasksState.formOpen = false; tasksState.statusMessage = ""; renderTasks(); }
      else if (action === "create") createTaskFromForm();
      else if (action === "save") saveTaskFromForm(event.target.closest("[data-task-id]")?.dataset.taskId);
      else if (action === "delete") deleteTask(event.target.closest("[data-task-id]")?.dataset.taskId);
      else if (action === "close-detail") { selectedTaskId = null; tasksState.statusMessage = ""; renderTasks(); }
      return;
    }
    const card = event.target.closest("[data-task-id]");
    if (card && !event.target.closest("#task-detail")) {
      selectedTaskId = card.dataset.taskId;
      tasksState.formOpen = false;
      tasksState.statusMessage = "";
      renderTasks();
    }
  });
  ui.tasksRoot?.addEventListener("input", (event) => {
    if (event.target.id === "task-filter-q") {
      tasksState.filters.q = event.target.value || "";
      const pos = event.target.selectionStart;
      renderTasks();
      const input = $("#task-filter-q");
      if (input) { input.focus(); try { input.setSelectionRange(pos, pos); } catch { /* ignore */ } }
    }
  });
  ui.tasksRoot?.addEventListener("change", (event) => {
    if (event.target.id === "task-filter-project") { tasksState.filters.projectId = event.target.value || ""; loadTasks(); }
    else if (event.target.id === "task-filter-status") { tasksState.filters.status = event.target.value || ""; loadTasks(); }
    else if (event.target.id === "task-filter-assignee") { tasksState.filters.assigneeId = event.target.value || ""; loadTasks(); }
  });

  // Usage view
  ui.usageRoot?.addEventListener("click", (event) => {
    if (event.target.closest("#usage-refresh-btn") || event.target.closest("#usage-retry-btn")) loadUsage();
  });
  ui.usageRoot?.addEventListener("change", (event) => {
    if (event.target.id === "usage-month") { usageState.month = event.target.value || currentMonth(); loadUsage(); }
  });

  // Terminal view
  ui.terminalRoot?.addEventListener("click", (event) => {
    if (event.target.closest('[data-terminal-action="refresh"]')) { terminalState.status = null; loadRuntimeStatus(); return; }
    if (event.target.closest('[data-terminal-action="run"]')) runTerminalCommand();
  });
  ui.terminalRoot?.addEventListener("change", (event) => {
    if (event.target.id === "terminal-project") {
      terminalState.projectId = event.target.value || null;
      renderTerminal();
    }
  });
  $("#terminal-clear")?.addEventListener("click", () => { terminalState.entries = []; if (currentView === "terminal") renderTerminal(); });

  // Resize handles
  const setupResize = (handleId, varName, min, max, key) => {
    const handle = $(handleId);
    if (!handle) return;
    let startX = 0;
    let startW = 0;
    let dragging = false;
    const isInspector = key === "inspectorWidth";
    const onMove = (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const next = Math.max(min, Math.min(max, isInspector ? startW - dx : startW + dx));
      layout.setWidth(key, next);
      settingsState.data[key] = next;
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove("dragging");
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      if (settingsState.ready) saveSettings().catch(() => {});
      syncSettingsControls();
    };
    handle.addEventListener("pointerdown", (event) => {
      if (window.innerWidth <= 1080) return;
      dragging = true;
      startX = event.clientX;
      startW = Number(settingsState.data[key]) || (isInspector ? 312 : 264);
      handle.classList.add("dragging");
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      event.preventDefault();
    });
  };
  setupResize("#resize-sidebar", "--sidebar-w", 180, 420, "sidebarWidth");
  setupResize("#resize-inspector", "--inspector-w", 220, 560, "inspectorWidth");

  document.addEventListener("keydown", (event) => {
    trapFocusKeydown(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (paletteState.open) { event.preventDefault(); closePalette(); return; }
      if (ui.settingsModal && !ui.settingsModal.classList.contains("hidden")) { event.preventDefault(); closeSettingsModal(); return; }
      if (ui.searchResults && !ui.searchResults.classList.contains("hidden")) { clearSearchResults(); return; }
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      ui.searchInput?.focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
      if (currentView === "files") {
        event.preventDefault();
        saveActiveFile();
      }
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (filesDirty()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  window.addEventListener("resize", debounce(() => {
    layout.syncViewport();
  }, 120));
}

boot();
