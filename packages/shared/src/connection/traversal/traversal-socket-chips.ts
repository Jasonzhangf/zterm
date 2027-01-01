import { TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE, TRAVERSAL_STANDARD_OPEN_TABLE, TRAVERSAL_STANDARD_CLOSE_TABLE, TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE, TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, TRAVERSAL_RACE_FALLBACK_GATE_TABLE, TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE } from './traversal-socket-chips.tables.generated';
// @policy-table
interface WasmChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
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
function toBatchCandidateSummary(candidate: TraversalPlanCandidate) {
  return {
    id: candidate.id,
    path: candidate.path,
    endpoint: candidate.endpoint,
  };
}

export const TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS: WasmChip<
  typeof TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
  TraversalCandidateBatchPlanInput,
  TraversalCandidateBatchPlanOutput
> = {
  run(table, input): TraversalCandidateBatchPlanOutput {
    const selectedSummary = (input.selected !== null && toBatchCandidateSummary(input.selected)) || null;
    const outcome = evalNetworkWasm<{
      table: typeof TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE;
      input: {
        selected: { id?: string; path: TraversalPlanCandidate['path']; endpoint: string } | null;
        diagnostics: readonly TraversalRouteSelectionDiagnosticFact[];
        remainingCandidates: readonly { id?: string; path: TraversalPlanCandidate['path']; endpoint: string }[];
        hasStandbyHostId: boolean;
        boundInitial: boolean;
      };
    }, { action: TraversalCandidateBatchPlanAction; batchIndices: number[] }>(
      'traversal_candidate_batch_plan',
      {
        table,
        input: {
          selected: selectedSummary,
          diagnostics: input.diagnostics,
          remainingCandidates: Array.from(input.remainingCandidates, toBatchCandidateSummary),
          hasStandbyHostId: input.hasStandbyHostId,
          boundInitial: input.boundInitial,
        },
      },
    );
    function pickRemaining(index: number): TraversalPlanCandidate {
      return input.remainingCandidates[index]!;
    }
    return {
      action: outcome.action,
      batch: Array.from(outcome.batchIndices, pickRemaining),
    };
  },
};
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
export interface TraversalStandardOpenInput {
  readonly isAdvanced: boolean;
  readonly closedByClient: boolean;
  readonly hasRaceHello: boolean;
  readonly requireOpenConfirmation: boolean;
  readonly hasPendingSettle: boolean;
}
export const TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS: WasmChip<
  typeof TRAVERSAL_STANDARD_OPEN_TABLE,
  TraversalStandardOpenInput,
  TraversalStandardOpenAction
> = {
  run(table, input): TraversalStandardOpenAction {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_STANDARD_OPEN_TABLE; input: TraversalStandardOpenInput },
      { action: TraversalStandardOpenAction }
    >('traversal_standard_open_route', { table, input }).action;
  },
};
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
export interface TraversalStandardCloseInput {
  readonly isAdvanced: boolean;
  readonly isSettled: boolean;
  readonly closedByClient: boolean;
  readonly autoReconnect: boolean;
}
export const TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS: WasmChip<
  typeof TRAVERSAL_STANDARD_CLOSE_TABLE,
  TraversalStandardCloseInput,
  TraversalStandardCloseAction
> = {
  run(table, input): TraversalStandardCloseAction {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_STANDARD_CLOSE_TABLE; input: TraversalStandardCloseInput },
      { action: TraversalStandardCloseAction }
    >('traversal_standard_close_route', { table, input }).action;
  },
};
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
export const TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS: WasmChip<
  typeof TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
  TraversalInitialFailureFallbackInput,
  TraversalInitialFailureFallbackOutput
