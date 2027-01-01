import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  LegacyImportError,
  V3_CONFIG_FILENAME,
  WasmBridgeError,
  createFrameAssembler,
  importLegacyConfig,
  loadWasmBridge,
  resolveWasmArtifactPath,
} from "./index.mjs";

const REQUIRED_CAPS = ["mux-v3", "typed-errors", "control-data-split"];

describe("wasm-bridge (zero-import ABI, fail-closed)", () => {
  it("instantiates real zero-import WASM and reports authoritative versions", () => {
    const bridge = loadWasmBridge();
    assert.equal(bridge.abiVersion, 1);
    assert.equal(bridge.protocolMajor, 3);
    assert.equal(bridge.rexApiRevision, 24);
    assert.ok(bridge.ensureHotArena(1024) >= 1024);
  });

  it("handles cold-path handshake accept, mismatch reject, and legacy unknown-field reject", () => {
    const bridge = loadWasmBridge();

    const accepted = bridge.negotiateHandshake({
      protocolMajor: 3,
      rexApiRevision: 24,
      clientInstanceId: "runtime-test-1",
      capabilities: REQUIRED_CAPS,
    });
    assert.equal(accepted.outcome, "accept");
    assert.equal(accepted.payload.protocolMajor, 3);
    assert.equal(accepted.payload.rexApiRevision, 24);

    const wrongMajor = bridge.negotiateHandshake({
      protocolMajor: 2,
      rexApiRevision: 24,
      clientInstanceId: "runtime-test-1",
      capabilities: REQUIRED_CAPS,
    });
    assert.equal(wrongMajor.outcome, "reject");
    assert.equal(wrongMajor.payload.code, "VERSION_MISMATCH");

    const wrongRex = bridge.negotiateHandshake({
      protocolMajor: 3,
      rexApiRevision: 23,
      clientInstanceId: "runtime-test-1",
      capabilities: REQUIRED_CAPS,
    });
    assert.equal(wrongRex.outcome, "reject");
    assert.equal(wrongRex.payload.code, "REX_REVISION_MISMATCH");

    const missingCap = bridge.negotiateHandshake({
      protocolMajor: 3,
      rexApiRevision: 24,
      clientInstanceId: "runtime-test-1",
      capabilities: ["mux-v3"],
    });
    assert.equal(missingCap.outcome, "reject");
    assert.equal(missingCap.payload.code, "MISSING_CAPABILITY");

    assert.throws(
      () =>
        bridge.negotiateHandshake({
          protocolMajor: 3,
          rexApiRevision: 24,
          clientInstanceId: "runtime-test-1",
          capabilities: REQUIRED_CAPS,
          legacyCompat: true,
        }),
      (err) => err instanceof WasmBridgeError && err.code === "ERR_BAD_INPUT",
    );
  });

  it("projects workspace frames through L2 circuit in WASM", () => {
    const bridge = loadWasmBridge();
    const frame = bridge.projectWorkspaceFrame({
      viewport_w: 390,
      viewport_h: 844,
      col: 1,
      row: 2,
      has_session: true,
      stale: true,
      edge_tap: false,
    });
    assert.equal(frame.compact_profile, true);
    assert.equal(frame.glyph_mode, 2);
    assert.equal(frame.shift_focus_only, false);

    const edgeTap = bridge.projectWorkspaceFrame({
      viewport_w: 390,
      viewport_h: 844,
      col: 2,
      row: 3,
      has_session: true,
      stale: false,
      edge_tap: true,
    });
    assert.equal(edgeTap.shift_focus_only, true);
    assert.equal(edgeTap.open_session, false);
  });

  it("fails closed on missing artifact, null hot pointer, invalid handle, and unknown region", () => {
    assert.throws(
      () => resolveWasmArtifactPath("/nonexistent/zterm_v3_abi_wasm.wasm"),
      (err) => err instanceof WasmBridgeError && err.code === "WASM_ARTIFACT_MISSING",
    );

    const bridge = loadWasmBridge();

    assert.throws(
      () => bridge.evalHotRawPtr(0, 1n, 0, 12),
      (err) => err instanceof WasmBridgeError && err.code === "ERR_INVALID_PTR",
    );

    assert.throws(
      () => bridge.evalHotSlice(null),
      (err) => err instanceof WasmBridgeError && err.code === "INVALID_HOT_HANDLE",
    );

    assert.throws(
      () => bridge.evalHotSlice({ regionId: -1, offset: 0, len: 10, generation: 1n }),
      (err) => err instanceof WasmBridgeError && err.code === "INVALID_HOT_HANDLE",
    );

    assert.throws(
      () => bridge.evalHotSlice({ regionId: 99, offset: 0, len: 10, generation: 1n }),
      (err) => err instanceof WasmBridgeError && err.code === "ERR_REGION_NOT_FOUND",
    );

    assert.throws(
      () => bridge.releaseHotSlice(99, 1n),
      (err) => err instanceof WasmBridgeError && err.code === "ERR_REGION_NOT_FOUND",
    );
  });
});

