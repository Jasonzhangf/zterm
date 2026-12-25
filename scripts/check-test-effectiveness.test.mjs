import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { checkTestEffectiveness } from "./check-test-effectiveness.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

function withFixture(files, run) {
  const root = mkdtempSync(join(tmpdir(), "zterm-test-effectiveness-"));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = join(root, relativePath);
      mkdirSync(resolve(absolutePath, ".."), { recursive: true });
      writeFileSync(absolutePath, content, "utf8");
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("live repository passes test effectiveness gate", () => {
  const result = checkTestEffectiveness(repoRoot);
  assert.deepEqual(result.errors, []);
  assert.ok(result.filesScanned > 600);
  assert.ok(result.rustIgnoredTests >= 5);
});

test("behavioral test importing production code passes", () => {
  withFixture({
    "src/helper.ts": "export const answer = () => 42;\n",
    "src/helper.test.ts": [
      "import { expect, it } from 'vitest';",
      "import { answer } from './helper';",
      "it('answers', () => { expect(answer()).toBe(42); });",
    ].join("\n"),
  }, (root) => {
    assert.deepEqual(checkTestEffectiveness(root).errors, []);
  });
});

test("conditional environment-gated suite declaration is allowed", () => {
  withFixture({
    "src/live.test.ts": [
      "import { describe, expect, it } from 'vitest';",
      "import { run } from './live';",
      "const suite = process.env.ZTERM_LIVE ? describe : describe.skip;",
      "suite('live', () => { it('runs', () => { expect(run()).toBe(true); }); });",
    ].join("\n"),
  }, (root) => {
    assert.deepEqual(checkTestEffectiveness(root).errors, []);
  });
});

test("direct skipped, focused, and todo tests fail closed", () => {
  const declarations = [
    `it.${'skip'}('stale', () => {});`,
    `describe.${'only'}('focused', () => {});`,
    `test.${'todo'}('later');`,
    `x${'it'}('legacy', () => {});`,
  ];
  for (const declaration of declarations) {
    withFixture({
      "src/bad.test.ts": `import { describe, it, test } from 'vitest';\nimport { value } from './production';\n${declaration}\n`,
    }, (root) => {
      const result = checkTestEffectiveness(root);
      assert.equal(result.errors.length, 1, declaration);
      assert.match(result.errors[0], /direct skipped|focused|todo|legacy/u);
    });
  }
});

test("tautological assertions fail closed", () => {
  const trueLiteral = "true";
  const assertions = [
    `expect(${trueLiteral})${'.toBe(true);'}`,
    `expect(7)${'.toEqual(7);'}`,
    `assert.ok(${trueLiteral});`,
    `assert.equal(1, ${1});`,
  ];
  for (const assertion of assertions) {
    withFixture({
      "src/tautology.test.ts": [
        "import { expect, it } from 'vitest';",
        "import assert from 'node:assert/strict';",
        "import { value } from './production';",
        `it('checks value', () => { ${assertion} expect(value()).toBe(1); });`,
      ].join("\n"),
    }, (root) => {
      const result = checkTestEffectiveness(root);
      assert.equal(result.errors.length, 1, assertion);
      assert.match(result.errors[0], /tautological/u);
    });
  }
});

test("self-referential framework-only test file fails closed", () => {
  withFixture({
    "src/fake.test.ts": [
      "import { expect, it } from 'vitest';",
      "it('checks constants', () => { expect(['a']).toContain('a'); });",
    ].join("\n"),
  }, (root) => {
    const result = checkTestEffectiveness(root);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /only imports test framework modules/u);
  });
});
test("Rust ignored tests must record a reason", () => {
  withFixture({
    "rust/crates/example/src/lib.rs": [
      "#[test]",
      "#[ignore]",
      "fn bare_ignore() {}",
      "#[test]",
      "#[ignore = \"requires interactive macOS permission\"]",
      "fn reasoned_ignore() {}",
      "#[test]",
      "#[ignore = \"\"]",
      "fn empty_reason() {}",
    ].join("\n"),
  }, (root) => {
    const result = checkTestEffectiveness(root);
    assert.equal(result.errors.length, 2);
    assert.ok(result.errors.every((error) => /Rust ignored test without reason/u.test(error)));
    assert.equal(result.rustIgnoredTests, 1);
  });
});
