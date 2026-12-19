import { bindTypedChips, chip, type CompositeChip } from '../../fsm/chips';
import { l0TableDecide } from '../../operators/l0-primitives';
import type { TraversalPlanCandidate } from './types';
// 1. Traversal Candidate Batch Plan (@table:decisions + CompositeChip)
export interface TraversalRouteSelectionDiagnosticFact {
  readonly candidateId?: string;
  readonly path: TraversalPlanCandidate['path'];
  readonly endpoint: string;
  readonly selectable: boolean;
  readonly tierCost?: number;
  readonly score?: number;
}
export type TraversalCandidateBatchPlanAction =
  | 'emit-initial-terminal'
  | 'finish-standard-failure'
  | 'connect-initial-batch'
  | 'connect-standard-batch';
export type TraversalCandidateBatchPlanRow = {
  readonly hasNonEmptyBatch: boolean;
  readonly boundInitial: boolean;
  readonly action: TraversalCandidateBatchPlanAction;
};
// @table:decisions module=traversal_socket_chips object=TraversalCandidateBatchPlan
export const TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE: readonly TraversalCandidateBatchPlanRow[] = Object.freeze([
  {
    hasNonEmptyBatch: false,
    boundInitial: true,
    action: 'emit-initial-terminal',
  },
  {
    hasNonEmptyBatch: false,
    boundInitial: false,
    action: 'finish-standard-failure',
  },
  {
    hasNonEmptyBatch: true,
    boundInitial: true,
    action: 'connect-initial-batch',
  },
  {
    hasNonEmptyBatch: true,
    boundInitial: false,
    action: 'connect-standard-batch',
  },]);
export interface TraversalCandidateBatchPlanInput {
  readonly selected: TraversalPlanCandidate | null;
  readonly diagnostics: readonly TraversalRouteSelectionDiagnosticFact[];
  readonly remainingCandidates: readonly TraversalPlanCandidate[];
  readonly hasStandbyHostId: boolean;
  readonly boundInitial: boolean;
}
export interface TraversalCandidateBatchPlanOutput {
  readonly action: TraversalCandidateBatchPlanAction;
  readonly batch: TraversalPlanCandidate[];
}
export const TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS: CompositeChip<
  typeof TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
  TraversalCandidateBatchPlanInput,
  TraversalCandidateBatchPlanOutput
> = bindTypedChips(
  'traversal.candidate_batch_plan.chips',
  'traversal_route_selection',
  'traversal_candidate_batch_plan',
  [
    chip<
      typeof TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
      TraversalCandidateBatchPlanInput,
      {
        readonly batch: TraversalPlanCandidate[];
        readonly hasNonEmptyBatch: boolean;
        readonly boundInitial: boolean;
      }
    >(
      'assemble_tier_or_standby_candidate_batch',
      'traversal_route_selection',
      'assembled_candidate_batch',
      'Pure',
      (_ctx, input) => {
        const { selected } = input;
        if (selected === null) {
          return {
            batch: [],
            hasNonEmptyBatch: false,
            boundInitial: input.boundInitial,
          };
        }
        const selectableDiagnostics = input.diagnostics.filter((item) => item.selectable);
        const pool =
          selectableDiagnostics.length > 0 ? selectableDiagnostics : input.diagnostics;
        const poolIds = new Set(pool.map((item) => item.candidateId));
        const poolCandidates = input.remainingCandidates.filter((item) =>
          poolIds.has(item.id),
        );
        const selectedDiagnostic = input.diagnostics.find(
          (item) =>
            item.candidateId === selected.id
            && item.path === selected.path
            && item.endpoint === selected.endpoint,
        );
        const selectedTierCost = selectedDiagnostic?.tierCost;
        const batch = input.hasStandbyHostId
          ? [...poolCandidates]
          : selectedTierCost === undefined
            ? poolCandidates.filter((item) => item.id === selected.id)
            : poolCandidates.filter((item) => {
                const diagnostic = input.diagnostics.find(
                  (candidate) =>
                    candidate.candidateId === item.id
                    && candidate.path === item.path
                    && candidate.endpoint === item.endpoint,
                );
                return diagnostic?.tierCost === selectedTierCost;
              });
        return {
          batch,
          hasNonEmptyBatch: batch.length > 0,
          boundInitial: input.boundInitial,
        };
      },
    ),
    chip<
      typeof TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
      {
        readonly batch: TraversalPlanCandidate[];
        readonly hasNonEmptyBatch: boolean;
        readonly boundInitial: boolean;
      },
      TraversalCandidateBatchPlanOutput
    >(
      'decide_candidate_batch_dispatch',
      'assembled_candidate_batch',
      'traversal_candidate_batch_plan',
      'Pure',
      (table, assembled) => ({
        action: l0TableDecide(table, {
          hasNonEmptyBatch: assembled.hasNonEmptyBatch,
          boundInitial: assembled.boundInitial,
        }).action,
        batch: assembled.batch,
      }),
    ),
  ],
);
// 2. Traversal Standard Candidate Open Route (@table:decisions + CompositeChip)
export type TraversalStandardOpenAction =
  | 'ignore-inactive-open'
  | 'send-race-mux-hello'
  | 'settle-winner-immediately'
  | 'enqueue-opened-fallback'
  | 'promote-provisional-and-notify';