describe("frame-assembly (single-writer atomic multi-chunk buffer-sync)", () => {
  it("applies single-chunk buffer-sync and keeps buffer-head isolated from body commits", () => {
    const assembler = createFrameAssembler({
      initialRevision: 1,
      initialLines: ["old-0", "old-1"],
      initialStartIndex: 0,
    });

    const headRes = assembler.updateHead({ revision: 2, totalLines: 10, cols: 80, rows: 24 });
    assert.equal(headRes.updated, true);
    assert.equal(assembler.getSnapshot().commitCount, 0);
    assert.deepEqual(assembler.getSnapshot().appliedLines, ["old-0", "old-1"]);

    const single = assembler.ingestChunk({
      revision: 2,
      frameChunkIndex: 0,
      frameChunkCount: 1,
      frameStartIndex: 0,
      frameEndIndex: 2,
      lines: ["new-0", "new-1"],
    });
    assert.equal(single.applied, true);
    assert.equal(single.commitCount, 1);
    assert.deepEqual(single.lines, ["new-0", "new-1"]);
  });

  it("rejects partial gap frames without clearing prior truth and dispatches repair once per rev", () => {
    const assembler = createFrameAssembler({
      initialRevision: 5,
      initialLines: ["prior-0", "prior-1", "prior-2"],
      initialStartIndex: 0,
    });

    const first = assembler.ingestChunk({
      revision: 6,
      frameChunkIndex: 0,
      frameChunkCount: 3,
      frameStartIndex: 0,
      frameEndIndex: 9,
      chunkStartIndex: 0,
      lines: ["a0", "a1", "a2"],
    });
    assert.equal(first.applied, false);
    assert.equal(first.reason, "GAP_IN_FRAME_COVERAGE");
    assert.deepEqual(first.repairRange, {
      revision: 6,
      startIndex: 3,
      endIndex: 9,
      status: "pending",
    });
    assert.deepEqual(assembler.getSnapshot().appliedLines, ["prior-0", "prior-1", "prior-2"]);

    const tail = assembler.ingestChunk({
      revision: 6,
      frameChunkIndex: 2,
      frameChunkCount: 3,
      frameStartIndex: 0,
      frameEndIndex: 9,
      chunkStartIndex: 6,
      lines: ["c6", "c7", "c8"],
    });
    assert.equal(tail.applied, false);
    assert.equal(tail.reason, "GAP_IN_FRAME_COVERAGE");
    assert.deepEqual(tail.repairRange, {
      revision: 6,
      startIndex: 3,
      endIndex: 6,
      status: "pending",
    });

    const d1 = assembler.markRepairDispatched(6);
    assert.equal(d1.dispatched, true);
    assert.equal(d1.repairRange.status, "dispatched");
    const d2 = assembler.markRepairDispatched(6);
    assert.equal(d2.dispatched, false);
    assert.equal(d2.reason, "ALREADY_DISPATCHED");

    assert.equal(assembler.getSnapshot().commitCount, 0);
    assert.deepEqual(assembler.getSnapshot().appliedLines, ["prior-0", "prior-1", "prior-2"]);

    const middle = assembler.ingestChunk({
      revision: 6,
      frameChunkIndex: 1,
      frameChunkCount: 3,
      frameStartIndex: 0,
      frameEndIndex: 9,
      chunkStartIndex: 3,
      lines: ["b3", "b4", "b5"],
    });
    assert.equal(middle.applied, true);
    assert.equal(middle.commitCount, 1);
    assert.deepEqual(middle.lines, ["a0", "a1", "a2", "b3", "b4", "b5", "c6", "c7", "c8"]);
    assert.deepEqual(assembler.getSnapshot().repairs, []);
  });

  it("rejects stale revisions and out-of-bounds chunks without mutating applied truth", () => {
    const assembler = createFrameAssembler({
      initialRevision: 10,
      initialLines: ["keep-0", "keep-1"],
      initialStartIndex: 0,
    });

    const stale = assembler.ingestChunk({
      revision: 9,
      frameChunkIndex: 0,
      frameChunkCount: 1,
      frameStartIndex: 0,
      frameEndIndex: 2,
      lines: ["bad-0", "bad-1"],
    });
    assert.equal(stale.applied, false);
    assert.equal(stale.reason, "STALE_REVISION");

    const oob = assembler.ingestChunk({
      revision: 11,
      frameChunkIndex: 0,
      frameChunkCount: 1,
      frameStartIndex: 0,
      frameEndIndex: 2,
      chunkStartIndex: 1,
      lines: ["bad-1", "bad-2"],
    });
    assert.equal(oob.applied, false);
    assert.equal(oob.reason, "CHUNK_RANGE_OUT_OF_BOUNDS");

    assert.deepEqual(assembler.getSnapshot().appliedLines, ["keep-0", "keep-1"]);
    assert.equal(assembler.getSnapshot().appliedRevision, 10);
  });
});

