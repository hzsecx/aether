// Zero-dependency helpers for the v0.3 Admin Center detail views.
// Route parsing, structured detail formatting and pure real-data summaries.

const DASH = "\u2014";
const ELLIPSIS = "\u2026";
const MAX_DETAIL_LENGTH = 400;

const PROJECT_SECTIONS = new Set(["overview", "members", "permissions"]);

function normalizeRoutePath(rawPath) {
  let value = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!value) value = "/";
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = new URL(value).pathname;
  } catch {
    value = "/";
  }
  const cut = value.search(/[?#]/);
  if (cut >= 0) value = value.slice(0, cut);
  if (!value.startsWith("/")) value = `/${value}`;
  value = value.replace(/\/{2,}/g, "/");
  if (value.length > 1) value = value.replace(/\/+$/, "");
  return value || "/";
}

function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseAdminDetailRoute(pathname) {
  const path = normalizeRoutePath(pathname);
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 3 || parts[0] !== "admin") return null;

  if (parts[1] === "users") {
    if (parts.length !== 3) return null;
    const id = safeDecodeSegment(parts[2]);
    if (!id) return null;
    return { kind: "user", id };
  }

  if (parts[1] === "projects") {
    if (parts.length !== 3 && parts.length !== 4) return null;
    const id = safeDecodeSegment(parts[2]);
    if (!id) return null;
    if (parts.length === 3) return { kind: "project", id, section: "overview" };
    const section = safeDecodeSegment(parts[3]);
    if (!PROJECT_SECTIONS.has(section)) return null;
    return { kind: "project", id, section };
  }

  return null;
}

function serializeStructured(value) {
  const seen = new Set();

  function serialize(v, stack) {
    if (v === null) return "null";
    const type = typeof v;
    if (type === "string") {
      try {
        return JSON.stringify(v);
      } catch {
        return '""';
      }
    }
    if (type === "number") return Number.isFinite(v) ? String(v) : "null";
    if (type === "boolean") return v ? "true" : "false";
    if (type === "bigint") return JSON.stringify(String(v));
    if (type === "undefined" || type === "function" || type === "symbol") return undefined;
    if (type !== "object") return JSON.stringify(String(v));

    let obj = v;
    try {
      if (typeof obj.toJSON === "function") obj = obj.toJSON();
    } catch {
      /* keep original object on toJSON failure */
    }
    if (obj === null) return "null";
    if (typeof obj !== "object") return serialize(obj, stack);
    if (stack.has(obj)) return JSON.stringify("[Circular]");
    stack.add(obj);
    try {
      if (Array.isArray(obj)) {
        const items = [];
        for (let i = 0; i < obj.length; i++) {
          let item;
          try {
            item = serialize(obj[i], stack);
          } catch {
            item = undefined;
          }
          items.push(item === undefined ? "null" : item);
        }
        return `[${items.join(",")}]`;
      }
      const keys = Object.keys(obj).sort();
      const fields = [];
      for (const key of keys) {
        let item;
        try {
          item = serialize(obj[key], stack);
        } catch {
          item = undefined;
        }
        if (item === undefined) continue;
        fields.push(`${JSON.stringify(key)}:${item}`);
      }
      return `{${fields.join(",")}}`;
    } finally {
      stack.delete(obj);
    }
  }

  return serialize(value, seen);
}

function truncateDetail(text) {
  if (typeof text !== "string") return text;
  if (text.length <= MAX_DETAIL_LENGTH) return text;
  return text.slice(0, MAX_DETAIL_LENGTH) + ELLIPSIS;
}

export function formatStructuredDetail(value) {
  if (value === null || value === undefined) return DASH;
  const type = typeof value;
  if (type === "string") return value;
  if (type === "number" || type === "boolean" || type === "bigint") return String(value);
  let serialized;
  try {
    serialized = serializeStructured(value);
  } catch {
    serialized = undefined;
  }
  if (serialized === undefined || serialized === "[object Object]") {
    let fallback;
    try {
      fallback = String(value);
    } catch {
      fallback = "";
    }
    if (!fallback || fallback === "[object Object]") fallback = "[Unserializable object]";
    serialized = fallback;
  }
  return truncateDetail(serialized);
}

