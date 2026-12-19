// Admin Center route metadata for the current v0.3 incremental slice.
// Paths map to existing admin sections until each full page is extracted.

import { normalizePath } from "./router.js";

export const ADMIN_TABS = Object.freeze([
  "users",
  "projects",
  "changes",
  "audit",
  "security",
  "github",
  "usage",
  "system",
  "settings",
  "emergency",
]);

export const ADMIN_TAB_META = Object.freeze({
  users: { title: "İstifadəçilər", path: "/admin/users" },
  projects: { title: "Layihələr", path: "/admin/projects" },
  changes: { title: "Rəylər", path: "/admin/changes" },
  audit: { title: "Audit", path: "/admin/audit" },
  security: { title: "Təhlükəsizlik", path: "/admin/security" },
  github: { title: "GitHub", path: "/admin/github" },
  usage: { title: "İstifadə", path: "/admin/usage" },
  system: { title: "Sistem", path: "/admin/system" },
  settings: { title: "Sistem Tənzimləmələri", path: "/admin/settings" },
  emergency: { title: "Fövqəladə", path: "/admin/emergency" },
});

const EXACT = Object.freeze({
  "/admin": "users",
  "/admin/users": "users",
  "/admin/projects": "projects",
  "/admin/projects/members": "projects",
  "/admin/changes": "changes",
  "/admin/reviews": "changes",
  "/admin/audit": "audit",
  "/admin/security": "security",
  "/admin/github": "github",
  "/admin/integrations": "github",
  "/admin/integrations/github": "github",
  "/admin/usage": "usage",
  "/admin/system": "system",
  "/admin/runtimes": "system",
  "/admin/workspaces": "system",
  "/admin/settings": "settings",
  "/admin/emergency": "emergency",
});

export function adminPathForTab(tab) {
  return ADMIN_TAB_META[tab]?.path || ADMIN_TAB_META.users.path;
}

export function adminTabFromPath(pathname) {
  const path = normalizePath(pathname);
  if (EXACT[path]) return EXACT[path];
  for (const [prefix, tab] of [
    ["/admin/users/", "users"],
    ["/admin/projects/", "projects"],
    ["/admin/changes/", "changes"],
    ["/admin/reviews/", "changes"],
  ]) {
    if (path.startsWith(prefix) && path.length > prefix.length) return tab;
  }
  return null;
}

export function resolveAdminRoute(pathname) {
  const path = normalizePath(pathname);
  const tab = adminTabFromPath(path);
  if (!tab) return null;
  const meta = ADMIN_TAB_META[tab];
  const nested = path !== meta.path && path !== "/admin" && !(path === "/admin/changes" && tab === "changes");
  const parts = path.split("/").filter(Boolean);
  const params = {};
  if (tab === "users" && parts.length >= 3) params.id = decodeURIComponent(parts[2]);
  if (tab === "projects" && parts.length >= 3) {
    params.id = decodeURIComponent(parts[2]);
    if (parts[3]) params.section = decodeURIComponent(parts[3]);
  }
  return {
    tab,
    path,
    canonicalPath: meta.path,
    title: meta.title,
    nested,
    params,
  };
}
