// Admin Center route metadata for the current v0.3 incremental slice.
// Paths map to existing admin sections until each full page is extracted.

import { normalizePath } from "./router.js";
import { parseAdminDetailRoute } from "./admin-detail.js";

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

const TAB_META = {
  users: {
    title: "İstifadəçilər",
    path: "/admin/users",
    subtitle: "İstifadəçiləri yarat, rol və statuslarını idarə et, filtrlərdən istifadə et.",
    primary: { label: "Yeni istifadəçi", action: "focus-new-user" },
  },
  projects: {
    title: "Layihələr",
    path: "/admin/projects",
    subtitle: "Layihələri və yol icazələrini idarə et.",
    primary: { label: "Yeni layihə", action: "focus-new-project" },
  },
  changes: {
    title: "Kod rəyləri",
    path: "/admin/changes",
    subtitle: "Dəyişiklik sorğularına bax, təsdiqlə, rədd et və GitHub-a göndər.",
    primary: { label: "Sorğuları yenilə", action: "refresh-changes" },
  },
  audit: {
    title: "Audit",
    path: "/admin/audit",
    subtitle: "Audit jurnalını filtr et və zəncir bütövlüyünü yoxla.",
    primary: { label: "Zənciri yoxla", action: "audit-verify" },
  },
  security: {
    title: "Təhlükəsizlik",
    path: "/admin/security",
    subtitle: "Təhlükəsizlik hadisələri və aktiv sessiyalar.",
    primary: { label: "Yenilə", action: "refresh-security" },
  },
  github: {
    title: "GitHub",
    path: "/admin/github",
    subtitle: "GitHub bağlantısı, budaqlar və açıq pull request-lər.",
    primary: { label: "Yenilə", action: "refresh-github" },
  },
  usage: {
    title: "İstifadə",
    path: "/admin/usage",
    subtitle: "Aylıq token və sorğu istifadəsi.",
    primary: { label: "Yenilə", action: "refresh-usage" },
  },
  system: {
    title: "Sistem",
    path: "/admin/system",
    subtitle: "Host, CPU, yaddaş və disk göstəriciləri.",
    primary: { label: "Yenilə", action: "refresh-system" },
  },
  settings: {
    title: "Sistem Tənzimləmələri",
    path: "/admin/settings",
    subtitle: "Qlobal elan, standart mövzu və sistem tənzimləmələri.",
    primary: { label: "Yadda saxla", action: "save-settings" },
  },
  emergency: {
    title: "Fövqəladə",
    path: "/admin/emergency",
    subtitle: "Kritik əməliyyatlar və bərpa nəzarəti.",
    primary: { label: "Vəziyyəti yenilə", action: "refresh-emergency" },
  },
};

export const ADMIN_TAB_META = Object.freeze(TAB_META);

export const ADMIN_PAGE_META = Object.freeze({
  overview: {
    title: "İcmal",
    path: "/admin",
    subtitle: "Real istifadəçi, layihə, rəy və sistem göstəricilərinə ümumi baxış.",
    primary: { label: "Rəylərə keç", action: "goto-changes" },
  },
  pending: {
    title: "Bölmə hazırlanır",
    path: "/admin",
    subtitle: "Bu Admin Center bölməsi hələ hazırlanmayıb. Route qorunur, funksionallıq sonrakı mərhələdə əlavə olunacaq.",
    primary: { label: "İstifadəçilərə keç", action: "goto-users" },
  },
  "user-detail": {
    title: "İstifadəçi detalı",
    path: "/admin/users",
    subtitle: "İstifadəçinin real profil, giriş və icazə məlumatları.",
    primary: { label: "İstifadəçilərə qayıt", action: "goto-users" },
  },
  "project-detail": {
    title: "Layihə detalı",
    path: "/admin/projects",
    subtitle: "Layihənin real repozitoriya, iş sahəsi və üzv icazələri.",
    primary: { label: "Layihələrə qayıt", action: "goto-projects" },
  },
  ...ADMIN_TAB_META,
});

export const ADMIN_PAGES = Object.freeze(["overview", "pending", "user-detail", "project-detail", ...ADMIN_TABS]);

export const ADMIN_PENDING_ROUTES = Object.freeze({
  "/admin/teams": {
    title: "Komandalar",
    subtitle: "Komanda idarəetməsi hələ hazırlanmayıb.",
  },
  "/admin/invitations": {
    title: "Dəvətlər",
    subtitle: "Dəvət əsaslı onboarding hələ hazırlanmayıb.",
  },
  "/admin/providers": {
    title: "AI Provayderləri",
    subtitle: "Vizual provayder bağlantı ekranı hələ hazırlanmayıb.",
  },
});

const EXACT = Object.freeze({
  "/admin": "overview",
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
  return ADMIN_PAGE_META[tab]?.path || ADMIN_PAGE_META.overview.path;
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
  const pending = ADMIN_PENDING_ROUTES[path];
  if (pending) {
    return {
      tab: "pending",
      path,
      canonicalPath: path,
      title: pending.title,
      subtitle: pending.subtitle,
      primary: ADMIN_PAGE_META.pending.primary,
      pending: true,
      nested: false,
      params: {},
    };
  }
  const detail = parseAdminDetailRoute(path);
  if (detail?.kind === "user") {
    const meta = ADMIN_PAGE_META["user-detail"];
    return {
      tab: "user-detail",
      path,
      canonicalPath: meta.path,
      title: meta.title,
      subtitle: meta.subtitle,
      primary: meta.primary,
      pending: false,
      nested: true,
      params: { id: detail.id },
      resource: detail,
    };
  }
  if (detail?.kind === "project") {
    const meta = ADMIN_PAGE_META["project-detail"];
    const sectionTitle = {
      overview: "Layihə detalı",
      members: "Layihə üzvləri",
      permissions: "Layihə icazələri",
    }[detail.section] || "Layihə detalı";
    const sectionSubtitle = {
      overview: "Layihənin real repozitoriya, iş sahəsi və üzv icazələri.",
      members: "Bu layihəyə çıxışı olan istifadəçilər və icazə xülasəsi.",
      permissions: "Layihənin yol icazələri və qadağan olunmuş şablonları.",
    }[detail.section] || meta.subtitle;
    return {
      tab: "project-detail",
      path,
      canonicalPath: meta.path,
      title: sectionTitle,
      subtitle: sectionSubtitle,
      primary: meta.primary,
      pending: false,
      nested: true,
      params: { id: detail.id, section: detail.section },
      resource: detail,
    };
  }
  const tab = adminTabFromPath(path);
  if (!tab) return null;
  const meta = ADMIN_PAGE_META[tab];
  const aliases = new Set([
    "/admin/reviews",
    "/admin/integrations",
    "/admin/integrations/github",
    "/admin/runtimes",
    "/admin/workspaces",
  ]);
  const nested = path !== meta.path && !aliases.has(path);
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
    subtitle: meta.subtitle,
    primary: meta.primary,
    pending: false,
    nested,
    params,
  };
}
