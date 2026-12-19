import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTS_DIR = path.join(ROOT, "tests");
const TIMEOUT_MS = Number(process.env.AETHER_CI_TEST_TIMEOUT_MS || 180000);
const includeUi = process.argv.includes("--include-ui");
const forceNoJcode = /^(1|true|on|yes)$/i.test(process.env.AETHER_CI_FORCE_NO_JCODE || "");
const jcodeProbe = forceNoJcode ? { status: 1 } : spawnSync("jcode", ["--version"], { stdio: "ignore" });
const hasJcode = jcodeProbe.status === 0;
const skippedFiles = new Set(hasJcode ? [] : ["test-v02-filesystem-api.mjs"]);

const files = fs
  .readdirSync(TESTS_DIR)
  .filter((name) => /^test-.*\.mjs$/.test(name))
  .filter((name) => includeUi || !name.endsWith("-ui.mjs"))
  .sort();

if (!files.length) {
  console.error("No test files found in tests/");
  process.exit(1);
}

const failures = [];
const skipped = [];
const startedAll = Date.now();
for (const file of files) {
  if (skippedFiles.has(file)) {
    skipped.push(file);
    console.log(`\n=== ${file} (skipped: jcode binary not found) ===`);
    continue;
  }
  const full = path.join(TESTS_DIR, file);
  const started = Date.now();
  console.log(`\n=== ${file} ===`);
  const result = spawnSync(process.execPath, [full], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, AETHER_CI: "1", ...(hasJcode ? {} : { AETHER_SKIP_ACP_BOOT: "1" }) },
    timeout: TIMEOUT_MS,
  });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) {
    failures.push({ file, reason: result.error.code === "ETIMEDOUT" ? `timeout after ${TIMEOUT_MS}ms` : result.error.message });
    console.error(`FAILED (${elapsed}s): ${failures[failures.length - 1].reason}`);
  } else if (result.status !== 0) {
    failures.push({ file, reason: `exit code ${result.status}` });
    console.error(`FAILED (${elapsed}s): exit code ${result.status}`);
  } else {
    console.log(`ok (${elapsed}s)`);
  }
}

const total = ((Date.now() - startedAll) / 1000).toFixed(1);
const runCount = files.length - skipped.length;
console.log(`\nCI tests: ${runCount - failures.length}/${runCount} files passed in ${total}s${skipped.length ? ` (${skipped.length} skipped: ${skipped.join(", ")})` : ""}`);
if (failures.length) {
  for (const f of failures) console.error(`- ${f.file}: ${f.reason}`);
  process.exit(1);
}
