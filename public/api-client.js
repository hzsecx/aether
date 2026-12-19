// Shared Axios-less API client for the Aether browser UI.
// Handles JSON requests, server error normalization and single-retry step-up.

export function createApiClient({
  fetchImpl = globalThis.fetch ? globalThis.fetch.bind(globalThis) : null,
  onStepUpRequired = null,
  translateError = (message) => message,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("createApiClient requires fetchImpl or global fetch");
  }

  async function request(path, options = {}, allowStepUp = true) {
    const res = await fetchImpl(path, {
      headers: { "content-type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (allowStepUp && res.status === 403 && data.code === "STEP_UP_REQUIRED") {
        const confirmed = typeof onStepUpRequired === "function" ? await onStepUpRequired() : false;
        if (confirmed) return request(path, options, false);
      }
      const rawMessage = data.error || "";
      const err = new Error(translateError(rawMessage || `HTTP ${res.status}`));
      err.status = res.status;
      err.data = data;
      err.rawMessage = rawMessage;
      throw err;
    }
    return data;
  }

  return { request };
}
