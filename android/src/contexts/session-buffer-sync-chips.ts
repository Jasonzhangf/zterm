// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
import type {
  SessionBufferState,
  TerminalVisibleRange,
} from '../lib/types';
import type { SessionDaemonHeadView } from './session-visible-range-helpers';
import {
  buildSessionBufferSyncRequestPayload,
  type SessionBufferHeadState,
} from './session-buffer-planner-helpers';

type SessionBufferSyncRequestPlan = ReturnType<typeof buildSessionBufferSyncRequestPayload>;
import type {
  SessionPullPurpose,
  SessionPullState,
} from '../lib/session-pull-state-helpers';

// ---------------------------------------------------------------------------
// 1. Buffer Head Pull Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type BufferHeadPullAction =
  | 'passive-unchanged-skip'
  | 'passive-bootstrap'
  | 'active-bootstrap'
  | 'no-visible-skip'
  | 'tail-refresh'
  | 'reading-repair'
  | 'idle';

export type BufferHeadPullPolicyRow = {
  readonly hasVisibleRange: boolean;
  readonly eligibleBootstrap: boolean | undefined;
  readonly isPassiveLiveSession: boolean | undefined;
  readonly passiveHeadUnchanged: boolean | undefined;
  readonly needsTailRefresh: boolean | undefined;
  readonly needsReadingRepair: boolean | undefined;
  readonly action: BufferHeadPullAction;
};

// @table:decisions module=session_buffer_sync_chips object=BufferHeadPullPolicy
export const BUFFER_HEAD_PULL_POLICY_TABLE: readonly BufferHeadPullPolicyRow[] = Object.freeze([
  {
    hasVisibleRange: false,
    eligibleBootstrap: true,
    isPassiveLiveSession: true,
    passiveHeadUnchanged: true,
    needsTailRefresh: undefined,
    needsReadingRepair: undefined,
    action: 'passive-unchanged-skip',
  },
  {
    hasVisibleRange: false,
    eligibleBootstrap: true,
    isPassiveLiveSession: true,
    passiveHeadUnchanged: false,
    needsTailRefresh: undefined,
    needsReadingRepair: undefined,
    action: 'passive-bootstrap',
  },
  {
    hasVisibleRange: false,
    eligibleBootstrap: true,
    isPassiveLiveSession: false,
    passiveHeadUnchanged: undefined,
    needsTailRefresh: undefined,
    needsReadingRepair: undefined,
    action: 'active-bootstrap',
  },
  {
    hasVisibleRange: false,
    eligibleBootstrap: false,
    isPassiveLiveSession: undefined,
    passiveHeadUnchanged: undefined,
    needsTailRefresh: undefined,
    needsReadingRepair: undefined,
    action: 'no-visible-skip',
  },
  {
    hasVisibleRange: true,
    eligibleBootstrap: undefined,
    isPassiveLiveSession: undefined,
    passiveHeadUnchanged: undefined,
    needsTailRefresh: true,
    needsReadingRepair: undefined,
    action: 'tail-refresh',
  },
  {
    hasVisibleRange: true,
    eligibleBootstrap: undefined,
    isPassiveLiveSession: undefined,
    passiveHeadUnchanged: undefined,
    needsTailRefresh: false,
    needsReadingRepair: true,
    action: 'reading-repair',
  },
  {
    hasVisibleRange: true,
    eligibleBootstrap: undefined,
    isPassiveLiveSession: undefined,
    passiveHeadUnchanged: undefined,
    needsTailRefresh: false,
    needsReadingRepair: false,
    action: 'idle',
  },]);

export interface BufferHeadPullChipInput {
  readonly latestRevision: number;
  readonly latestEndIndex: number;
  readonly localRevision: number;
  readonly localEndIndex: number;
  readonly plannerBuffer: SessionBufferState;
  readonly visibleRange: TerminalVisibleRange | null;
  readonly liveHead: SessionBufferHeadState | null;
  readonly demandHead: SessionDaemonHeadView;
  readonly isActiveSession: boolean;
  readonly isLiveSession: boolean;
  readonly revisionResetDetected: boolean;
  readonly localWindowInvalid: boolean;
  readonly pendingResumeTailRefresh: boolean;
}

export interface BufferHeadPullChipOutput {
  readonly action: BufferHeadPullAction;
  readonly isPassiveLiveSession: boolean;
  readonly viewportRows: number;
  readonly bootstrapRows: number;
  readonly requestStartIndex: number;
  readonly requestEndIndex: number;
  readonly tailRefreshReason: string;
}



