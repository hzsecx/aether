import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const server = fs.readFileSync(path.join(ROOT, "server.mjs"), "utf8");

let passed = 0;
function ok(name) {
  passed++;
  console.log(`  ok ${passed} - ${name}`);
}

// --- HTML shell is Azerbaijani and structurally intact ----------------------
assert.match(html, /<html[^>]*\blang="az"/, "html lang must be az");
assert.match(html, /<title>Aether · AI İnkişaf Platforması<\/title>/, "localized title");
assert.match(html, /placeholder="Layihələr, sessiyalar, dəyişikliklərdə axtar…"/, "localized global search placeholder");
assert.match(html, /placeholder="owner\/repo və ya https:\/\/github\.com\/owner\/repo"/, "localized repo placeholder");
assert.match(html, /Aether-ə daxil ol/, "sign-in title present");
assert.doesNotMatch(html, /Sign in to Aether|Set up Aether|Notifications<\/button>|owner\/repo or https:\/\/github\.com\/owner\/repo|>Admin<\/button>/, "no legacy English labels");
assert.doesNotMatch(html, /\sclass="[^"]*\bNotifications\b/, "notification tab localized");
ok("index.html is Azerbaijani with key selectors intact");

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
assert.deepEqual(dupIds, [], "no duplicate ids");
assert.ok(ids.length >= 260, `expected >=260 ids, got ${ids.length}`);
for (const required of ["auth-screen", "auth-title", "auth-submit", "admin-modal", "settings-modal", "palette-overlay", "global-search-results", "view-chat", "view-overview", "view-files", "view-changes", "view-tasks", "view-usage", "view-terminal", "view-notifications"]) {
  assert.ok(ids.includes(required), `missing legacy id #${required}`);
}
ok("HTML ids remain unique and legacy ids are preserved");

// --- Server notifications localized; API errors stay stable ---------------
assert.match(server, /title: "Tapşırıq təyin edildi"/, "task notification title AZ");
assert.match(server, /title: "Yeni dəyişiklik sorğusu"/, "change notification title AZ");
assert.match(server, /title: "Dəyişiklik sorğusu təsdiqləndi"/, "approval notification title AZ");
assert.match(server, /title: merged \? "Pull request birləşdirildi" : "Pull request bağlandı"/, "PR notifications AZ");
assert.doesNotMatch(server, /title: "Task assigned"|title: "New change request"|title: "Project permissions updated"/, "legacy English notification titles removed");
assert.match(server, /error: "Invalid username or password"/, "API error contract remains English");
ok("server notifications localized while API error contract stays stable");

// --- Frontend syntax, mappings and locale ----------------------------------
const checkApp = spawnSync(process.execPath, ["--check", path.join(ROOT, "public", "app.js")], { encoding: "utf8" });
assert.equal(checkApp.status, 0, checkApp.stderr || "app.js syntax check failed");
const checkServer = spawnSync(process.execPath, ["--check", path.join(ROOT, "server.mjs")], { encoding: "utf8" });
assert.equal(checkServer.status, 0, checkServer.stderr || "server.mjs syntax check failed");
ok("public/app.js and server.mjs pass node --check");

assert.match(app, /const SERVER_ERROR_AZ = \{/, "frontend error translation map exists");
assert.match(app, /"Aether-i qur"/, "setup title is Azerbaijani");
assert.match(app, /function translateServerError\(/, "error translator exists");
assert.match(app, /function effortOptionLabel\(/, "effort display labels helper exists");
assert.match(app, /high: "Yüksək"/, "effort option display localized");
assert.match(app, /function viewLabel\(v\)/, "view label helper exists");
assert.match(app, /toLocaleTimeString\("az-AZ"/, "time formatting uses az-AZ");
assert.match(app, /toLocaleDateString\("az-AZ"/, "date formatting uses az-AZ");
assert.match(app, /"Invalid username or password": "Yanlış istifadəçi adı və ya şifrə"/, "login error translated");
assert.match(app, /"AI usage budget exceeded": "AI istifadə büdcəsi aşıldı"/, "budget error translated");
assert.match(app, /"task\.assigned": "Tapşırıq təyin edildi"/, "notification type label translated");
assert.doesNotMatch(app, /"Could not load notifications"|"Could not load tasks"|"Could not load team usage"/, "legacy English UI messages removed");
assert.doesNotMatch(app, /`\$\{err\.message \|\| "AI usage budget exceeded"\}.*—/, "legacy em-dash budget message removed");
ok("frontend error mapping, localized labels and az-AZ locale are wired");

const mapStart = app.indexOf("const SERVER_ERROR_AZ = {");
const mapEnd = app.indexOf("};", mapStart);
const mapBlock = app.slice(mapStart, mapEnd);
const mapKeys = new Map();
for (const line of mapBlock.split(/\r?\n/)) {
  const m = line.match(/^\s*"([^"]+)":\s*"([^"]*)"/);
  if (m) mapKeys.set(m[1], m[2]);
}
const serverErrors = new Set();
for (const line of server.split(/\r?\n/)) {
  for (const m of line.matchAll(/error:\s*"([^"]+)"/g)) serverErrors.add(m[1]);
}
const missing = [...serverErrors].filter((e) => !mapKeys.has(e));
assert.deepEqual(missing, [], "static backend errors missing a frontend translation");
for (const [key, value] of mapKeys) {
  assert.notEqual(value, key, `untranslated mapping value for ${JSON.stringify(key)}`);
  assert.ok(value.length > 0, `empty mapping value for ${JSON.stringify(key)}`);
}
ok(`frontend maps all ${serverErrors.size} static backend errors (${mapKeys.size} entries)`);

// --- Runtime commands stay available on demand ---------------------------
assert.doesNotMatch(html, /id="command-list"|id="command-count"/, "redundant commands panel is gone from the right inspector");
assert.doesNotMatch(app, /renderCommandsPanel/, "no renderer left for the removed inspector panel");
assert.doesNotMatch(app, /\bcommand(?:List|Count)\b/, "no stale inspector command bindings remain");
assert.match(app, /case "available_commands_update"/, "runtime commands are still consumed for the slash menu and palette");
ok("redundant inspector commands panel removed; runtime commands still wired");

console.log(`\nlocalization-az: ${passed} checks passed`);
