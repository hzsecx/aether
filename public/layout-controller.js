// Central layout state controller for the Aether shell.
// Keeps sidebar, inspector, focus mode, mobile drawers and stored sizes in one
// place instead of scattering body.classList mutations across event handlers.

export const SIDEBAR_MODES = Object.freeze(["expanded", "rail", "hidden"]);

const STORAGE_KEYS = Object.freeze({
  sidebarMode: "aether-sidebar-mode",
  legacySidebarCollapsed: "aether-sidebar-collapsed",
  inspectorHidden: "aether-panel-hidden",
  focusMode: "aether-focus-mode",
  sidebarWidth: "aether-sidebar-width",
  inspectorWidth: "aether-inspector-width",
});

const LIMITS = Object.freeze({
  sidebarWidth: [180, 420, 264],
  inspectorWidth: [220, 560, 312],
});

function clampWidth(kind, value) {
  const [min, max, fallback] = LIMITS[kind] || LIMITS.sidebarWidth;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeSidebarMode(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "collapsed" || raw === "compact" || raw === "rail") return "rail";
  if (raw === "hidden") return "hidden";
  return "expanded";
}

export function createLayoutController({
  body = globalThis.document?.body ?? null,
  root = globalThis.document?.documentElement ?? null,
  storage = globalThis.localStorage ?? null,
  viewport = () => Number(globalThis.innerWidth) || 1440,
  onChange = () => {},
} = {}) {
  const read = (key, fallback) => {
    try {
      const value = storage?.getItem?.(key);
      return value === null || value === undefined ? fallback : value;
    } catch {
      return fallback;
    }
  };
  const write = (key, value) => {
    try {
      storage?.setItem?.(key, String(value));
    } catch {
      /* storage may be disabled */
    }
  };

  const storedMode = read(STORAGE_KEYS.sidebarMode, "");
  const legacyCollapsed = read(STORAGE_KEYS.legacySidebarCollapsed, "0") === "1";
  const state = {
    sidebarMode: storedMode ? normalizeSidebarMode(storedMode) : legacyCollapsed ? "rail" : "expanded",
    inspectorHidden: read(STORAGE_KEYS.inspectorHidden, "0") === "1",
    focusMode: read(STORAGE_KEYS.focusMode, "0") === "1",
    mobileSidebarOpen: false,
    mobileInspectorOpen: false,
    sidebarWidth: clampWidth("sidebarWidth", read(STORAGE_KEYS.sidebarWidth, LIMITS.sidebarWidth[2])),
    inspectorWidth: clampWidth("inspectorWidth", read(STORAGE_KEYS.inspectorWidth, LIMITS.inspectorWidth[2])),
    activeView: null,
  };

  function viewportMode() {
    const width = viewport();
    if (width <= 860) return "mobile";
    if (width <= 1080) return "tablet";
    return "desktop";
  }

  function snapshot() {
    return {
      ...state,
      sidebarExpanded: state.sidebarMode === "expanded",
      sidebarCollapsed: state.sidebarMode === "rail",
      sidebarHidden: state.sidebarMode === "hidden",
      inspectorExpanded: !state.inspectorHidden,
      inspectorCollapsed: state.inspectorHidden,
      viewportMode: viewportMode(),
    };
  }

  function apply() {
    if (body) {
      body.classList.toggle("sidebar-collapsed", state.sidebarMode === "rail");
      body.classList.toggle("sidebar-hidden", state.sidebarMode === "hidden");
      body.classList.toggle("panel-hidden", state.inspectorHidden);
      body.classList.toggle("distraction-free", state.focusMode);
      body.classList.toggle("sidebar-open", state.mobileSidebarOpen);
    }
    const inspector = body?.querySelector?.("#inspector") || null;
    inspector?.classList.toggle("open", state.mobileInspectorOpen);
    const backdrop = body?.querySelector?.(".mobile-backdrop") || null;
    backdrop?.classList.toggle("show", state.mobileSidebarOpen);
    root?.style?.setProperty("--sidebar-w", `${state.sidebarWidth}px`);
    root?.style?.setProperty("--inspector-w", `${state.inspectorWidth}px`);
    onChange(snapshot());
  }

  function persist() {
    write(STORAGE_KEYS.sidebarMode, state.sidebarMode);
    write(STORAGE_KEYS.legacySidebarCollapsed, state.sidebarMode === "rail" ? "1" : "0");
    write(STORAGE_KEYS.inspectorHidden, state.inspectorHidden ? "1" : "0");
    write(STORAGE_KEYS.focusMode, state.focusMode ? "1" : "0");
    write(STORAGE_KEYS.sidebarWidth, state.sidebarWidth);
    write(STORAGE_KEYS.inspectorWidth, state.inspectorWidth);
  }

  function setSidebarMode(mode) {
    state.sidebarMode = normalizeSidebarMode(mode);
    if (state.sidebarMode === "hidden") state.mobileSidebarOpen = false;
    persist();
    apply();
    return snapshot();
  }

  function toggleSidebarMode() {
    // Expanded <-> compact icon rail. "hidden" remains an explicit mode used
    // by focus workflows and can be requested through setSidebarMode().
    return setSidebarMode(state.sidebarMode === "expanded" ? "rail" : "expanded");
  }

  function setInspectorHidden(hidden) {
    state.inspectorHidden = Boolean(hidden);
    if (state.inspectorHidden) state.mobileInspectorOpen = false;
    persist();
    apply();
    return snapshot();
  }

  function toggleInspector() {
    return setInspectorHidden(!state.inspectorHidden);
  }

  function setFocusMode(enabled) {
    state.focusMode = Boolean(enabled);
    persist();
    apply();
    return snapshot();
  }

  function toggleFocusMode() {
    return setFocusMode(!state.focusMode);
  }

  function openMobileSidebar() {
    state.mobileSidebarOpen = true;
    apply();
    return snapshot();
  }

  function closeMobileSidebar() {
    if (!state.mobileSidebarOpen) return snapshot();
    state.mobileSidebarOpen = false;
    apply();
    return snapshot();
  }

  function toggleMobileSidebar() {
    return state.mobileSidebarOpen ? closeMobileSidebar() : openMobileSidebar();
  }

  function setMobileInspectorOpen(open) {
    state.mobileInspectorOpen = Boolean(open);
    apply();
    return snapshot();
  }

  function toggleMobileInspector() {
    return setMobileInspectorOpen(!state.mobileInspectorOpen);
  }

  function setWidth(kind, value) {
    if (kind === "sidebarWidth" || kind === "inspectorWidth") {
      state[kind] = clampWidth(kind, value);
      write(STORAGE_KEYS[kind], state[kind]);
      root?.style?.setProperty(kind === "sidebarWidth" ? "--sidebar-w" : "--inspector-w", `${state[kind]}px`);
    }
    return snapshot();
  }

  function setActiveView(view) {
    state.activeView = view == null ? null : String(view);
    return snapshot();
  }

  function syncViewport() {
    const mode = viewportMode();
    if (mode !== "mobile") state.mobileSidebarOpen = false;
    if (mode === "desktop") state.mobileInspectorOpen = false;
    apply();
    return snapshot();
  }

  apply();
  return {
    getState: snapshot,
    setSidebarMode,
    toggleSidebarMode,
    setInspectorHidden,
    toggleInspector,
    setFocusMode,
    toggleFocusMode,
    openMobileSidebar,
    closeMobileSidebar,
    toggleMobileSidebar,
    setMobileInspectorOpen,
    toggleMobileInspector,
    setWidth,
    setActiveView,
    syncViewport,
    apply,
  };
}
