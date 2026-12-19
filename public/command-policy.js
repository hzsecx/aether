// Runtime slash command presentation policy.
// The command inventory is supplied by Jcode over ACP; this module only decides
// which commands are safe and meaningful to show in normal UI. It is not an
// authorization boundary: backend/runtime policy must still reject forbidden
// operations independently.

export const COMMAND_DISPOSITIONS = Object.freeze([
  "user-facing",
  "visual-replacement",
  "advanced",
  "admin-only",
  "unsupported",
  "disabled-by-policy",
]);

const VISUAL_REPLACEMENTS = Object.freeze({
  login: "AI Provider Connections",
  model: "Model Picker",
  help: "Help Center",
  status: "Runtime Status",
  compact: "Context Management",
  clear: "Session Actions",
  quit: "Close Session",
  skills: "Skills Picker",
});

const ADMIN_ONLY = new Set(["debug", "diagnostics", "doctor", "logs"]);

function normalizeName(name) {
  return String(name ?? "").trim().replace(/^\/+/, "").toLowerCase();
}

export function commandDisposition(name) {
  const key = normalizeName(name);
  if (!key) return "unsupported";
  if (Object.prototype.hasOwnProperty.call(VISUAL_REPLACEMENTS, key)) return "visual-replacement";
  if (ADMIN_ONLY.has(key)) return "admin-only";
  // Unknown commands stay available to admins as advanced diagnostics until
  // the real runtime inventory is verified and classified.
  return "advanced";
}

export function commandReplacement(name) {
  return VISUAL_REPLACEMENTS[normalizeName(name)] || null;
}

export function canShowRuntimeCommand(name, { isAdmin = false } = {}) {
  const disposition = commandDisposition(name);
  if (disposition === "user-facing") return true;
  if (disposition === "advanced" || disposition === "admin-only") return Boolean(isAdmin);
  return false;
}

export function filterRuntimeCommands(commands, { isAdmin = false } = {}) {
  if (!Array.isArray(commands)) return [];
  return commands.filter((command) => {
    const name = typeof command === "string" ? command : command?.name;
    return canShowRuntimeCommand(name, { isAdmin });
  });
}

export function runtimeCommandGroup(name) {
  return commandDisposition(name) === "advanced" ? "Ətraflı runtime" : "Slash əmrləri";
}
