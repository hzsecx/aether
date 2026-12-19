import assert from "node:assert/strict";
import {
  eventDetailText,
  formatStructuredDetail,
  parseAdminDetailRoute,
  projectDetailView,
  userDetailView,
} from "../public/admin-detail.js";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

const users = [
  { id: "u1", username: "alice", role: "admin", active: true, mfaEnabled: true, createdAt: 1000, lastLoginAt: 2000 },
  { id: "u2", username: "bob", role: "developer", active: false, mfaEnabled: false, createdAt: 1500, lastLoginAt: null },
];

const projects = [
  { id: "p1", name: "Alpha", owner: "acme", repo: "alpha", defaultBranch: "main", baseSha: "abc123", workspace: { exists: true } },
  { id: "p2", name: "Beta", owner: "acme", repo: "beta", defaultBranch: "dev", baseSha: null, workspaceReady: false },
];

const permissions = [
  { projectId: "p1", userId: "u1", paths: ["src/**", "docs/**"], denyPaths: ["src/secret/**"] },
  { projectId: "p1", userId: "u2", paths: ["README.md"], denyPaths: [] },
  { projectId: "p2", userId: "u1", paths: ["app/**"], denyPaths: [] },
  { projectId: "p1", userId: "u1", paths: ["extra/**"], denyPaths: ["extra/deny/**"] },
];

const changes = [
  { id: "c1", username: "alice", status: "pending" },
  { id: "c2", username: "alice", status: "approved" },
  { id: "c3", username: "alice", status: "pending" },
  { id: "c4", username: "bob", status: "pending" },
];

check("parseAdminDetailRoute parses user and project routes with defaults", () => {
  assert.deepEqual(parseAdminDetailRoute("/admin/users/u1"), { kind: "user", id: "u1" });
  assert.deepEqual(parseAdminDetailRoute("/admin/users/u1/?tab=1"), { kind: "user", id: "u1" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p1"), { kind: "project", id: "p1", section: "overview" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p1/"), { kind: "project", id: "p1", section: "overview" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p1/members?x=1"), { kind: "project", id: "p1", section: "members" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p1/permissions/"), { kind: "project", id: "p1", section: "permissions" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p1/overview"), { kind: "project", id: "p1", section: "overview" });
});

check("parseAdminDetailRoute rejects non-detail, unrelated and extra segments", () => {
  assert.equal(parseAdminDetailRoute("/admin/users"), null);
  assert.equal(parseAdminDetailRoute("/admin/projects"), null);
  assert.equal(parseAdminDetailRoute("/admin"), null);
  assert.equal(parseAdminDetailRoute("/admin/users/u1/extra"), null);
  assert.equal(parseAdminDetailRoute("/admin/projects/p1/unknown"), null);
  assert.equal(parseAdminDetailRoute("/admin/projects/p1/members/extra"), null);
  assert.equal(parseAdminDetailRoute("/projects/p1"), null);
  assert.equal(parseAdminDetailRoute(""), null);
  assert.equal(parseAdminDetailRoute(null), null);
});

check("parseAdminDetailRoute decodes safely including malformed encodings", () => {
  assert.deepEqual(parseAdminDetailRoute("/admin/users/alice%20smith"), { kind: "user", id: "alice smith" });
  assert.deepEqual(parseAdminDetailRoute("/admin/users/%E0%A4%A"), { kind: "user", id: "%E0%A4%A" });
  assert.deepEqual(parseAdminDetailRoute("/admin/users/%"), { kind: "user", id: "%" });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/p%2F1/members"), {
    kind: "project",
    id: "p/1",
    section: "members",
  });
  assert.deepEqual(parseAdminDetailRoute("/admin/projects/%E0%A4%A/permissions"), {
    kind: "project",
    id: "%E0%A4%A",
    section: "permissions",
  });
});

check("formatStructuredDetail formats primitives and sorted compact JSON", () => {
  assert.equal(formatStructuredDetail(null), "\u2014");
  assert.equal(formatStructuredDetail(undefined), "\u2014");
  assert.equal(formatStructuredDetail("plain text"), "plain text");
  assert.equal(formatStructuredDetail(42), "42");
  assert.equal(formatStructuredDetail(false), "false");
  assert.equal(formatStructuredDetail(10n), "10");
  assert.equal(formatStructuredDetail({ b: 1, a: [3, { z: true, y: null }] }), '{"a":[3,{"y":null,"z":true}],"b":1}');
});

check("formatStructuredDetail handles circular objects and never emits [object Object]", () => {
  const circular = { name: "root", nested: { ok: true } };
  circular.self = circular;
  const text = formatStructuredDetail(circular);
  assert.equal(text.includes("[object Object]"), false);
  assert.equal(text, '{"name":"root","nested":{"ok":true},"self":"[Circular]"}');

  const nestedCircular = { a: { b: {} } };
  nestedCircular.a.b.back = nestedCircular;
  const nestedText = formatStructuredDetail(nestedCircular);
  assert.equal(nestedText.includes("[object Object]"), false);
  assert.match(nestedText, /\[Circular\]/);

  const badGetter = {};
  Object.defineProperty(badGetter, "boom", {
    enumerable: true,
    get() {
      throw new Error("nope");
    },
  });
  badGetter.ok = 1;
  const badText = formatStructuredDetail(badGetter);
  assert.equal(badText.includes("[object Object]"), false);
  assert.equal(badText, '{"ok":1}');
});

check("formatStructuredDetail truncates oversized structured payloads to 400 chars", () => {
  const big = { data: "x".repeat(1000) };
  const text = formatStructuredDetail(big);
  assert.ok(text.length > 400);
  assert.ok(text.endsWith("\u2026"));
  assert.equal(text.slice(0, 400), '{"data":"' + "x".repeat(391));
  assert.equal(text.includes("[object Object]"), false);
});

check("eventDetailText prefers detail, then ip, then dash", () => {
  assert.equal(eventDetailText({ detail: "raw detail", ip: "1.2.3.4" }), "raw detail");
  assert.equal(eventDetailText({ detail: { b: 2, a: 1 } }), '{"a":1,"b":2}');
  assert.equal(eventDetailText({ detail: 7, ip: "1.2.3.4" }), "7");
  assert.equal(eventDetailText({ detail: null, ip: "1.2.3.4" }), "1.2.3.4");
  assert.equal(eventDetailText({ ip: "5.6.7.8" }), "5.6.7.8");
  assert.equal(eventDetailText({}), "\u2014");
  assert.equal(eventDetailText(null), "\u2014");

  const circular = { label: "event" };
  circular.self = circular;
  const text = eventDetailText({ detail: circular });
  assert.equal(text.includes("[object Object]"), false);
  assert.match(text, /\[Circular\]/);
});

check("userDetailView summarizes real user data without inventing ownership", () => {
  const view = userDetailView({ user: users[0], users, permissions, projects, changes });
  assert.equal(view.userId, "u1");
  assert.equal(view.username, "alice");
  assert.equal(view.role, "admin");
  assert.equal(view.active, true);
  assert.equal(view.mfaEnabled, true);
  assert.equal(view.createdAt, 1000);
  assert.equal(view.lastLoginAt, 2000);
  assert.equal(view.permissionEntries.length, 3);
  assert.deepEqual(view.permissionEntries[0], {
    projectId: "p1",
    projectName: "Alpha",
    paths: ["src/**", "docs/**"],
    denyPaths: ["src/secret/**"],
  });
  assert.deepEqual(view.permissionEntries[1], {
    projectId: "p2",
    projectName: "Beta",
    paths: ["app/**"],
    denyPaths: [],
  });
  assert.equal(view.activePermissionCount, 3);
  assert.equal(view.accessibleProjectCount, 2);
  assert.equal(view.pendingChangeCount, 2);
  assert.equal("ownedProjectCount" in view, false);
  assert.equal("projectOwnershipCount" in view, false);
  assert.equal("ownedProjectCount" in view, false);

  const bob = userDetailView({ user: users[1], users, permissions, projects, changes });
  assert.equal(bob.active, false);
  assert.equal(bob.mfaEnabled, false);
  assert.equal(bob.lastLoginAt, null);
  assert.equal(bob.accessibleProjectCount, 1);
  assert.equal(bob.pendingChangeCount, 1);
});

