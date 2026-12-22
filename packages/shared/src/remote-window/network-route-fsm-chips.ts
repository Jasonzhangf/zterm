// @policy-table
/**
 * Cold-Slot projection handles delegating synchronously to the single
 * authoritative Rust `zterm-network::client_route` WASM circuits.
 *
 * Authoritative `@table:decisions` definitions live in
 * `rust/crates/zterm-network/src/client_route.rs`.
 */

import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
import type {
  NetworkRouteEvent,
  NetworkRouteMemory,
  NetworkRoutePathKind,
  NetworkRoutePathScore,
  NetworkRouteState,
  NetworkRouteTransitionResult,
  NetworkRouteUserPolicy,
  RouteCandidateInput,
} from './network-route-fsm';
import { evalNetworkWasm } from './zterm-network-wasm';

const PATH_PRIORITY: Readonly<Record<NetworkRoutePathKind, number>> = Object.freeze({
  lan: 100,
  p2p: 80,
  tailscale: 60,
  relay: 10,
});

// ---------------------------------------------------------------------------
// 1. Network Route ICE & Effective Policy Projection
// ---------------------------------------------------------------------------

export type NetworkRouteIcePolicyMode =
  | 'relay-by-user-policy'
  | 'relay-by-auto-fallback'
  | 'all-candidates-auto'
  | 'all-candidates-manual-direct';

export type NetworkRouteIcePolicyRow = {
  readonly isAutoPolicy: boolean;
  readonly isUserRelayOnly: boolean | undefined;
  readonly isFallbackRelayState: boolean | undefined;
  readonly mode: NetworkRouteIcePolicyMode;
  readonly iceTransportPolicy: 'all' | 'relay';
  readonly forceRelayEffectivePolicy: boolean;
};

export const NETWORK_ROUTE_ICE_POLICY_TABLE: readonly NetworkRouteIcePolicyRow[] = Object.freeze([
  {
    isAutoPolicy: false,
    isUserRelayOnly: true,
    isFallbackRelayState: undefined,
    mode: 'relay-by-user-policy',
    iceTransportPolicy: 'relay',
    forceRelayEffectivePolicy: true,
  },
  {
    isAutoPolicy: false,
    isUserRelayOnly: false,
    isFallbackRelayState: undefined,
    mode: 'all-candidates-manual-direct',
    iceTransportPolicy: 'all',
    forceRelayEffectivePolicy: false,
  },
  {
    isAutoPolicy: true,
    isUserRelayOnly: undefined,
    isFallbackRelayState: true,
    mode: 'relay-by-auto-fallback',
    iceTransportPolicy: 'relay',
    forceRelayEffectivePolicy: true,
  },
  {
    isAutoPolicy: true,
    isUserRelayOnly: undefined,
    isFallbackRelayState: false,
    mode: 'all-candidates-auto',
    iceTransportPolicy: 'all',
    forceRelayEffectivePolicy: false,
  },
]);

export interface NetworkRouteIcePolicyInput {
  readonly state: NetworkRouteState;
  readonly userPolicy: NetworkRouteUserPolicy;
}

export interface NetworkRouteIcePolicyOutput {
  readonly mode: NetworkRouteIcePolicyMode;
  readonly iceTransportPolicy: 'all' | 'relay';
  readonly effectivePolicy: NetworkRouteUserPolicy;
}

export const NETWORK_ROUTE_ICE_POLICY_CHIPS: CompositeChip<
  readonly NetworkRouteIcePolicyRow[],
  NetworkRouteIcePolicyInput,
  NetworkRouteIcePolicyOutput
> = createWasmCompositeChip(
  'route_ice_policy',
  (table, input): NetworkRouteIcePolicyOutput => {
    return evalNetworkWasm<
      NetworkRouteIcePolicyInput & { rules: readonly NetworkRouteIcePolicyRow[] },
      NetworkRouteIcePolicyOutput
    >('route_ice_policy', {
      state: input.state,
      userPolicy: input.userPolicy,
      rules: table,
    });
  },
);

// ---------------------------------------------------------------------------
// 2. Network Route Path Label Classification
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 2. Network Route Path Label Classification
// ---------------------------------------------------------------------------

export type NetworkRoutePathClassifyRow = {
  readonly hasRelayToken: boolean;
  readonly hasTailscaleToken: boolean | undefined;
  readonly hasLanToken: boolean | undefined;
  readonly kind: NetworkRoutePathKind;
};

export const NETWORK_ROUTE_PATH_CLASSIFY_TABLE: readonly NetworkRoutePathClassifyRow[] = Object.freeze([
  {
    hasRelayToken: true,
    hasTailscaleToken: undefined,
    hasLanToken: undefined,
    kind: 'relay',
  },
  {
    hasRelayToken: false,
    hasTailscaleToken: true,
    hasLanToken: undefined,
    kind: 'tailscale',
  },
  {
    hasRelayToken: false,
    hasTailscaleToken: false,
    hasLanToken: true,
    kind: 'lan',
  },
  {
    hasRelayToken: false,
    hasTailscaleToken: false,
    hasLanToken: false,
    kind: 'p2p',
  },
]);

export const NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS: CompositeChip<
  readonly NetworkRoutePathClassifyRow[],
  string | null | undefined,
  NetworkRoutePathKind
> = createWasmCompositeChip(
  'route_path_classify',
  (table, label): NetworkRoutePathKind => {
    return evalNetworkWasm<
      { label: string | null; rules: readonly NetworkRoutePathClassifyRow[] },
      NetworkRoutePathKind
    >('route_path_classify', {
      label: label ?? null,
      rules: table,
    });
  },
);