export function eventDetailText(event) {
  if (!event || typeof event !== "object") return DASH;
  const detail = event.detail;
  if (detail !== undefined && detail !== null) {
    if (typeof detail === "string") return detail;
    return formatStructuredDetail(detail);
  }
  if (typeof event.ip === "string" && event.ip) return event.ip;
  if (event.ip !== undefined && event.ip !== null && event.ip !== "") return String(event.ip);
  return DASH;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item : String(item)));
}

export function userDetailView({ user, users, permissions, projects, changes } = {}) {
  let target = user;
  if (typeof target === "string" || typeof target === "number") {
    const id = String(target);
    const list = asArray(users);
    target = list.find((u) => u && (u.id === id || u.username === id)) || null;
  }
  if (!target || typeof target !== "object") return null;

  const userId = target.id ?? null;
  const username = typeof target.username === "string" ? target.username : "";
  const projectList = asArray(projects);
  const permissionList = asArray(permissions);
  const changeList = asArray(changes);

  const permissionEntries = permissionList
    .filter((entry) => entry && entry.userId === userId)
    .map((entry) => {
      const projectId = entry.projectId ?? "";
      const project = projectList.find((p) => p && p.id === projectId) || null;
      return {
        projectId,
        projectName: project && typeof project.name === "string" ? project.name : "",
        paths: safeStringArray(entry.paths),
        denyPaths: safeStringArray(entry.denyPaths),
      };
    });

  const accessibleProjects = new Set();
  for (const entry of permissionEntries) {
    if (entry.projectId) accessibleProjects.add(entry.projectId);
  }

  const pendingChangeCount = username
    ? changeList.filter(
        (change) => change && change.username === username && change.status === "pending",
      ).length
    : 0;

  return {
    userId,
    username,
    role: target.role ?? "",
    active: target.active !== false,
    mfaEnabled: target.mfaEnabled === true,
    createdAt: target.createdAt ?? null,
    lastLoginAt: target.lastLoginAt ?? null,
    permissionEntries,
    activePermissionCount: permissionEntries.length,
    accessibleProjectCount: accessibleProjects.size,
    pendingChangeCount,
  };
}

export function projectDetailView({ project, permissions, users } = {}) {
  if (!project || typeof project !== "object") return null;

  const projectId = project.id ?? "";
  const userList = asArray(users);

  const members = asArray(permissions)
    .filter((entry) => entry && entry.projectId === projectId)
    .map((entry) => {
      const userId = entry.userId ?? "";
      const matchedUser = userList.find((u) => u && u.id === userId) || null;
      let username = "";
      if (matchedUser && typeof matchedUser.username === "string") username = matchedUser.username;
      else if (typeof entry.username === "string") username = entry.username;
      return {
        userId,
        username,
        paths: safeStringArray(entry.paths),
        denyPaths: safeStringArray(entry.denyPaths),
      };
    });

  let totalPathCount = 0;
  let totalDenyCount = 0;
  for (const member of members) {
    totalPathCount += member.paths.length;
    totalDenyCount += member.denyPaths.length;
  }

  let workspaceReady = false;
  if (typeof project.workspaceReady === "boolean") workspaceReady = project.workspaceReady;
  else if (project.workspace && typeof project.workspace === "object") {
    workspaceReady = project.workspace.exists === true;
  }

  return {
    projectId,
    name: typeof project.name === "string" ? project.name : "",
    owner: typeof project.owner === "string" ? project.owner : "",
    repo: typeof project.repo === "string" ? project.repo : "",
    defaultBranch: typeof project.defaultBranch === "string" ? project.defaultBranch : "",
    baseSha: project.baseSha ?? null,
    workspaceReady,
    members,
    memberCount: members.length,
    totalPathCount,
    totalDenyCount,
  };
}