export type TraversalStandardOpenRow = {
  readonly isAttemptInactive: boolean;
  readonly hasRaceHello: boolean | undefined;
  readonly requireOpenConfirmation: boolean | undefined;
  readonly hasPendingSettle: boolean | undefined;
  readonly action: TraversalStandardOpenAction;
};
// @table:decisions module=traversal_socket_chips object=TraversalStandardOpenDisposition
export const TRAVERSAL_STANDARD_OPEN_TABLE: readonly TraversalStandardOpenRow[] = Object.freeze([
  {
    isAttemptInactive: true,
    hasRaceHello: undefined,
    requireOpenConfirmation: undefined,
    hasPendingSettle: undefined,
    action: 'ignore-inactive-open',
  },
  {
    isAttemptInactive: false,
    hasRaceHello: true,
    requireOpenConfirmation: undefined,
    hasPendingSettle: undefined,
    action: 'send-race-mux-hello',
  },
  {
    isAttemptInactive: false,
    hasRaceHello: false,
    requireOpenConfirmation: false,
    hasPendingSettle: undefined,
    action: 'settle-winner-immediately',
  },
  {
    isAttemptInactive: false,
    hasRaceHello: false,
    requireOpenConfirmation: true,
    hasPendingSettle: true,
    action: 'enqueue-opened-fallback',
  },
  {
    isAttemptInactive: false,
    hasRaceHello: false,
    requireOpenConfirmation: true,
    hasPendingSettle: false,
    action: 'promote-provisional-and-notify',
  },]);
export interface TraversalStandardOpenInput {
  readonly isAdvanced: boolean;
  readonly closedByClient: boolean;
  readonly hasRaceHello: boolean;
  readonly requireOpenConfirmation: boolean;
  readonly hasPendingSettle: boolean;
}
export const TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS: CompositeChip<
  typeof TRAVERSAL_STANDARD_OPEN_TABLE,
  TraversalStandardOpenInput,
  TraversalStandardOpenAction
> = bindTypedChips(
  'traversal.standard_open_route.chips',
  'standard_backend_open_context',
  'standard_backend_open_action',
  [
    chip<
      typeof TRAVERSAL_STANDARD_OPEN_TABLE,
      TraversalStandardOpenInput,
      {
        readonly isAttemptInactive: boolean;
        readonly hasRaceHello: boolean;
        readonly requireOpenConfirmation: boolean;
        readonly hasPendingSettle: boolean;
      }
    >(
      'normalize_standard_open_state',
      'standard_backend_open_context',
      'normalized_standard_open_state',
      'Pure',
      (_ctx, input) => ({
        isAttemptInactive: input.isAdvanced || input.closedByClient,
        hasRaceHello: input.hasRaceHello,
        requireOpenConfirmation: input.requireOpenConfirmation,
        hasPendingSettle: input.hasPendingSettle,
      }),
    ),
    chip<
      typeof TRAVERSAL_STANDARD_OPEN_TABLE,
      {
        readonly isAttemptInactive: boolean;
        readonly hasRaceHello: boolean;
        readonly requireOpenConfirmation: boolean;
        readonly hasPendingSettle: boolean;
      },
      TraversalStandardOpenAction
    >(
      'decide_standard_open_action',
      'normalized_standard_open_state',
      'standard_backend_open_action',
      'Pure',
      (table, state) =>
        l0TableDecide(table, {
          isAttemptInactive: state.isAttemptInactive,
          hasRaceHello: state.hasRaceHello,
          requireOpenConfirmation: state.requireOpenConfirmation,
          hasPendingSettle: state.hasPendingSettle,
        }).action,
    ),
  ],
);
// 3. Traversal Standard Candidate Close Route (@table:decisions + CompositeChip)
export type TraversalStandardCloseAction =
  | 'ignore-superseded-close'
  | 'fail-unsettled-attempt'
  | 'record-disconnect-and-reconnect'
  | 'record-disconnect-and-release'
  | 'emit-client-closed';
