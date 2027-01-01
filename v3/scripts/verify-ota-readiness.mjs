/**
 * Read-only fail-closed Batch 0 OTA readiness gate for zterm v3.
 *
 * Strictly validates durable verification artifacts without mutating any file,
 * publishing OTA artifacts, or touching legacy `.build-meta.json`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_V3_ROOT = resolve(SCRIPT_DIR, "..");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_SCREENSHOTS = 2;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonFile(filePath, label) {
  if (!existsSync(filePath)) {
    return { ok: false, error: `${label}: missing file ${filePath}` };
  }
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    return { ok: false, error: `${label}: unreadable file (${err.message})` };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return { ok: false, error: `${label}: JSON root must be an object` };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    return { ok: false, error: `${label}: invalid JSON (${err.message})` };
  }
}

function isNonEmptyPng(filePath) {
  if (!existsSync(filePath)) {
    return { ok: false, reason: "missing" };
  }
  let stats;
  try {
    stats = statSync(filePath);
  } catch (err) {
    return { ok: false, reason: `stat failed (${err.message})` };
  }
  if (!stats.isFile() || stats.size <= PNG_MAGIC.length) {
    return { ok: false, reason: `empty or non-file (size=${stats.size})` };
  }
  let header;
  try {
    header = readFileSync(filePath).subarray(0, PNG_MAGIC.length);
  } catch (err) {
    return { ok: false, reason: `read failed (${err.message})` };
  }
  if (!header.equals(PNG_MAGIC)) {
    return { ok: false, reason: "invalid PNG signature" };
  }
  return { ok: true, size: stats.size };
}

function pushCheck(results, id, ok, detail) {
  results.push(Object.freeze({ id, ok: Boolean(ok), detail }));
}

function evaluateL5Report(reportPath, results) {
  const loaded = readJsonFile(reportPath, "l5-report");
  if (!loaded.ok) {
    pushCheck(results, "l5.exists", false, loaded.error);
    return;
  }
  pushCheck(results, "l5.exists", true, reportPath);
  const report = loaded.value;
  const serial = report.emulatorSerial;
  pushCheck(
    results,
    "l5.emulatorSerial",
    typeof serial === "string" && serial.startsWith("emulator-") && serial.length > "emulator-".length,
    `emulatorSerial=${JSON.stringify(serial)} (must start with emulator-; physical devices rejected)`,
  );

  const exactChecks = [
    ["l5.packageName", report.packageName === "com.zterm.v3", `packageName=${JSON.stringify(report.packageName)}`],
    ["l5.wasmImportsCount", report.wasmImportsCount === 0, `wasmImportsCount=${JSON.stringify(report.wasmImportsCount)}`],
    ["l5.daemonSessionVerified", report.daemonSessionVerified === true, `daemonSessionVerified=${JSON.stringify(report.daemonSessionVerified)}`],
    ["l5.commandRoundTripVerified", report.commandRoundTripVerified === true, `commandRoundTripVerified=${JSON.stringify(report.commandRoundTripVerified)}`],
    ["l5.logcatCrashCount", report.logcatCrashCount === 0, `logcatCrashCount=${JSON.stringify(report.logcatCrashCount)}`],
    ["l5.webConsoleErrorCount", report.webConsoleErrorCount === 0, `webConsoleErrorCount=${JSON.stringify(report.webConsoleErrorCount)}`],
    ["l5.cleanupVerified", report.cleanupVerified === true, `cleanupVerified=${JSON.stringify(report.cleanupVerified)}`],
  ];
  for (const [id, ok, detail] of exactChecks) {
    pushCheck(results, id, ok, detail);
  }

  const baseDir = dirname(reportPath);
  const screenshots = Array.isArray(report.screenshots) ? report.screenshots : [];
  if (screenshots.length < MIN_SCREENSHOTS) {
    pushCheck(
      results,
      "l5.screenshots",
      false,
      `expected >= ${MIN_SCREENSHOTS} screenshots, got ${screenshots.length}`,
    );
    return;
  }
  const badShots = [];
  for (const entry of screenshots) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      badShots.push(`invalid entry ${JSON.stringify(entry)}`);
      continue;
    }
    const targetPath = isAbsolute(entry) ? entry : resolve(baseDir, entry);
    const png = isNonEmptyPng(targetPath);
    if (!png.ok) {
      badShots.push(`${targetPath}: ${png.reason}`);
    }
  }
  pushCheck(
    results,
    "l5.screenshots",
    badShots.length === 0,
    badShots.length === 0 ? `${screenshots.length} valid PNG screenshot(s)` : badShots.join("; "),
  );
}

function evaluateM3Proof(proofPath, results) {
  const loaded = readJsonFile(proofPath, "m3-proof");
  if (!loaded.ok) {
    pushCheck(results, "m3.exists", false, loaded.error);
    return;
  }
  pushCheck(results, "m3.exists", true, proofPath);
  const proof = loaded.value;
  pushCheck(
    results,
    "m3.status",
    proof.status === "pass",
    `status=${JSON.stringify(proof.status)}`,
  );
  if (!isPlainObject(proof.checks)) {
    pushCheck(results, "m3.checks", false, "checks field must be a non-empty object");
    return;
  }
  const entries = Object.entries(proof.checks);
  if (entries.length === 0) {
    pushCheck(results, "m3.checks", false, "checks object must not be empty");
    return;
  }
  const failed = entries.filter(([, val]) => val !== true).map(([key, val]) => `${key}=${JSON.stringify(val)}`);
  pushCheck(
    results,
    "m3.checks",
    failed.length === 0,
    failed.length === 0 ? `${entries.length}/${entries.length} checks true` : `failed: ${failed.join(", ")}`,
  );
  if (isPlainObject(proof.cleanup)) {
    const portChecks = ["daemonPortClosed", "relayPortClosed"];
    const badCleanup = portChecks
      .filter((key) => key in proof.cleanup && proof.cleanup[key] !== true)
      .map((key) => `${key}=${JSON.stringify(proof.cleanup[key])}`);
    pushCheck(
      results,
      "m3.cleanup",
      badCleanup.length === 0,
      badCleanup.length === 0 ? "cleanup ports closed" : `failed: ${badCleanup.join(", ")}`,
    );
  }
}

/**
 * Evaluate Batch 0 OTA readiness read-only against a v3 root directory.
 */
