import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const script = join(repoRoot, ".agents/skills/verify-zterm/scripts/verify-zterm.sh");

function run(args) {
  return spawnSync("bash", [script, ...args], { cwd: repoRoot, encoding: "utf8" });
}

const VALID_PROOFS = {
  "daemon-app-lease": {
    unauthCapabilities: { status: 401 },
    capabilities: { status: 200, ok: true },
    healthBefore: 3,
    register: { status: 200, leaseTtlMs: 60000 },
    healthAfterRegister: 4,
    heartbeat: { status: 200, appStatus: "online" },
    healthAfterHeartbeat: 4,
    delete: { status: 200, removed: true },
    healthAfterDelete: 3,
  },
  "terminal-session-lifecycle": {
    backend: "tmux",
    create: { status: 200, sessionName: "verify-sess-01" },
    listAfterCreate: ["verify-sess-01"],
    exec: { status: 200, exitCode: 0, markerFound: true },
    delete: { status: 200 },
    listAfterDelete: [],
  },
  "delivery-outbox": {
    unauthStatus: 401,
    enqueue1: { status: 200, attachmentId: "att-1", queuedStatus: "queued" },
    enqueue2Idempotent: { status: 200, attachmentId: "att-1", matched: true },
    readbackGet: { status: 200, ok: true },
    queueJsonPersisted: true,
    queueRecordCount: 1,
  },
  "ws-mux-protocol": {
    unauthRejected: true,
    muxReadyType: "mux-ready",
    targetRequestIdMatched: true,
    channelOpenedId: "ch-mux-1",
    cleanedReadbackAbsent: true,
  },
  "multi-surface-journeys": {
    singlePhysicalTransport: true,
    channelsOpened: ["ch-a", "ch-b"],
    sessionBSurvivedDeleteA: true,
    execMarkerOk: true,
    sessionsMid: ["verify-iso-b"],
    cleanedReadbackAbsent: true,
  },
};

function writeProof(dir, feature = "daemon-app-lease", mutate) {
  const proof = structuredClone({
    schemaVersion: 1,
    feature,
    ok: true,
    evidenceKinds: ["action", "response", "readback"],
    ...VALID_PROOFS[feature],
  });
  mutate?.(proof);
  writeFileSync(join(dir, `${feature}.json`), `${JSON.stringify(proof)}\n`, "utf8");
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

test("verify-zterm cleanup validates proof metadata and all five feature proofs positively", () => {
  const dir = mkdtempSync(join(tmpdir(), "zterm-proof-schema-"));
  const runId = `proof-schema-${process.pid}-${Date.now()}`;
  try {
    for (const feature of Object.keys(VALID_PROOFS)) writeProof(dir, feature);
    const valid = run(["cleanup", "--run-id", runId, "--evidence-dir", dir]);
    assert.equal(valid.status, 0, valid.stderr);
    const payload = JSON.parse(valid.stdout.trim());
    assert.equal(payload.proofCount, 5);
    assert.equal(payload.evidenceSurvived, true);

    writeProof(dir, "daemon-app-lease", (proof) => {
      proof.evidenceKinds = ["action"];
    });
    const invalid = run(["cleanup", "--run-id", runId, "--evidence-dir", dir]);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /missing action\/response\/readback evidence kinds/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify-zterm proof validation is mutation-sensitive for every empirical feature", () => {
  const mutations = [
    [
      "daemon-app-lease",
      "heartbeat duplicates appsCount",
      (proof) => { proof.healthAfterHeartbeat = 5; },
      /heartbeat must not duplicate appsCount entries/u,
    ],
    [
      "daemon-app-lease",
      "heartbeat readback omitted",
      (proof) => { delete proof.healthAfterHeartbeat; },
      /heartbeat must not duplicate appsCount entries/u,
    ],
    [
      "terminal-session-lifecycle",
      "deleted session still listed",
      (proof) => { proof.listAfterDelete = ["verify-sess-01"]; },
      /deleted session still present/u,
    ],
    [
      "terminal-session-lifecycle",
      "exec marker not observed",
      (proof) => { proof.exec.markerFound = false; },
      /exec response or marker readback invalid/u,
    ],
    [
      "delivery-outbox",
      "duplicate enqueue not idempotent",
      (proof) => { proof.enqueue2Idempotent.matched = false; },
      /duplicate clientRequestId must be idempotent/u,
    ],
    [
      "delivery-outbox",
      "persisted queue readback falsified",
      (proof) => { proof.queueRecordCount = 0; },
      /persisted queue readback invalid/u,
    ],
    [
      "ws-mux-protocol",
      "unauthenticated mux upgrade accepted",
      (proof) => { proof.unauthRejected = false; },
      /unauthenticated mux upgrade must be rejected/u,
    ],
    [
      "ws-mux-protocol",
      "cleanup readback omitted",
      (proof) => { proof.cleanedReadbackAbsent = false; },
      /mux channel open or cleanup readback invalid/u,
    ],
    [
      "multi-surface-journeys",
      "second mux channel missing",
      (proof) => { proof.channelsOpened = ["ch-a"]; },
      /mux channels opened mismatch/u,
    ],
    [
      "multi-surface-journeys",
      "session isolation inverted",
      (proof) => { proof.sessionsMid = ["verify-iso-a"]; },
      /session isolation readback mismatch/u,
    ],
  ];

  for (const [feature, label, mutate, expected] of mutations) {
    const dir = mkdtempSync(join(tmpdir(), "zterm-proof-mutation-"));
    const runId = `proof-mutation-${process.pid}-${Date.now()}`;
    try {
      writeProof(dir, feature, mutate);
      const result = run(["cleanup", "--run-id", runId, "--evidence-dir", dir]);
      assert.notEqual(result.status, 0, `${label} must fail validation`);
      assert.match(result.stderr, expected, label);
      assert.match(result.stderr, /proof semantic invalid/u, label);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});