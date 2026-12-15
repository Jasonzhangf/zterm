import { V2_ERROR_NORMALIZE_CHIP } from "../../../errors/src/operators/error-chips.mjs";
import { V2_TMUX_PROBE_CONFIG_CHIP } from "../../../host-adapters/src/operators/probe-chips.mjs";
import { V2_STATUS_OBSERVATION_CHIP } from "../../../status/src/operators/observation-chips.mjs";
import { V2_TERMINAL_FRAME_ADMISSION_CHIP } from "../../../terminal/src/operators/frame-chips.mjs";
import { V2_GOALS_MUTATION_CHIP } from "../../../goals/src/operators/module-chips.mjs";
import { V2_MEMBERS_BINDING_CHIP } from "../../../members/src/operators/module-chips.mjs";
import { V2_ORGANIZATION_ASSIGN_CHIP } from "../../../organization/src/operators/module-chips.mjs";
import { V2_ROUTING_RESOLVE_CHIP } from "../../../routing/src/operators/module-chips.mjs";
import { V2_DAEMON_OBJECTS, V2_DAEMON_PROTOCOLS, V2_DAEMON_RELATIONS } from "../config/ontology.mjs";

export const ChipEffect = Object.freeze({
  PURE: "Pure",
  READ: "Read",
  WRITE: "Write",
  EXTERNAL: "External",
});

export function createChip(name, consumes, produces, effect, run) {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("CHIP_NAME_REQUIRED");
  }
  if (typeof consumes !== "string" || !consumes.trim() || typeof produces !== "string" || !produces.trim()) {
    throw new Error(`CHIP_STATE_REQUIRED:${name}`);
  }
  if (!Object.values(ChipEffect).includes(effect)) {
    throw new Error(`CHIP_INVALID_EFFECT:${name}:${effect}`);
  }
  if (typeof run !== "function") {
    throw new Error(`CHIP_HANDLER_REQUIRED:${name}`);
  }
  return Object.freeze({ name, consumes, produces, effect, run });
}

/**
 * Compiles an immutable linear Semantic Chip chain verifying state-continuity
 * (`prev.produces === next.consumes`) and start/terminal states once at load.
 */
export function bindFixedChips(chainId, inputState, outputState, chips) {
  if (!Array.isArray(chips) || chips.length === 0) {
    throw new Error(`FIXED_CHIPS_EMPTY:${chainId}`);
  }
  if (chips[0].consumes !== inputState) {
    throw new Error(`FIXED_CHIPS_INPUT_MISMATCH:${chainId}:${chips[0].consumes}!=${inputState}`);
  }
  for (let i = 1; i < chips.length; i += 1) {
    if (chips[i - 1].produces !== chips[i].consumes) {
      throw new Error(
        `FIXED_CHIPS_CONTINUITY_BROKEN:${chainId}:${chips[i - 1].name}(${chips[i - 1].produces})->${chips[i].name}(${chips[i].consumes})`,
      );
    }
  }
  const last = chips[chips.length - 1];
  if (last.produces !== outputState) {
    throw new Error(`FIXED_CHIPS_OUTPUT_MISMATCH:${chainId}:${last.produces}!=${outputState}`);
  }
  const frozenChips = Object.freeze([...chips]);
  const inspection = Object.freeze({
    id: chainId,
    inputState,
    outputState,
    execution: Object.freeze(
      frozenChips.map((chip, index) => Object.freeze({
        step: index + 1,
        chip: chip.name,
        consumes: chip.consumes,
        produces: chip.produces,
        effect: chip.effect,
      })),
    ),
  });

  return Object.freeze({
    id: chainId,
    inspect() {
      return inspection;
    },
    async run(ctx, initialPayload) {
      let currentStage = inputState;
      let payload = initialPayload;
      for (const chip of frozenChips) {
        if (currentStage !== chip.consumes) {
          throw new Error(`FIXED_CHIPS_INVALID_STAGE:${chainId}:${currentStage}!=${chip.consumes}`);
        }
        const step = await chip.run(ctx, payload);
        if (step && step.done === true) {
          currentStage = outputState;
          return step.value;
        }
        currentStage = chip.produces;
        payload = step ? step.state : payload;
      }
      if (currentStage !== outputState) {
        throw new Error(`FIXED_CHIPS_UNTERMINATED:${chainId}:${currentStage}`);
      }
      return payload;
    },
  });
}