export function evaluateOtaReadiness(options = {}) {
  const v3Root = resolve(options.v3Root ?? DEFAULT_V3_ROOT);
  const l5ReportPath = resolve(
    options.l5ReportPath ?? resolve(v3Root, "evidence/android-emulator-l5/l5-report.json"),
  );
  const m3ProofPath = resolve(
    options.m3ProofPath ?? resolve(v3Root, "evidence/verify-zterm-v3-m3/proof.json"),
  );
  const checks = [];
  evaluateL5Report(l5ReportPath, checks);
  evaluateM3Proof(m3ProofPath, checks);
  const failures = checks.filter((entry) => !entry.ok);
  return Object.freeze({
    ok: failures.length === 0,
    batch: "batch-0-dry-run",
    readOnly: true,
    v3Root,
    l5ReportPath,
    m3ProofPath,
    checks: Object.freeze(checks),
    failures: Object.freeze(failures),
  });
}

function parseCliArgs(argv) {
  let v3Root = DEFAULT_V3_ROOT;
  let jsonOutput = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      jsonOutput = true;
    } else if (arg === "--v3-root") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("--v3-root requires a directory path");
      }
      v3Root = next;
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      return { help: true, v3Root, jsonOutput };
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { help: false, v3Root, jsonOutput };
}

function runCli() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[verify-ota-readiness] ERROR: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(
      "Usage: node verify-ota-readiness.mjs [--v3-root <dir>] [--json]\n",
    );
    return;
  }
  const result = evaluateOtaReadiness({ v3Root: parsed.v3Root });
  if (parsed.jsonOutput) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const tag = result.ok ? "PASS" : "FAIL";
    process.stdout.write(`[verify-ota-readiness] ${tag} (read-only Batch 0 gate)\n`);
    for (const check of result.checks) {
      const state = check.ok ? "OK" : "FAIL";
      process.stdout.write(`  - [${state}] ${check.id}: ${check.detail}\n`);
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  runCli();
}