export const BUFFER_HEAD_PULL_PLAN_CHIPS: WasmSessionChip<typeof BUFFER_HEAD_PULL_POLICY_TABLE, BufferHeadPullChipInput, BufferHeadPullChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof BUFFER_HEAD_PULL_POLICY_TABLE; input: BufferHeadPullChipInput }, BufferHeadPullChipOutput>('android_session_buffer_head_pull_plan', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 2. Buffer Pull Suppression Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type BufferPullSuppressionDecision =
  | 'expire-and-drop-covered'
  | 'expire-and-skip-redundant'
  | 'expire-and-dispatch'
  | 'drop-in-flight-duplicate'
  | 'supersede-and-skip-redundant'
  | 'supersede-and-dispatch'
  | 'skip-redundant-tail'
  | 'dispatch';

export type BufferPullSuppressionRow = {
  readonly hasInFlightPull: boolean;
  readonly pullExpired: boolean | undefined;
  readonly staleSettledByCoverage: boolean | undefined;
  readonly inFlightDuplicate: boolean | undefined;
  readonly suppressAfterInFlight: boolean;
  readonly decision: BufferPullSuppressionDecision;
};

// @table:decisions module=session_buffer_sync_chips object=BufferPullSuppressionPolicy
export const BUFFER_PULL_SUPPRESSION_TABLE: readonly BufferPullSuppressionRow[] = Object.freeze([
  {
    hasInFlightPull: true,
    pullExpired: true,
    staleSettledByCoverage: true,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: false,
    decision: 'expire-and-drop-covered',
  },
  {
    hasInFlightPull: true,
    pullExpired: true,
    staleSettledByCoverage: true,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: true,
    decision: 'expire-and-drop-covered',
  },
  {
    hasInFlightPull: true,
    pullExpired: true,
    staleSettledByCoverage: false,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: true,
    decision: 'expire-and-skip-redundant',
  },
  {
    hasInFlightPull: true,
    pullExpired: true,
    staleSettledByCoverage: false,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: false,
    decision: 'expire-and-dispatch',
  },
  {
    hasInFlightPull: true,
    pullExpired: false,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: true,
    suppressAfterInFlight: false,
    decision: 'drop-in-flight-duplicate',
  },
  {
    hasInFlightPull: true,
    pullExpired: false,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: true,
    suppressAfterInFlight: true,
    decision: 'drop-in-flight-duplicate',
  },
  {
    hasInFlightPull: true,
    pullExpired: false,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: false,
    suppressAfterInFlight: true,
    decision: 'supersede-and-skip-redundant',
  },
  {
    hasInFlightPull: true,
    pullExpired: false,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: false,
    suppressAfterInFlight: false,
    decision: 'supersede-and-dispatch',
  },
  {
    hasInFlightPull: false,
    pullExpired: undefined,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: true,
    decision: 'skip-redundant-tail',
  },
  {
    hasInFlightPull: false,
    pullExpired: undefined,
    staleSettledByCoverage: undefined,
    inFlightDuplicate: undefined,
    suppressAfterInFlight: false,
    decision: 'dispatch',
  },]);

export interface BufferPullSuppressionChipInput {
  readonly inFlightPull: SessionPullState | null;
  readonly nowMs: number;
  readonly pullRequestStaleMs: number;
  readonly requestPurpose: SessionPullPurpose;
  readonly payload: SessionBufferSyncRequestPlan;
  readonly effectiveHead: SessionDaemonHeadView;
  readonly hasLiveHeadEndIndex: boolean;
  readonly revisionResetRequest: boolean;
  readonly hasExplicitOverride: boolean;
  readonly invalidLocalWindow: boolean;
  readonly sameEndRefreshMode: 'auto' | 'visible-window';
}

export interface BufferPullSuppressionChipOutput {
  readonly decision: BufferPullSuppressionDecision;
  readonly pullAgeMs: number;
  readonly payloadRequestStart: number;
  readonly payloadRequestEnd: number;
  readonly payloadLocalStart: number;
  readonly payloadLocalEnd: number;
  readonly payloadKnownRevision: number;
  readonly payloadHeadRevision: number;
  readonly payloadWindowEmpty: boolean;
  readonly payloadWindowCoveredByLocal: boolean;
  readonly expireStalePull: boolean;
  readonly supersedeInFlightPull: boolean;
  readonly logSkipCoveredWindow: boolean;
  readonly shouldDispatch: boolean;
}

export const BUFFER_PULL_SUPPRESSION_GATE_CHIPS: WasmSessionChip<typeof BUFFER_PULL_SUPPRESSION_TABLE, BufferPullSuppressionChipInput, BufferPullSuppressionChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof BUFFER_PULL_SUPPRESSION_TABLE; input: BufferPullSuppressionChipInput }, BufferPullSuppressionChipOutput>('android_session_buffer_pull_suppression', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 3. Buffer Sync Epoch Gate & Post-Apply Follow-up (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type BufferSyncEpochGateKind =
  | 'wait-reset-nonempty'
  | 'drop-stale-lower'
  | 'drop-stale-same'
  | 'retry-sparse-gap'
  | 'apply-requested-overwrite'
  | 'apply-normal';

export type BufferSyncEpochGateRow = {
  readonly waitResetNonEmpty: boolean;
  readonly staleLowerRevision: boolean | undefined;
  readonly unrequestedSameRevisionConflict: boolean | undefined;
  readonly revisionGapSparseWindow: boolean | undefined;
  readonly requestedSameRevisionOverwrite: boolean | undefined;
  readonly gate: BufferSyncEpochGateKind;
};

// @table:decisions module=session_buffer_sync_chips object=BufferSyncEpochGate
export const BUFFER_SYNC_EPOCH_GATE_TABLE: readonly BufferSyncEpochGateRow[] = Object.freeze([
  {
    waitResetNonEmpty: true,
    staleLowerRevision: undefined,
    unrequestedSameRevisionConflict: undefined,
    revisionGapSparseWindow: undefined,
    requestedSameRevisionOverwrite: undefined,
    gate: 'wait-reset-nonempty',
  },
  {
    waitResetNonEmpty: false,
    staleLowerRevision: true,
    unrequestedSameRevisionConflict: undefined,
    revisionGapSparseWindow: undefined,
    requestedSameRevisionOverwrite: undefined,
    gate: 'drop-stale-lower',
  },
  {
    waitResetNonEmpty: false,
    staleLowerRevision: false,
    unrequestedSameRevisionConflict: true,
    revisionGapSparseWindow: undefined,
    requestedSameRevisionOverwrite: undefined,
    gate: 'drop-stale-same',
  },
  {
    waitResetNonEmpty: false,
    staleLowerRevision: false,
    unrequestedSameRevisionConflict: false,
    revisionGapSparseWindow: true,
    requestedSameRevisionOverwrite: undefined,
    gate: 'retry-sparse-gap',
  },
  {
    waitResetNonEmpty: false,
    staleLowerRevision: false,
    unrequestedSameRevisionConflict: false,
    revisionGapSparseWindow: false,
    requestedSameRevisionOverwrite: true,
    gate: 'apply-requested-overwrite',
  },
  {
    waitResetNonEmpty: false,
    staleLowerRevision: false,
    unrequestedSameRevisionConflict: false,
    revisionGapSparseWindow: false,
    requestedSameRevisionOverwrite: false,
    gate: 'apply-normal',
  },]);

export interface BufferSyncEpochGateInput {
  readonly hasRevisionResetExpectation: boolean;
  readonly hasLowerRevisionPayload: boolean;
  readonly localLineCount: number;
  readonly incomingLineCount: number;
  readonly incomingStartIndex: number;
  readonly incomingEndIndex: number;
  readonly localRevision: number;
  readonly incomingRevision: number;
  readonly hasSameRevisionOverwrite: boolean;
  readonly pendingSameRevisionRefreshPurpose: SessionPullPurpose | null;
  readonly isSparseWindow: boolean;
}

export const BUFFER_SYNC_EPOCH_GATE_CHIPS: WasmSessionChip<typeof BUFFER_SYNC_EPOCH_GATE_TABLE, BufferSyncEpochGateInput, BufferSyncEpochGateKind> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof BUFFER_SYNC_EPOCH_GATE_TABLE; input: BufferSyncEpochGateInput }, BufferSyncEpochGateKind>('android_session_buffer_sync_epoch_gate', { table, input });
  },
};

