#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts/policy-zero-handwritten-baseline.json');
const PURE_CIRCUIT_HEADER = `// ${'@chip'}:${'circuit-pure'}`;

function walk(dir, suffix, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'target' || name === 'node_modules' || name === '.git') continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, suffix, out);
    else if (name.endsWith(suffix)) out.push(path);
  }
  return out;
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
  for (const file of walk(join(root, 'rust'), '.rs')) {
    const raw = readFileSync(file, 'utf8');
    if (!raw.startsWith(PURE_CIRCUIT_HEADER)) continue;
    const prod = raw.split('#[cfg(test)]')[0];
    const code = stripCommentsAndStrings(prod);
    const then = countToken(code, /\.then\(/g);
    const orElse = countToken(code, /\.or_else\(|\bunwrap_or_else\(/g);
    const branch = countToken(code, /\b(?:if|match)\b/g);
    const total = then + orElse + branch;
    if (total > 0) counts[relative(root, file)] = { total, then, orElse, branch };
  }
  return counts;
}

const current = collectRustPolicyCounts();
if (process.argv.includes('--update')) {
  writeFileSync(baselinePath, `${JSON.stringify({ schema: 1, rustChipFiles: current }, null, 2)}\n`);
  console.log(`[zero-handwritten-policy] baseline updated (${Object.keys(current).length} files)`);
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('[zero-handwritten-policy] missing baseline file; run with --update after an intentional migration');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')).rustChipFiles ?? {};
const failures = [];
for (const [file, counts] of Object.entries(current)) {
  const allowed = baseline[file]?.total ?? 0;
  if (counts.total > allowed) {
    failures.push(`${file}: ${counts.total} > baseline ${allowed} (then=${counts.then}, or_else=${counts.orElse}, if/match=${counts.branch})`);
  }
}
if (failures.length > 0) {
  console.error('[zero-handwritten-policy] handwritten policy branches increased:');
  for (const line of failures) console.error(`  - ${line}`);
  console.error('Move the policy into a declarative table/operator chip before committing.');
  process.exit(1);
}
const remaining = Object.values(current).reduce((sum, item) => sum + item.total, 0);
const known = Object.values(baseline).reduce((sum, item) => sum + item.total, 0);
console.log(`[zero-handwritten-policy] ok (${Object.keys(current).length} chip files, ${remaining}/${known} baseline tokens; no regressions)`);