> = {
  run(table, input): TraversalInitialFailureFallbackOutput {
    const outcome = evalNetworkWasm<{
      table: typeof TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE;
      input: {
        candidateKind: TraversalInitialFailureFallbackInput['candidateKind'];
        candidateUrl: string;
        failureAction: TraversalInitialFailureFallbackInput['failureAction'];
        failureCategory?: string;
        hasRtcCandidateInPlan: boolean;
        hasNonEmptyTokenQueryParam: boolean;
      };
    }, TraversalInitialFailureFallbackOutput>('traversal_initial_failure_fallback', {
      table,
      input: {
        candidateKind: input.candidateKind,
        candidateUrl: input.candidateUrl,
        failureAction: input.failureAction,
        failureCategory: input.failureCategory,
        hasRtcCandidateInPlan: input.hasRtcCandidateInPlan,
        hasNonEmptyTokenQueryParam: hasNonEmptyTokenQueryParam(input.candidateUrl),
      },
    });
    return {
      action: outcome.action,
      recordAuthFailure: outcome.recordAuthFailure,
    };
  },
};
export interface TraversalInitialControlGateRow {
  readonly eligibleActiveAttempt: boolean;
  readonly satisfiesOpenRequirement: boolean | undefined;
  readonly allowed: boolean;
}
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
export const TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS: WasmChip<readonly TraversalInitialControlGateRow[], TraversalInitialControlGateInput, boolean> = {
  run(table, input): boolean {
    return evalNetworkWasm<
      { table: readonly TraversalInitialControlGateRow[]; input: TraversalInitialControlGateInput },
      { allowed: boolean }
    >('traversal_initial_control_gate', { table, input }).allowed;
  },
};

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


export interface TraversalStandardMessageRouteInput {
  readonly isAdvanced: boolean;
  readonly isSettled: boolean;
  readonly closedByClient: boolean;
  readonly hasRaceHello: boolean;
  readonly isValidMuxReadyForStandby: boolean;
  readonly requireOpenConfirmation: boolean;
  readonly isProvisionalAttempt: boolean;
}

export const TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS: WasmChip<
  typeof TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
  TraversalStandardMessageRouteInput,
  TraversalStandardMessageAction
> = {
  run(table, input): TraversalStandardMessageAction {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE; input: TraversalStandardMessageRouteInput },
      { action: TraversalStandardMessageAction }
    >('traversal_standard_message_route', { table, input }).action;
  },
};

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


export interface TraversalStandbyControlGateInput {
  readonly op: TraversalStandbyControlOp;
  readonly hasStandbyHostId: boolean;
  readonly hasPendingSettle: boolean;
  readonly isStageOpen: boolean;
  readonly closedByClient: boolean;
  readonly hasStandbyRoutes: boolean;
}

export const TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS: WasmChip<
  typeof TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
  TraversalStandbyControlGateInput,
  boolean
> = {
  run(table, input): boolean {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_STANDBY_CONTROL_GATE_TABLE; input: TraversalStandbyControlGateInput },
      { allowed: boolean }
    >('traversal_standby_control_gate', { table, input }).allowed;
  },
};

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


export interface TraversalRaceFallbackGateInput {
  readonly phase: TraversalRaceFallbackPhase;
  readonly hasRaceHello: boolean;
  readonly winnerSettled: boolean;
  readonly closedByClient: boolean;
  readonly hasAttempt: boolean;
  readonly attemptSettled: boolean;
  readonly attemptAdvanced: boolean;
}

export const TRAVERSAL_RACE_FALLBACK_GATE_CHIPS: WasmChip<
  typeof TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
  TraversalRaceFallbackGateInput,
  TraversalRaceFallbackAction
> = {
  run(table, input): TraversalRaceFallbackAction {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_RACE_FALLBACK_GATE_TABLE; input: TraversalRaceFallbackGateInput },
      { action: TraversalRaceFallbackAction }
    >('traversal_race_fallback_gate', { table, input }).action;
  },
};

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

export const TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS: WasmChip<
  typeof TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
  TraversalInitialEventRouteInput,
  TraversalInitialEventAction
> = {
  run(table, input): TraversalInitialEventAction {
    return evalNetworkWasm<
      { table: typeof TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE; input: TraversalInitialEventRouteInput },
      { action: TraversalInitialEventAction }
    >('traversal_initial_event_route', { table, input }).action;
  },
};

export { TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE, TRAVERSAL_STANDARD_OPEN_TABLE, TRAVERSAL_STANDARD_CLOSE_TABLE, TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE, TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, TRAVERSAL_RACE_FALLBACK_GATE_TABLE, TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE };
