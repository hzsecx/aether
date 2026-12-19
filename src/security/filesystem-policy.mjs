// Central filesystem policy engine for Aether workspaces.
//
// Every workspace file operation must be evaluated through this module so
// read, write and denied paths use one normalization and matching model.
// Protected metadata (.git, ignored build/vendor dirs, secret files) is
// always denied, even for admins. Explicit deny patterns override allow
// patterns for non-admin users (deny wins).

import fs from "node:fs";
import path from "node:path";

export const IGNORED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "__pycache__", ".venv", "venv"]);
const IGNORED_DIRS_LOWER = new Set([...IGNORED_DIRS].map((x) => x.toLowerCase()));
const SAFE_ENV_FILE_RE = /^\.env\.(example|sample|template)$/i;
const patternCache = new Map();

export class FilesystemPolicyError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "FilesystemPolicyError";
    this.statusCode = statusCode;
  }
}

export function policyError(statusCode, message) {
  return new FilesystemPolicyError(statusCode, message);
}

export function normalizeAclPath(value) {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

export function validateAclPattern(raw) {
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

export function globToRegExp(pattern) {
  if (patternCache.has(pattern)) return patternCache.get(pattern);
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
  const compiled = new RegExp(re);
  patternCache.set(pattern, compiled);
  return compiled;
}

export function pathMatchesPattern(relPath, rawPattern) {
  const rel = normalizeAclPath(relPath);
  const pattern = validateAclPattern(rawPattern);
  if (!pattern) return false;
  if (!/[*?]/.test(pattern)) return rel === pattern || rel.startsWith(pattern + "/");
  return globToRegExp(pattern).test(rel);
}

export function isProtectedRelPath(relPath) {
  const rel = normalizeAclPath(relPath);
  if (!rel) return false;
  const segs = rel.split("/");
  for (const seg of segs) {
    const lower = seg.toLowerCase();
    if (lower === ".git" || IGNORED_DIRS_LOWER.has(lower)) return true;
  }
  const base = segs[segs.length - 1].toLowerCase();
  if (base === ".env") return true;
  if (base.startsWith(".env.") && !SAFE_ENV_FILE_RE.test(base)) return true;
  if (base === "id_rsa" || base === "id_ed25519" || base.endsWith(".pem") || base.endsWith(".key")) return true;
  return false;
}

/** Normalize and validate a workspace-relative path for API/file operations. */
export function normalizeRelPath(raw, { allowRoot = false } = {}) {
  if (typeof raw !== "string") throw policyError(400, "path is required");
  if (raw.includes("\0")) throw policyError(400, "Invalid path");
  let s = raw.replace(/\\/g, "/");
  if (s.startsWith("/") || /^[A-Za-z]:/.test(s) || s.startsWith("//")) {
    throw policyError(400, "Invalid path");
  }
  const segs = [];
  for (const seg of s.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") throw policyError(400, "Invalid path");
    const lower = seg.toLowerCase();
    if (lower === ".git") throw policyError(403, "path not allowed");
    if (IGNORED_DIRS_LOWER.has(lower)) throw policyError(403, "path not allowed");
    segs.push(seg);
  }
  if (!allowRoot && segs.length === 0) throw policyError(400, "path is required");
  return segs.join("/");
}

/** Resolve a workspace file path with symlink and containment checks. */
export function resolveFsPath(root, rel, { allowRoot = false } = {}) {
  const rootAbs = path.resolve(root);
  let rootReal;
  try {
    rootReal = fs.realpathSync(rootAbs);
  } catch {
    throw policyError(404, "workspace not found");
  }
  const abs = rel ? path.resolve(rootAbs, ...String(rel).split("/")) : rootAbs;
  const norm = (value) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const inside = (child, parent) => {
    const c = norm(child);
    const p = norm(parent);
    if (c === p) return true;
    const prefix = p.endsWith(path.sep) ? p : p + path.sep;
    return c.startsWith(prefix);
  };
  if (!inside(abs, rootAbs) || (!allowRoot && norm(abs) === norm(rootAbs))) {
    throw policyError(400, "Invalid path");
  }
  const segs = rel ? String(rel).split("/") : [];
  let cur = rootAbs;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    let st = null;
    try {
      st = fs.lstatSync(cur);
    } catch {
      st = null;
    }
    if (!st) continue;
    if (st.isSymbolicLink()) throw policyError(400, "symlinks are not allowed");
    try {
      const real = fs.realpathSync(cur);
      if (!inside(real, rootReal)) throw policyError(400, "path escapes workspace");
    } catch (err) {
      if (err?.statusCode) throw err;
    }
  }
  return abs;
}

/**
 * Create a policy for one user/project pair.
 * Semantics preserved from the existing API:
 * - admins have full read/write access inside the workspace;
 * - developers have read-only access to the workspace tree;
 * - `allowedPaths` are the developer's writable allowlist;
 * - `denyPaths` deny read and write for developers (deny overrides allow).
 * Protected paths are denied for every role.
 */
export function createFilesystemPolicy({ role = "developer", allowedPaths = [], denyPaths = [] } = {}) {
  const isAdmin = role === "admin";
  const allow = (Array.isArray(allowedPaths) ? allowedPaths : []).map((p) => validateAclPattern(p)).filter(Boolean);
  const deny = (Array.isArray(denyPaths) ? denyPaths : []).map((p) => validateAclPattern(p)).filter(Boolean);

  function denied(rel) {
    if (!deny.length) return false;
    return deny.some((pat) => pathMatchesPattern(rel, pat) || pathMatchesPattern(`${rel}/__aether_probe__`, pat));
  }

  function canRead(relPath) {
    const rel = normalizeAclPath(relPath);
    if (!rel) return false;
    if (isProtectedRelPath(rel)) return false;
    if (!isAdmin && denied(rel)) return false;
    return true;
  }

  function canReadDir(relDir) {
    const rel = normalizeAclPath(relDir);
    if (!rel) return true;
    if (isProtectedRelPath(rel)) return false;
    if (!isAdmin && denied(rel)) return false;
    return true;
  }

  function canWrite(relPath) {
    const rel = normalizeAclPath(relPath);
    if (!rel) return false;
    if (isProtectedRelPath(rel)) return false;
    if (!isAdmin && denied(rel)) return false;
    if (isAdmin) return true;
    return allow.some((pat) => pathMatchesPattern(rel, pat));
  }

  function canWriteDir(relDir) {
    const rel = normalizeAclPath(relDir);
    if (!rel) return isAdmin || allow.length > 0;
    if (isProtectedRelPath(rel)) return false;
    if (!isAdmin && denied(rel)) return false;
    if (isAdmin) return true;
    if (allow.some((pat) => pathMatchesPattern(rel, pat) || pathMatchesPattern(`${rel}/x`, pat))) return true;
    return allow.some((pat) => {
      const staticPart = pat.split(/[*?]/)[0].replace(/\/+$/, "");
      if (!staticPart) return true;
      return pat === rel || staticPart === rel || staticPart.startsWith(`${rel}/`) || rel.startsWith(`${staticPart}/`) || pat.startsWith(`${rel}/`);
    });
  }

  return {
    isAdmin,
    allowedPaths: allow,
    denyPaths: deny,
    canRead,
    canReadDir,
    canWrite,
    canWriteDir,
    isDenied: (relPath) => !canRead(relPath),
  };
}
