// Small history-based client router for Aether URL routes.
// It is framework-free and only handles path matching, navigation and popstate.

export function normalizePath(rawPath) {
  let value = String(rawPath ?? "/").trim();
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

export function parseQuery(rawPath) {
  const value = String(rawPath ?? "");
  const index = value.indexOf("?");
  if (index < 0) return {};
  const params = new URLSearchParams(value.slice(index + 1));
  const out = {};
  for (const [key, val] of params.entries()) out[key] = val;
  return out;
}

export function matchPath(pattern, rawPath) {
  const patternParts = normalizePath(pattern === "*" ? "/" : pattern).split("/").filter(Boolean);
  const path = normalizePath(rawPath);
  const pathParts = path.split("/").filter(Boolean);
  if (pattern === "*") return { params: {}, rest: path };
  const params = {};
  for (let i = 0; i < patternParts.length; i++) {
    const part = patternParts[i];
    if (part === "*") {
      params["*"] = pathParts.slice(i).join("/");
      return { params, rest: pathParts.slice(i).join("/") };
    }
    if (i >= pathParts.length) return null;
    if (part.startsWith(":")) {
      const key = part.slice(1);
      if (!key || !pathParts[i]) return null;
      try {
        params[key] = decodeURIComponent(pathParts[i]);
      } catch {
        params[key] = pathParts[i];
      }
      continue;
    }
    if (part !== pathParts[i]) return null;
  }
  if (patternParts.length !== pathParts.length && !patternParts.includes("*")) return null;
  return { params, rest: "" };
}

export function createRouter({
  routes = [],
  fallback = null,
  win = globalThis.window ?? null,
  onRoute = () => {},
} = {}) {
  let started = false;
  let current = null;

  function resolve(rawPath) {
    const path = normalizePath(rawPath);
    const query = parseQuery(rawPath);
    for (const route of routes) {
      const match = matchPath(route.path, path);
      if (!match) continue;
      return { name: route.name || null, path, query, params: match.params, route };
    }
    if (fallback) {
      return { name: fallback.name || "not-found", path, query, params: {}, route: fallback };
    }
    return null;
  }

  function emit(rawPath) {
    current = resolve(rawPath);
    if (current) onRoute(current);
    return current;
  }

  function navigate(rawPath, { replace = false, state = null } = {}) {
    const path = normalizePath(rawPath);
    if (win?.history) {
      if (replace) win.history.replaceState(state, "", path);
      else win.history.pushState(state, "", path);
    }
    current = resolve(path);
    return current;
  }

  function handlePopState() {
    emit(win?.location?.pathname || "/");
  }

  function start() {
    if (started) return current;
    started = true;
    win?.addEventListener?.("popstate", handlePopState);
    return emit(win?.location?.pathname || "/");
  }

  function stop() {
    if (!started) return;
    started = false;
    win?.removeEventListener?.("popstate", handlePopState);
  }

  function replace(rawPath, state = null) {
    return navigate(rawPath, { replace: true, state });
  }

  return {
    resolve,
    navigate,
    replace,
    start,
    stop,
    getCurrent: () => current,
  };
}
