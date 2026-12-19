import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canShowRuntimeCommand,
  commandDisposition,
  commandReplacement,
  filterRuntimeCommands,
  runtimeCommandGroup,
} from "../public/command-policy.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

check("visual replacement commands are classified with Azerbaijani labels", () => {
  for (const name of ["login", "model", "help", "status", "compact", "clear", "quit", "skills"]) {
    assert.equal(commandDisposition(`/${name}`), "visual-replacement", name);
    assert.ok(commandReplacement(name), name);
  }
  assert.equal(commandReplacement("/model"), "Model Picker");
  assert.equal(commandReplacement("/login"), "AI Provider Connections");
});

check("developer view hides technical and replacement slash commands", () => {
  const commands = [
    { name: "login" },
    { name: "model" },
    { name: "debug" },
    { name: "unknown-command" },
  ];
  assert.equal(canShowRuntimeCommand("login", { isAdmin: false }), false);
  assert.equal(canShowRuntimeCommand("debug", { isAdmin: false }), false);
  assert.equal(canShowRuntimeCommand("unknown-command", { isAdmin: false }), false);
  assert.equal(filterRuntimeCommands(commands, { isAdmin: false }).length, 0);
});

check("admin view keeps advanced diagnostics but not visual replacements", () => {
  const commands = [
    { name: "login" },
    { name: "model" },
    { name: "debug" },
    { name: "unknown-command" },
  ];
  const visible = filterRuntimeCommands(commands, { isAdmin: true }).map((c) => c.name);
  assert.deepEqual(visible, ["debug", "unknown-command"]);
  assert.equal(commandDisposition("debug"), "admin-only");
  assert.equal(commandDisposition("unknown-command"), "advanced");
  assert.equal(commandDisposition(""), "unsupported");
  assert.equal(runtimeCommandGroup("unknown-command"), "Ətraflı runtime");
  assert.equal(runtimeCommandGroup("debug"), "Slash əmrləri");
  assert.equal(filterRuntimeCommands(null, { isAdmin: true }).length, 0);
});

check("app.js filters runtime commands for composer and palette", () => {
  const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  assert.match(app, /import \{ filterRuntimeCommands, runtimeCommandGroup \} from "\.\/command-policy\.js";/);
  assert.match(app, /menuItems = filterRuntimeCommands\(s\.commands \|\| \[\], \{ isAdmin: isAdmin\(\) \}\)/);
  assert.match(app, /for \(const c of filterRuntimeCommands\(s\?\.commands \|\| \[\], \{ isAdmin: isAdmin\(\) \}\)\)/);
  assert.match(app, /runtimeCommandGroup\(c\.name\)/);
});

console.log(`\ncommand-policy: ${passed} checks passed`);
