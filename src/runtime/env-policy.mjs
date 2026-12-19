// Environment isolation policy for Jcode ACP child processes.
//
// Jcode receives an explicit allowlist of safe system variables plus known
// model-provider credentials. Aether secrets (admin password, GitHub tokens,
// webhook/session/encryption keys, database credentials) never pass through.

const SAFE_KEYS = new Set([
  "path",
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "appdata",
  "localappdata",
  "temp",
  "tmp",
  "tmpdir",
  "systemroot",
  "windir",
  "comspec",
  "pathext",
  "os",
  "number_of_processors",
  "processor_architecture",
  "processor_identifier",
  "processor_level",
  "processor_revision",
  "lang",
  "lc_all",
  "lc_ctype",
  "tz",
  "term",
  "shell",
  "user",
  "username",
  "logname",
  "xdg_config_home",
  "xdg_cache_home",
  "xdg_data_home",
]);

const PROVIDER_KEY_RE =
  /^(OPENAI|ANTHROPIC|DEEPSEEK|OPENROUTER|GEMINI|GOOGLE|GROQ|MISTRAL|NVIDIA_NIM|NVIDIA|XAI|OLLAMA|OPENCODE|AZURE_OPENAI|TOGETHER|FIREWORKS|PERPLEXITY|COHERE)(_[A-Z0-9]+)*_(API_KEY|BASE_URL|HOST|MODEL|AUTH|TOKEN)$/i;

const DENY_KEY_RE =
  /(GITHUB|AETHER_ADMIN|AETHER_DATA|AETHER_.*SECRET|AETHER_.*TOKEN|AETHER_.*KEY|DATABASE_URL|POSTGRES|PGPASSWORD|DB_PASSWORD|WEBHOOK|SESSION_SECRET|ENCRYPTION|MASTER_KEY|AUDIT_SIGNING|GIT_ASKPASS|SSH_AUTH_SOCK|SSH_PRIVATE)/i;

export function isDeniedRuntimeEnvKey(key) {
  return DENY_KEY_RE.test(key);
}

export function buildRuntimeEnv(source = process.env, { jcodeHome = null, telemetryOptIn = false } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "jcode_home") continue;
    if (isDeniedRuntimeEnvKey(key)) continue;
    if (SAFE_KEYS.has(lower)) {
      out[key] = value;
      continue;
    }
    if (/^JCODE_/.test(key)) {
      out[key] = value;
      continue;
    }
    if (PROVIDER_KEY_RE.test(key)) {
      out[key] = value;
    }
  }
  if (jcodeHome) out.JCODE_HOME = jcodeHome;
  out.JCODE_NO_AUTO_UPDATE = "1";
  out.JCODE_ACP_PROFILE = String(source?.JCODE_ACP_PROFILE || "extended");
  if (!telemetryOptIn) out.JCODE_NO_TELEMETRY = "1";
  return out;
}