export type TraversalStandardCloseRow = {
  readonly isSupersededUnsettled: boolean;
  readonly isSettled: boolean | undefined;
  readonly closedByClient: boolean | undefined;
  readonly autoReconnect: boolean | undefined;
  readonly action: TraversalStandardCloseAction;
};
// @table:decisions module=traversal_socket_chips object=TraversalStandardCloseDisposition
export const TRAVERSAL_STANDARD_CLOSE_TABLE: readonly TraversalStandardCloseRow[] = Object.freeze([
  {
    isSupersededUnsettled: true,
    isSettled: undefined,
    closedByClient: undefined,
    autoReconnect: undefined,
    action: 'ignore-superseded-close',
  },
  {
    isSupersededUnsettled: false,
    isSettled: false,
    closedByClient: false,
    autoReconnect: undefined,
    action: 'fail-unsettled-attempt',
  },
  {
    isSupersededUnsettled: false,
    isSettled: true,
    closedByClient: false,
    autoReconnect: true,
    action: 'record-disconnect-and-reconnect',
  },
  {
    isSupersededUnsettled: false,
    isSettled: true,
    closedByClient: false,
    autoReconnect: false,
    action: 'record-disconnect-and-release',
  },
  {
    isSupersededUnsettled: false,
    isSettled: undefined,
    closedByClient: true,
    autoReconnect: undefined,
    action: 'emit-client-closed',
  },]);
export interface TraversalStandardCloseInput {
  readonly isAdvanced: boolean;
  readonly isSettled: boolean;
  readonly closedByClient: boolean;
  readonly autoReconnect: boolean;
}
export const TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS: CompositeChip<
  typeof TRAVERSAL_STANDARD_CLOSE_TABLE,
  TraversalStandardCloseInput,
  TraversalStandardCloseAction
> = bindTypedChips(
  'traversal.standard_close_route.chips',
  'standard_backend_close_context',
  'standard_backend_close_action',
  [
    chip<
      typeof TRAVERSAL_STANDARD_CLOSE_TABLE,
      TraversalStandardCloseInput,
      {
        readonly isSupersededUnsettled: boolean;
        readonly isSettled: boolean;
        readonly closedByClient: boolean;
        readonly autoReconnect: boolean;
      }
    >(
      'normalize_standard_close_state',
      'standard_backend_close_context',
      'normalized_standard_close_state',
      'Pure',
      (_ctx, input) => ({
        isSupersededUnsettled: input.isAdvanced && !input.isSettled,
        isSettled: input.isSettled,
        closedByClient: input.closedByClient,
        autoReconnect: input.autoReconnect,
      }),
    ),
    chip<
      typeof TRAVERSAL_STANDARD_CLOSE_TABLE,
      {
        readonly isSupersededUnsettled: boolean;
        readonly isSettled: boolean;
        readonly closedByClient: boolean;
        readonly autoReconnect: boolean;
      },
      TraversalStandardCloseAction
    >(
      'decide_standard_close_action',
      'normalized_standard_close_state',
      'standard_backend_close_action',
      'Pure',
      (table, state) =>
        l0TableDecide(table, {
          isSupersededUnsettled: state.isSupersededUnsettled,
          isSettled: state.isSettled,
          closedByClient: state.closedByClient,
          autoReconnect: state.autoReconnect,
        }).action,
    ),
  ],
);
// 4. Traversal Bound-Initial Failure Fallback (@table:decisions + CompositeChip)
export type TraversalInitialFailureFallbackAction =
  | 'advance-to-fallback'
  | 'advance-past-unauthenticated-direct-ws'
  | 'terminate-initial-transaction';
export type TraversalInitialFailureFallbackRow = {
  readonly failureAction: 'advance' | 'terminate';
  readonly isAuthTermination: boolean | undefined;
  readonly canFallbackPastDirectWsAuth: boolean | undefined;
  readonly action: TraversalInitialFailureFallbackAction;
  readonly recordAuthFailure: boolean;
};
// @table:decisions module=traversal_socket_chips object=TraversalInitialFailureFallback
export const TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE: readonly TraversalInitialFailureFallbackRow[] = Object.freeze([
  {
    failureAction: 'advance',
    isAuthTermination: undefined,
    canFallbackPastDirectWsAuth: undefined,
    action: 'advance-to-fallback',
    recordAuthFailure: false,
  },
  {
    failureAction: 'terminate',
    isAuthTermination: true,
    canFallbackPastDirectWsAuth: true,
    action: 'advance-past-unauthenticated-direct-ws',
    recordAuthFailure: true,
  },
  {
    failureAction: 'terminate',
    isAuthTermination: true,
    canFallbackPastDirectWsAuth: false,
    action: 'terminate-initial-transaction',
    recordAuthFailure: true,
  },
  {
    failureAction: 'terminate',
    isAuthTermination: false,
    canFallbackPastDirectWsAuth: undefined,
    action: 'terminate-initial-transaction',
    recordAuthFailure: false,
  },]);
