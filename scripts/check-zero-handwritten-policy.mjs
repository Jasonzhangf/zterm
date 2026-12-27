#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliRootArgIdx = process.argv.indexOf('--root');
const cliRoot = cliRootArgIdx >= 0 && process.argv[cliRootArgIdx + 1]
  ? resolve(process.argv[cliRootArgIdx + 1])
  : undefined;
const root = cliRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts/policy-zero-handwritten-baseline.json');
const PURE_CIRCUIT_HEADER = `// ${'@chip'}:${'circuit-pure'}`;

const IGNORED_DIRS = new Set([
  'target',
  'node_modules',
  '.git',
  'build',
  '.gradle',
  'dist',
  'dist-electron',
  'vendor',
  'sdk',
  '__tests__',
  'tests',
]);

function walk(dir, suffix, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (IGNORED_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, suffix, out);
    else if (name.endsWith(suffix)) out.push(path);
  }
  return out;
}

function isTestOrGenerated(rel) {
  return (
    /\.(?:test|spec)\./.test(rel)
    || /\.generated\./.test(rel)
    || /Test\.java$/.test(rel)
    || rel.includes('/tests/')
    || rel.includes('/__tests__/')
  );
}

function stripRustCommentsAndStrings(src) {
  const bytes = Buffer.from(src, 'utf8');
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] === 47 && bytes[i + 1] === 47) {
      while (i < bytes.length && bytes[i] !== 10) i += 1;
      continue;
    }
    if (bytes[i] === 47 && bytes[i + 1] === 42) {
      i += 2;
      while (i + 1 < bytes.length && !(bytes[i] === 42 && bytes[i + 1] === 47)) {
        if (bytes[i] === 10) out.push(10);
        i += 1;
      }
      i += 2;
      continue;
    }
    if (bytes[i] === 34) {
      i += 1;
      while (i < bytes.length) {
        if (bytes[i] === 92) { i += 2; continue; }
        if (bytes[i] === 34) { i += 1; break; }
        if (bytes[i] === 10) out.push(10);
        i += 1;
      }
      continue;
    }
    if (bytes[i] === 39 && i + 2 < bytes.length && (bytes[i + 2] === 39 || bytes[i + 1] === 92)) {
      i += bytes[i + 1] === 92 ? 4 : 3;
      continue;
    }
    out.push(bytes[i]);
    i += 1;
  }
  return Buffer.from(out).toString('utf8');
}

function stripJavaOrTsCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2;
      while (i + 1 < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (src.startsWith('"""', i)) {
      i += 3;
      while (i + 2 < src.length && !src.startsWith('"""', i)) {
        if (src[i] === '\n') out += '\n';
        i += 1;
      }
      i += 3;
      continue;
    }
    if (src[i] === '"' || src[i] === "'" || src[i] === '`') {
      const quote = src[i];
      i += 1;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        if (src[i] === '\n') out += '\n';
        i += 1;
      }
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

function countToken(code, pattern) {
  return (code.match(pattern) || []).length;
}

function collectRustPolicyCounts() {
  const counts = {};
  for (const scope of ['rust', 'packages']) {
    for (const file of walk(join(root, scope), '.rs')) {
      const raw = readFileSync(file, 'utf8');
      const isMarkedPolicyFile = raw.startsWith(PURE_CIRCUIT_HEADER)
        || raw.includes('@table:decisions')
        || raw.includes('#[compile_chips');
      if (!isMarkedPolicyFile) continue;
      const prod = raw.split('#[cfg(test)]')[0];
      const code = stripRustCommentsAndStrings(prod);
      const then = countToken(code, /\.then\(/g);
      const orElse = countToken(code, /\.or_else\(|\bunwrap_or_else\(/g);
      const branch = countToken(code, /\b(?:if|match)\b/g);
      const total = then + orElse + branch;
      if (total > 0) counts[relative(root, file)] = { total, then, orElse, branch };
    }
  }
  return counts;
}

const POLICY_SOURCE_ROOTS = [
  ['android/src', '.ts'],
  ['android/src', '.tsx'],
  ['packages', '.ts'],
  ['packages', '.tsx'],
  ['mac/src', '.ts'],
  ['mac/src', '.tsx'],
  ['mac/electron', '.ts'],
  ['win/src', '.ts'],
  ['win/src', '.tsx'],
  ['ios/src', '.ts'],
  ['ios/src', '.tsx'],
  ['harmony', '.ts'],
  ['harmony', '.ets'],
  ['android/native/android/app/src/main/java', '.java'],
];

const POLICY_EXPRESSION_PATTERNS = {
  // Handwritten decision keywords.
  ifElseSwitch: /(?<![$\w])(?:if|else|switch|for|while)\b/g,
  // Ternary decision expression (excluding optional property `?:`, optional chaining `?.` and `??`).
  ternary: /(?<!\?)\?(?![.:?])/g,
  // Arrow / lambda / anonymous-function closures used as pseudo-table predicates or appliers.
  closure: /=>|->|(?<![$\w])function\s*\(/g,
  // Helper names that hide an `if` behind `assertCondition(...)`, `cond || failWith(...)` etc.
  decisionHelper: /\b(?:assertCondition|failWith|requireValue|findMatchingRule)\b/g,
  // Callback-driven membership lookups inside policy code.
  callbackLookup: /\.(?:find|some|every|filter|map)\s*\(/g,
};

function countPolicyExpressions(code) {
  const counts = {};
  let total = 0;
  for (const [kind, pattern] of Object.entries(POLICY_EXPRESSION_PATTERNS)) {
    const count = countToken(code, pattern);
    if (count > 0) counts[kind] = count;
    total += count;
  }
  return { total, ...counts };
}

function isMarkedPolicyFile(raw) {
  return raw.split('\n').slice(0, 3).some((line) => line.trim() === '// @policy-table');
}

function collectPolicyExpressionCounts() {
  const counts = {};
  for (const [dir, suffix] of POLICY_SOURCE_ROOTS) {
    for (const file of walk(join(root, dir), suffix)) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (isTestOrGenerated(rel)) continue;
      const raw = readFileSync(file, 'utf8');
      if (!isMarkedPolicyFile(raw)) continue;
      const code = stripJavaOrTsCommentsAndStrings(raw);
      const result = countPolicyExpressions(code);
      if (result.total > 0) counts[rel] = result;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function collectTsHiddenBranchCounts() {
  const counts = {};
  const markedPolicyTableHidden = {};
  for (const [dir, suffix] of POLICY_SOURCE_ROOTS) {
    if (suffix !== '.ts' && suffix !== '.tsx') continue;
    for (const file of walk(join(root, dir), suffix)) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (isTestOrGenerated(rel)) continue;
      const raw = readFileSync(file, 'utf8');
      const isPolicyTable = isMarkedPolicyFile(raw);
      const code = stripJavaOrTsCommentsAndStrings(raw);
      // Catch mechanical rewrites that hide handwritten decisions from the keyword gate:
      // `if` rewritten as a one-shot `for` / ternary IIFE / generated `__policy*` variable.
      const hiddenId = countToken(code, /__policy(?:Once|Cond|Else)\w*/g);
      const hiddenIife = countToken(code, /\?\s*\(\(\)\s*=>/g);
      const conditionalLoop = countToken(code, /\bfor\s*\([^;]*\?[^;]*:\s*\d+\s*;/g);
      const total = hiddenId + hiddenIife + conditionalLoop;
      if (total > 0) {
        counts[rel] = { total, hiddenId, hiddenIife, conditionalLoop };
        if (isPolicyTable) {
          markedPolicyTableHidden[rel] = { total, hiddenId, hiddenIife, conditionalLoop };
        }
      }
    }
  }
  return { counts, markedPolicyTableHidden };
}

const currentRust = collectRustPolicyCounts();
const currentPolicyExpressions = collectPolicyExpressionCounts();
const { counts: currentTsHidden, markedPolicyTableHidden: currentMarkedTsHidden } = collectTsHiddenBranchCounts();

function total(counts) { return Object.values(counts).reduce((sum, item) => sum + item.total, 0); }

if (process.argv.includes('--update')) {
  const previous = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
  const previousPolicy = previous.policyExpressionFiles ?? {};
  const previousHidden = previous.hiddenBranchFiles ?? {};
  const increasedPolicy = Object.entries(currentPolicyExpressions)
    .filter(([file, counts]) => counts.total > (previousPolicy[file]?.total ?? 0))
    .map(([file]) => file);
  const increasedHidden = Object.entries(currentTsHidden)
    .filter(([file, counts]) => counts.total > (previousHidden[file]?.total ?? 0))
    .map(([file]) => file);
  const baselineMissing = !existsSync(baselinePath);
  if (!baselineMissing && !process.argv.includes('--allow-debt-increase') && (increasedPolicy.length > 0 || increasedHidden.length > 0)) {
    console.error('[zero-handwritten-policy] refusing to expand debt baseline; fix the policy file or pass --allow-debt-increase after review:');
    for (const file of [...increasedPolicy, ...increasedHidden]) console.error(`  - ${file}`);
    process.exit(1);
  }
  writeFileSync(
    baselinePath,
    `${JSON.stringify({
      schema: 5,
      rustPolicyFiles: currentRust,
      policyExpressionFiles: currentPolicyExpressions,
      hiddenBranchFiles: currentTsHidden,
    }, null, 2)}\n`,
  );
  console.log(`[zero-handwritten-policy] baseline updated (rust=${Object.keys(currentRust).length}, policy-expression=${Object.keys(currentPolicyExpressions).length}, hidden=${Object.keys(currentTsHidden).length})`);
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('[zero-handwritten-policy] missing baseline file; run with --update after an intentional migration');
  process.exit(1);
}
const parsedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const rustBaseline = parsedBaseline.rustPolicyFiles ?? {};
const policyExpressionBaseline = parsedBaseline.policyExpressionFiles ?? {};
const hiddenBaseline = parsedBaseline.hiddenBranchFiles ?? {};
const failures = [];

function checkCounts(kind, currentCounts, baselineCounts) {
  for (const [file, counts] of Object.entries(currentCounts)) {
    const allowed = baselineCounts[file]?.total ?? 0;
    if (counts.total > allowed) {
      const detail = Object.entries(counts)
        .filter(([key]) => key !== 'total')
        .map(([key, value]) => `${key}=${value}`)
        .join(', ');
      failures.push(`${kind} ${file}: ${counts.total} > allowed ${allowed} (${detail})`);
    }
  }
}

checkCounts('rust-policy', currentRust, rustBaseline);
checkCounts('policy-expression', currentPolicyExpressions, policyExpressionBaseline);
checkCounts('hidden-ts', currentTsHidden, hiddenBaseline);
// Marked `// @policy-table` files have a hard-zero ceiling for hidden-branch scaffolds
// regardless of what is listed in hiddenBranchFiles.
for (const [file, counts] of Object.entries(currentMarkedTsHidden)) {
  failures.push(`hidden-policy-table ${file}: ${counts.total} > hard-zero 0 (hiddenId=${counts.hiddenId}, hiddenIife=${counts.hiddenIife}, conditionalLoop=${counts.conditionalLoop})`);
}

if (failures.length > 0) {
  console.error('[zero-handwritten-policy] handwritten policy expressions or new debt detected:');
  for (const line of failures) console.error(`  - ${line}`);
  console.error('Keep policy files declarative: tables + pure operator engine; move runtime/helper code out of @policy-table files.');
  process.exit(1);
}
console.log(`[zero-handwritten-policy] ok (rust-policy=${Object.keys(currentRust).length} files/${total(currentRust)} tokens, policy-expression-debt=${Object.keys(currentPolicyExpressions).length} files/${total(currentPolicyExpressions)} tokens, hidden-debt=${Object.keys(currentTsHidden).length} files/${total(currentTsHidden)} tokens; no new debt)`);
