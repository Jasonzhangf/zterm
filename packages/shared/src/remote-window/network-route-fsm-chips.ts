import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';
import { l0TableDecide } from '../operators/l0-primitives';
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

const PATH_PRIORITY: Readonly<Record<NetworkRoutePathKind, number>> = Object.freeze({
  lan: 100,
  p2p: 80,
  tailscale: 60,
  relay: 10,
});

// ---------------------------------------------------------------------------
// 1. Network Route ICE & Effective Policy Projection (@table:decisions + CompositeChip)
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

// @table:decisions module=network_route_fsm_chips object=NetworkRouteIceTransportPolicy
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
  },]);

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
  typeof NETWORK_ROUTE_ICE_POLICY_TABLE,
  NetworkRouteIcePolicyInput,
  NetworkRouteIcePolicyOutput
> = bindTypedChips(
  'network_route.ice_policy.chips',
  'network_route_policy_context',
  'network_route_ice_policy_projection',
  [
    chip<
      typeof NETWORK_ROUTE_ICE_POLICY_TABLE,
      NetworkRouteIcePolicyInput,
      {
        readonly userPolicy: NetworkRouteUserPolicy;
        readonly isAutoPolicy: boolean;
        readonly isUserRelayOnly: boolean;
        readonly isFallbackRelayState: boolean;
      }
    >(
      'extract_route_policy_and_fallback_facts',
      'network_route_policy_context',
      'normalized_route_policy_facts',
      'Pure',
      (_ctx, input) => ({
        userPolicy: input.userPolicy,
        isAutoPolicy: input.userPolicy === 'auto',
        isUserRelayOnly: input.userPolicy === 'relay-only',
        isFallbackRelayState: input.state === 'FALLBACK_RELAY',
      }),
    ),
    chip<
      typeof NETWORK_ROUTE_ICE_POLICY_TABLE,
      {
        readonly userPolicy: NetworkRouteUserPolicy;
        readonly isAutoPolicy: boolean;
        readonly isUserRelayOnly: boolean;
        readonly isFallbackRelayState: boolean;
      },
      NetworkRouteIcePolicyOutput
    >(
      'decide_ice_and_effective_route_policy',
      'normalized_route_policy_facts',
      'network_route_ice_policy_projection',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.isAutoPolicy === facts.isAutoPolicy
            && (
              candidate.isUserRelayOnly === undefined
              || candidate.isUserRelayOnly === facts.isUserRelayOnly
            )
            && (
              candidate.isFallbackRelayState === undefined
              || candidate.isFallbackRelayState === facts.isFallbackRelayState
            ),
        );
        return {
          mode: row.mode,
          iceTransportPolicy: row.iceTransportPolicy,
          effectivePolicy: row.forceRelayEffectivePolicy ? 'relay-only' : facts.userPolicy,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Network Route Path Label Classification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type NetworkRoutePathClassifyRow = {
  readonly hasRelayToken: boolean;
  readonly hasTailscaleToken: boolean | undefined;
  readonly hasLanToken: boolean | undefined;
  readonly kind: NetworkRoutePathKind;
};

// @table:decisions module=network_route_fsm_chips object=NetworkRoutePathKindClassification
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
  },]);

export const NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS: CompositeChip<
  typeof NETWORK_ROUTE_PATH_CLASSIFY_TABLE,
  string | null | undefined,
  NetworkRoutePathKind
