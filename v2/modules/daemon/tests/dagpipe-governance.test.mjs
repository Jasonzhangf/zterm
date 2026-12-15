import assert from "node:assert/strict";
import test from "node:test";

import { checkV2RelationCount, resolveDaemonErrorStatus } from "../src/config/ontology.mjs";
import { bindFixedChips, ChipEffect, createChip, inspectV2DaemonDagpipe } from "../src/operators/dagpipe-runtime.mjs";
import { createTerminalAdmission } from "../src/terminal-admission.mjs";

test("V2 daemon dagpipe inspection exposes bound ontology, catalog, protocols, and FixedChips chains", () => {
  const inspected = inspectV2DaemonDagpipe();
  assert.equal(inspected.scope, "zterm-v2-daemon");
  assert.equal(inspected.objects.length, 20);
  assert.equal(inspected.relations.length, 21);
  assert.equal(inspected.protocols.length, 22);
  assert.equal(inspected.catalogOperations.length, 17);
  assert.equal(inspected.execution["v2.daemon.terminal.admit"].length, 6);
  assert.equal(inspected.execution["v2.daemon.terminal.forward_input"].length, 4);
  for (const chipGraphId of [
    "v2.errors.normalize_typed_error",
    "v2.host_adapters.admit_probe_config",
    "v2.status.project_observation",
    "v2.terminal.admit_frame_chunk",
    "v2.goals.admit_goal_write",
    "v2.members.admit_binding",
    "v2.organization.manager_assign",
    "v2.routing.member_target_resolve",
  ]) {
    assert.equal(inspected.execution[chipGraphId]?.length, 2, `missing V2 chip ${chipGraphId}`);
  }
});

test("bindFixedChips enforces compile-time state continuity across semantic chips", () => {
  assert.throws(
    () => bindFixedChips("broken.chain", "request", "done", [
      createChip("step_one", "request", "validated", ChipEffect.PURE, async (_ctx, s) => ({ state: s })),
      createChip("step_two", "wrong_consumes", "done", ChipEffect.PURE, async (_ctx, s) => ({ done: true, value: s })),
    ]),
    /FIXED_CHIPS_CONTINUITY_BROKEN/,
  );
});

test("checkV2RelationCount enforces Account->MachineLink (0..64) and BoardView->Ticket (0..5) bounds", () => {
  assert.equal(checkV2RelationCount("Account", "owns", "MachineLink", 64), true);
  assert.throws(
    () => checkV2RelationCount("Account", "owns", "MachineLink", 65),
    (err) => err && err.code === "ONTOLOGY_CARDINALITY_MISMATCH",
  );
  assert.equal(checkV2RelationCount("BoardView", "projects", "Ticket", 5), true);
  assert.throws(
    () => checkV2RelationCount("BoardView", "projects", "Ticket", 6),
    (err) => err && err.code === "ONTOLOGY_CARDINALITY_MISMATCH",
  );
});

test("resolveDaemonErrorStatus evaluates HTTP status through shared WASM appsdk-table-engine", () => {
  assert.equal(resolveDaemonErrorStatus({ code: "CONTROL_INPUT_INVALID" }), 400);
  assert.equal(resolveDaemonErrorStatus({ code: "UNAUTHENTICATED" }), 401);
  assert.equal(resolveDaemonErrorStatus({ code: "ROUTE_FORBIDDEN" }), 403);
  assert.equal(resolveDaemonErrorStatus({ code: "MEMBER_BINDING_NOT_FOUND" }), 404);
  assert.equal(resolveDaemonErrorStatus({ code: "ONTOLOGY_CARDINALITY_MISMATCH" }), 409);
  assert.equal(resolveDaemonErrorStatus({ code: "BINDING_GENERATION_STALE" }), 409);
  assert.equal(resolveDaemonErrorStatus({ code: "REQUEST_TOO_LARGE" }), 413);
  assert.equal(resolveDaemonErrorStatus({ code: "TERMINAL_TARGET_BINDING_UNAVAILABLE" }), 424);
  assert.equal(resolveDaemonErrorStatus({ code: "V1_CHANNEL_OPEN_TIMEOUT" }), 502);
  assert.equal(resolveDaemonErrorStatus({ code: "MEMBER_RUNTIME_NOT_CONFIGURED" }), 503);
  assert.equal(resolveDaemonErrorStatus({ code: "UNKNOWN_INTERNAL_ERROR" }), 500);
  assert.equal(resolveDaemonErrorStatus({ code: "CUSTOM", status: 418 }), 418);
});

test("createTerminalAdmission runs compiled FixedChips chains for admit and forwardInput", async () => {
  let currentGeneration = 2;
  const dispatched = [];
  const admission = createTerminalAdmission({
    auth: { verify: async (t) => ({ accountId: t === "ok-token" ? "acct-1" : null }) },
    routing: {
      resolve: async () => ({
        memberId: "mbr-1",
        machineId: "mac-1",
        groupPath: "core",
      }),
    },
    members: {
      getRuntimeBinding: async () => ({
        memberId: "mbr-1",
        machineId: "mac-1",
        bindingGeneration: currentGeneration,
        sessionId: "sess-1",
        anchor: "pane:0",
      }),
      resolveBindingTarget: async () => ({ backend: "tmux", stableId: "tmux:v1:s1" }),
    },
    terminal: { listSessions: async () => [], input: async () => ({}) },
    machineTerminal: {
      forMachine: async () => ({
        machineId: "mac-1",
        status: "connected",
        freshness: "fresh",
        peerIdentityVerified: true,
        daemonHostId: "host-1",
        linkGeneration: 1,
        listSessions: async () => [{ name: "s1", backend: "tmux", stableId: "tmux:v1:s1" }],
        input: async (stableId, data) => {
          dispatched.push({ stableId, data });
          return { delivered: true };
        },
        subscribe: async () => ({ ready: Promise.resolve(), close() {} }),
      }),
    },
  });

  const ok = await admission.forwardInput({
    callerToken: "ok-token",
    workspaceId: "ws-1",
    memberId: "mbr-1",
    machineId: "mac-1",
    groupPath: "core",
    expectedGeneration: 2,
    target: { backend: "tmux", stableId: "tmux:v1:s1" },
    data: "pwd\r",
  });
  assert.equal(ok.receipt.delivered, true);
  assert.equal(dispatched.length, 1);

  currentGeneration = 3;
  await assert.rejects(
    () => admission.admit({
      callerToken: "ok-token",
      workspaceId: "ws-1",
      memberId: "mbr-1",
      machineId: "mac-1",
      groupPath: "core",
      expectedGeneration: 2,
      target: { backend: "tmux", stableId: "tmux:v1:s1" },
    }),
    (err) => err && err.code === "BINDING_GENERATION_STALE",
  );
});
