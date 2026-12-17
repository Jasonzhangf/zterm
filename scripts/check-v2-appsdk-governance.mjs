#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED_TABLE_ENGINE_REV = "ae45194cbfd7a55b6878e9078e9730a4e0630902";

export const FORBIDDEN_LAYER_DIRS = new Set([
  "ports",
  "adapters",
  "composition",
  "facade",
  "dto",
]);

export const GOVERNED_V2_PROJECTS = [
  "v2",
  "v2/dagpipe-rs",
  "v2/modules/accounts",
  "v2/modules/board",
  "v2/modules/connections",
  "v2/modules/daemon",
  "v2/modules/delivery",
  "v2/modules/errors",
  "v2/modules/goals",
  "v2/modules/host-adapters",
  "v2/modules/members",
  "v2/modules/organization",
  "v2/modules/routing",
  "v2/modules/status",
  "v2/modules/terminal",
  "v2/modules/tickets",
  "v2/modules/webui",
];

export const BANNED_V2_LEGACY_PATHS = [
  "v2/docs/mvp/delivery-ontology.json",
];

export const GOVERNED_V2_TABLE_FILES = [
  "v2/dagpipe-rs/src/config/ontology.rs",
  "v2/modules/daemon/src/config/ontology.mjs",
  "v2/modules/accounts/src/config/tables.ts",
  "v2/modules/board/src/config/tables.ts",
  "v2/modules/connections/src/config/tables.ts",
  "v2/modules/delivery/src/config/tables.ts",
  "v2/modules/errors/src/config/ontology.mjs",
  "v2/modules/goals/src/config/tables.mjs",
  "v2/modules/host-adapters/src/config/ontology.mjs",
  "v2/modules/organization/src/config/tables.mjs",
  "v2/modules/status/src/config/ontology.mjs",
  "v2/modules/terminal/src/config/ontology.mjs",
  "v2/modules/tickets/src/config/tables.ts",
  "v2/modules/members/src/config/tables.mjs",
  "v2/modules/routing/src/config/tables.mjs",
  "v2/modules/webui/src/state/ontology.mjs",
];

function walkDirsAndFiles(dir, onDir, onFile) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "target" ||
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "vendor"
    ) {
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

function resolveBin(envVar, name) {
  const candidates = [
    process.env[envVar],
    join(homedir(), ".cargo", "bin", name),
    `/Users/fanzhang/.cargo/bin/${name}`,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const probe = spawnSync(name, ["--version"], { encoding: "utf8" });
  if (probe.status === 0 && !probe.error) return name;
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

export function checkV2AppsdkGovernance(root, options = {}) {
  const { requireAppsdkCli = false, runExternalTools = true } = options;
  const errors = [];

  for (const relProject of GOVERNED_V2_PROJECTS) {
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
        const req = JSON.parse(readFileSync(reqPathOr(reqJsonPath), "utf8"));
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

  for (const banned of BANNED_V2_LEGACY_PATHS) {
    if (existsSync(join(root, banned))) {
      errors.push(`deprecated static JSON ontology artifact exists: ${banned}`);
    }
  }

  walkDirsAndFiles(
    join(root, "v2"),
    (dirPath, dirName) => {
      if (FORBIDDEN_LAYER_DIRS.has(dirName)) {
        errors.push(`forbidden layer directory "${dirName}" found at ${relative(root, dirPath)}`);
      }
    },
    (filePath, fileName) => {
      const rel = relative(root, filePath);
      if (fileName.endsWith(".graph.json")) {
        errors.push(`legacy dynamic SESE .graph.json forbidden in V2 at ${rel}; use compile-time 4-slot CompositeChip`);
      }
      if (fileName === "table_engine.rs" || fileName === "table-engine.ts" || fileName === "table-engine.mjs") {
        errors.push(`duplicate local table engine forbidden at ${rel}`);
      }
      if (!fileName.includes("bundle") && /\.(rs|ts|tsx|mjs)$/.test(fileName)) {
        const text = readFileSync(filePath, "utf8");
        if (/@table:decision\b/.test(text)) {
          errors.push(`invalid singular @table:decision annotation in ${rel} (use @table:decisions)`);
        }
        if (fileName.endsWith(".rs") && /\bparse_graph_json\s*\(/.test(text)) {
          errors.push(`dynamic SESE Runtime::new / parse_graph_json forbidden in ${rel}`);
        }
      }
    },
  );

  for (const manifestRel of ["v2/dagpipe-rs/Cargo.toml", "v2/dagpipe-rs/Cargo.lock"]) {
    const abs = join(root, manifestRel);
    if (!existsSync(abs)) {
      errors.push(`missing V2 Rust manifest/lockfile: ${manifestRel}`);
      continue;
    }
    const content = readFileSync(abs, "utf8");
    if (!content.includes("appsdk-table-engine") || !content.includes(EXPECTED_TABLE_ENGINE_REV)) {
      errors.push(`${manifestRel} does not pin shared appsdk-table-engine rev ${EXPECTED_TABLE_ENGINE_REV}`);
    }
  }

  for (const tableFile of GOVERNED_V2_TABLE_FILES) {
    const abs = join(root, tableFile);
    if (!existsSync(abs)) {
      errors.push(`missing governed V2 @table:* source file: ${tableFile}`);
      continue;
    }
    const text = readFileSync(abs, "utf8");
    if (!/@table:(objects|relations|transitions|decisions|permissions|protocols)\b/.test(text)) {
      errors.push(`governed V2 table file lacks @table:* annotations: ${tableFile}`);
    }
  }

  const rsOnto = join(root, "v2/dagpipe-rs/src/config/ontology.rs");
  if (existsSync(rsOnto)) {
    const text = readFileSync(rsOnto, "utf8");
    if (!text.includes("Ontology::load(OBJECTS, RELATIONS)")) {
      errors.push("v2/dagpipe-rs/src/config/ontology.rs must bind Ontology::load(OBJECTS, RELATIONS)");
    }
    if (!text.includes("Ownership::bind(")) {
      errors.push("v2/dagpipe-rs/src/config/ontology.rs must bind Ownership::bind(...)");
    }
  }

  const rsOps = join(root, "v2/dagpipe-rs/src/operators/mod.rs");
  if (existsSync(rsOps)) {
    const text = readFileSync(rsOps, "utf8");
    if (!text.includes("OnceLock") || !text.includes("compile_chips(typed)") || !text.includes("StaticChain::bind_chips")) {
      errors.push("v2/dagpipe-rs/src/operators/mod.rs must cache compiled StaticChain inspections in OnceLock and compile typed StaticChain chips");
    }
  }

  if (runExternalTools) {
    const appsdkBin = resolveBin("APPSDK_BIN", "appsdk");
    if (!appsdkBin) {
      if (requireAppsdkCli) {
        errors.push("appsdk CLI binary not found on PATH or ~/.cargo/bin/appsdk");
      }
    } else {
      for (const relProject of GOVERNED_V2_PROJECTS) {
        const projDir = join(root, relProject);
        for (const subcmd of [["verify", projDir], ["requirements", "verify", projDir]]) {
          const res = spawnSync(appsdkBin, subcmd, { encoding: "utf8" });
          if (res.status !== 0) {
            errors.push(`appsdk ${subcmd.join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
          }
        }
      }
    }

    const tableTool = resolveTableToolPath();
    if (tableTool) {
      const res = spawnSync(
        "python3",
        [tableTool, "extract", "--root", root, "--paths", GOVERNED_V2_TABLE_FILES.join(","), "--strict", "--json"],
        { encoding: "utf8" },
      );
      if (res.status !== 0) {
        errors.push(`table_tool.py extract --strict failed for V2 tables: ${(res.stderr || res.stdout || "").trim()}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function reqPathOr(p) {
  return p;
}

function main() {
  const requireAppsdkCli = process.argv.includes("--require-appsdk-cli");
  const root = new URL("..", import.meta.url).pathname;
  const result = checkV2AppsdkGovernance(root, { requireAppsdkCli, runExternalTools: true });
  if (!result.ok) {
    console.error("V2 AppSDK 0.1.0019 governance gate failed:");
    for (const err of result.errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `V2 AppSDK 0.1.0019 governance gate passed (${GOVERNED_V2_PROJECTS.length} governed V2 projects, 0 legacy .graph.json files, ${GOVERNED_V2_TABLE_FILES.length} @table:* files).`,
  );
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  main();
}
