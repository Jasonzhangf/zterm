import { bindTypedChips, chip, type CompositeChip } from '../../fsm/chips';
import { decideRow } from '../../fsm/table-engine';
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
        action: decideRow(table,
          (row) =>
            row.hasNonEmptyBatch === assembled.hasNonEmptyBatch
            && row.boundInitial === assembled.boundInitial,
        ).action,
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
        decideRow(table,
          (row) =>
            row.isAttemptInactive === state.isAttemptInactive
            && (row.hasRaceHello === undefined || row.hasRaceHello === state.hasRaceHello)
            && (
              row.requireOpenConfirmation === undefined
              || row.requireOpenConfirmation === state.requireOpenConfirmation
            )
            && (
              row.hasPendingSettle === undefined
              || row.hasPendingSettle === state.hasPendingSettle
            ),
        ).action,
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
        decideRow(table,
          (row) =>
            row.isSupersededUnsettled === state.isSupersededUnsettled
            && (row.isSettled === undefined || row.isSettled === state.isSettled)
            && (
              row.closedByClient === undefined
              || row.closedByClient === state.closedByClient
            )
            && (
              row.autoReconnect === undefined
              || row.autoReconnect === state.autoReconnect
            ),
        ).action,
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
        const row = decideRow(table,
          (candidate) =>
            candidate.failureAction === facts.failureAction
            && (
              candidate.isAuthTermination === undefined
              || candidate.isAuthTermination === facts.isAuthTermination
            )
            && (
              candidate.canFallbackPastDirectWsAuth === undefined
              || candidate.canFallbackPastDirectWsAuth === facts.canFallbackPastDirectWsAuth
            ),
        );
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
        decideRow(table, (r) => r.eligibleActiveAttempt === f.eligibleActiveAttempt && (r.satisfiesOpenRequirement === undefined || r.satisfiesOpenRequirement === f.satisfiesOpenRequirement)).allowed),
  ]);
