import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  BASELINE_RELATIVE_PATH,
  UI_DESIGN_RULES,
  compareUiDesign,
  countSourceText,
  platformOf,
  scanUiDesign,
} from "./check-ui-design.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "check-ui-design.mjs");
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function createFixture(files) {
  const root = mkdtempSync(join(tmpdir(), "zterm-ui-design-"));
  fixtures.push(root);
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(script, join(root, "scripts", "check-ui-design.mjs"));
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = join(root, relativePath);
    mkdirSync(dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, content);
  }
  return root;
}

function runFixture(root, args = []) {
  return spawnSync(process.execPath, [join(root, "scripts", "check-ui-design.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("every rule detects its violation and passes compliant source", () => {
  const cases = {
    "css-box-shadow": [".a { box-shadow: 0 1px 2px #000; }", ".a { outline: 1px solid #252a30; }"],
    "css-text-shadow": [".a { text-shadow: 0 1px #000; }", ".a { color: #eceef0; }"],
    "css-backdrop-filter": [".a { backdrop-filter: blur(8px); }", ".a { background: #14171a; }"],
    "css-gradient": [".a { background: linear-gradient(#000, #111); }", ".a { background: #0d0f11; }"],
    "css-filter-blur": [".a { filter: brightness(1.1); }", ".a { filter: none; }"],
    "css-font-size-small": [".a { font-size: 10px; } .b { font-size: 0.625rem; }", ".a { font-size: 11px; }"],
    "css-font-weight-heavy": [".a { font-weight: 700; }", ".a { font-weight: 650; }"],
    "css-radius-large": [".a { border-radius: 14px; } .b { border-radius: 999px; }", ".a { border-radius: 8px; }"],
    "inline-box-shadow": ["const s = { boxShadow: '0 1px 2px #000' };", "const s = { outline: '1px solid' };"],
    "inline-text-shadow": ["const s = { textShadow: '0 1px #000' };", "const s = { color: '#eceef0' };"],
    "inline-backdrop": ["const s = { backdropFilter: 'blur(8px)' };", "const s = { background: '#14171a' };"],
    "inline-gradient": ["const s = { backgroundImage: 'radial-gradient(circle, #000, #111)' };", "const s = { backgroundColor: '#0d0f11' };"],
    "inline-font-size-small": ["const s = { fontSize: 10 }; const t = { fontSize: '9px' };", "const s = { fontSize: 11 };"],
    "inline-font-weight-heavy": ["const s = { fontWeight: 700 };", "const s = { fontWeight: 600 };"],
    "inline-radius-large": ["const s = { borderRadius: 16 }; const t = { borderRadius: 999 };", "const s = { borderRadius: 10 }; const p = { borderRadius: '50%' };"],
  };

  assert.deepEqual(
    Object.keys(cases).sort(),
    UI_DESIGN_RULES.map((rule) => rule.id).sort(),
    "fixtures must cover every rule in UI_DESIGN_RULES",
  );

  for (const rule of UI_DESIGN_RULES) {
    const [violation, compliant] = cases[rule.id];
    const extension = rule.kind === "css" ? ".css" : ".tsx";
    const violationCounts = countSourceText(`mac/src/fixture${extension}`, violation);
    const compliantCounts = countSourceText(`mac/src/fixture${extension}`, compliant);
    assert.ok(violationCounts[rule.id] >= 1, `${rule.id} must detect its violation`);
    assert.equal(compliantCounts[rule.id] ?? 0, 0, `${rule.id} must pass compliant source`);
    // Component files may embed CSS in template strings, so a non-CSS fixture can also
    // trigger its CSS counterpart; that is intentional coverage of the CSS-in-TS blind spot.
    for (const other of UI_DESIGN_RULES) {
      if (other.kind === "inline" && rule.kind === "css") {
        assert.equal(violationCounts[other.id] ?? 0, 0, `${rule.id} fixture must not trigger ${other.id}`);
      }
    }
  }
});

test("scan attributes platforms and skips tests and generated files", () => {
  assert.equal(platformOf("mac/src/styles.css"), "mac");
  assert.equal(platformOf("win/src/styles.css"), "win");
  assert.equal(platformOf("android/src/index.css"), "android");
  assert.equal(platformOf("packages/shared/src/workspace/terminal-tab-wizard.css"), "shared");
  assert.equal(platformOf("mac/electron/main.ts"), "mac");
  assert.equal(platformOf("harmony/entry/src/main/ets/pages/Index.ets"), "harmony");

  const root = createFixture({
    "mac/src/styles.css": ".a { box-shadow: 0 1px 2px #000; }\n",
    "android/src/index.css": ".a { box-shadow: 0 1px 2px #000; }\n",
    "android/src/index.test.css": ".a { box-shadow: 0 1px #000; }\n",
    "android/src/generated/huge.generated.ts": "const s = { boxShadow: '0 1px #000' };\n",
    "android/node_modules/pkg/fake.css": ".a { box-shadow: 0 1px #000; }\n",
    "win/src/main.tsx": "const s = { boxShadow: '0 1px #000' };\n",
  });

  const result = scanUiDesign(root);
  assert.equal(result.totals["css-box-shadow"], 2);
  assert.equal(result.byPlatform.mac["css-box-shadow"], 1);
  assert.equal(result.byPlatform.android["css-box-shadow"], 1);
  assert.equal(result.byPlatform.win["inline-box-shadow"], 1);
});

test("ratchet fails on regressions, passes on equal or improved counts", () => {
  const baseline = { totals: { "css-box-shadow": 5, "inline-radius-large": 0 } };

  const regression = compareUiDesign({ totals: { "css-box-shadow": 6, "inline-radius-large": 0 } }, baseline);
  assert.equal(regression.ok, false);
  assert.deepEqual(regression.regressions, [{ ruleId: "css-box-shadow", baseline: 5, current: 6 }]);

  const equal = compareUiDesign({ totals: { "css-box-shadow": 5, "inline-radius-large": 0 } }, baseline);
  assert.equal(equal.ok, true);
  assert.deepEqual(equal.improvements, []);

  const improved = compareUiDesign({ totals: { "css-box-shadow": 3, "inline-radius-large": 0 } }, baseline);
  assert.equal(improved.ok, true);
  assert.deepEqual(improved.improvements, [{ ruleId: "css-box-shadow", baseline: 5, current: 3 }]);

  const newRule = compareUiDesign({ totals: { "css-box-shadow": 5, "inline-gradient": 1 } }, baseline);
  assert.equal(newRule.ok, false);
  assert.deepEqual(newRule.regressions, [{ ruleId: "inline-gradient", baseline: 0, current: 1 }]);
});

test("CLI writes a baseline and then blocks a new violation in a fixture", () => {
  const root = createFixture({
    "mac/src/styles.css": ".a { box-shadow: 0 1px 2px #000; }\n",
  });

  const missing = runFixture(root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing baseline/);

  const write = runFixture(root, ["--write-baseline"]);
  assert.equal(write.status, 0);
  assert.match(write.stdout, /baseline written/);

  const pass = runFixture(root);
  assert.equal(pass.status, 0);
  assert.match(pass.stdout, /gate passed/);

  writeFileSync(join(root, "mac/src/styles.css"), ".a { box-shadow: 0 1px 2px #000; }\n.b { backdrop-filter: blur(4px); }\n");
  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  const saved = readFileSync(baselinePath, 'utf8');
  const rejected = runFixture(root, ['--write-baseline']);
  assert.equal(rejected.status, 1);
  assert.equal(readFileSync(baselinePath, 'utf8'), saved);
  const fail = runFixture(root);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /css-backdrop-filter: baseline 0, now 1/);

  writeFileSync(join(root, "mac/src/styles.css"), ".a { color: #eceef0; }\n");
  const improved = runFixture(root);
  assert.equal(improved.status, 0);
  assert.match(improved.stdout, /improved css-box-shadow: 1 -> 0/);
  assert.equal(runFixture(root, ['--write-baseline']).status, 0);
  assert.equal(JSON.parse(readFileSync(baselinePath)).totals['css-box-shadow'], 0);
});

test('numeric weight threshold covers fractional and intermediate weights', () => {
  for (const weight of [699, 700, 750, 810.5, 1000]) {
    const counts = countSourceText('mac/src/a.tsx', `font-weight: ${weight}; fontWeight: '${weight}'`);
    for (const kind of ['css', 'inline']) assert.equal(counts[`${kind}-font-weight-heavy`] ?? 0, Number(weight >= 700));
  }
});

test("functional terminal renderer glyph rasterization is excluded from UI style scanning", () => {
  const root = createFixture({
    "packages/shared/src/terminal/cell-render.ts": "export const s = { boxShadow: 1, fontWeight: 800, background: 'linear-gradient(#000,#111)' };\n",
    "packages/shared/src/ui/Example.tsx": "export const s = { background: 'linear-gradient(#000,#111)' };\n",
  });
  const result = scanUiDesign(root);
  assert.equal(result.totals["inline-gradient"], 1);
  assert.equal(result.byPlatform.shared["inline-gradient"], 1);
  assert.equal(result.totals['css-gradient'], 1);
  assert.equal(result.totals['inline-box-shadow'], 1);
  assert.equal(result.totals['inline-font-weight-heavy'], 1);
});

test("the real repository baseline exists and matches the current scan", () => {
  const root = resolve(dirname(script), "..");
  const baseline = JSON.parse(readFileSync(join(root, BASELINE_RELATIVE_PATH), "utf8"));
  const current = scanUiDesign(root);
  const comparison = compareUiDesign(current, baseline);
  assert.deepEqual(
    comparison.regressions,
    [],
    "run node scripts/check-ui-design.mjs to see which rule regressed against scripts/ui-design-baseline.json",
  );
});