describe("legacy-config-importer (one-shot read-only, atomic write, fail-closed)", () => {
  it("migrates valid legacy fields read-only, drops unknown compat keys, and writes atomically", async () => {
    const work = await mkdtemp(join(tmpdir(), "zterm-v3-import-ok-"));
    try {
      const inputPath = join(work, "legacy.json");
      const targetDir = join(work, "v3-out");
      const original = JSON.stringify(
        {
          hosts: [{ id: "studio", name: "Mac Studio", address: "100.64.0.10", port: 22, user: "dev" }],
          relayAccounts: [{ accountId: "acct-1", relayUrl: "https://relay.example.com", label: "Main" }],
          tmuxSockets: ["/var/run/zterm.android.daemon.tmux.sock", { name: "alt", path: "/tmp/alt.sock" }],
          legacyCompat: true,
          sessionTransportToken: "should-not-migrate",
        },
        null,
        2,
      );
      await writeFile(inputPath, original, "utf8");

      const result = await importLegacyConfig({ inputPath, targetDir });
      assert.deepEqual(result.importedCounts, { hosts: 1, relayAccounts: 1, tmuxSockets: 2 });
      assert.deepEqual(result.ignoredUnknownFields, ["legacyCompat", "sessionTransportToken"]);

      const afterInput = await readFile(inputPath, "utf8");
      assert.equal(afterInput, original);

      const files = await readdir(targetDir);
      assert.deepEqual(files, [V3_CONFIG_FILENAME]);

      const migrated = JSON.parse(await readFile(result.targetPath, "utf8"));
      assert.equal(migrated.schemaVersion, 3);
      assert.equal(migrated.protocolMajor, 3);
      assert.equal("legacyCompat" in migrated, false);
      assert.equal("sessionTransportToken" in migrated, false);
      assert.equal(migrated.tmuxSockets[0].path, "/var/run/zterm.android.daemon.tmux.sock");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("fails closed on malformed JSON and invalid entries with exact diagnostics and zero partial output", async () => {
    const work = await mkdtemp(join(tmpdir(), "zterm-v3-import-err-"));
    try {
      const badJsonPath = join(work, "broken.json");
      const outDir1 = join(work, "out-1");
      await writeFile(badJsonPath, "{not-valid-json", "utf8");

      await assert.rejects(
        () => importLegacyConfig({ inputPath: badJsonPath, targetDir: outDir1 }),
        (err) =>
          err instanceof LegacyImportError &&
          err.code === "MALFORMED_LEGACY_JSON" &&
          err.errors[0]?.field === "$root",
      );
      await assert.rejects(() => readdir(outDir1));

      const invalidSchemaPath = join(work, "invalid-fields.json");
      const outDir2 = join(work, "out-2");
      await writeFile(
        invalidSchemaPath,
        JSON.stringify({
          hosts: [{ id: "h1", address: "10.0.0.1", port: 99999 }],
          relayAccounts: [{ accountId: "a1", relayUrl: "ftp://invalid.example" }],
          tmuxSockets: ["ok.sock", "bad\0path"],
        }),
        "utf8",
      );

      await assert.rejects(
        () => importLegacyConfig({ inputPath: invalidSchemaPath, targetDir: outDir2 }),
        (err) => {
          if (!(err instanceof LegacyImportError) || err.code !== "INVALID_LEGACY_SCHEMA") {
            return false;
          }
          const fields = err.errors.map((entry) => entry.field);
          return (
            fields.includes("hosts[0].port") &&
            fields.includes("relayAccounts[0].relayUrl") &&
            fields.includes("tmuxSockets[1]")
          );
        },
      );
      await assert.rejects(() => readdir(outDir2));
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
});