export interface TraversalInitialFailureFallbackInput {
  readonly candidateKind: TraversalPlanCandidate['kind'];
  readonly candidateUrl: string;
  readonly failureAction: 'advance' | 'terminate';
  readonly failureCategory?: string;
  readonly hasRtcCandidateInPlan: boolean;
}
export interface TraversalInitialFailureFallbackOutput {
  readonly action: TraversalInitialFailureFallbackAction;
  readonly recordAuthFailure: boolean;
}
function hasNonEmptyTokenQueryParam(rawUrl: string): boolean {
  try {
    return Boolean(new URL(rawUrl).searchParams.get('token')?.trim());
  } catch {
    return false;
  }
}
export const TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS: CompositeChip<
  typeof TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
  TraversalInitialFailureFallbackInput,
  TraversalInitialFailureFallbackOutput
> = bindTypedChips(
  'traversal.initial_failure_fallback.chips',
  'initial_attempt_failure_context',
  'initial_attempt_failure_settlement',
  [
    chip<
      typeof TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
      TraversalInitialFailureFallbackInput,
      {
        readonly failureAction: 'advance' | 'terminate';
        readonly isAuthTermination: boolean;
        readonly canFallbackPastDirectWsAuth: boolean;
      }
    >(
      'inspect_direct_ws_unauthenticated_rtc_escape',
      'initial_attempt_failure_context',
      'inspected_initial_failure_facts',
      'Pure',
      (_ctx, input) => {
        const isAuthTermination =
          input.failureAction === 'terminate' && input.failureCategory === 'auth';
        const canFallbackPastDirectWsAuth =
          input.candidateKind === 'ws'
          && isAuthTermination
          && !hasNonEmptyTokenQueryParam(input.candidateUrl)
          && input.hasRtcCandidateInPlan;
        return {
          failureAction: input.failureAction,
          isAuthTermination,
          canFallbackPastDirectWsAuth,
        };
      },
    ),
    chip<
      typeof TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
      {
        readonly failureAction: 'advance' | 'terminate';
        readonly isAuthTermination: boolean;
        readonly canFallbackPastDirectWsAuth: boolean;
      },
      TraversalInitialFailureFallbackOutput
    >(
      'decide_initial_failure_settlement',
      'inspected_initial_failure_facts',
      'initial_attempt_failure_settlement',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          failureAction: facts.failureAction,
          isAuthTermination: facts.isAuthTermination,
          canFallbackPastDirectWsAuth: facts.canFallbackPastDirectWsAuth,
        });
        return {
          action: row.action,
          recordAuthFailure: row.recordAuthFailure,
        };
      },
    ),
  ],
);
export interface TraversalInitialControlGateRow {
  readonly eligibleActiveAttempt: boolean;
  readonly satisfiesOpenRequirement: boolean | undefined;
  readonly allowed: boolean;
}
// @table:decisions module=traversal_socket_chips object=TraversalInitialAttemptControlPolicy
export const TRAVERSAL_INITIAL_CONTROL_GATE_TABLE: readonly TraversalInitialControlGateRow[] = Object.freeze([
  { eligibleActiveAttempt: false, satisfiesOpenRequirement: undefined, allowed: false },
  { eligibleActiveAttempt: true, satisfiesOpenRequirement: false, allowed: false },
  { eligibleActiveAttempt: true, satisfiesOpenRequirement: true, allowed: true },
]);
export interface TraversalInitialControlGateInput {
  readonly transactionState: 'active' | 'committed' | 'closed';
  readonly closedByClient: boolean;
  readonly currentAttemptId: number | null;
  readonly requestedAttemptId: number;
  readonly settled: boolean;
  readonly advanced: boolean;
  readonly opened: boolean;
  readonly requireOpened: boolean;
}
export const TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS: CompositeChip<readonly TraversalInitialControlGateRow[], TraversalInitialControlGateInput, boolean> =
  bindTypedChips('traversal.initial_control_gate.chips', 'initial_control_facts', 'initial_control_allowed', [
    chip('classify_initial_control_gate', 'initial_control_facts', 'classified_initial_control', 'Pure',
      (_t: readonly TraversalInitialControlGateRow[], h: TraversalInitialControlGateInput) => ({
        eligibleActiveAttempt: h.transactionState === 'active' && !h.closedByClient && h.currentAttemptId !== null && h.currentAttemptId === h.requestedAttemptId && !h.settled && !h.advanced,
        satisfiesOpenRequirement: !h.requireOpened || h.opened,
      })),
    chip('decide_initial_control_gate', 'classified_initial_control', 'initial_control_allowed', 'Pure',
      (table: readonly TraversalInitialControlGateRow[], f: { eligibleActiveAttempt: boolean; satisfiesOpenRequirement: boolean }): boolean =>
        l0TableDecide(table, {
          eligibleActiveAttempt: f.eligibleActiveAttempt,
          satisfiesOpenRequirement: f.satisfiesOpenRequirement,
        }).allowed),
  ]);

