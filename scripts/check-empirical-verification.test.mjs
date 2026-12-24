import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { checkEmpiricalVerification } from "./check-empirical-verification.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const copiedFiles = [
  "package.json",
  ".github/workflows/ci.yml",
  ".appsdk/project.json",
  "packages/daemon-lite/.appsdk/project.json",
  "AGENTS.md",
  "android/docs/dev-workflow.md",
];

function createFixture() {
  const dir = mkdtempSync(join(tmpdir(), "zterm-empirical-gate-"));
  cpSync(join(repoRoot, ".agents/skills/verify-zterm"), join(dir, ".agents/skills/verify-zterm"), { recursive: true });
  for (const relativePath of copiedFiles) {
    const destination = join(dir, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(repoRoot, relativePath), destination);
  }
  return dir;
}

function mutate(path, transform) {
  writeFileSync(path, transform(readFileSync(path, "utf8")), "utf8");
}

test("live repository passes empirical verification gate", () => {
  const result = checkEmpiricalVerification(repoRoot);
  assert.deepEqual(result.errors, []);
});

test("minimal empirical fixture passes and mutations fail closed", () => {
  const dir = createFixture();
  try {
    assert.deepEqual(checkEmpiricalVerification(dir).errors, []);

    const scriptPath = join(dir, ".agents/skills/verify-zterm/scripts/verify-zterm.sh");
    const originalScript = readFileSync(scriptPath, "utf8");
    writeFileSync(scriptPath, originalScript.replace("validate_evidence_dir()", "unchecked_evidence_dir()"), "utf8");
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes("proof schema validation")));
    writeFileSync(scriptPath, originalScript, "utf8");

    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts/bad-cleanup.sh"), "#!/usr/bin/env bash\npkill -f zterm\n", "utf8");
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes("banned process cleanup pattern: pkill")));
    rmSync(join(dir, "scripts/bad-cleanup.sh"));

    mutate(join(dir, ".github/workflows/ci.yml"), (text) => text.replaceAll("verify-zterm.sh smoke", "echo skipped"));
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes("CI workflow missing empirical verify-zterm smoke")));
    cpSync(join(repoRoot, ".github/workflows/ci.yml"), join(dir, ".github/workflows/ci.yml"));

    mutate(join(dir, "package.json"), (text) => text.replace("test:empirical-verification", "test:renamed"));
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes("verify:local")));
    cpSync(join(repoRoot, "package.json"), join(dir, "package.json"));

    mutate(join(dir, ".appsdk/project.json"), (text) => text.replaceAll("verify-zterm.sh smoke", "echo skipped"));
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes(".appsdk/project.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mutation: deleting the empirical skill files is detected", () => {
  const dir = createFixture();
  try {
    rmSync(join(dir, ".agents/skills/verify-zterm/features/ws-mux-protocol.md"));
    assert.ok(checkEmpiricalVerification(dir).errors.some((error) => error.includes("ws-mux-protocol.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