> = bindTypedChips(
  'network_route.path_label_classify.chips',
  'raw_network_path_label',
  'classified_network_path_kind',
  [
    chip<
      typeof NETWORK_ROUTE_PATH_CLASSIFY_TABLE,
      string | null | undefined,
      {
        readonly hasRelayToken: boolean;
        readonly hasTailscaleToken: boolean;
        readonly hasLanToken: boolean;
      }
    >(
      'scan_network_path_label_tokens',
      'raw_network_path_label',
      'path_label_token_facts',
      'Pure',
      (_ctx, label) => {
        const lower = (label || '').toLowerCase();
        return {
          hasRelayToken: lower.includes('relay') || lower.includes('turn') || lower.includes('中继'),
          hasTailscaleToken:
            lower.includes('tailscale')
            || /100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(lower),
          hasLanToken:
            lower.includes('lan')
            || lower.includes('局域网')
            || /\b(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lower),
        };
      },
    ),
    chip<
      typeof NETWORK_ROUTE_PATH_CLASSIFY_TABLE,
      {
        readonly hasRelayToken: boolean;
        readonly hasTailscaleToken: boolean;
        readonly hasLanToken: boolean;
      },
      NetworkRoutePathKind
    >(
      'decide_network_path_kind',
      'path_label_token_facts',
      'classified_network_path_kind',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.hasRelayToken === facts.hasRelayToken
            && (
              row.hasTailscaleToken === undefined
              || row.hasTailscaleToken === facts.hasTailscaleToken
            )
            && (
              row.hasLanToken === undefined
              || row.hasLanToken === facts.hasLanToken
            ),
        ).kind,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Network Route Transition Plan Projection (@table:decisions + CompositeChip)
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

// @table:decisions module=network_route_fsm_chips object=NetworkRouteTransitionPlanProjection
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
  },]);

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
> = bindTypedChips(
  'network_route.transition_plan.chips',
  'evaluated_fsm_table_outcome',
  'network_route_transition_result',
  [
    chip<
      typeof NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT,
      NetworkRouteTransitionPlanChipInput,
      {
        readonly input: NetworkRouteTransitionPlanChipInput;
        readonly accepted: boolean;
        readonly iceTransportPolicy: 'all' | 'relay';
      }
    >(
      'derive_post_transition_ice_policy',
      'evaluated_fsm_table_outcome',
      'normalized_transition_plan_facts',
      'Pure',
      (ctx, input) => {
        const accepted = input.matched && input.refusedReason === undefined;
        const iceTransportPolicy = accepted
          ? NETWORK_ROUTE_ICE_POLICY_CHIPS.run(ctx.icePolicyTable, {
              state: input.reducedMemory.state,
              userPolicy: input.reducedMemory.userPolicy,
            }).iceTransportPolicy
          : 'all';
        return {
          input,
          accepted,
          iceTransportPolicy,
        };
      },
    ),
    chip<
      typeof NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT,
      {
        readonly input: NetworkRouteTransitionPlanChipInput;
        readonly accepted: boolean;
        readonly iceTransportPolicy: 'all' | 'relay';
      },
      NetworkRouteTransitionResult
    >(
      'decide_transition_plan_or_refusal',
      'normalized_transition_plan_facts',
      'network_route_transition_result',
      'Pure',
      (ctx, facts) => {
        const row = decideRow(
          ctx.table,
          (candidate) =>
            candidate.accepted === facts.accepted
            && (
              candidate.isRelayTransport === undefined
              || candidate.isRelayTransport === (facts.iceTransportPolicy === 'relay')
            ),
        );
        if (row.mode === 'refused-transition') {
          return {
            ok: false,
            reason:
              facts.input.refusedReason
              || `event ${facts.input.eventType} refused in state ${facts.input.fromState}`,
          };
        }
        const action = facts.input.firstAction ?? {
          reason: `${facts.input.fromState} -> ${facts.input.reducedMemory.state}`,
        };
        return {
          ok: true,
          plan: {
            fromState: facts.input.fromState,
            nextState: facts.input.reducedMemory.state,
            eventType: facts.input.eventType,
            iceTransportPolicy: facts.iceTransportPolicy,
            reconnectControlTransport: Boolean(action.reconnectControlTransport),
            restartStream: Boolean(action.restartStream),
            retryDelayMs: action.retryDelayMs ?? 0,
            offerTimeoutMs: action.offerTimeoutMs ?? row.defaultOfferTimeoutMs,
            watchdogTimeoutMs: action.watchdogTimeoutMs ?? row.defaultWatchdogTimeoutMs,
            reason: action.reason,
            nextMemory: {
              ...facts.input.reducedMemory,
              lastTransitionReason: action.reason,
            },
          },
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Network Route EWMA Candidate Selection (@table:decisions + CompositeChip)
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

// @table:decisions module=network_route_fsm_chips object=NetworkRouteCandidateSelectionPolicy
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
  },]);

export interface NetworkRouteCandidateSelectionInput {
  readonly pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
  readonly candidates: readonly RouteCandidateInput[];
}

export interface NetworkRouteAvailableCandidates {
  readonly available: RouteCandidateInput[];
  readonly pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
}

export interface NetworkRouteCandidateSelectionPlan extends NetworkRouteAvailableCandidates {
  readonly mode: NetworkRouteCandidateSelectionMode;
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
> = bindTypedChips(
  'network_route.candidate_selection.chips',
  'route_candidate_pool_context',
  'selected_best_route_candidate',
  [
    chip<
      typeof NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
      NetworkRouteCandidateSelectionInput,
      NetworkRouteAvailableCandidates
    >(
      'filter_available_route_candidates',
      'route_candidate_pool_context',
      'available_route_candidates',
      'Pure',
      (_ctx, input) => ({
        available: input.candidates.filter((candidate) => candidate.available),
        pathScores: input.pathScores,
      }),
    ),
    chip<
      typeof NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
      NetworkRouteAvailableCandidates,
      NetworkRouteCandidateSelectionPlan
    >(
      'l0.table_decide',
      'available_route_candidates',
      'route_candidate_selection_plan',
      'Pure',
      (ctx, facts) => ({
        ...facts,
        mode: l0TableDecide(ctx.table, {
          hasAvailable: facts.available.length > 0,
          hasMultipleAvailable: facts.available.length > 1,
        }).mode,
      }),
    ),
    chip<
      typeof NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
      NetworkRouteCandidateSelectionPlan,
      RouteCandidateInput | null
    >(
      'select_best_scored_route_candidate',
      'route_candidate_selection_plan',
      'selected_best_route_candidate',
      'Pure',
      (ctx, facts) => {
        if (facts.mode === 'no-available-candidates') {
          return null;
        }
        if (facts.mode === 'single-available-candidate') {
          return facts.available[0]!;
        }
        let best = facts.available[0]!;
        let bestScore = -Infinity;
        for (const cand of facts.available) {
          const hist = facts.pathScores[cand.kind];
          const rtt = cand.rttMs ?? hist?.ewmaRttMs ?? ctx.defaultRttMs;
          const loss = cand.lossPct ?? hist?.ewmaLossPct ?? 0;
          const score =
            ctx.pathPriority[cand.kind] - Math.min(ctx.maxRttPenalty, rtt / ctx.rttPenaltyDivisor) - Math.min(ctx.maxLossPenalty, loss * ctx.lossPenaltyMultiplier);
          if (score > bestScore) {
            bestScore = score;
            best = cand;
          }
        }
        return best;
      },
    ),
  ],
);
