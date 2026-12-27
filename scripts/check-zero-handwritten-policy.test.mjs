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

function runGate(root, args = []) {
  return spawnSync(process.execPath, [gateScript, '--root', root, ...args], { encoding: 'utf8' });
}

const EMPTY_BASELINE = { schema: 5, rustPolicyFiles: {}, policyExpressionFiles: {}, hiddenBranchFiles: {} };

test('rejects a brand-new marked policy file containing if, ternary, closure, or hidden decision helpers', () => {
  const cases = [
    ['android/src/new-policy.ts', '// @policy-table\nexport function f(a: boolean) { if (a) return 1; return 0; }'],
    ['packages/shared/src/new-policy.ts', '// @policy-table\nexport function f(a: boolean) { return a ? 1 : 0; }'],
    ['mac/src/new-policy.ts', '// @policy-table\nexport const rules = [1].map((v) => v);'],
    ['win/src/new-policy.ts', '// @policy-table\nexport function f(a: boolean) { assertCondition(a); return 1; }'],
  ];
  for (const [rel, content] of cases) {
    const root = makeFixture(EMPTY_BASELINE, { [rel]: content });
    try {
      const res = runGate(root);
      assert.equal(res.status, 1, `expected exit 1 for ${rel}, got ${res.status}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, new RegExp(`policy-expression ${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('ignores unmarked runtime files so there is no whole-repo keyword ratchet', () => {
  const rel = 'packages/shared/src/runtime.ts';
  const root = makeFixture(EMPTY_BASELINE, {
    [rel]: 'export function f(a: boolean) { if (a) return 1; return a ? 2 : 0; }',
  });
  try {
    const res = runGate(root);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /policy-expression-debt=0 files\/0 tokens/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('allows legacy policy debt within baseline and rejects any growth', () => {
  const rel = 'packages/shared/src/legacy-policy.ts';
  const baseline = {
    schema: 5,
    rustPolicyFiles: {},
    policyExpressionFiles: { [rel]: { total: 2, ternary: 1, closure: 1 } },
    hiddenBranchFiles: {},
  };
  const within = makeFixture(baseline, {
    [rel]: '// @policy-table\nexport function f(a: boolean) { return a ? 1 : 0; }\nexport const g = (a: number) => a;',
  });
  const grown = makeFixture(baseline, {
    [rel]: '// @policy-table\nexport function f(a: boolean) { if (a) return 1; return a ? 2 : 0; }\nexport const g = (a: number) => a;',
  });
  try {
    const ok = runGate(within);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /policy-expression-debt=1 files\/2 tokens/);
    const bad = runGate(grown);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /policy-expression packages\/shared\/src\/legacy-policy\.ts: 3 > allowed 2/);
  } finally {
    rmSync(within, { recursive: true, force: true });
    rmSync(grown, { recursive: true, force: true });
  }
});

test('rejects hidden __policyOnce and ternary IIFE scaffolds in marked policy files even when baselined', () => {
  const rel = 'packages/shared/src/hidden-policy.ts';
  const root = makeFixture(
    {
      schema: 5,
      rustPolicyFiles: {},
      policyExpressionFiles: {},
      hiddenBranchFiles: { [rel]: { total: 99, hiddenId: 99, hiddenIife: 99, conditionalLoop: 99 } },
    },
    { [rel]: '// @policy-table\nexport function f(a: boolean) { for (let __policyOnce1 = a ? 1 : 0; __policyOnce1 > 0; __policyOnce1--) {} return a ? (() => 1)() : 0; }' },
  );
  try {
    const res = runGate(root);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /hidden-policy-table packages\/shared\/src\/hidden-policy\.ts:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects handwritten branches in marked Rust pure-circuit policy files', () => {
  const rel = 'rust/crates/zterm-network/src/new_logic.rs';
  const root = makeFixture(EMPTY_BASELINE, {
    [rel]: '// @chip:circuit-pure\npub fn f(a: bool) -> u8 { if a { 1 } else { 2 } }',
  });
  try {
    const res = runGate(root);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /rust-policy rust\/crates\/zterm-network\/src\/new_logic\.rs:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses --update that expands policy-expression or hidden debt without --allow-debt-increase', () => {
  const rel = 'packages/shared/src/new-policy.ts';
  const root = makeFixture(EMPTY_BASELINE, {
    [rel]: '// @policy-table\nexport function f(a: boolean) { if (a) return 1; return 0; }',
  });
  try {
    const res = runGate(root, ['--update']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /refusing to expand debt baseline/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});