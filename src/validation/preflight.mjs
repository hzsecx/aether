import crypto from "node:crypto";

export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const PROTECTED_PATH_RE = /^(?:\.github\/workflows\/|deploy\/|Dockerfile$|docker-compose\.ya?ml$|\.env(?:\.|$)|package\.json$|package-lock\.json$)/i;

const SECRET_RULES = [
  { id: "private_key", title: "Private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: "aws_access_key", title: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "github_token", title: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { id: "slack_token", title: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: "openai_key", title: "OpenAI API key", re: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { id: "google_api_key", title: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function computeSnapshotHash(files) {
  const input = (Array.isArray(files) ? files : [])
    .map((f) => ({
      path: f.path,
      status: f.status,
      oldSha256: sha256Hex(Buffer.from(typeof f.oldBase64 === "string" ? f.oldBase64 : "", "base64")),
      newSha256: sha256Hex(Buffer.from(typeof f.newBase64 === "string" ? f.newBase64 : "", "base64")),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha256Hex(JSON.stringify(input));
}

export function computeValidationReportHash(report) {
  if (!report || typeof report !== "object") return null;
  const { reportHash, ...rest } = report;
  return sha256Hex(JSON.stringify(rest));
}

export function verifyValidationReportHash(report) {
  if (!report || typeof report !== "object" || typeof report.reportHash !== "string") return false;
  return computeValidationReportHash(report) === report.reportHash;
}

function validRelativePath(rel) {
  if (typeof rel !== "string" || !rel.trim()) return false;
  if (rel.includes("\0") || rel.includes("\\")) return false;
  if (rel.startsWith("/") || rel.startsWith("~") || /^[A-Za-z]:/.test(rel)) return false;
  const segments = rel.split("/");
  return segments.every((seg) => seg && seg !== "." && seg !== "..");
}

function isLikelyBinary(buf) {
  if (!buf || !buf.length) return false;
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function scanSecrets(file) {
  const findings = [];
  if (file.binary === true) return findings;
  let buf;
  try {
    buf = Buffer.from(typeof file.newBase64 === "string" ? file.newBase64 : "", "base64");
  } catch {
    return findings;
  }
  if (!buf.length || buf.length > 2 * 1024 * 1024 || isLikelyBinary(buf)) return findings;
  const text = buf.toString("utf8");
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 20000) continue;
    for (const rule of SECRET_RULES) {
      if (rule.re.test(line)) {
        findings.push({ path: file.path, rule: rule.id, title: rule.title, line: i + 1 });
      }
    }
  }
  return findings;
}

export function runValidationPreflight({
  files = [],
  expectedDiffHash = null,
  baseSha = null,
  projectBaseSha = null,
  unauthorizedPaths = [],
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  now = Date.now(),
} = {}) {
  const checks = [];
  const list = Array.isArray(files) ? files : [];

  const integrityProblems = [];
  const seen = new Set();
  let totalNewBytes = 0;
  const sizeProblems = [];
  for (const file of list) {
    const p = file?.path;
    if (!validRelativePath(p)) integrityProblems.push(`unsafe path: ${String(p).slice(0, 120)}`);
    else if (seen.has(p)) integrityProblems.push(`duplicate path: ${p}`);
    else seen.add(p);
    for (const field of ["oldBase64", "newBase64"]) {
      const value = file?.[field];
      if (value !== undefined && (typeof value !== "string" || !BASE64_RE.test(value))) {
        integrityProblems.push(`invalid base64 in ${String(p)} ${field}`);
      }
    }
    const newBuf = Buffer.from(typeof file?.newBase64 === "string" && BASE64_RE.test(file.newBase64) ? file.newBase64 : "", "base64");
    totalNewBytes += newBuf.length;
    if (newBuf.length > maxFileBytes) sizeProblems.push(`${p}: ${newBuf.length} bytes > ${maxFileBytes}`);
  }
  if (list.length === 0) integrityProblems.push("snapshot has no files");
  const computedHash = computeSnapshotHash(list);
  if (expectedDiffHash && computedHash !== expectedDiffHash) {
    integrityProblems.push("snapshot hash does not match expected diff hash");
  }
  checks.push({
    id: "snapshot_integrity",
    title: "Snapshot integrity",
    status: integrityProblems.length ? "failed" : "passed",
    detail: integrityProblems.length ? integrityProblems.slice(0, 10).join("; ") : `${list.length} file(s) verified (${computedHash.slice(0, 12)})`,
  });

  if (!baseSha) {
    checks.push({
      id: "base_commit",
      title: "Base commit verification",
      status: "skipped",
      detail: "No base commit is recorded for this workspace",
    });
  } else if (projectBaseSha && baseSha !== projectBaseSha) {
    checks.push({
      id: "base_commit",
      title: "Base commit verification",
      status: "warning",
      detail: "Workspace base commit differs from current project base",
    });
  } else {
    checks.push({
      id: "base_commit",
      title: "Base commit verification",
      status: "passed",
      detail: `Base commit ${String(baseSha).slice(0, 12)} matches project base`,
    });
  }

  const badPaths = Array.isArray(unauthorizedPaths) ? unauthorizedPaths.filter(Boolean) : [];
  checks.push({
    id: "path_permission",
    title: "Path permission verification",
    status: badPaths.length ? "failed" : "passed",
    detail: badPaths.length ? `Unauthorized paths: ${badPaths.slice(0, 10).join(", ")}` : "All changed paths are within allowed permissions",
  });

  if (totalNewBytes > maxTotalBytes) sizeProblems.push(`total ${totalNewBytes} bytes > ${maxTotalBytes}`);
  checks.push({
    id: "file_size",
    title: "File size validation",
    status: sizeProblems.length ? "failed" : "passed",
    detail: sizeProblems.length ? sizeProblems.slice(0, 10).join("; ") : `New content ${totalNewBytes} bytes within limits`,
  });

  const protectedPaths = [...seen].filter((p) => PROTECTED_PATH_RE.test(p));
  checks.push({
    id: "protected_files",
    title: "Protected file detection",
    status: protectedPaths.length ? "warning" : "passed",
    detail: protectedPaths.length ? `Protected path(s) changed: ${protectedPaths.slice(0, 10).join(", ")}` : "No protected files changed",
  });

  const secretFindings = [];
  for (const file of list) {
    for (const finding of scanSecrets(file)) secretFindings.push(finding);
  }
  checks.push({
    id: "secret_scanning",
    title: "Secret scanning",
    status: secretFindings.length ? "failed" : "passed",
    detail: secretFindings.length
      ? `Potential secret(s): ${secretFindings.slice(0, 10).map((f) => `${f.path}:${f.line} (${f.rule})`).join("; ")}`
      : "No high-confidence secret patterns found",
    findings: secretFindings.length ? secretFindings.slice(0, 50) : undefined,
  });

  const skippedChecks = [
    ["static_analysis", "Static code analysis", "No zero-dependency static analyzer is configured"],
    ["dependency_analysis", "Dependency analysis", "No dependency scanner is configured"],
    ["unit_tests", "Unit tests", "Isolated validation container runner is not implemented"],
    ["integration_tests", "Integration tests", "Isolated validation container runner is not implemented"],
    ["build_verification", "Build verification", "Isolated validation container runner is not implemented"],
  ];
  for (const [id, title, detail] of skippedChecks) {
    checks.push({ id, title, status: "skipped", detail });
  }

  const blockingFailures = checks.filter((c) => c.status === "failed").map((c) => c.id);
  const ready = blockingFailures.length === 0;
  checks.push({
    id: "review_readiness",
    title: "Review readiness",
    status: ready ? "passed" : "failed",
    detail: ready ? "Ready for admin review" : `Blocking checks failed: ${blockingFailures.join(", ")}`,
  });

  const summary = {
    passed: checks.filter((c) => c.status === "passed").length,
    failed: checks.filter((c) => c.status === "failed").length,
    warning: checks.filter((c) => c.status === "warning").length,
    skipped: checks.filter((c) => c.status === "skipped").length,
  };
  const report = {
    version: 1,
    generatedAt: now,
    status: ready ? "passed" : "failed",
    ready,
    blockingFailures,
    summary,
    checks,
  };
  report.reportHash = computeValidationReportHash(report);
  return report;
}