check("userDetailView validates user and tolerates missing collections", () => {
  assert.equal(userDetailView({ user: null, users, permissions, projects, changes }), null);
  assert.equal(userDetailView(), null);
  assert.equal(userDetailView({ user: "missing", users }), null);

  const bare = userDetailView({ user: users[0] });
  assert.equal(bare.userId, "u1");
  assert.equal(bare.username, "alice");
  assert.deepEqual(bare.permissionEntries, []);
  assert.equal(bare.activePermissionCount, 0);
  assert.equal(bare.accessibleProjectCount, 0);
  assert.equal(bare.pendingChangeCount, 0);

  const withBadArrays = userDetailView({
    user: users[0],
    users: null,
    permissions: "nope",
    projects: undefined,
    changes: {},
  });
  assert.deepEqual(withBadArrays.permissionEntries, []);
  assert.equal(withBadArrays.pendingChangeCount, 0);
});

check("projectDetailView summarizes members, paths and workspace readiness", () => {
  const view = projectDetailView({ project: projects[0], permissions, users });
  assert.equal(view.projectId, "p1");
  assert.equal(view.name, "Alpha");
  assert.equal(view.owner, "acme");
  assert.equal(view.repo, "alpha");
  assert.equal(view.defaultBranch, "main");
  assert.equal(view.baseSha, "abc123");
  assert.equal(view.workspaceReady, true);
  assert.equal(view.memberCount, 3);
  assert.deepEqual(view.members[0], {
    userId: "u1",
    username: "alice",
    paths: ["src/**", "docs/**"],
    denyPaths: ["src/secret/**"],
  });
  assert.deepEqual(view.members[1], {
    userId: "u2",
    username: "bob",
    paths: ["README.md"],
    denyPaths: [],
  });
  assert.equal(view.totalPathCount, 4);
  assert.equal(view.totalDenyCount, 2);

  const beta = projectDetailView({ project: projects[1], permissions, users });
  assert.equal(beta.workspaceReady, false);
  assert.equal(beta.baseSha, null);
  assert.equal(beta.memberCount, 1);
  assert.equal(beta.totalPathCount, 1);
  assert.equal(beta.totalDenyCount, 0);
});

check("projectDetailView validates project and does not invent members", () => {
  assert.equal(projectDetailView({ project: null, permissions, users }), null);
  assert.equal(projectDetailView(), null);

  const empty = projectDetailView({ project: projects[0], permissions: [], users: [] });
  assert.equal(empty.memberCount, 0);
  assert.deepEqual(empty.members, []);
  assert.equal(empty.totalPathCount, 0);
  assert.equal(empty.totalDenyCount, 0);

  const missing = projectDetailView({ project: { id: "p3", name: "Gamma" } });
  assert.equal(missing.projectId, "p3");
  assert.equal(missing.memberCount, 0);
  assert.deepEqual(missing.members, []);
  assert.equal(missing.totalPathCount, 0);
  assert.equal(missing.totalDenyCount, 0);
  assert.equal(missing.workspaceReady, false);

  const unresolved = projectDetailView({
    project: projects[0],
    permissions: [{ projectId: "p1", userId: "ghost", paths: ["a"], denyPaths: [] }],
    users: [],
  });
  assert.deepEqual(unresolved.members, [{ userId: "ghost", username: "", paths: ["a"], denyPaths: [] }]);
});

console.log(`\nadmin-detail: ${passed} checks passed`);