// ---------------------------------------------------------------------------
// 3. Network Route Transition Plan Projection
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 3. Network Route Transition Plan Projection
// ---------------------------------------------------------------------------

export type NetworkRouteTransitionOutcomeMode =
  | 'refused-transition'
  | 'relay-transport-plan'
  | 'direct-first-transport-plan';

export type NetworkRouteTransitionPlanRow = {
  readonly accepted: boolean;
  readonly isRelayTransport: boolean | undefined;
  readonly mode: NetworkRouteTransitionOutcomeMode;
  readonly defaultOfferTimeoutMs: number;
  readonly defaultWatchdogTimeoutMs: number;
};

export const NETWORK_ROUTE_TRANSITION_PLAN_TABLE: readonly NetworkRouteTransitionPlanRow[] = Object.freeze([
  {
    accepted: false,
    isRelayTransport: undefined,
    mode: 'refused-transition',
    defaultOfferTimeoutMs: 0,
    defaultWatchdogTimeoutMs: 0,
  },
  {
    accepted: true,
    isRelayTransport: true,
    mode: 'relay-transport-plan',
    defaultOfferTimeoutMs: 4_000,
    defaultWatchdogTimeoutMs: 6_500,
  },
  {
    accepted: true,
    isRelayTransport: false,
    mode: 'direct-first-transport-plan',
    defaultOfferTimeoutMs: 3_000,
    defaultWatchdogTimeoutMs: 4_500,
  },
]);

export interface NetworkRouteTransitionPlanChipInput {
  readonly fromState: NetworkRouteState;
  readonly eventType: NetworkRouteEvent['type'];
  readonly matched: boolean;
  readonly refusedReason?: string;
  readonly reducedMemory: NetworkRouteMemory;
  readonly firstAction?: {
    readonly reconnectControlTransport?: boolean;
    readonly restartStream?: boolean;
    readonly retryDelayMs?: number;
    readonly offerTimeoutMs?: number;
    readonly watchdogTimeoutMs?: number;
    readonly reason: string;
  };
}

export const NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT = Object.freeze({
  table: NETWORK_ROUTE_TRANSITION_PLAN_TABLE,
  icePolicyTable: NETWORK_ROUTE_ICE_POLICY_TABLE,
});

export const NETWORK_ROUTE_TRANSITION_PLAN_CHIPS: CompositeChip<
  typeof NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT,
  NetworkRouteTransitionPlanChipInput,
  NetworkRouteTransitionResult
> = createWasmCompositeChip(
  'route_transition_plan',
  (ctx, input): NetworkRouteTransitionResult => {
    return evalNetworkWasm<
      NetworkRouteTransitionPlanChipInput & {
        planRules: readonly NetworkRouteTransitionPlanRow[];
        iceRules: readonly NetworkRouteIcePolicyRow[];
      },
      NetworkRouteTransitionResult
    >('route_transition_plan', {
      fromState: input.fromState,
      eventType: input.eventType,
      matched: input.matched,
      refusedReason: input.refusedReason,
      reducedMemory: input.reducedMemory,
      firstAction: input.firstAction,
      planRules: ctx.table,
      iceRules: ctx.icePolicyTable,
    });
  },
);

// ---------------------------------------------------------------------------
// 4. Network Route EWMA Candidate Selection
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 4. Network Route EWMA Candidate Selection
// ---------------------------------------------------------------------------

export type NetworkRouteCandidateSelectionMode =
  | 'no-available-candidates'
  | 'single-available-candidate'
  | 'ewma-ranked-multi-candidate';

export type NetworkRouteCandidateSelectionRow = {
  readonly hasAvailable: boolean;
  readonly hasMultipleAvailable: boolean | undefined;
  readonly mode: NetworkRouteCandidateSelectionMode;
};

export const NETWORK_ROUTE_CANDIDATE_SELECTION_TABLE: readonly NetworkRouteCandidateSelectionRow[] = Object.freeze([
  {
    hasAvailable: false,
    hasMultipleAvailable: undefined,
    mode: 'no-available-candidates',
  },
  {
    hasAvailable: true,
    hasMultipleAvailable: false,
    mode: 'single-available-candidate',
  },
  {
    hasAvailable: true,
    hasMultipleAvailable: true,
    mode: 'ewma-ranked-multi-candidate',
  },
]);

export interface NetworkRouteCandidateSelectionInput {
  readonly pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
  readonly candidates: readonly RouteCandidateInput[];
}

export const NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT = Object.freeze({
  table: NETWORK_ROUTE_CANDIDATE_SELECTION_TABLE,
  pathPriority: PATH_PRIORITY,
  defaultRttMs: 30,
  rttPenaltyDivisor: 20,
  maxRttPenalty: 40,
  lossPenaltyMultiplier: 2,
  maxLossPenalty: 40,
});

export const NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS: CompositeChip<
  typeof NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
  NetworkRouteCandidateSelectionInput,
  RouteCandidateInput | null
> = createWasmCompositeChip(
  'route_select_best_candidate',
  (ctx, facts): RouteCandidateInput | null => {
    return evalNetworkWasm<
      {
        pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
        candidates: readonly RouteCandidateInput[];
        config: typeof NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT;
      },
      RouteCandidateInput | null
    >('route_select_best_candidate', {
      pathScores: facts.pathScores,
      candidates: facts.candidates,
      config: ctx,
    });
  },
);
