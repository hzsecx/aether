// Pure presentation helpers for the visual GitHub repository import wizard.
// No DOM access, no network access, no dependencies. Every value returned is
// derived from real API data; unknown input is never replaced with fake counts
// or invented progress percentages.

const AZ_COLLATOR = new Intl.Collator("az", { sensitivity: "base", numeric: true });

function asString(value) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function cleanText(value) {
  const text = asString(value).trim();
  return text;
}

function normalizeOwner(owner) {
  if (owner && typeof owner === "object") {
    return cleanText(owner.login ?? owner.name ?? "");
  }
  return cleanText(owner);
}

function ownerAvatarUrl(owner) {
  if (owner && typeof owner === "object") {
    return cleanText(owner.avatar_url ?? owner.avatarUrl ?? "");
  }
  return "";
}

function normalizeImportedSet(importedSet) {
  const names = new Set();
  if (!importedSet) return names;
  const iterable = typeof importedSet[Symbol.iterator] === "function" ? importedSet : [];
  for (const entry of iterable) {
    let name = "";
    if (typeof entry === "string") {
      name = entry;
    } else if (entry && typeof entry === "object") {
      name = entry.fullName ?? entry.full_name ?? entry.fullNameLower ?? "";
    }
    const key = cleanText(name).toLowerCase();
    if (key) names.add(key);
  }
  return names;
}

export function normalizePickerRepo(repo, importedSet = new Set()) {
  if (!repo || typeof repo !== "object" || Array.isArray(repo)) return null;

  const owner = normalizeOwner(repo.owner);
  const name = cleanText(repo.name);
  let fullName = cleanText(repo.full_name ?? repo.fullName);
  if (!fullName && owner && name) fullName = `${owner}/${name}`;
  if (!fullName && name) fullName = name;

  const rawId = repo.id;
  const id = rawId === undefined ? null : rawId;

  if (id === null && !fullName && !name && !owner) return null;

  const priv = Boolean(repo.private) || cleanText(repo.visibility).toLowerCase() === "private";
  const visibility = priv ? "private" : cleanText(repo.visibility).toLowerCase() || "public";
  const importedNames = normalizeImportedSet(importedSet);
  const imported = Boolean(fullName) && importedNames.has(fullName.toLowerCase());

  return {
    id,
    fullName,
    name,
    owner,
    description: cleanText(repo.description),
    private: priv,
    visibility,
    language: cleanText(repo.language),
    updatedAt: repo.updated_at ?? repo.updatedAt ?? "",
    defaultBranch: cleanText(repo.default_branch ?? repo.defaultBranch ?? ""),
    archived: Boolean(repo.archived),
    htmlUrl: cleanText(repo.html_url ?? repo.htmlUrl ?? ""),
    avatarUrl: ownerAvatarUrl(repo.owner),
    imported,
  };
}

function repoIdentityKey(repo) {
  if (repo.id !== null && repo.id !== undefined) return `id:${String(repo.id)}`;
  if (repo.fullName) return `name:${repo.fullName.toLowerCase()}`;
  return "";
}

export function normalizeRepoList(payload, importedSet = new Set()) {
  let raw = [];
  if (Array.isArray(payload)) {
    raw = payload;
  } else if (payload && typeof payload === "object") {
    if (Array.isArray(payload.items)) raw = payload.items;
    else if (Array.isArray(payload.repos)) raw = payload.repos;
  }

  const seenIds = new Set();
  const seenNames = new Set();
  const result = [];
  for (const entry of raw) {
    const repo = normalizePickerRepo(entry, importedSet);
    if (!repo) continue;
    const idKey = repo.id !== null && repo.id !== undefined ? String(repo.id) : "";
    const nameKey = repo.fullName ? repo.fullName.toLowerCase() : "";
    if (idKey && seenIds.has(idKey)) continue;
    if (nameKey && seenNames.has(nameKey)) continue;
    if (idKey) seenIds.add(idKey);
    if (nameKey) seenNames.add(nameKey);
    result.push(repo);
  }
  return result;
}

export function filterRepoList(repos, query) {
  const list = Array.isArray(repos) ? repos : [];
  const needle = cleanText(query).toLowerCase();
  if (!needle) return list.slice();

  return list.filter((repo) => {
    if (!repo || typeof repo !== "object") return false;
    const haystack = [
      repo.fullName,
      repo.name,
      repo.owner,
      repo.description,
      repo.language,
    ];
    return haystack.some((value) => asString(value).toLowerCase().includes(needle));
  });
}

function updatedSortValue(repo) {
  const value = repo ? repo.updatedAt : "";
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = cleanText(value);
  if (!text) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) return parsed;
  const numeric = Number(text);
  if (Number.isFinite(numeric)) return numeric;
  return Number.NEGATIVE_INFINITY;
}

export function sortedRepoList(repos, mode = "updated") {
  const list = Array.isArray(repos) ? repos.filter((repo) => repo && typeof repo === "object") : [];
  const indexed = list.map((repo, index) => ({ repo, index }));

  if (mode === "name") {
    indexed.sort((a, b) => {
      const byName = AZ_COLLATOR.compare(asString(a.repo.fullName), asString(b.repo.fullName));
      return byName !== 0 ? byName : a.index - b.index;
    });
  } else if (mode === "imported-last") {
    indexed.sort((a, b) => {
      const importedA = Boolean(a.repo.imported);
      const importedB = Boolean(b.repo.imported);
      if (importedA !== importedB) return importedA ? 1 : -1;
      const byUpdated = updatedSortValue(b.repo) - updatedSortValue(a.repo);
      return byUpdated !== 0 ? byUpdated : a.index - b.index;
    });
  } else {
    indexed.sort((a, b) => {
      const byUpdated = updatedSortValue(b.repo) - updatedSortValue(a.repo);
      if (byUpdated !== 0) return byUpdated;
      const byName = AZ_COLLATOR.compare(asString(a.repo.fullName), asString(b.repo.fullName));
      return byName !== 0 ? byName : a.index - b.index;
    });
  }

  return indexed.map((entry) => entry.repo);
}

export function repoPickerSummary(repos) {
  const list = Array.isArray(repos) ? repos.filter((repo) => repo && typeof repo === "object") : [];
  const languageCounts = new Map();
  let imported = 0;
  let privateCount = 0;

  for (const repo of list) {
    if (repo.imported) imported++;
    const visibility = cleanText(repo.visibility).toLowerCase();
    if (repo.private || visibility === "private") privateCount++;
    const language = cleanText(repo.language);
    if (language) languageCounts.set(language, (languageCounts.get(language) || 0) + 1);
  }

  const total = list.length;
  const languages = Array.from(languageCounts.entries())
    .map(([language, count]) => ({ language, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return AZ_COLLATOR.compare(a.language, b.language);
    });

  return {
    total,
    imported,
    available: total - imported,
    privateCount,
    publicCount: total - privateCount,
    languages,
  };
}

export function repoVisibilityLabel(repo) {
  const visibility = cleanText(repo?.visibility).toLowerCase();
  if (visibility === "private" || (!visibility && repo?.private)) return "Şəxsi";
  if (visibility === "internal") return "Daxili";
  return "İctimai";
}

export function repoImportedLabel(repo) {
  return repo?.imported ? "Artıq layihədədir" : "İdxal edilə bilər";
}

export function branchOptionList(branches) {
  let raw = branches;
  if (raw && !Array.isArray(raw) && typeof raw === "object" && Array.isArray(raw.branches)) {
    raw = raw.branches;
  }
  if (!Array.isArray(raw)) return [];

  const seen = new Set();
  const options = [];
  for (const entry of raw) {
    let name = "";
    let isProtected = false;
    if (typeof entry === "string") {
      name = cleanText(entry);
    } else if (entry && typeof entry === "object") {
      name = cleanText(entry.name);
      isProtected = Boolean(entry.protected);
    }
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ value: name, label: name, protected: isProtected });
  }
  return options;
}

const WIZARD_STEPS = Object.freeze({
  1: "Repository seçimi",
  2: "Layihə konfiqurasiyası",
  3: "Komanda seçimi",
  4: "Yoxlama və yaratma",
});

export function wizardStepState(step, { repoSelected = false, branchSelected = false } = {}) {
  let normalized = Number.isInteger(step) ? step : Number.parseInt(step, 10);
  if (!Number.isInteger(normalized)) normalized = 1;
  if (normalized < 1) normalized = 1;
  if (normalized > 4) normalized = 4;

  const repoOk = Boolean(repoSelected);
  const branchOk = Boolean(branchSelected);
  let canNext;
  if (normalized === 1) {
    canNext = repoOk;
  } else {
    canNext = repoOk && branchOk;
  }

  return {
    step: normalized,
    canNext,
    label: WIZARD_STEPS[normalized],
  };
}

const PROGRESS_STAGES = Object.freeze({
  validating: { label: "Repository yoxlanılır", status: "running" },
  resolving_branch: { label: "Budaq müəyyən edilir", status: "running" },
  downloading_snapshot: { label: "Snapshot yüklənir", status: "running" },
  creating_project: { label: "Layihə yaradılır", status: "running" },
  applying_permissions: { label: "İcazələr tətbiq olunur", status: "running" },
  completed: { label: "Tamamlandı", status: "completed" },
  failed: { label: "Uğursuz oldu", status: "failed" },
});

export function formatCommitProgress(stage) {
  const key = cleanText(stage).toLowerCase();
  const known = PROGRESS_STAGES[key];
  if (known) {
    return { stage: key, label: known.label, status: known.status };
  }
  return { stage: key || "unknown", label: "Emal olunur", status: "running" };
}
