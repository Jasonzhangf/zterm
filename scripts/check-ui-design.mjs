#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SCRIPT_PATH), "..");

export const BASELINE_RELATIVE_PATH = "scripts/ui-design-baseline.json";
export const SCAN_ROOTS = ["mac/src", "mac/electron", "win/src", "android/src", "packages/shared/src", "harmony"];
export const SOURCE_EXTENSIONS = [".css", ".tsx", ".ts", ".ets"];

// Functional renderer files are not UI styling. cell-render.ts uses CSS gradients as the
// pixel/quadrant rasterization primitive for Unicode block elements (U+2580..U+259F),
// so it is excluded from the decorative gradient rules.
const RULE_EXEMPTIONS = new Map([
  ["packages/shared/src/terminal/cell-render.ts", new Set(["inline-gradient", "css-gradient"])],
]);

const SKIP_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "release-dist",
  "update-dist",
  "evidence",
  "target",
  "coverage",
  ".vite",
  "tmp",
]);

function isScannedFile(name) {
  return (
    SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension)) &&
    !name.endsWith(".d.ts") &&
    !name.includes(".test.") &&
    !name.includes(".spec.") &&
    !name.includes(".generated.")
  );
}

function countMatches(source, pattern) {
  return (source.match(pattern) || []).length;
}

function countCssFontSizeSmall(source) {
  let total = 0;
  for (const declaration of source.matchAll(/font-size\s*:\s*([^;{}]+)/gi)) {
    for (const px of declaration[1].matchAll(/([0-9]*\.?[0-9]+)\s*px\b/gi)) {
      total += Number(px[1]) < 11 ? 1 : 0;
    }
    for (const rem of declaration[1].matchAll(/([0-9]*\.?[0-9]+)\s*rem\b/gi)) {
      total += Number(rem[1]) < 0.6875 ? 1 : 0;
    }
  }
  return total;
}

function countCssRadiusLarge(source) {
  let total = 0;
  for (const declaration of source.matchAll(/border-radius\s*:\s*([^;{}]+)/gi)) {
    for (const px of declaration[1].matchAll(/([0-9]*\.?[0-9]+)\s*px\b/gi)) {
      const value = Number(px[1]);
      total += value >= 12 && value < 100 ? 1 : 0;
    }
  }
  return total;
}

function countInlineNumeric(source, property, predicate) {
  let total = 0;
  const pattern = new RegExp(`\\b${property}\\s*:\\s*['"]?([0-9]*\\.?[0-9]+)(px|%|rem|em)?['"]?`, "g");
  for (const match of source.matchAll(pattern)) {
    const unit = match[2] ?? "px";
    total += unit === "px" && predicate(Number(match[1])) ? 1 : 0;
  }
  return total;
}

// Keep this table in sync with DESIGN.md §7.
function countHeavyWeights(source, pattern) {
  return Array.from(source.matchAll(pattern)).filter(([, weight]) =>
    /^bold(?:er)?$/i.test(weight) || Number(weight) >= 700
  ).length;
}