export type BufferPostApplyFollowupAction =
  | 'tail-catchup'
  | 'non-gap-dispatched'
  | 'reading-repair-catchup'
  | 'done';

export type BufferPostApplyFollowupRow = {
  readonly needsFollowTailCatchup: boolean;
  readonly dispatchedVisibleNonGapRepair: boolean | undefined;
  readonly needsVisibleRangeRepair: boolean | undefined;
  readonly followup: BufferPostApplyFollowupAction;
};

// @table:decisions module=session_buffer_sync_chips object=BufferPostApplyFollowup
export const BUFFER_POST_APPLY_FOLLOWUP_TABLE: readonly BufferPostApplyFollowupRow[] = Object.freeze([
  {
    needsFollowTailCatchup: true,
    dispatchedVisibleNonGapRepair: undefined,
    needsVisibleRangeRepair: undefined,
    followup: 'tail-catchup',
  },
  {
    needsFollowTailCatchup: false,
    dispatchedVisibleNonGapRepair: true,
    needsVisibleRangeRepair: undefined,
    followup: 'non-gap-dispatched',
  },
  {
    needsFollowTailCatchup: false,
    dispatchedVisibleNonGapRepair: false,
    needsVisibleRangeRepair: true,
    followup: 'reading-repair-catchup',
  },
  {
    needsFollowTailCatchup: false,
    dispatchedVisibleNonGapRepair: false,
    needsVisibleRangeRepair: false,
    followup: 'done',
  },]);

export interface BufferPostApplyFollowupInput {
  readonly needsFollowTailCatchup: boolean;
  readonly dispatchedVisibleNonGapRepair: boolean;
  readonly needsVisibleRangeRepair: boolean;
}

export const BUFFER_POST_APPLY_FOLLOWUP_CHIPS: WasmSessionChip<typeof BUFFER_POST_APPLY_FOLLOWUP_TABLE, BufferPostApplyFollowupInput, BufferPostApplyFollowupAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof BUFFER_POST_APPLY_FOLLOWUP_TABLE; input: BufferPostApplyFollowupInput }, BufferPostApplyFollowupAction>('android_session_buffer_post_apply_followup', { table, input });
  },
};
