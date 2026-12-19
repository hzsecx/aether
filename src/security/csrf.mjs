const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const TRUTHY = /^(1|true|on|yes)$/i;

function normalizeHost(value) {
  return String(value ?? "").split(",")[0].trim().toLowerCase();
}

function urlHost(raw) {
  try {
    return new URL(String(raw)).host.toLowerCase();
  } catch {
    return null;
  }
}

function hostMatches(rawUrl, reqHost) {
  if (!reqHost) return false;
  const host = urlHost(rawUrl);
  return Boolean(host && host === reqHost);
}

export function createCsrfPolicy({ multiUser = false, strict = false, production = false } = {}) {
  const enforceStrict = Boolean(strict || production);

  function evaluate({ method = "GET", headers = {} } = {}) {
    const verb = String(method || "GET").toUpperCase();
    if (!multiUser || SAFE_METHODS.has(verb)) {
      return { allowed: true, reason: "safe-method", strict: enforceStrict };
    }
    const reqHost = normalizeHost(headers["x-forwarded-host"] || headers.host || "");
    if (headers.origin !== undefined && String(headers.origin).trim()) {
      if (!hostMatches(headers.origin, reqHost)) return { allowed: false, reason: "invalid-origin", strict: enforceStrict };
      return { allowed: true, reason: "origin", strict: enforceStrict };
    }
    if (headers.referer !== undefined && String(headers.referer).trim()) {
      if (!hostMatches(headers.referer, reqHost)) return { allowed: false, reason: "invalid-referer", strict: enforceStrict };
      return { allowed: true, reason: "referer", strict: enforceStrict };
    }
    const fetchSite = String(headers["sec-fetch-site"] ?? "").trim().toLowerCase();
    if (fetchSite) {
      if (fetchSite === "same-origin") return { allowed: true, reason: "sec-fetch-site", strict: enforceStrict };
      return { allowed: false, reason: "invalid-sec-fetch-site", strict: enforceStrict };
    }
    if (enforceStrict) return { allowed: false, reason: "missing-csrf-evidence", strict: enforceStrict };
    return { allowed: true, reason: "no-origin-dev", strict: enforceStrict };
  }

  return { evaluate, strict: enforceStrict };
}

export function isCsrfStrictConfigured(env = process.env) {
  return TRUTHY.test(String(env.AETHER_CSRF_STRICT || "").trim());
}
