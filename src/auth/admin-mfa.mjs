const TRUE_RE = /^(1|true|on|yes)$/i;

export function isAdminMfaRequired(env = process.env) {
  const raw = String(env?.AETHER_REQUIRE_ADMIN_MFA ?? "").trim();
  if (raw) return TRUE_RE.test(raw);
  const production =
    String(env?.NODE_ENV || "").trim().toLowerCase() === "production" ||
    TRUE_RE.test(String(env?.AETHER_PRODUCTION || "").trim());
  return production;
}

export function isAdminMfaBlocked(user, env = process.env, { multiUser = true } = {}) {
  if (!multiUser) return false;
  if (!user || user.role !== "admin") return false;
  if (user.mfaEnabled === true) return false;
  return isAdminMfaRequired(env);
}

export function isAdminMfaGuardedRequest(method, pathname) {
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");
  if (p === "/api/users" || p.startsWith("/api/users/")) return true;
  if (p === "/api/audit" || p.startsWith("/api/audit/")) return true;
  if (p.startsWith("/api/admin/")) return true;
  if (p.startsWith("/api/security/")) return true;
  if (p === "/api/emergency" || p.startsWith("/api/emergency/")) return true;
  if (p.startsWith("/api/system/")) return true;
  if (p.startsWith("/api/github/")) return true;
  if (p === "/api/runtime/status") return true;
  if (p === "/api/usage" && m === "GET") return true;
  if (m !== "GET" && p.startsWith("/api/projects")) return true;
  if (m !== "GET" && p.startsWith("/api/tasks")) return true;
  if (p.startsWith("/api/change-requests/") && /\/(reject|approve|push)$/.test(p)) return true;
  return false;
}