// 6. Traversal Standard Message Route (@table:decisions + CompositeChip)
export type TraversalStandardMessageAction =
  | 'ignore'
  | 'fail-invalid-race-ready'
  | 'promote-race-winner-and-forward'
  | 'forward';

export interface TraversalStandardMessageRouteRow {
  readonly isInactive: boolean;
  readonly awaitingRaceReady: boolean | undefined;
  readonly isValidMuxReadyForStandby: boolean | undefined;
  readonly blockedByOpenConfirmation: boolean | undefined;
  readonly action: TraversalStandardMessageAction;
}

// @table:decisions module=traversal_socket_chips object=TraversalStandardMessageRoute
export const TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE: readonly TraversalStandardMessageRouteRow[] =
  Object.freeze([
    {
      isInactive: true,
      awaitingRaceReady: undefined,
      isValidMuxReadyForStandby: undefined,
      blockedByOpenConfirmation: undefined,
      action: 'ignore',
    },
    {
      isInactive: false,
      awaitingRaceReady: true,
      isValidMuxReadyForStandby: false,
      blockedByOpenConfirmation: undefined,
      action: 'fail-invalid-race-ready',
    },
    {
      isInactive: false,
      awaitingRaceReady: true,
      isValidMuxReadyForStandby: true,
      blockedByOpenConfirmation: undefined,
      action: 'promote-race-winner-and-forward',
    },
    {
      isInactive: false,
      awaitingRaceReady: false,
      isValidMuxReadyForStandby: undefined,
      blockedByOpenConfirmation: true,
      action: 'ignore',
    },
    {
      isInactive: false,
      awaitingRaceReady: false,
      isValidMuxReadyForStandby: undefined,
      blockedByOpenConfirmation: false,
      action: 'forward',
    },
  ]);

export interface TraversalStandardMessageRouteInput {
  readonly isAdvanced: boolean;
  readonly isSettled: boolean;
  readonly closedByClient: boolean;
  readonly hasRaceHello: boolean;
  readonly isValidMuxReadyForStandby: boolean;
  readonly requireOpenConfirmation: boolean;
  readonly isProvisionalAttempt: boolean;
}

export const TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS: CompositeChip<
  typeof TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
  TraversalStandardMessageRouteInput,
  TraversalStandardMessageAction
> = bindTypedChips(
  'traversal.standard_message_route.chips',
  'standard_backend_message_context',
  'standard_backend_message_action',
  [
    chip<
      typeof TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
      TraversalStandardMessageRouteInput,
      {
        readonly isInactive: boolean;
        readonly awaitingRaceReady: boolean;
        readonly isValidMuxReadyForStandby: boolean;
        readonly blockedByOpenConfirmation: boolean;
      }
    >(
      'classify_standard_message_facts',
      'standard_backend_message_context',
      'classified_standard_message_facts',
      'Pure',
      (_table, input) => ({
        isInactive: (input.isAdvanced && !input.isSettled) || input.closedByClient,
        awaitingRaceReady: input.hasRaceHello && !input.isSettled,
        isValidMuxReadyForStandby: input.isValidMuxReadyForStandby,
        blockedByOpenConfirmation:
          input.requireOpenConfirmation && !input.isSettled && !input.isProvisionalAttempt,
      }),
    ),
    chip<
      typeof TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
      {
        readonly isInactive: boolean;
        readonly awaitingRaceReady: boolean;
        readonly isValidMuxReadyForStandby: boolean;
        readonly blockedByOpenConfirmation: boolean;
      },
      TraversalStandardMessageAction
    >(
      'decide_standard_message_action',
      'classified_standard_message_facts',
      'standard_backend_message_action',
      'Pure',
      (table, facts) =>
        l0TableDecide(table, {
          isInactive: facts.isInactive,
          awaitingRaceReady: facts.awaitingRaceReady,
          isValidMuxReadyForStandby: facts.isValidMuxReadyForStandby,
          blockedByOpenConfirmation: facts.blockedByOpenConfirmation,
        }).action,
    ),
  ],
);

