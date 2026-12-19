import assert from "node:assert/strict";
import {
  branchOptionList,
  filterRepoList,
  formatCommitProgress,
  normalizePickerRepo,
  normalizeRepoList,
  repoImportedLabel,
  repoPickerSummary,
  repoVisibilityLabel,
  sortedRepoList,
  wizardStepState,
} from "../public/github-picker.js";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

const apiRepos = [
  {
    id: 1,
    full_name: "acme/alpha",
    name: "alpha",
    owner: { login: "acme", avatar_url: "https://avatars.example/acme" },
    description: "Alpha service",
    private: false,
    visibility: "public",
    language: "JavaScript",
    updated_at: "2026-01-03T10:00:00Z",
    default_branch: "main",
    archived: false,
    html_url: "https://github.com/acme/alpha",
  },
  {
    id: 2,
    fullName: "acme/beta",
    name: "beta",
    owner: "acme",
    description: "Beta tool",
    private: true,
    visibility: "private",
    language: "Python",
    updatedAt: "2026-02-01T10:00:00Z",
    defaultBranch: "develop",
    archived: true,
    htmlUrl: "https://github.com/acme/beta",
  },
  {
    id: 3,
    full_name: "acme/gamma",
    name: "gamma",
    owner: { login: "acme" },
    description: "",
    private: false,
    visibility: "internal",
    language: "JavaScript",
    updated_at: "2026-01-15T10:00:00Z",
    default_branch: "main",
    archived: false,
    html_url: "https://github.com/acme/gamma",
  },
];

check("normalizePickerRepo maps API fields and aliases", () => {
  const first = normalizePickerRepo(apiRepos[0]);
  assert.equal(first.id, 1);
  assert.equal(first.fullName, "acme/alpha");
  assert.equal(first.name, "alpha");
  assert.equal(first.owner, "acme");
  assert.equal(first.description, "Alpha service");
  assert.equal(first.private, false);
  assert.equal(first.visibility, "public");
  assert.equal(first.language, "JavaScript");
  assert.equal(first.updatedAt, "2026-01-03T10:00:00Z");
  assert.equal(first.defaultBranch, "main");
  assert.equal(first.archived, false);
  assert.equal(first.htmlUrl, "https://github.com/acme/alpha");
  assert.equal(first.avatarUrl, "https://avatars.example/acme");
  assert.equal(first.imported, false);

  const second = normalizePickerRepo(apiRepos[1]);
  assert.equal(second.id, 2);
  assert.equal(second.fullName, "acme/beta");
  assert.equal(second.owner, "acme");
  assert.equal(second.private, true);
  assert.equal(second.visibility, "private");
  assert.equal(second.updatedAt, "2026-02-01T10:00:00Z");
  assert.equal(second.defaultBranch, "develop");
  assert.equal(second.archived, true);
  assert.equal(second.htmlUrl, "https://github.com/acme/beta");
});

check("normalizePickerRepo is null-safe and fills missing fields", () => {
  assert.equal(normalizePickerRepo(null), null);
  assert.equal(normalizePickerRepo(undefined), null);
  assert.equal(normalizePickerRepo("nope"), null);
  assert.equal(normalizePickerRepo([]), null);
  assert.equal(normalizePickerRepo({}), null);

  const sparse = normalizePickerRepo({ id: 9, name: "solo" });
  assert.ok(sparse);
  assert.equal(sparse.id, 9);
  assert.equal(sparse.fullName, "solo");
  assert.equal(sparse.owner, "");
  assert.equal(sparse.description, "");
  assert.equal(sparse.private, false);
  assert.equal(sparse.visibility, "public");
  assert.equal(sparse.language, "");
  assert.equal(sparse.updatedAt, "");
  assert.equal(sparse.defaultBranch, "");
  assert.equal(sparse.archived, false);
  assert.equal(sparse.htmlUrl, "");
  assert.equal(sparse.imported, false);

  const noPrivateFlag = normalizePickerRepo({ id: 10, full_name: "acme/hidden", visibility: "private" });
  assert.equal(noPrivateFlag.private, true);
  assert.equal(noPrivateFlag.visibility, "private");
});

check("normalizePickerRepo imported check is case-insensitive and accepts mixed-case sets", () => {
  const importedSet = new Set(["ACME/Alpha", "Other/Repo"]);
  const first = normalizePickerRepo(apiRepos[0], importedSet);
  assert.equal(first.imported, true);
  const second = normalizePickerRepo(apiRepos[1], importedSet);
  assert.equal(second.imported, false);

  const lowerSet = normalizePickerRepo(apiRepos[1], new Set(["acme/beta"]));
  assert.equal(lowerSet.imported, true);
  assert.equal(normalizePickerRepo(apiRepos[0]).imported, false);
});