export const V2_DAEMON_CATALOG_SPECS = Object.freeze([
  { id: "daemon.health", object: "V2Daemon", via: null },
  { id: "daemon.dagpipe_inspect", object: "Graph", via: { from: "V2Daemon", relation: "exposes", direction: "forward" } },
  { id: "accounts.login", object: "LoginSession", via: { from: "Account", relation: "owns", direction: "downward" } },
  { id: "accounts.verify_session", object: "Account", via: { from: "V2Daemon", relation: "owns", direction: "downward" } },
  { id: "accounts.list_machines", object: "Machine", via: { from: "Account", relation: "owns", direction: "downward" } },
  { id: "connections.connect_machine", object: "MachineLink", via: { from: "Account", relation: "owns", direction: "downward" } },
  { id: "connections.open_channel", object: "LogicalChannel", via: { from: "MachineLink", relation: "owns", direction: "downward" } },
  { id: "organization.list_workspaces", object: "Workspace", via: { from: "V2Daemon", relation: "owns", direction: "downward" } },
  { id: "organization.query_tree", object: "Group", via: { from: "Workspace", relation: "owns", direction: "downward" } },
  { id: "routing.resolve_member", object: "Member", via: { from: "Group", relation: "owns", direction: "downward" } },
  { id: "members.bind_session", object: "MemberBinding", via: { from: "Peer", relation: "owns", direction: "downward" } },
  { id: "terminal.admit_stream", object: "TerminalTarget", via: { from: "MemberBinding", relation: "targets", direction: "forward" } },
  { id: "terminal.forward_input", object: "TerminalTarget", via: { from: "MemberBinding", relation: "targets", direction: "forward" } },
  { id: "delivery.submit_message", object: "Message", via: { from: "V2Daemon", relation: "owns", direction: "downward" } },
  { id: "goals.manage_goal", object: "Goal", via: { from: "Workspace", relation: "owns", direction: "downward" } },
  { id: "tickets.mutate_ticket", object: "TicketOperation", via: { from: "Goal", relation: "owns", direction: "downward" } },
  { id: "board.query_manager_board", object: "BoardView", via: { from: "Workspace", relation: "owns", direction: "downward" } },
]);

let boundCatalogCache = null;
const registeredChains = new Map();

export function registerCompiledChain(chain) {
  const id = chain.id ?? chain.inspect?.()?.graph?.id;
  if (!id) {
    throw new Error("CHAIN_ID_REQUIRED");
  }
  registeredChains.set(id, chain);
  return chain;
}

for (const modChip of [
  V2_ERROR_NORMALIZE_CHIP,
  V2_TMUX_PROBE_CONFIG_CHIP,
  V2_STATUS_OBSERVATION_CHIP,
  V2_TERMINAL_FRAME_ADMISSION_CHIP,
  V2_GOALS_MUTATION_CHIP,
  V2_MEMBERS_BINDING_CHIP,
  V2_ORGANIZATION_ASSIGN_CHIP,
  V2_ROUTING_RESOLVE_CHIP,
]) {
  registerCompiledChain(modChip);
}

export function bindV2DaemonCatalog() {
  if (boundCatalogCache) {
    return boundCatalogCache;
  }
  const objectNames = new Set(V2_DAEMON_OBJECTS.map((o) => o.object));
  for (const op of V2_DAEMON_CATALOG_SPECS) {
    if (!objectNames.has(op.object)) {
      throw new Error(`CATALOG_UNKNOWN_OBJECT:${op.id}:${op.object}`);
    }
    if (op.via) {
      const matched = V2_DAEMON_RELATIONS.some(
        (rel) => rel.from === op.via.from
          && rel.relation === op.via.relation
          && rel.to === op.object
          && rel.direction === op.via.direction,
      );
      if (!matched) {
        throw new Error(`CATALOG_UNBOUND_RELATION:${op.id}:${op.via.from}-${op.via.relation}->${op.object}`);
      }
    }
  }
  boundCatalogCache = V2_DAEMON_CATALOG_SPECS;
  return boundCatalogCache;
}

export function inspectV2DaemonDagpipe() {
  const catalog = bindV2DaemonCatalog();
  const execution = {};
  const chains = [];
  for (const [id, chain] of registeredChains.entries()) {
    const inspected = chain.inspect();
    execution[id] = inspected.execution;
    chains.push(inspected);
  }
  return {
    scope: "zterm-v2-daemon",
    objects: V2_DAEMON_OBJECTS,
    relations: V2_DAEMON_RELATIONS,
    protocols: V2_DAEMON_PROTOCOLS,
    catalogOperations: catalog,
    execution,
    chains,
  };
}
