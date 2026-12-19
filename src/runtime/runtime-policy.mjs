// Runtime isolation policy.
//
// Process-level isolation is kept for local development and the legacy
// single-user mode. Production multi-user deployments require container
// isolation and fail closed instead of silently sharing a host Jcode process.
// The container driver is implemented in container-driver.mjs; live Linux
// Docker/Podman execution still requires deployment verification.

import { getContainerDriverConfig } from "./container-driver.mjs";

function truthy(value) {
  return /^(1|true|on|yes)$/i.test(String(value ?? "").trim());
}

export function getRuntimePolicy(env = process.env) {
  const raw = String(env.AETHER_RUNTIME_ISOLATION || "process").trim().toLowerCase();
  const isolation = raw === "container" ? "container" : "process";
  const production = String(env.NODE_ENV || "").trim().toLowerCase() === "production" || truthy(env.AETHER_PRODUCTION);
  const enforce = truthy(env.AETHER_ENFORCE_ISOLATION) || production;
  const containerConfig = getContainerDriverConfig(env);
  const containerConfigured = Boolean(containerConfig.image);
  const containerImplemented = true;
  return {
    isolation,
    production,
    enforce,
    containerImplemented,
    containerConfigured,
    secureForProduction: isolation === "container" && containerImplemented && containerConfigured,
    requiresContainer: enforce && isolation !== "container",
  };
}

export function assertRuntimePolicy({ multiUser = false, env = process.env } = {}) {
  const policy = getRuntimePolicy(env);
  if (multiUser && policy.requiresContainer) {
    throw new Error(
      "Refusing to start production multi-user mode without container isolation. " +
        "Set AETHER_RUNTIME_ISOLATION=container with a configured container image, or use " +
        "AETHER_RUNTIME_ISOLATION=process outside production for local development.",
    );
  }
  if (policy.isolation === "container" && !policy.containerConfigured) {
    throw new Error(
      "AETHER_RUNTIME_ISOLATION=container requires AETHER_ACP_CONTAINER_IMAGE and a rootless Docker or Podman runtime.",
    );
  }
  return policy;
}