check("normalizeRepoList accepts array, items, repos payloads", () => {
  assert.equal(normalizeRepoList(apiRepos).length, 3);
  assert.equal(normalizeRepoList({ items: apiRepos }).length, 3);
  assert.equal(normalizeRepoList({ repos: apiRepos }).length, 3);
  assert.deepEqual(normalizeRepoList(null), []);
  assert.deepEqual(normalizeRepoList({}), []);
});

check("normalizeRepoList drops nulls and deduplicates by id and fullName", () => {
  const payload = [
    apiRepos[0],
    null,
    undefined,
    "bad",
    { ...apiRepos[0], description: "duplicate id" },
    { id: 4, full_name: "ACME/ALPHA", name: "alpha" },
    apiRepos[1],
  ];
  const list = normalizeRepoList(payload);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((r) => r.id), [1, 2]);

  const byName = normalizeRepoList([
    { id: 7, full_name: "acme/dup", name: "dup" },
    { id: 8, full_name: "ACME/DUP", name: "dup" },
  ]);
  assert.equal(byName.length, 1);
  assert.equal(byName[0].id, 7);
});

check("filterRepoList matches case-insensitively across fields and returns copy on empty query", () => {
  const repos = normalizeRepoList(apiRepos);
  assert.equal(filterRepoList(repos, "  ALPHA ").length, 1);
  assert.equal(filterRepoList(repos, "beta").length, 1);
  assert.equal(filterRepoList(repos, "python").length, 1);
  assert.equal(filterRepoList(repos, "acme").length, 3);
  assert.equal(filterRepoList(repos, "service").length, 1);
  assert.equal(filterRepoList(repos, "missing-term").length, 0);

  const copy = filterRepoList(repos, "");
  assert.deepEqual(copy, repos);
  assert.notEqual(copy, repos);
  copy.pop();
  assert.equal(repos.length, 3);
  assert.deepEqual(filterRepoList(null, "x"), []);
});

check("sortedRepoList orders by updated, name, and imported-last without mutating input", () => {
  const importedSet = new Set(["acme/beta"]);
  const repos = normalizeRepoList(apiRepos, importedSet);
  const originalOrder = repos.map((r) => r.id);

  const byUpdated = sortedRepoList(repos);
  assert.deepEqual(byUpdated.map((r) => r.id), [2, 3, 1]);

  const byName = sortedRepoList(repos, "name");
  assert.deepEqual(byName.map((r) => r.fullName), ["acme/alpha", "acme/beta", "acme/gamma"]);

  const importedLast = sortedRepoList(repos, "imported-last");
  assert.deepEqual(importedLast.map((r) => r.id), [3, 1, 2]);
  assert.equal(importedLast[importedLast.length - 1].imported, true);

  assert.deepEqual(repos.map((r) => r.id), originalOrder);

  const numericUpdated = sortedRepoList([
    { fullName: "a/one", updatedAt: 100, imported: false },
    { fullName: "a/two", updatedAt: 300, imported: false },
    { fullName: "a/three", updatedAt: 200, imported: false },
  ]);
  assert.deepEqual(numericUpdated.map((r) => r.fullName), ["a/two", "a/three", "a/one"]);
});

check("repoPickerSummary reports only real counts and deterministic language ordering", () => {
  const repos = normalizeRepoList(apiRepos, new Set(["acme/beta"]));
  const summary = repoPickerSummary(repos);
  assert.equal(summary.total, 3);
  assert.equal(summary.imported, 1);
  assert.equal(summary.available, 2);
  assert.equal(summary.privateCount, 1);
  assert.equal(summary.publicCount, 2);
  assert.deepEqual(summary.languages, [
    { language: "JavaScript", count: 2 },
    { language: "Python", count: 1 },
  ]);

  const empty = repoPickerSummary([]);
  assert.deepEqual(empty, {
    total: 0,
    imported: 0,
    available: 0,
    privateCount: 0,
    publicCount: 0,
    languages: [],
  });

  const tie = repoPickerSummary([
    { language: "Rust", private: false, imported: false },
    { language: "Go", private: false, imported: false },
  ]);
  assert.deepEqual(tie.languages.map((l) => l.language), ["Go", "Rust"]);
  assert.deepEqual(repoPickerSummary(null).total, 0);
});

