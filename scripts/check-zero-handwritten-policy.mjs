#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliRootArgIdx = process.argv.indexOf('--root');
const root = cliRootArgIdx >= 0 && process.argv[cliRootArgIdx + 1]
  ? resolve(process.argv[cliRootArgIdx + 1])
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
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

function stripCommentsAndStrings(src) {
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
      const code = stripCommentsAndStrings(prod);
      const then = countToken(code, /\.then\(/g);
      const orElse = countToken(code, /\.or_else\(|\bunwrap_or_else\(/g);
      const branch = countToken(code, /\b(?:if|match)\b/g);
      const total = then + orElse + branch;
      if (total > 0) counts[relative(root, file)] = { total, then, orElse, branch };
    }
  }
  return counts;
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
    if (src[i] === '"' || src[i] === '\'') {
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

function collectMarkedPolicyCounts(dir, suffix, marker) {
  const counts = {};
  for (const file of walk(join(root, dir), suffix)) {
    const raw = readFileSync(file, 'utf8');
    if (!raw.split('\n').slice(0, 3).some((line) => line.trim() === marker)) continue;
    const code = stripJavaOrTsCommentsAndStrings(raw);
    const token = countToken(code, /\b(?:if|else|switch)\b/g);
    if (token > 0) counts[relative(root, file)] = { total: token };
  }
  return counts;
}

const TS_POLICY_ROOTS = [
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
];

const UNMARKED_PROD_ROOTS = [
  ['android/native/android/app/src/main/java/com/zterm/android', '.java'],
  ['harmony/entry/src/main/ets', '.ets'],
  ['harmony/src', '.ts'],
  ['harmony/src', '.ets'],
  ['rust/crates', '.rs'],
  ['rust/bins', '.rs'],
  ['packages/cli/src', '.ts'],
  ['packages/daemon-lite/src', '.rs'],
  ['packages/desktop-gateway/src', '.ts'],
  ['packages/ios-host/src', '.ts'],
  ['packages/runtime-contracts/src', '.ts'],
  ['packages/shared/src', '.ts'],
  ['packages/shared/src', '.tsx'],
  ['android/src', '.ts'],
  ['android/src', '.tsx'],
  ['mac/src', '.ts'],
  ['mac/src', '.tsx'],
  ['mac/electron', '.ts'],
  ['win/src', '.ts'],
  ['win/src', '.tsx'],
  ['ios/src', '.ts'],
  ['ios/src', '.tsx'],
];

function collectMarkedTsPolicyCounts() {
  const counts = {};
  for (const [dir, suffix] of TS_POLICY_ROOTS) {
    for (const file of walk(join(root, dir), suffix)) {
      const rel = relative(root, file);
      if (isTestOrGenerated(rel)) continue;
      const raw = readFileSync(file, 'utf8');
      if (!raw.split('\n').slice(0, 3).some((line) => line.trim() === '// @policy-table')) continue;
      const code = stripJavaOrTsCommentsAndStrings(raw);
      // `$if` is a declarative table-expression key, not a JS branch keyword.
      const token = countToken(code, /(?<![$\w])(?:if|else|switch)\b/g);
      if (token > 0) counts[rel] = { total: token };
    }
  }
  return counts;
}

function collectTsHiddenBranchCounts() {
  const counts = {};
  const markedPolicyTableHidden = {};
  for (const [dir, suffix] of TS_POLICY_ROOTS) {
    for (const file of walk(join(root, dir), suffix)) {
      const rel = relative(root, file);
      if (isTestOrGenerated(rel)) continue;
      const raw = readFileSync(file, 'utf8');
      const isPolicyTable = raw.split('\n').slice(0, 3).some((line) => line.trim() === '// @policy-table');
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

function collectUnmarkedBranchCounts() {
  const counts = {};
  for (const [dir, suffix] of UNMARKED_PROD_ROOTS) {
    for (const file of walk(join(root, dir), suffix)) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (isTestOrGenerated(rel)) continue;
      const raw = readFileSync(file, 'utf8');
      const header = raw.split('\n').slice(0, 3).map((line) => line.trim());
      // Skip files already enforced by the strict marked-policy gates above.
      if (suffix === '.rs') {
        if (raw.startsWith(PURE_CIRCUIT_HEADER) || raw.includes('@table:decisions') || raw.includes('#[compile_chips')) {
          continue;
        }
        const prod = raw.split('#[cfg(test)]')[0];
        const code = stripCommentsAndStrings(prod);
        const token = countToken(code, /\b(?:if|else|match|for|while|loop)\b/g);
        if (token > 0) counts[rel] = { total: token };
      } else {
        if (header.some((line) => line === '// @policy-table')) continue;
        const code = stripJavaOrTsCommentsAndStrings(raw);
        const token = countToken(code, /(?<![$\w])(?:if|else|switch|for|while)\b/g);
        if (token > 0) counts[rel] = { total: token };
      }
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

const current = collectRustPolicyCounts();
const currentJava = collectMarkedPolicyCounts('android/native/android/app/src/main/java', '.java', '// @policy-table');
const currentArkts = { ...collectMarkedPolicyCounts('harmony', '.ets', '// @policy-table'), ...collectMarkedPolicyCounts('harmony', '.ts', '// @policy-table') };
const currentTs = collectMarkedTsPolicyCounts();
const { counts: currentTsHidden, markedPolicyTableHidden: currentMarkedTsHidden } = collectTsHiddenBranchCounts();
const currentUnmarked = collectUnmarkedBranchCounts();

if (process.argv.includes('--update')) {
  writeFileSync(
    baselinePath,
    `${JSON.stringify({
      schema: 4,
      rustPolicyFiles: current,
      javaPolicyFiles: currentJava,
      arktsPolicyFiles: currentArkts,
      tsPolicyFiles: currentTs,
      hiddenBranchFiles: currentTsHidden,
      unmarkedBranchFiles: currentUnmarked,
    }, null, 2)}\n`,
  );
  console.log(`[zero-handwritten-policy] baseline updated (rust=${Object.keys(current).length}, java=${Object.keys(currentJava).length}, arkts=${Object.keys(currentArkts).length}, ts=${Object.keys(currentTs).length}, hidden=${Object.keys(currentTsHidden).length}, unmarked=${Object.keys(currentUnmarked).length} files)`);
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('[zero-handwritten-policy] missing baseline file; run with --update after an intentional migration');
  process.exit(1);
}
const parsedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const rustBaseline = parsedBaseline.rustPolicyFiles ?? parsedBaseline.rustChipFiles ?? {};
const javaBaseline = parsedBaseline.javaPolicyFiles ?? {};
const arktsBaseline = parsedBaseline.arktsPolicyFiles ?? {};
const tsBaseline = parsedBaseline.tsPolicyFiles ?? {};
const hiddenBaseline = parsedBaseline.hiddenBranchFiles ?? {};
const unmarkedBaseline = parsedBaseline.unmarkedBranchFiles ?? {};
const failures = [];
function checkCounts(kind, currentCounts, baselineCounts) {
  for (const [file, counts] of Object.entries(currentCounts)) {
    const allowed = baselineCounts[file]?.total ?? 0;
    if (counts.total > allowed) {
      const detail = counts.then !== undefined
        ? `then=${counts.then}, or_else=${counts.orElse}, if/match=${counts.branch}`
        : counts.hiddenId !== undefined
          ? `hiddenId=${counts.hiddenId}, hiddenIife=${counts.hiddenIife}, conditionalLoop=${counts.conditionalLoop}`
          : kind === 'unmarked'
            ? `control-flow=${counts.total}`
            : `if/else/switch=${counts.total}`;
      failures.push(`${kind} ${file}: ${counts.total} > baseline ${allowed} (${detail})`);
    }
  }
}
checkCounts('rust', current, rustBaseline);
checkCounts('java', currentJava, javaBaseline);
checkCounts('arkts', currentArkts, arktsBaseline);
checkCounts('ts', currentTs, tsBaseline);
checkCounts('hidden-ts', currentTsHidden, hiddenBaseline);
checkCounts('unmarked', currentUnmarked, unmarkedBaseline);
// Marked `// @policy-table` files have a hard-zero ceiling for hidden-branch scaffolds
// regardless of what is listed in hiddenBranchFiles.
for (const [file, counts] of Object.entries(currentMarkedTsHidden)) {
  failures.push(`hidden-policy-table ${file}: ${counts.total} > hard-zero 0 (hiddenId=${counts.hiddenId}, hiddenIife=${counts.hiddenIife}, conditionalLoop=${counts.conditionalLoop})`);
}
if (failures.length > 0) {
  console.error('[zero-handwritten-policy] handwritten policy branches increased:');
  for (const line of failures) console.error(`  - ${line}`);
  console.error('Move the policy into a declarative table/operator chip before committing.');
  process.exit(1);
}
function total(counts) { return Object.values(counts).reduce((sum, item) => sum + item.total, 0); }
console.log(`[zero-handwritten-policy] ok (rust=${Object.keys(current).length} files/${total(current)} tokens, java=${Object.keys(currentJava).length} files/${total(currentJava)} tokens, arkts=${Object.keys(currentArkts).length} files/${total(currentArkts)} tokens, ts=${Object.keys(currentTs).length} files/${total(currentTs)} tokens, hidden-debt=${Object.keys(currentTsHidden).length} files/${total(currentTsHidden)} tokens, unmarked-debt=${Object.keys(currentUnmarked).length} files/${total(currentUnmarked)} tokens; no regressions)`);