export const UI_DESIGN_RULES = [
  { id: "css-box-shadow", kind: "css", description: "CSS box-shadow", count: (source) => countMatches(source, /box-shadow\s*:/gi) },
  { id: "css-text-shadow", kind: "css", description: "CSS text-shadow", count: (source) => countMatches(source, /text-shadow\s*:/gi) },
  { id: "css-backdrop-filter", kind: "css", description: "CSS backdrop-filter", count: (source) => countMatches(source, /backdrop-filter\s*:/gi) },
  { id: "css-gradient", kind: "css", description: "CSS linear/radial/conic gradient", count: (source) => countMatches(source, /(?:linear|radial|conic)-gradient\(/gi) },
  { id: "css-filter-blur", kind: "css", description: "CSS filter blur/brightness", count: (source) => countMatches(source, /(?<!backdrop-)filter\s*:\s*[^;{}]*(?:blur|brightness)\(/gi) },
  { id: "css-font-size-small", kind: "css", description: "CSS font-size below 11px", count: countCssFontSizeSmall },
  { id: "css-font-weight-heavy", kind: "css", description: "CSS font-weight 700+", count: (source) => countHeavyWeights(source, /font-weight\s*:\s*(\d+(?:\.\d+)?|bold(?:er)?)\b/gi) },
  { id: "css-radius-large", kind: "css", description: "CSS border-radius 12-99px", count: countCssRadiusLarge },
  { id: "inline-box-shadow", kind: "inline", description: "inline boxShadow", count: (source) => countMatches(source, /\bboxShadow\s*:/g) },
  { id: "inline-text-shadow", kind: "inline", description: "inline textShadow", count: (source) => countMatches(source, /\btextShadow\s*:/g) },
  { id: "inline-backdrop", kind: "inline", description: "inline backdropFilter", count: (source) => countMatches(source, /\bbackdropFilter\b/g) },
  { id: "inline-gradient", kind: "inline", description: "inline gradient", count: (source) => countMatches(source, /(?:linear|radial|conic)-gradient\(/g) },
  { id: "inline-font-size-small", kind: "inline", description: "inline fontSize below 11", count: (source) => countInlineNumeric(source, "fontSize", (value) => value < 11) },
  { id: "inline-font-weight-heavy", kind: "inline", description: "inline fontWeight 700+", count: (source) => countHeavyWeights(source, /\bfontWeight\s*:\s*['"]?(\d+(?:\.\d+)?|bold(?:er)?)\b/gi) },
  { id: "inline-radius-large", kind: "inline", description: "inline borderRadius 12-99", count: (source) => countInlineNumeric(source, "borderRadius", (value) => value >= 12 && value < 100) },
];

export function platformOf(relativePath) {
  const normalized = relativePath.split(sep).join("/");
  return normalized.startsWith("mac/")
    ? "mac"
    : normalized.startsWith("win/")
      ? "win"
      : normalized.startsWith("android/")
        ? "android"
        : normalized.startsWith("harmony/")
          ? "harmony"
          : "shared";
}

export function countSourceText(relativePath, source) {
  const isCss = relativePath.endsWith(".css");
  const exemptions = RULE_EXEMPTIONS.get(relativePath);
  const counts = {};
  for (const rule of UI_DESIGN_RULES) {
    // Component files also embed CSS in template literals (style blocks, injected HTML,
    // ArkTS style strings), so CSS rules apply to every scanned source file, not only .css.
    if (exemptions?.has(rule.id) || (isCss && rule.kind !== "css")) continue;
    const total = rule.count(source);
    if (total > 0) counts[rule.id] = total;
  }
  return counts;
}

export function listScannedFiles(root) {
  const files = [];
  const visit = (absoluteDirectory) => {
    const entries = readdirSync(absoluteDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = join(absoluteDirectory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) visit(absolutePath);
        continue;
      }
      if (entry.isFile() && isScannedFile(entry.name)) files.push(absolutePath);
    }
  };
  for (const scanRoot of SCAN_ROOTS) {
    const absoluteRoot = join(root, scanRoot);
    if (existsSync(absoluteRoot)) visit(absoluteRoot);
  }
  return files.sort();
}

export function scanUiDesign(root) {
  const totals = {};
  const byPlatform = {};
  for (const rule of UI_DESIGN_RULES) totals[rule.id] = 0;
  for (const file of listScannedFiles(root)) {
    const relativePath = relative(root, file).split(sep).join("/");
    const counts = countSourceText(relativePath, readFileSync(file, "utf8"));
    const platform = platformOf(relativePath);
    for (const [ruleId, total] of Object.entries(counts)) {
      totals[ruleId] += total;
      byPlatform[platform] = byPlatform[platform] ?? {};
      byPlatform[platform][ruleId] = (byPlatform[platform][ruleId] ?? 0) + total;
    }
  }
  return { totals, byPlatform };
}

export function compareUiDesign(current, baseline) {
  const baselineTotals = baseline?.totals ?? {};
  const ruleIds = new Set([...Object.keys(current.totals), ...Object.keys(baselineTotals)]);
  const regressions = [];
  const improvements = [];
  for (const ruleId of [...ruleIds].sort()) {
    const allowed = baselineTotals[ruleId] ?? 0;
    const actual = current.totals[ruleId] ?? 0;
    if (actual > allowed) regressions.push({ ruleId, baseline: allowed, current: actual });
    if (actual < allowed) improvements.push({ ruleId, baseline: allowed, current: actual });
  }
  return { ok: regressions.length === 0, regressions, improvements };
}

function sumCounts(counts) {
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

function main() {
  const args = process.argv.slice(2);
  const root = DEFAULT_ROOT;
  const current = scanUiDesign(root);

  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  const initialized = existsSync(baselinePath);
  if (!initialized && !args.includes("--write-baseline")) {
    console.error(`[ui-design] missing baseline ${BASELINE_RELATIVE_PATH}; run node scripts/check-ui-design.mjs --write-baseline`);
    process.exit(1);
  }
  const baseline = initialized ? JSON.parse(readFileSync(baselinePath, "utf8")) : current;
  const { ok, regressions, improvements } = compareUiDesign(current, baseline);

  if (args.includes("--json")) {
    console.log(JSON.stringify({ current, baseline: baseline.totals, ok, regressions, improvements }, null, 2));
    process.exit(ok ? 0 : 1);
  }

  for (const item of improvements) {
    console.log(`[ui-design] improved ${item.ruleId}: ${item.baseline} -> ${item.current} (tighten with --write-baseline)`);
  }
  if (!ok) {
    console.error("UI design baseline gate failed (DESIGN.md §7):");
    for (const item of regressions) {
      console.error(`- ${item.ruleId}: baseline ${item.baseline}, now ${item.current}`);
    }
    process.exit(1);
  }
  if (args.includes("--write-baseline")) {
    const baseline = {
      schema: 1,
      note: "Ratchet baseline for scripts/check-ui-design.mjs (DESIGN.md §7). Only tighten via --write-baseline; never raise.",
      totals: current.totals,
      byPlatform: current.byPlatform,
    };
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`[ui-design] baseline written: ${sumCounts(current.totals)} violations across ${UI_DESIGN_RULES.length} rules`);
    process.exit(0);
  }

  console.log(
    `[ui-design] gate passed: ${sumCounts(current.totals)} violations, at baseline (${sumCounts(baseline.totals ?? {})})`,
  );
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH);
  } catch {
    return false;
  }
}

if (isDirectInvocation()) main();