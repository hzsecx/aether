// Runtime isolation policy.
//
// Process-level isolation is kept for local development and the legacy
// single-user mode. Production multi-user deployments must require container
// isolation and must fail closed instead of silently sharing a host Jcode
// process. Container isolation itself is tracked as remaining P0 work.

function truthy(value) {
  return /^(1|true|on|yes)$/i.test(String(value ?? "").trim());
}

export function getRuntimePolicy(env = process.env) {
  const raw = String(env.AETHER_RUNTIME_ISOLATION || "process").trim().toLowerCase();
  const isolation = raw === "container" ? "container" : "process";
  const production = String(env.NODE_ENV || "").trim().toLowerCase() === "production" || truthy(env.AETHER_PRODUCTION);
  const enforce = truthy(env.AETHER_ENFORCE_ISOLATION) || production;
  const containerImplemented = false;
  return {
    isolation,
    production,
    enforce,
    containerImplemented,
    secureForProduction: isolation === "container" && containerImplemented,
    requiresContainer: enforce && isolation !== "container",
  };
}

export function assertRuntimePolicy({ multiUser = false, env = process.env } = {}) {
  const policy = getRuntimePolicy(env);
  if (multiUser && policy.requiresContainer) {
    throw new Error(
      "Refusing to start production multi-user mode without container isolation. " +
        "Set AETHER_RUNTIME_ISOLATION=container in a release that implements it, or use " +
        "AETHER_RUNTIME_ISOLATION=process outside production for local development.",
    );
  }
  if (multiUser && policy.isolation === "container" && !policy.containerImplemented) {
    throw new Error("AETHER_RUNTIME_ISOLATION=container is not implemented yet; refusing unsafe fallback.");
  }
  return policy;
}
