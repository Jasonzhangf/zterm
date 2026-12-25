#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EMPIRICAL_FEATURES = [
  "daemon-app-lease",
  "terminal-session-lifecycle",
  "delivery-outbox",
  "ws-mux-protocol",
  "multi-surface-journeys",
];

export const VERIFY_ZTERM_SCRIPT = ".agents/skills/verify-zterm/scripts/verify-zterm.sh";

const REQUIRED_MARKERS = [
  ["launch phase", "cmd_launch()"],
  ["doctor phase", "cmd_doctor()"],
  ["drive phase", "cmd_drive()"],
  ["cleanup phase", "cmd_cleanup()"],
  ["smoke orchestration", "cmd_smoke()"],
  ["evidence-outside guard", "assert_evidence_outside_run_dir()"],
  ["proof schema validation", "validate_evidence_dir()"],
  ["proof schema version", "schemaVersion"],
  ["feature-specific proof assertions", "validate_feature_proof"],
  ["proof evidence kinds", "evidenceKinds"],
  ["pre-spawn resource registration", "write_resources_manifest"],
  ["descendant collection", "collect_descendant_pids"],
  ["orphan reconciliation", "count_ppid1_orphans"],
  ["port release assertion", "assert_port_released"],
  ["isolated tmux cleanup", "cleanup_isolated_tmux"],
  ["liveness-checked wait", 'kill -0 "$pid"'],
  ["smoke exit cleanup trap", "trap smoke_trap EXIT"],
  ["smoke requires all five proofs", 'validate_evidence_dir "$ev_dir" 1'],
];

const FORBIDDEN_SCRIPT_PATTERNS = [
  ["pkill", /\bpkill\b/u],
  ["killall", /\bkillall\b/u],
  ["kill $(...)", /kill \$\(/u],
  ["xargs kill", /xargs\s+kill/u],
  ["tmux kill-server", /tmux\s+kill-server/u],
  ["tmux kill-session -a", /tmux\s+kill-session\s+-a/u],
];

const SCRIPT_ROOTS = [
  "scripts",
  ".agents/skills",
  "android/scripts",
  "packages/cli/scripts",
  "mac/scripts",
  "win/scripts",
];

const SCRIPT_EXTENSIONS = new Set([".sh", ".bash", ".mjs", ".js", ".ts"]);

function readText(root, relativePath) {
  const absolutePath = join(root, relativePath);
  return existsSync(absolutePath) ? readFileSync(absolutePath, "utf8") : null;
}

function walkScripts(root, relativeDir, output) {
  const absoluteDir = join(root, relativeDir);
  if (!existsSync(absoluteDir)) return;
  for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist" || entry.name === "target") {
      continue;
    }
    const child = join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      walkScripts(root, child, output);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.includes(".test.")) continue;
    const extension = entry.name.slice(entry.name.lastIndexOf("."));
    if (SCRIPT_EXTENSIONS.has(extension)) output.push(child);
  }
}

export function checkEmpiricalVerification(root) {
  const errors = [];
  const requiredFiles = [
    ".agents/skills/verify-zterm/SKILL.md",
    ".agents/skills/verify-zterm/features/README.md",
    ...EMPIRICAL_FEATURES.map((feature) => `.agents/skills/verify-zterm/features/${feature}.md`),
    VERIFY_ZTERM_SCRIPT,
  ];
  for (const relativePath of requiredFiles) {
    if (!existsSync(join(root, relativePath))) {
      errors.push(`missing required empirical verification file: ${relativePath}`);
    }
  }

  const scriptPath = join(root, VERIFY_ZTERM_SCRIPT);
  if (existsSync(scriptPath)) {
    const script = readFileSync(scriptPath, "utf8");
    for (const [label, marker] of REQUIRED_MARKERS) {
      if (!script.includes(marker)) errors.push(`verify-zterm.sh missing ${label} marker: ${marker}`);
    }
    {
      const stat = statSync(scriptPath);
      if ((stat.mode & 0o111) === 0) errors.push(`verify-zterm.sh is not executable: ${VERIFY_ZTERM_SCRIPT}`);
    }
  }

  const scriptFiles = [];
  for (const relativeDir of SCRIPT_ROOTS) walkScripts(root, relativeDir, scriptFiles);
  for (const relativePath of scriptFiles) {
    if (relativePath === "scripts/check-empirical-verification.mjs") continue;
    const content = readText(root, relativePath) ?? "";
    for (const [label, pattern] of FORBIDDEN_SCRIPT_PATTERNS) {
      if (pattern.test(content)) errors.push(`${relativePath} uses banned process cleanup pattern: ${label}`);
    }
    if (/\bsleep\s+(?:1[2-9][1-9]|[2-9]\d{2,}|\d{4,})\b/u.test(content)) {
      errors.push(`${relativePath} contains a raw sleep >120s; use a Liveness-Checked Wait / host timer`);
    }
  }

  let packageJson = null;
  try {
    packageJson = JSON.parse(readText(root, "package.json") ?? "null");
  } catch {
    errors.push("package.json is not valid JSON");
  }
  const scripts = packageJson?.scripts ?? {};
  if (typeof scripts["test:empirical-verification"] !== "string") {
    errors.push("package.json missing scripts['test:empirical-verification']");
  }
  if (typeof scripts["verify:empirical"] !== "string" || !scripts["verify:empirical"].includes("verify-zterm.sh smoke")) {
    errors.push("package.json scripts['verify:empirical'] must invoke verify-zterm.sh smoke");
  }
  if (typeof scripts["verify:local"] !== "string" || !scripts["verify:local"].includes("test:empirical-verification")) {
    errors.push("package.json scripts['verify:local'] must include test:empirical-verification");
  }

  const ci = readText(root, ".github/workflows/ci.yml") ?? "";
  if (!ci.includes("verify-zterm.sh smoke")) errors.push("CI workflow missing empirical verify-zterm smoke execution");
  if (!ci.includes("test:empirical-verification")) errors.push("CI workflow missing test:empirical-verification static gate");

  for (const configPath of [".appsdk/project.json", "packages/daemon-lite/.appsdk/project.json"]) {
    const config = readText(root, configPath);
    if (!config) {
      errors.push(`missing AppSDK project config: ${configPath}`);
      continue;
    }
    if (!config.includes("verify-zterm.sh smoke")) {
      errors.push(`${configPath} blackbox_test_command must include verify-zterm.sh smoke`);
    }
  }

  const agents = readText(root, "AGENTS.md") ?? "";
  const workflow = readText(root, "android/docs/dev-workflow.md") ?? "";
  if (!agents.includes(".agents/skills/verify-zterm/SKILL.md") && !workflow.includes(".agents/skills/verify-zterm/SKILL.md")) {
    errors.push("tracked verification rules must reference .agents/skills/verify-zterm/SKILL.md");
  }
  if (!agents.includes("Launch -> Doctor -> Drive -> Evidence -> Cleanup") && !workflow.includes("Launch -> Doctor -> Drive -> Evidence -> Cleanup")) {
    errors.push("tracked verification rules must state the Launch -> Doctor -> Drive -> Evidence -> Cleanup loop");
  }
  for (const token of ["Mutation-Sensitive", "Liveness-Checked Wait", "Statistically Rigorous Benchmarking", "verified-unreachable"]) {
    if (!agents.includes(token) && !workflow.includes(token)) {
      errors.push(`tracked verification rules missing empirical token: ${token}`);
    }
  }

  return { errors };
}

function main() {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { errors } = checkEmpiricalVerification(root);
  if (errors.length > 0) {
    console.error("Empirical verification gate failed:");
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log("Empirical verification gate passed.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