check("visibility and imported labels use Azerbaijani text", () => {
  assert.equal(repoVisibilityLabel({ visibility: "private" }), "Şəxsi");
  assert.equal(repoVisibilityLabel({ visibility: "internal" }), "Daxili");
  assert.equal(repoVisibilityLabel({ visibility: "public" }), "İctimai");
  assert.equal(repoVisibilityLabel({ private: true }), "Şəxsi");
  assert.equal(repoVisibilityLabel(null), "İctimai");

  assert.equal(repoImportedLabel({ imported: true }), "Artıq layihədədir");
  assert.equal(repoImportedLabel({ imported: false }), "İdxal edilə bilər");
  assert.equal(repoImportedLabel(null), "İdxal edilə bilər");
});

check("branchOptionList normalizes strings and objects, dropping empties and duplicates", () => {
  const options = branchOptionList([
    "main",
    { name: "develop", protected: true },
    "",
    "   ",
    null,
    "MAIN",
    { name: "main", protected: true },
    { name: "  release  ", protected: false },
    { name: "" },
  ]);
  assert.deepEqual(options, [
    { value: "main", label: "main", protected: false },
    { value: "develop", label: "develop", protected: true },
    { value: "release", label: "release", protected: false },
  ]);
  assert.deepEqual(branchOptionList(null), []);
  assert.deepEqual(branchOptionList("main"), []);
});

check("wizardStepState gates each step on real selections", () => {
  assert.deepEqual(wizardStepState(1), { step: 1, canNext: false, label: "Repository seçimi" });
  assert.deepEqual(wizardStepState(1, { repoSelected: true }), {
    step: 1,
    canNext: true,
    label: "Repository seçimi",
  });
  assert.deepEqual(wizardStepState(1, { branchSelected: true }), {
    step: 1,
    canNext: false,
    label: "Repository seçimi",
  });

  assert.deepEqual(wizardStepState(2, { repoSelected: true }), {
    step: 2,
    canNext: false,
    label: "Layihə konfiqurasiyası",
  });
  assert.deepEqual(wizardStepState(2, { repoSelected: true, branchSelected: true }), {
    step: 2,
    canNext: true,
    label: "Layihə konfiqurasiyası",
  });

  assert.equal(wizardStepState(3, { repoSelected: true }).canNext, false);
  assert.equal(wizardStepState(3, { repoSelected: true, branchSelected: true }).canNext, true);
  assert.equal(wizardStepState(3).label, "Komanda seçimi");

  assert.equal(wizardStepState(4).canNext, false);
  assert.equal(wizardStepState(4, { repoSelected: true }).canNext, false);
  assert.equal(wizardStepState(4, { branchSelected: true }).canNext, false);
  assert.equal(wizardStepState(4, { repoSelected: true, branchSelected: true }).canNext, true);
  assert.equal(wizardStepState(4).label, "Yoxlama və yaratma");
});

check("formatCommitProgress maps known stages and never invents percentages", () => {
  const stages = [
    "validating",
    "resolving_branch",
    "downloading_snapshot",
    "creating_project",
    "applying_permissions",
    "completed",
    "failed",
  ];
  const labels = new Set();
  for (const stage of stages) {
    const result = formatCommitProgress(stage);
    assert.equal(result.stage, stage);
    assert.ok(result.label && result.label !== "Emal olunur", stage);
    assert.ok(result.status, stage);
    labels.add(result.label);
    const serialized = JSON.stringify(result);
    assert.equal(/%/.test(serialized), false, `${stage} must not include percent`);
    assert.equal(/\d/.test(serialized), false, `${stage} must not include invented numbers`);
  }
  assert.equal(labels.size, stages.length);
  assert.equal(formatCommitProgress("completed").status, "completed");
  assert.equal(formatCommitProgress("failed").status, "failed");
  assert.equal(formatCommitProgress("validating").status, "running");

  const unknown = formatCommitProgress("something_new");
  assert.equal(unknown.label, "Emal olunur");
  assert.equal(/%/.test(JSON.stringify(unknown)), false);
  assert.equal(/\d/.test(JSON.stringify(unknown)), false);

  const empty = formatCommitProgress(null);
  assert.equal(empty.label, "Emal olunur");
  assert.equal(empty.status, "running");
});

console.log(`\ngithub-picker: ${passed} checks passed`);
