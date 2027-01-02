#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED_APPSDK_CRATES_VERSION = "0.2.0";
export const EXPECTED_CRATES_IO_REGISTRY = "registry+https://github.com/rust-lang/crates.io-index";

export const FORBIDDEN_LAYER_DIRS = new Set([
  "ports",
  "adapters",
  "composition",
  "facade",
  "dto",
]);

export const GOVERNED_PROJECTS = [
  ".",
  "packages/daemon-lite",
  "android",
];

export const V1_SOURCE_ROOTS = [
  "packages/daemon-lite/src",
  "packages/shared/src",
  "rust/bins",
  "rust/crates",
  "android/src",
  "android/native/dagpipe/src",
];

export const BANNED_LEGACY_014_PATHS = [
  "android/.appsdk/goal.json",
  "android/contracts/lifecycle-state-machines.json",
  "android/contracts/lifecycle-state-machines.manifest.json",
  "android/contracts/goal-clarification-state-machine.json",
  "android/contracts/transitions",
  "android/contracts/records",
  "android/src/lib/lifecycle-contract-truth.test.ts",
];

export const GOVERNED_TABLE_FILES = [
  "rust/crates/zterm-protocol/src/ontology_objects.rs",
  "packages/daemon-lite/src/config/ontology.rs",
  "packages/daemon-lite/src/operators/transfer/paste_policy.rs",
  "packages/daemon-lite/src/skeleton/mux_protocol_policy.rs",
  "rust/bins/zterm-media-rs/src/ontology.rs",
  "android/src/lib/control-center/client-control-center.ts",
  "android/src/components/terminal/useRemoteWindowPlayback.ts",
  "scripts/run-gate.mjs",
];

export const DAGPIPE_PHASE_MODULES = [
  "android/native/dagpipe/src/phase2_core.rs",
  "android/native/dagpipe/src/phase3_core.rs",
  "android/native/dagpipe/src/phase4_core.rs",
  "android/native/dagpipe/src/phase5_core.rs",
  "android/native/dagpipe/src/phase6_core.rs",
  "android/native/dagpipe/src/phase7_core.rs",
];

function walkDirsAndFiles(dir, onDir, onFile) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "node_modules" || entry.name === "dist" || entry.name === "vendor") {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      onDir(fullPath, entry.name);
      walkDirsAndFiles(fullPath, onDir, onFile);
    } else if (entry.isFile()) {
      onFile(fullPath, entry.name);
    }
  }
}

function resolveAppsdkBin() {
  const candidates = [
    process.env.APPSDK_BIN,
    join(homedir(), ".cargo", "bin", "appsdk"),
    "/Users/fanzhang/.cargo/bin/appsdk",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const probe = spawnSync("appsdk", ["--version"], { encoding: "utf8" });
  if (probe.status === 0 && !probe.error) return "appsdk";
  return null;
}

function resolveTableToolPath() {
  const candidates = [
    process.env.APPSDK_TABLE_TOOL,
    join(homedir(), ".agents", "skills", "table-driven-architecture", "scripts", "table_tool.py"),
    "/Users/fanzhang/.agents/skills/table-driven-architecture/scripts/table_tool.py",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function checkV1AppsdkGovernance(root, options = {}) {
  const {
    requireAppsdkCli = false,
    runExternalTools = true,
  } = options;
  const errors = [];

  // 1. Governed AppSDK 0.1.0019 project contracts + requirements ledgers
  for (const relProject of GOVERNED_PROJECTS) {
    const projDir = join(root, relProject);
    const projectJsonPath = join(projDir, ".appsdk", "project.json");
    const reqJsonPath = join(projDir, ".appsdk", "requirements.json");

    let expectedProjectId = null;
    if (!existsSync(projectJsonPath)) {
      errors.push(`missing .appsdk/project.json in ${relProject}`);
    } else {
      try {
        const proj = JSON.parse(readFileSync(projectJsonPath, "utf8"));
        if (typeof proj.project_id !== "string" || !proj.project_id.trim()) {
          errors.push(`${relProject}/.appsdk/project.json missing non-empty project_id`);
        } else {
          expectedProjectId = proj.project_id.trim();
        }
        for (const piece of ["skeleton", "operators", "config"]) {
          const pieceRel = proj[piece];
          if (typeof pieceRel !== "string" || !pieceRel.trim()) {
            errors.push(`${relProject}/.appsdk/project.json missing ${piece}`);
          } else if (!existsSync(join(projDir, pieceRel))) {
            errors.push(`${relProject}/.appsdk/project.json ${piece} path missing: ${pieceRel}`);
          }
        }
        if (typeof proj.blackbox_test_command !== "string" || !proj.blackbox_test_command.trim()) {
          errors.push(`${relProject}/.appsdk/project.json missing blackbox_test_command`);
        }
      } catch (err) {
        errors.push(`invalid JSON in ${relProject}/.appsdk/project.json: ${err.message}`);
      }
    }

    if (!existsSync(reqJsonPath)) {
      errors.push(`missing .appsdk/requirements.json in ${relProject}`);
    } else {
      try {
        const req = JSON.parse(readFileSync(reqJsonPath, "utf8"));
        if (expectedProjectId && req.project_id !== expectedProjectId) {
          errors.push(
            `${relProject}/.appsdk/requirements.json project_id "${req.project_id}" does not match "${expectedProjectId}"`,
          );
        }
        if (req.schema_version !== 1) {
          errors.push(`${relProject}/.appsdk/requirements.json must have schema_version 1`);
        }
        if (!Number.isInteger(req.version) || req.version < 1) {
          errors.push(`${relProject}/.appsdk/requirements.json must have integer version >= 1`);
        }
        if (!Array.isArray(req.changes) || req.changes.length < 1) {
          errors.push(`${relProject}/.appsdk/requirements.json must record at least one authorized requirement change`);
        }
      } catch (err) {
        errors.push(`invalid JSON in ${relProject}/.appsdk/requirements.json: ${err.message}`);
      }
    }
  }

  // 2. Deprecated appsdk 0.1.4 4-zone/JSON lifecycle artifacts must remain physically deleted
  for (const banned of BANNED_LEGACY_014_PATHS) {
    if (existsSync(join(root, banned))) {
      errors.push(`deprecated appsdk 0.1.4 artifact exists: ${banned}`);
    }
  }

  // 3. Zero FORBIDDEN_LAYER_DIRS & zero local table_engine clones & zero singular @table:decision typos
  for (const srcRootRel of V1_SOURCE_ROOTS) {
    const absRoot = join(root, srcRootRel);
    walkDirsAndFiles(
      absRoot,
      (dirPath, dirName) => {
        if (FORBIDDEN_LAYER_DIRS.has(dirName)) {
          errors.push(`forbidden layer directory "${dirName}" found at ${relative(root, dirPath)}`);
        }
      },
      (filePath, fileName) => {
        if (fileName === "table_engine.rs") {
          errors.push(`duplicate local Rust table_engine.rs forbidden at ${relative(root, filePath)}`);
        }
        if (/\.(rs|ts|tsx|mjs)$/.test(fileName)) {
          const text = readFileSync(filePath, "utf8");
          if (/@table:decision\b/.test(text)) {
            errors.push(`invalid singular @table:decision annotation in ${relative(root, filePath)} (use @table:decisions)`);
          }
        }
      },
    );
  }

  // 4. Unified shared appsdk-table-engine crates.io pin across all V1 Rust manifests & lockfiles
  for (const manifestRel of [
    "rust/Cargo.toml",
    "rust/Cargo.lock",
    "packages/daemon-lite/Cargo.toml",
    "packages/daemon-lite/Cargo.lock",
    "android/native/dagpipe/Cargo.lock",
  ]) {
    const abs = join(root, manifestRel);
    if (!existsSync(abs)) {
      errors.push(`missing Rust manifest/lockfile: ${manifestRel}`);
      continue;
    }
    const content = readFileSync(abs, "utf8");
    const isLock = manifestRel.endsWith(".lock");
    if (!content.includes("appsdk-table-engine")) {
      errors.push(`${manifestRel} is missing appsdk-table-engine dependency`);
      continue;
    }
    if (content.includes("Jasonzhangf/routecodex.git") || content.includes("Jasonzhangf/appsdk.git") || content.includes("vendor/pipeline_runtime")) {
      errors.push(`${manifestRel} still contains legacy git or vendor/pipeline_runtime AppSDK pin`);
    }
    if (isLock) {
      const hasPinnedBlock = new RegExp(
        `name\\s*=\\s*"appsdk-table-engine"\\s*\\nversion\\s*=\\s*"${EXPECTED_APPSDK_CRATES_VERSION.replaceAll(".", "\\.")}"\\s*\\nsource\\s*=\\s*"${EXPECTED_CRATES_IO_REGISTRY.replaceAll("+", "\\+").replaceAll(".", "\\.")}"`,
      ).test(content);
      if (!hasPinnedBlock) {
        errors.push(`${manifestRel} does not pin appsdk-table-engine ${EXPECTED_APPSDK_CRATES_VERSION} from crates.io`);
      }
    } else if (!content.includes(`"${EXPECTED_APPSDK_CRATES_VERSION}"`)) {
      errors.push(`${manifestRel} does not pin shared appsdk-table-engine version ${EXPECTED_APPSDK_CRATES_VERSION}`);
    }
  }

  // 5. Ontology + FixedChips + OnceLock CachedGraphPlan invariants
  const tableExtractPaths = [];
  for (const tableFile of GOVERNED_TABLE_FILES) {
    const abs = join(root, tableFile);
    if (!existsSync(abs)) {
      errors.push(`missing governed @table:* source file: ${tableFile}`);
      continue;
    }
    const text = readFileSync(abs, "utf8");
    const hasTag = /@table:(objects|relations|transitions|decisions|permissions|protocols)\b/.test(text);
    const generatedRefs = [];
    for (const match of text.matchAll(/include!\("([^"]*generated\/[^"]+)"\)/g)) {
      generatedRefs.push(join(dirname(tableFile), match[1]).replaceAll("\\", "/"));
    }
    for (const match of text.matchAll(/from ['"]\.\/([^'"]+\.tables\.generated)['"]/g)) {
      generatedRefs.push(join(dirname(tableFile), `${match[1]}.ts`).replaceAll("\\", "/"));
    }
    const resolved = [tableFile, ...generatedRefs].map((item) => normalize(item).replaceAll("\\", "/"));
    const generatedText = generatedRefs.map((item) => (existsSync(join(root, item)) ? readFileSync(join(root, item), "utf8") : "")).join("\n");
    if (!hasTag && !/@table:(objects|relations|transitions|decisions|permissions|protocols)\b/.test(generatedText)) {
      errors.push(`governed table file lacks @table:* annotations: ${tableFile}`);
    }
    for (const item of resolved) if (!tableExtractPaths.includes(item)) tableExtractPaths.push(item);
  }

  for (const ontoFile of [
    "packages/daemon-lite/src/config/ontology.rs",
    "rust/bins/zterm-media-rs/src/ontology.rs",
    "android/native/dagpipe/src/ontology.rs",
  ]) {
    const abs = join(root, ontoFile);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    if (!text.includes("Ontology::load(OBJECTS, RELATIONS)")) {
      errors.push(`${ontoFile} must bind OBJECTS and RELATIONS via Ontology::load(OBJECTS, RELATIONS)`);
    }
    if (!text.includes("Ownership::bind(")) {
      errors.push(`${ontoFile} must bind scoped ownership via Ownership::bind(...)`);
    }
  }

  for (const dagMod of DAGPIPE_PHASE_MODULES) {
    const abs = join(root, dagMod);
    if (!existsSync(abs)) {
      errors.push(`missing dagpipe module: ${dagMod}`);
      continue;
    }
    const text = readFileSync(abs, "utf8");
    if (/\bfn\s+run_graph\s*\(/.test(text)) {
      errors.push(`${dagMod} still contains uncached hot-path fn run_graph(...)`);
    }
    if (/\b(?:Runtime::new|Registry::default)\s*\(/.test(text)) {
      errors.push(`${dagMod} still contains dynamic JSON-DOM SESE Runtime::new / Registry::default`);
    }
    if (!text.includes("compile_chips(typed)") || !text.includes("StaticChain::bind_chips")) {
      errors.push(`${dagMod} must use compile-time #[compile_chips(typed)] and StaticChain::bind_chips`);
    }
  }

  // 6. Live AppSDK 0.1.0019 CLI & table_tool.py --strict verification (when available or required)
  if (runExternalTools) {
    const appsdkBin = resolveAppsdkBin();
    if (!appsdkBin) {
      if (requireAppsdkCli) {
        errors.push("appsdk CLI binary not found on PATH or ~/.cargo/bin/appsdk");
      }
    } else {
      for (const relProject of GOVERNED_PROJECTS) {
        const projDir = join(root, relProject);
        for (const subArgs of [["verify", projDir], ["requirements", "verify", projDir]]) {
          const res = spawnSync(appsdkBin, subArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
          if (res.status !== 0 || res.error) {
            const detail = res.error?.message || res.stderr?.trim() || res.stdout?.trim() || `exit ${res.status}`;
            errors.push(`appsdk ${subArgs.slice(0, -1).join(" ")} failed for ${relProject}: ${detail}`);
          }
        }
      }
    }

    const tableTool = resolveTableToolPath();
    if (tableTool) {
      const res = spawnSync(
        "python3",
        [
          tableTool,
          "extract",
          "--root",
          root,
          "--paths",
          tableExtractPaths.join(","),
          "--strict",
          "--json",
        ],
        { encoding: "utf8" },
      );
      if (res.status !== 0 || res.error) {
        const detail = res.error?.message || res.stderr?.trim() || res.stdout?.trim() || `exit ${res.status}`;
        errors.push(`table_tool.py extract --strict failed: ${detail}`);
      } else {
        try {
          const report = JSON.parse(res.stdout);
          if (report.ok !== true || (report.parseErrors && report.parseErrors.length > 0)) {
            errors.push(`table_tool.py reported parse errors: ${JSON.stringify(report.parseErrors)}`);
          }
          for (const kind of ["objects", "relations", "transitions", "decisions", "protocols", "permissions"]) {
            if (!report.counts?.[kind] || report.counts[kind] < 1) {
              errors.push(`table_tool.py extracted 0 rows for required V1 table kind "${kind}"`);
            }
          }
        } catch (err) {
          errors.push(`failed to parse table_tool.py JSON output: ${err.message}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const requireAppsdkCli = process.argv.includes("--require-appsdk-cli");
  const result = checkV1AppsdkGovernance(root, { requireAppsdkCli, runExternalTools: true });
  if (!result.ok) {
    console.error("V1 AppSDK 0.1.0019 governance gate failed:");
    for (const err of result.errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `V1 AppSDK 0.1.0019 governance gate passed (${GOVERNED_PROJECTS.length} governed projects, ${GOVERNED_TABLE_FILES.length} @table:* modules).`,
  );
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return basename(process.argv[1]) === "check-v1-appsdk-governance.mjs";
  }
}

if (isDirectInvocation()) {
  main();
}