// 7. Traversal Standby & Race Control Gate (@table:decisions + CompositeChip)
export type TraversalStandbyControlOp =
  | 'race-mux-hello'
  | 'probe-standby-paths'
  | 'start-standby-monitor';

export interface TraversalStandbyControlGateRow {
  readonly op: TraversalStandbyControlOp;
  readonly hasStandbyHostId: boolean;
  readonly hasPendingSettle: boolean | undefined;
  readonly isStageOpen: boolean | undefined;
  readonly closedByClient: boolean | undefined;
  readonly hasStandbyRoutes: boolean | undefined;
  readonly allowed: boolean;
}

// @table:decisions module=traversal_socket_chips object=TraversalStandbyControlGate
export const TRAVERSAL_STANDBY_CONTROL_GATE_TABLE: readonly TraversalStandbyControlGateRow[] =
  Object.freeze([
    { op: 'race-mux-hello', hasStandbyHostId: false, hasPendingSettle: undefined, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'race-mux-hello', hasStandbyHostId: true, hasPendingSettle: false, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'race-mux-hello', hasStandbyHostId: true, hasPendingSettle: true, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: true },
    { op: 'probe-standby-paths', hasStandbyHostId: false, hasPendingSettle: undefined, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'probe-standby-paths', hasStandbyHostId: true, hasPendingSettle: undefined, isStageOpen: false, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'probe-standby-paths', hasStandbyHostId: true, hasPendingSettle: undefined, isStageOpen: true, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: true },
    { op: 'start-standby-monitor', hasStandbyHostId: false, hasPendingSettle: undefined, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'start-standby-monitor', hasStandbyHostId: true, hasPendingSettle: false, isStageOpen: undefined, closedByClient: undefined, hasStandbyRoutes: undefined, allowed: false },
    { op: 'start-standby-monitor', hasStandbyHostId: true, hasPendingSettle: true, isStageOpen: undefined, closedByClient: true, hasStandbyRoutes: undefined, allowed: false },
    { op: 'start-standby-monitor', hasStandbyHostId: true, hasPendingSettle: true, isStageOpen: false, closedByClient: false, hasStandbyRoutes: undefined, allowed: false },
    { op: 'start-standby-monitor', hasStandbyHostId: true, hasPendingSettle: true, isStageOpen: true, closedByClient: false, hasStandbyRoutes: false, allowed: false },
    { op: 'start-standby-monitor', hasStandbyHostId: true, hasPendingSettle: true, isStageOpen: true, closedByClient: false, hasStandbyRoutes: true, allowed: true },
  ]);

export interface TraversalStandbyControlGateInput {
  readonly op: TraversalStandbyControlOp;
  readonly hasStandbyHostId: boolean;
  readonly hasPendingSettle: boolean;
  readonly isStageOpen: boolean;
  readonly closedByClient: boolean;
  readonly hasStandbyRoutes: boolean;
}

export const TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS: CompositeChip<
  typeof TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
  TraversalStandbyControlGateInput,
  boolean
> = bindTypedChips(
  'traversal.standby_control_gate.chips',
  'standby_control_facts',
  'standby_control_allowed',
  [
    chip<
      typeof TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
      TraversalStandbyControlGateInput,
      TraversalStandbyControlGateInput
    >(
      'normalize_standby_control_facts',
      'standby_control_facts',
      'normalized_standby_control_facts',
      'Pure',
      (_table, input) => input,
    ),
    chip<
      typeof TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
      TraversalStandbyControlGateInput,
      boolean
    >(
      'decide_standby_control_gate',
      'normalized_standby_control_facts',
      'standby_control_allowed',
      'Pure',
      (table, facts) =>
        l0TableDecide(table, {
          op: facts.op,
          hasStandbyHostId: facts.hasStandbyHostId,
          hasPendingSettle: facts.hasPendingSettle,
          isStageOpen: facts.isStageOpen,
          closedByClient: facts.closedByClient,
          hasStandbyRoutes: facts.hasStandbyRoutes,
        }).allowed,
    ),
  ],
);

// 8. Traversal Race Fallback Flush & Confirmation Promotion Gate (@table:decisions + CompositeChip)
export type TraversalRaceFallbackPhase =
  | 'flush-batch'
  | 'flush-item'
  | 'confirm-timeout-fail'
  | 'confirm-timeout-promote';

export type TraversalRaceFallbackAction =
  | 'skip'
  | 'send-race-hello'
  | 'fail-timed-out-provisional'
  | 'promote-fallback';

export interface TraversalRaceFallbackGateRow {
  readonly phase: TraversalRaceFallbackPhase;
  readonly eligible: boolean;
  readonly action: TraversalRaceFallbackAction;
}

// @table:decisions module=traversal_socket_chips object=TraversalRaceFallbackGate
export const TRAVERSAL_RACE_FALLBACK_GATE_TABLE: readonly TraversalRaceFallbackGateRow[] =
  Object.freeze([
    { phase: 'flush-batch', eligible: false, action: 'skip' },
    { phase: 'flush-batch', eligible: true, action: 'send-race-hello' },
    { phase: 'flush-item', eligible: false, action: 'skip' },
    { phase: 'flush-item', eligible: true, action: 'send-race-hello' },
    { phase: 'confirm-timeout-fail', eligible: false, action: 'skip' },
    { phase: 'confirm-timeout-fail', eligible: true, action: 'fail-timed-out-provisional' },
    { phase: 'confirm-timeout-promote', eligible: false, action: 'skip' },
    { phase: 'confirm-timeout-promote', eligible: true, action: 'promote-fallback' },
  ]);

export interface TraversalRaceFallbackGateInput {
  readonly phase: TraversalRaceFallbackPhase;
  readonly hasRaceHello: boolean;
  readonly winnerSettled: boolean;
  readonly closedByClient: boolean;
  readonly hasAttempt: boolean;
  readonly attemptSettled: boolean;
  readonly attemptAdvanced: boolean;
}

export const TRAVERSAL_RACE_FALLBACK_GATE_CHIPS: CompositeChip<
  typeof TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
  TraversalRaceFallbackGateInput,
  TraversalRaceFallbackAction
> = bindTypedChips(
  'traversal.race_fallback_gate.chips',
  'race_fallback_context',
  'race_fallback_action',
  [
    chip<
      typeof TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
      TraversalRaceFallbackGateInput,
      { readonly phase: TraversalRaceFallbackPhase; readonly eligible: boolean }
    >(
      'classify_race_fallback_eligibility',
      'race_fallback_context',
      'classified_race_fallback_eligibility',
      'Pure',
      (_table, input) => {
        const eligible =
          input.phase === 'flush-batch'
            ? input.hasRaceHello && !input.winnerSettled && !input.closedByClient
            : input.hasAttempt
              && !input.attemptSettled
              && !input.attemptAdvanced
              && !input.closedByClient;
        return { phase: input.phase, eligible };
      },
    ),
    chip<
      typeof TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
      { readonly phase: TraversalRaceFallbackPhase; readonly eligible: boolean },
      TraversalRaceFallbackAction
    >(
      'decide_race_fallback_action',
      'classified_race_fallback_eligibility',
      'race_fallback_action',
      'Pure',
      (table, facts) =>
        l0TableDecide(table, {
          phase: facts.phase,
          eligible: facts.eligible,
        }).action,
    ),
  ],
);

// 9. Traversal Initial Attempt Lifecycle Event Route (@table:decisions + CompositeChip)
export type TraversalInitialEventKind =
  | 'onopen'
  | 'onmessage'
  | 'onfailure'
  | 'onclose'
  | 'onpath';

export type TraversalInitialEventAction =
  | 'ignore'
  | 'enqueue-fallback'
  | 'promote-attempt'
  | 'forward-message'
  | 'settle-committed-failure'
  | 'settle-failure'
  | 'record-path'
  | 'record-and-apply-path';

export interface TraversalInitialEventRouteRow {
  readonly eventKind: TraversalInitialEventKind;
  readonly isCommitted: boolean | undefined;
  readonly isBlocked: boolean | undefined;
  readonly hasCurrent: boolean | undefined;
  readonly isCurrent: boolean | undefined;
  readonly action: TraversalInitialEventAction;
}

