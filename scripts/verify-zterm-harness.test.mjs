import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const script = join(repoRoot, ".agents/skills/verify-zterm/scripts/verify-zterm.sh");

function run(args) {
  return spawnSync("bash", [script, ...args], { cwd: repoRoot, encoding: "utf8" });
}

function writeProof(dir, overrides = {}) {
  const proof = {
    schemaVersion: 1,
    feature: "daemon-app-lease",
    ok: true,
    evidenceKinds: ["action", "response", "readback"],
    ...overrides,
  };
  writeFileSync(join(dir, "daemon-app-lease.json"), `${JSON.stringify(proof)}\n`, "utf8");
}

test("verify-zterm fails closed on invalid run-id and unknown flags", () => {
  const invalid = run(["cleanup", "--run-id", "bad id"]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /invalid run-id/u);

  const unknown = run(["cleanup", "--bogus"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /unknown cleanup flag/u);
});

test("verify-zterm rejects evidence dir inside scratch run dir", () => {
  const runId = `evidence-inside-${process.pid}-${Date.now()}`;
  const inside = `/tmp/zterm-verify-${runId}/proof`;
  const result = run(["cleanup", "--run-id", runId, "--evidence-dir", inside]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /evidence dir .* must be outside scratch run dir/u);
});

test("verify-zterm doctor and drive fail closed without launch state", () => {
  const runId = `missing-state-${process.pid}-${Date.now()}`;
  for (const phase of ["doctor", "drive"]) {
    const args = phase === "drive" ? ["drive", "daemon-app-lease", "--run-id", runId] : ["doctor", "--run-id", runId];
    const result = run(args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`missing state file: /tmp/zterm-verify-${runId}/state.env`, "u"));
  }
});

test("verify-zterm cleanup validates proof schema positively and negatively", () => {
  const dir = mkdtempSync(join(tmpdir(), "zterm-proof-schema-"));
  const runId = `proof-schema-${process.pid}-${Date.now()}`;
  try {
    writeProof(dir);
    const valid = run(["cleanup", "--run-id", runId, "--evidence-dir", dir]);
    assert.equal(valid.status, 0, valid.stderr);
    const payload = JSON.parse(valid.stdout.trim());
    assert.equal(payload.proofCount, 1);
    assert.equal(payload.evidenceSurvived, true);

    writeProof(dir, { evidenceKinds: ["action"] });
    const invalid = run(["cleanup", "--run-id", runId, "--evidence-dir", dir]);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /missing action\/response\/readback evidence kinds/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
