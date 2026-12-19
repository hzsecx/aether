import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  IGNORED_DIRS,
  createFilesystemPolicy,
  isProtectedRelPath,
  normalizeRelPath,
  pathMatchesPattern,
  resolveFsPath,
  validateAclPattern,
} from "../src/security/filesystem-policy.mjs";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok ${passed} - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    throw err;
  }
}

test("ACL pattern validation rejects traversal and absolute patterns", () => {
  assert.equal(validateAclPattern("src/**"), "src/**");
  assert.equal(validateAclPattern("./docs/guide.md"), "docs/guide.md");
  assert.equal(validateAclPattern("../etc"), null);
  assert.equal(validateAclPattern("/etc/passwd"), null);
  assert.equal(validateAclPattern("C:\\Windows"), null);
  assert.equal(validateAclPattern("src/../secret"), null);
  assert.equal(validateAclPattern("src\0x"), null);
});

test("glob semantics preserve **, * and ? behavior", () => {
  assert.equal(pathMatchesPattern("src/app.js", "src/**"), true);
  assert.equal(pathMatchesPattern("src/auth/login.js", "src/**"), true);
  assert.equal(pathMatchesPattern("docs/guide.md", "src/**"), false);
  assert.equal(pathMatchesPattern("src/app.js", "src/*.js"), true);
  assert.equal(pathMatchesPattern("src/auth/login.js", "src/*.js"), false);
  assert.equal(pathMatchesPattern("src/a.js", "src/?.js"), true);
  assert.equal(pathMatchesPattern("docs", "docs"), true);
  assert.equal(pathMatchesPattern("docs/guide.md", "docs"), true);
});

test("workspace relative path normalization rejects unsafe paths", () => {
  assert.equal(normalizeRelPath("./src//app.js"), "src/app.js");
  for (const bad of ["../etc/passwd", "/etc/passwd", "C:\\Windows\\win.ini", "\\\\server\\share", "a\0b"]) {
    assert.throws(() => normalizeRelPath(bad), (err) => err.statusCode === 400, bad);
  }
  for (const protectedDir of [".git/config", "node_modules/x.js", "dist/app.js", "venv/bin/python"]) {
    assert.throws(() => normalizeRelPath(protectedDir), (err) => err.statusCode === 403, protectedDir);
  }
  assert.equal(IGNORED_DIRS.has("node_modules"), true);
});

test("protected files are denied while safe env examples stay readable", () => {
  for (const rel of [".env", ".env.local", ".env.production", "config/.env", "keys/id_rsa", "certs/server.pem", "private.key"]) {
    assert.equal(isProtectedRelPath(rel), true, rel);
  }
  for (const rel of [".env.example", ".env.sample", ".env.template", "src/app.js", ".gitignore"]) {
    assert.equal(isProtectedRelPath(rel), false, rel);
  }
});

test("developer policy has READ_ONLY, READ_WRITE and deny precedence", () => {
  const policy = createFilesystemPolicy({
    role: "developer",
    allowedPaths: ["src/**"],
    denyPaths: ["src/secrets/**", "docs/private/**"],
  });
  assert.equal(policy.canRead("src/app.js"), true);
  assert.equal(policy.canWrite("src/app.js"), true);
  assert.equal(policy.canRead("docs/guide.md"), true, "outside allowlist is read-only");
  assert.equal(policy.canWrite("docs/guide.md"), false);
  assert.equal(policy.canRead("src/secrets/token.js"), false);
  assert.equal(policy.canWrite("src/secrets/token.js"), false, "deny overrides allow");
  assert.equal(policy.canRead("docs/private/notes.md"), false);
  assert.equal(policy.canReadDir("src/secrets"), false);
  assert.equal(policy.canReadDir("docs"), true, "partially denied directory is not hidden");
  assert.equal(policy.canWriteDir("src"), true);
  assert.equal(policy.canWriteDir("docs"), false);
});

test("admin policy keeps full workspace access but still blocks protected files", () => {
  const admin = createFilesystemPolicy({ role: "admin", allowedPaths: ["**"], denyPaths: ["src/secrets/**"] });
  assert.equal(admin.canRead("src/app.js"), true);
  assert.equal(admin.canWrite("docs/guide.md"), true);
  assert.equal(admin.canRead("src/secrets/token.js"), true);
  assert.equal(admin.canRead(".env"), false);
  assert.equal(admin.canWrite(".env"), false);
  assert.equal(admin.canRead(".git/config"), false);
  assert.equal(admin.canWrite("node_modules/pkg/index.js"), false);
  assert.equal(admin.canRead(".env.example"), true);
});

test("workspace path resolution blocks traversal and symlink escapes", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aether-fs-policy-"));
  try {
    const ws = path.join(tmp, "ws");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, "src", "app.js"), "ok");
    fs.writeFileSync(path.join(tmp, "outside.txt"), "secret");
    assert.equal(resolveFsPath(ws, "src/app.js"), path.join(ws, "src", "app.js"));
    assert.throws(() => resolveFsPath(ws, "src/../../outside.txt"), (err) => err.statusCode === 400);
    try {
      fs.symlinkSync(path.join(tmp, "outside.txt"), path.join(ws, "src", "link.txt"), "file");
      assert.throws(() => resolveFsPath(ws, "src/link.txt"), (err) => /symlink/i.test(err.message));
    } catch (err) {
      if (!/EPERM|EACCES|privilege/i.test(String(err.message))) throw err;
      // Windows without symlink privilege: the lstat guard is still covered by code inspection.
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nfilesystem-policy: ${passed} checks passed`);