// @table:decisions module=traversal_socket_chips object=TraversalInitialEventRoute
export const TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE: readonly TraversalInitialEventRouteRow[] =
  Object.freeze([
    { eventKind: 'onopen', isCommitted: undefined, isBlocked: true, hasCurrent: undefined, isCurrent: undefined, action: 'ignore' },
    { eventKind: 'onopen', isCommitted: undefined, isBlocked: false, hasCurrent: true, isCurrent: undefined, action: 'enqueue-fallback' },
    { eventKind: 'onopen', isCommitted: undefined, isBlocked: false, hasCurrent: false, isCurrent: undefined, action: 'promote-attempt' },
    { eventKind: 'onmessage', isCommitted: undefined, isBlocked: true, hasCurrent: undefined, isCurrent: undefined, action: 'ignore' },
    { eventKind: 'onmessage', isCommitted: undefined, isBlocked: false, hasCurrent: undefined, isCurrent: undefined, action: 'forward-message' },
    { eventKind: 'onfailure', isCommitted: true, isBlocked: undefined, hasCurrent: undefined, isCurrent: undefined, action: 'settle-committed-failure' },
    { eventKind: 'onfailure', isCommitted: false, isBlocked: undefined, hasCurrent: undefined, isCurrent: undefined, action: 'settle-failure' },
    { eventKind: 'onclose', isCommitted: true, isBlocked: undefined, hasCurrent: undefined, isCurrent: undefined, action: 'settle-committed-failure' },
    { eventKind: 'onclose', isCommitted: false, isBlocked: true, hasCurrent: undefined, isCurrent: undefined, action: 'ignore' },
    { eventKind: 'onclose', isCommitted: false, isBlocked: false, hasCurrent: undefined, isCurrent: undefined, action: 'settle-failure' },
    { eventKind: 'onpath', isCommitted: undefined, isBlocked: true, hasCurrent: undefined, isCurrent: undefined, action: 'ignore' },
    { eventKind: 'onpath', isCommitted: undefined, isBlocked: false, hasCurrent: undefined, isCurrent: false, action: 'record-path' },
    { eventKind: 'onpath', isCommitted: undefined, isBlocked: false, hasCurrent: undefined, isCurrent: true, action: 'record-and-apply-path' },
  ]);

export interface TraversalInitialEventRouteInput {
  readonly eventKind: TraversalInitialEventKind;
  readonly transactionState: 'active' | 'committed' | 'closed';
  readonly closedByClient: boolean;
  readonly hasCurrent: boolean;
  readonly isCurrent: boolean;
  readonly settled: boolean;
  readonly advanced: boolean;
  readonly invalidated: boolean;
}

export const TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS: CompositeChip<
  typeof TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
  TraversalInitialEventRouteInput,
  TraversalInitialEventAction
> = bindTypedChips(
  'traversal.initial_event_route.chips',
  'initial_attempt_event_context',
  'initial_attempt_event_action',
  [
    chip<
      typeof TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
      TraversalInitialEventRouteInput,
      {
        readonly eventKind: TraversalInitialEventKind;
        readonly isCommitted: boolean;
        readonly isBlocked: boolean;
        readonly hasCurrent: boolean;
        readonly isCurrent: boolean;
      }
    >(
      'classify_initial_event_generation_guard',
      'initial_attempt_event_context',
      'classified_initial_event_facts',
      'Pure',
      (_table, input) => {
        const isCommitted = input.transactionState === 'committed';
        const isClosed = input.transactionState === 'closed';
        const isBlocked =
          input.eventKind === 'onopen'
            ? isClosed || input.closedByClient
            : input.eventKind === 'onmessage'
              ? isClosed || !input.isCurrent || input.advanced
              : input.eventKind === 'onclose'
                ? isClosed || input.settled || input.advanced
                : input.eventKind === 'onpath'
                  ? isClosed || input.closedByClient || input.invalidated || input.advanced
                  : false;
        return {
          eventKind: input.eventKind,
          isCommitted,
          isBlocked,
          hasCurrent: input.hasCurrent,
          isCurrent: input.isCurrent,
        };
      },
    ),
    chip<
      typeof TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
      {
        readonly eventKind: TraversalInitialEventKind;
        readonly isCommitted: boolean;
        readonly isBlocked: boolean;
        readonly hasCurrent: boolean;
        readonly isCurrent: boolean;
      },
      TraversalInitialEventAction
    >(
      'decide_initial_event_action',
      'classified_initial_event_facts',
      'initial_attempt_event_action',
      'Pure',
      (table, facts) =>
        l0TableDecide(table, {
          eventKind: facts.eventKind,
          isCommitted: facts.isCommitted,
          isBlocked: facts.isBlocked,
          hasCurrent: facts.hasCurrent,
          isCurrent: facts.isCurrent,
        }).action,
    ),
  ],
);
