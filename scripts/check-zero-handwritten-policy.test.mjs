import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const gateScript = fileURLToPath(new URL('./check-zero-handwritten-policy.mjs', import.meta.url));

function makeFixture(baseline, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zterm-policy-gate-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts/policy-zero-handwritten-baseline.json'), JSON.stringify(baseline, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

function runGate(root) {
  return spawnSync(process.execPath, [gateScript, '--root', root], { encoding: 'utf8' });
}

test('rejects a brand-new unmarked Java, ArkTS, Rust, or TS file with handwritten branches', () => {
  const cases = [
    ['android/native/android/app/src/main/java/com/zterm/android/NewHostPolicy.java', 'class NewHostPolicy { int f(boolean a) { if (a) { return 1; } else { return 2; } } }'],
    ['harmony/entry/src/main/ets/ota/NewOta.ets', 'export function f(a: boolean): number { if (a) { return 1; } return 0; }'],
    ['rust/crates/zterm-network/src/new_logic.rs', 'pub fn f(a: bool) -> u8 { if a { 1 } else { 2 } }'],
    ['packages/shared/src/new-policy.ts', 'export function f(a: boolean) { if (a) return 1; else return 2; }'],
  ];
  for (const [rel, content] of cases) {
    const root = makeFixture({ schema: 4, unmarkedBranchFiles: {} }, { [rel]: content });
    try {
      const res = runGate(root);
      assert.equal(res.status, 1, `expected exit 1 for ${rel}, got ${res.status}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, new RegExp(rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('rejects branch count increases in an existing unmarked file', () => {
  const rel = 'packages/shared/src/existing.ts';
  const root = makeFixture(
    { schema: 4, unmarkedBranchFiles: { [rel]: { total: 1 } } },
    { [rel]: 'export function f(a: boolean, b: boolean) { if (a) return 1; if (b) return 2; return 0; }' },
  );
  try {
    const res = runGate(root);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /unmarked packages\/shared\/src\/existing\.ts: 2 > baseline 1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects hidden __policyOnce and ternary IIFE scaffolds in TS files', () => {
  const rel = 'packages/shared/src/hidden.ts';
  const root = makeFixture(
    { schema: 4, hiddenBranchFiles: {}, unmarkedBranchFiles: { [rel]: { total: 1 } } },
    { [rel]: 'export function f(a: boolean) { for (let __policyOnce1 = a ? 1 : 0; __policyOnce1 > 0; __policyOnce1--) {} return a ? (() => 1)() : 0; }' },
  );
  try {
    const res = runGate(root);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /hidden-ts packages\/shared\/src\/hidden\.ts:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects hidden scaffolds in @policy-table files even when listed in hiddenBranchFiles baseline', () => {
  const rel = 'packages/shared/src/policy-hidden.ts';
  const root = makeFixture(
    { schema: 4, hiddenBranchFiles: { [rel]: { total: 99, hiddenId: 99, hiddenIife: 99, conditionalLoop: 99 } } },
    { [rel]: '// @policy-table\nexport function f(a: boolean) { return a ? (() => 1)() : 0; }' },
  );
  try {
    const res = runGate(root);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /hidden-policy-table packages\/shared\/src\/policy-hidden\.ts: 1 > hard-zero 0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('passes when unmarked file stays within baseline and ignores tests', () => {
  const rel = 'packages/shared/src/existing.ts';
  const root = makeFixture(
    { schema: 4, unmarkedBranchFiles: { [rel]: { total: 2 } } },
    {
      [rel]: 'export function f(a: boolean) { if (a) return 1; return 0; }',
      'packages/shared/src/existing.test.ts': 'if (true) { console.log(1); }',
    },
  );
  try {
    const res = runGate(root);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /unmarked-debt=1 files\/1 tokens/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
