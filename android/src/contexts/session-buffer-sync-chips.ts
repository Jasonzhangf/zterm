import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type {
  SessionBufferState,
  TerminalVisibleRange,
} from '../lib/types';
import type { SessionDaemonHeadView } from './session-visible-range-helpers';
import {
  buildSessionBufferSyncRequestPayload,
  shouldPullFollowBuffer,
  shouldPullVisibleRangeBuffer,
  type SessionBufferHeadState,
} from './session-buffer-planner-helpers';

type SessionBufferSyncRequestPlan = ReturnType<typeof buildSessionBufferSyncRequestPayload>;
import {
  doesSessionPullStateCoverRequest,
  doesSessionPullStateMatchExactLocalSnapshot,
  type SessionPullPurpose,
  type SessionPullState,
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

interface EvaluatedBufferHeadStage {
  readonly input: BufferHeadPullChipInput;
  readonly hasVisibleRange: boolean;
  readonly eligibleBootstrap: boolean;
  readonly isPassiveLiveSession: boolean;
  readonly passiveHeadUnchanged: boolean;
  readonly viewportRows: number;
  readonly bootstrapRows: number;
  readonly requestStartIndex: number;
  readonly requestEndIndex: number;
  readonly needsTailRefresh: boolean;
  readonly needsReadingRepair: boolean;
}

export const BUFFER_HEAD_PULL_PLAN_CHIPS: CompositeChip<
  typeof BUFFER_HEAD_PULL_POLICY_TABLE,
  BufferHeadPullChipInput,
  BufferHeadPullChipOutput
> = bindTypedChips(
  'buffer.head_pull_plan.chips',
  'buffer_head_snapshot',
  'buffer_head_pull_plan',
  [
    chip<
      typeof BUFFER_HEAD_PULL_POLICY_TABLE, BufferHeadPullChipInput, EvaluatedBufferHeadStage>(
      'compute_bootstrap_and_refresh_demand',
      'buffer_head_snapshot',
      'evaluated_head_demand',
      'Pure',
      (_ctx, input) => {
        const hasVisibleRange = Boolean(input.visibleRange);
        const eligibleBootstrap = Boolean(
          !hasVisibleRange && (input.isActiveSession || input.isLiveSession) && input.liveHead,
        );
        const isPassiveLiveSession = input.isLiveSession && !input.isActiveSession;
        const viewportRows = Math.max(1, Math.floor(input.plannerBuffer.rows || 24));
        const bootstrapRows = isPassiveLiveSession ? viewportRows : viewportRows * 3;
        const availableStart = Math.max(0, Math.floor(input.liveHead?.availableStartIndex || 0));
        const requestEndIndex = Math.max(
          0,
          Math.floor(input.latestEndIndex || input.liveHead?.latestEndIndex || 0),
        );
        const passiveTailStartIndex = Math.max(availableStart, requestEndIndex - viewportRows);
        const requestStartIndex = Math.max(availableStart, requestEndIndex - bootstrapRows);
        const passiveTailHasGap =
          isPassiveLiveSession
          && (input.plannerBuffer.gapRanges || []).some(
            (range) =>
              range.startIndex < requestEndIndex && range.endIndex > passiveTailStartIndex,
          );
        const passiveHeadUnchanged = Boolean(
          eligibleBootstrap
            && isPassiveLiveSession
            && !input.revisionResetDetected
            && !input.localWindowInvalid
            && !passiveTailHasGap
            && input.latestRevision <= input.localRevision
            && input.latestEndIndex <= input.localEndIndex,
        );
        const needsTailRefresh = hasVisibleRange
          ? Boolean(
              input.revisionResetDetected
                || input.localWindowInvalid
                || input.pendingResumeTailRefresh
                || shouldPullFollowBuffer(
                  input.demandHead,
                  input.visibleRange!,
                  input.plannerBuffer,
                ),
            )
          : false;
        const needsReadingRepair =
          hasVisibleRange && !needsTailRefresh
            ? shouldPullVisibleRangeBuffer(
                input.demandHead,
                input.visibleRange!,
                input.liveHead,
                input.plannerBuffer,
              )
            : false;
        return {
          input,
          hasVisibleRange,
          eligibleBootstrap,
          isPassiveLiveSession,
          passiveHeadUnchanged,
          viewportRows,
          bootstrapRows,
          requestStartIndex,
          requestEndIndex,
          needsTailRefresh,
          needsReadingRepair,
        };
      },
    ),
    chip<
      typeof BUFFER_HEAD_PULL_POLICY_TABLE, EvaluatedBufferHeadStage, BufferHeadPullChipOutput>(
      'decide_head_pull_action',
      'evaluated_head_demand',
      'buffer_head_pull_plan',
      'Pure',
      (table, stage) => {
        const row = decideRow(table, (candidate) => (
          candidate.hasVisibleRange === stage.hasVisibleRange
          && (
            candidate.eligibleBootstrap === undefined
            || candidate.eligibleBootstrap === stage.eligibleBootstrap
          )
          && (
            candidate.isPassiveLiveSession === undefined
            || candidate.isPassiveLiveSession === stage.isPassiveLiveSession
          )
          && (
            candidate.passiveHeadUnchanged === undefined
            || candidate.passiveHeadUnchanged === stage.passiveHeadUnchanged
          )
          && (
            candidate.needsTailRefresh === undefined
            || candidate.needsTailRefresh === stage.needsTailRefresh
          )
          && (
            candidate.needsReadingRepair === undefined
            || candidate.needsReadingRepair === stage.needsReadingRepair
          )
        ));
        const tailRefreshReason = stage.input.revisionResetDetected
          ? 'buffer-head-revision-reset'
          : stage.input.localWindowInvalid
            ? 'buffer-head-invalid-local-window'
            : stage.input.pendingResumeTailRefresh
              ? 'buffer-head-resume-tail'
              : 'buffer-head-update';
        return {
          action: row.action,
          isPassiveLiveSession: stage.isPassiveLiveSession,
          viewportRows: stage.viewportRows,
          bootstrapRows: stage.bootstrapRows,
          requestStartIndex: stage.requestStartIndex,
          requestEndIndex: stage.requestEndIndex,
          tailRefreshReason,
        };
      },
    ),
  ],
);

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

export const BUFFER_PULL_SUPPRESSION_GATE_CHIPS: CompositeChip<
  typeof BUFFER_PULL_SUPPRESSION_TABLE,
  BufferPullSuppressionChipInput,
  BufferPullSuppressionChipOutput
> = bindTypedChips(
  'buffer.pull_suppression_gate.chips',
  'pull_request_candidate',
  'pull_suppression_outcome',
  [
    chip<
      typeof BUFFER_PULL_SUPPRESSION_TABLE,
      BufferPullSuppressionChipInput,
      {
        readonly hasInFlightPull: boolean;
        readonly pullExpired: boolean;
        readonly pullAgeMs: number;
        readonly staleSettledByCoverage: boolean;
        readonly inFlightDuplicate: boolean;
        readonly suppressAfterInFlight: boolean;
        readonly payloadRequestStart: number;
        readonly payloadRequestEnd: number;
        readonly payloadLocalStart: number;
        readonly payloadLocalEnd: number;
        readonly payloadKnownRevision: number;
        readonly payloadHeadRevision: number;
        readonly payloadWindowEmpty: boolean;
        readonly payloadWindowCoveredByLocal: boolean;
      }
    >(
      'evaluate_inflight_coverage',
      'pull_request_candidate',
      'evaluated_pull_coverage',
      'Pure',
      (_ctx, input) => {
        const payloadRequestStart = Math.max(0, Math.floor(input.payload.requestStartIndex || 0));
        const payloadRequestEnd = Math.max(0, Math.floor(input.payload.requestEndIndex || 0));
        const payloadLocalStart = Math.max(0, Math.floor(input.payload.localStartIndex || 0));
        const payloadLocalEnd = Math.max(0, Math.floor(input.payload.localEndIndex || 0));
        const payloadKnownRevision = Math.max(0, Math.floor(input.payload.knownRevision || 0));
        const payloadHeadRevision = Math.max(
          0,
          Math.floor(input.effectiveHead.daemonHeadRevision || 0),
        );
        const payloadHeadEndIndex = Math.max(
          0,
          Math.floor(input.effectiveHead.daemonHeadEndIndex || 0),
        );
        const payloadWindowEmpty = payloadRequestEnd <= payloadRequestStart;
        const headNotAdvancedBeyondLocal =
          !input.revisionResetRequest
          && (payloadHeadRevision === payloadKnownRevision || payloadHeadRevision === 0);
        const payloadWindowCoveredByLocal =
          headNotAdvancedBeyondLocal
          && payloadRequestStart >= payloadLocalStart
          && payloadRequestEnd <= payloadLocalEnd;
        const suppressRedundantTailRefresh =
          input.requestPurpose === 'tail-refresh'
          && !input.hasExplicitOverride
          && !input.invalidLocalWindow
          && input.sameEndRefreshMode === 'auto'
          && (payloadWindowEmpty || payloadWindowCoveredByLocal);

        if (!input.inFlightPull) {
          return {
            hasInFlightPull: false,
            pullExpired: false,
            pullAgeMs: 0,
            staleSettledByCoverage: false,
            inFlightDuplicate: false,
            suppressAfterInFlight: suppressRedundantTailRefresh,
            payloadRequestStart,
            payloadRequestEnd,
            payloadLocalStart,
            payloadLocalEnd,
            payloadKnownRevision,
            payloadHeadRevision,
            payloadWindowEmpty,
            payloadWindowCoveredByLocal,
          };
        }

        const pullAgeMs = Math.max(
          0,
          input.nowMs - Math.max(0, Math.floor(input.inFlightPull.startedAt || 0)),
        );
        const pullExpired = pullAgeMs >= input.pullRequestStaleMs;
        const inFlightTargetEndIndex = Math.max(
          0,
          Math.floor(input.inFlightPull.targetEndIndex || 0),
        );
        const inFlightTargetsRowsBeyondLocal = inFlightTargetEndIndex > payloadLocalEnd;
        const stalePullRequiresReissue = pullExpired
          ? (inFlightTargetsRowsBeyondLocal || !headNotAdvancedBeyondLocal)
          : false;
        const coversRequest = doesSessionPullStateCoverRequest(
          input.inFlightPull,
          input.payload,
        );
        const staleSettledByCoverage =
          pullExpired && !stalePullRequiresReissue && coversRequest;

        const authoritativeHeadKnown = Boolean(
          input.hasLiveHeadEndIndex || payloadHeadRevision > 0 || payloadHeadEndIndex > 0,
        );
        const exactLocalSnapshot = doesSessionPullStateMatchExactLocalSnapshot(
          input.inFlightPull,
          input.payload,
          payloadHeadRevision,
        );
        const blindReadingRepairDuplicate =
          input.requestPurpose === 'reading-repair'
          && !authoritativeHeadKnown
          && input.inFlightPull.requestKnownRevision === payloadKnownRevision
          && input.inFlightPull.requestLocalStartIndex === payloadLocalStart
          && input.inFlightPull.requestLocalEndIndex === payloadLocalEnd;
        const inFlightDuplicate =
          !pullExpired
          && (exactLocalSnapshot
            || blindReadingRepairDuplicate
            || (!input.revisionResetRequest && coversRequest));

        return {
          hasInFlightPull: true,
          pullExpired,
          pullAgeMs,
          staleSettledByCoverage,
          inFlightDuplicate,
          suppressAfterInFlight: suppressRedundantTailRefresh && !stalePullRequiresReissue,
          payloadRequestStart,
          payloadRequestEnd,
          payloadLocalStart,
          payloadLocalEnd,
          payloadKnownRevision,
          payloadHeadRevision,
          payloadWindowEmpty,
          payloadWindowCoveredByLocal,
        };
      },
    ),
    chip<
      typeof BUFFER_PULL_SUPPRESSION_TABLE,
      {
        readonly hasInFlightPull: boolean;
        readonly pullExpired: boolean;
        readonly pullAgeMs: number;
        readonly staleSettledByCoverage: boolean;
        readonly inFlightDuplicate: boolean;
        readonly suppressAfterInFlight: boolean;
        readonly payloadRequestStart: number;
        readonly payloadRequestEnd: number;
        readonly payloadLocalStart: number;
        readonly payloadLocalEnd: number;
        readonly payloadKnownRevision: number;
        readonly payloadHeadRevision: number;
        readonly payloadWindowEmpty: boolean;
        readonly payloadWindowCoveredByLocal: boolean;
      },
      BufferPullSuppressionChipOutput
    >(
      'decide_pull_suppression',
      'evaluated_pull_coverage',
      'pull_suppression_outcome',
      'Pure',
      (table, stage) => {
        const row = decideRow(table, (candidate) => (
          candidate.hasInFlightPull === stage.hasInFlightPull
          && (candidate.pullExpired === undefined || candidate.pullExpired === stage.pullExpired)
          && (
            candidate.staleSettledByCoverage === undefined
            || candidate.staleSettledByCoverage === stage.staleSettledByCoverage
          )
          && (
            candidate.inFlightDuplicate === undefined
            || candidate.inFlightDuplicate === stage.inFlightDuplicate
          )
          && candidate.suppressAfterInFlight === stage.suppressAfterInFlight
        ));
        return {
          decision: row.decision,
          pullAgeMs: stage.pullAgeMs,
          payloadRequestStart: stage.payloadRequestStart,
          payloadRequestEnd: stage.payloadRequestEnd,
          payloadLocalStart: stage.payloadLocalStart,
          payloadLocalEnd: stage.payloadLocalEnd,
          payloadKnownRevision: stage.payloadKnownRevision,
          payloadHeadRevision: stage.payloadHeadRevision,
          payloadWindowEmpty: stage.payloadWindowEmpty,
          payloadWindowCoveredByLocal: stage.payloadWindowCoveredByLocal,
          expireStalePull:
            row.decision === 'expire-and-drop-covered'
            || row.decision === 'expire-and-skip-redundant'
            || row.decision === 'expire-and-dispatch',
          supersedeInFlightPull:
            row.decision === 'supersede-and-skip-redundant'
            || row.decision === 'supersede-and-dispatch',
          logSkipCoveredWindow:
            row.decision === 'expire-and-skip-redundant'
            || row.decision === 'supersede-and-skip-redundant'
            || row.decision === 'skip-redundant-tail',
          shouldDispatch:
            row.decision === 'expire-and-dispatch'
            || row.decision === 'supersede-and-dispatch'
            || row.decision === 'dispatch',
        };
      },
    ),
  ],
);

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

export const BUFFER_SYNC_EPOCH_GATE_CHIPS: CompositeChip<
  typeof BUFFER_SYNC_EPOCH_GATE_TABLE,
  BufferSyncEpochGateInput,
  BufferSyncEpochGateKind
> = bindTypedChips(
  'buffer.sync_epoch_gate.chips',
  'resolved_sync_epoch_facts',
  'sync_epoch_gate_decision',
  [
    chip<
      typeof BUFFER_SYNC_EPOCH_GATE_TABLE,
      BufferSyncEpochGateInput,
      {
        readonly waitResetNonEmpty: boolean;
        readonly staleLowerRevision: boolean;
        readonly unrequestedSameRevisionConflict: boolean;
        readonly revisionGapSparseWindow: boolean;
        readonly requestedSameRevisionOverwrite: boolean;
      }
    >(
      'classify_revision_epoch',
      'resolved_sync_epoch_facts',
      'classified_epoch_flags',
      'Pure',
      (_ctx, input) => ({
        waitResetNonEmpty: Boolean(
          input.hasRevisionResetExpectation
            && input.hasLowerRevisionPayload
            && input.localLineCount > 0
            && input.incomingLineCount === 0
            && input.incomingEndIndex <= input.incomingStartIndex,
        ),
        staleLowerRevision: Boolean(
          !input.hasRevisionResetExpectation
            && input.localRevision > 0
            && input.incomingRevision < input.localRevision,
        ),
        unrequestedSameRevisionConflict: Boolean(
          input.hasSameRevisionOverwrite && !input.pendingSameRevisionRefreshPurpose,
        ),
        revisionGapSparseWindow: Boolean(
          input.localRevision > 0
            && input.incomingRevision > input.localRevision + 1
            && input.isSparseWindow,
        ),
        requestedSameRevisionOverwrite: Boolean(
          input.hasSameRevisionOverwrite && input.pendingSameRevisionRefreshPurpose,
        ),
      }),
    ),
    chip<
      typeof BUFFER_SYNC_EPOCH_GATE_TABLE,
      {
        readonly waitResetNonEmpty: boolean;
        readonly staleLowerRevision: boolean;
        readonly unrequestedSameRevisionConflict: boolean;
        readonly revisionGapSparseWindow: boolean;
        readonly requestedSameRevisionOverwrite: boolean;
      },
      BufferSyncEpochGateKind
    >(
      'decide_sync_epoch_gate',
      'classified_epoch_flags',
      'sync_epoch_gate_decision',
      'Pure',
      (table, flags) => decideRow(table, (row) => (
        row.waitResetNonEmpty === flags.waitResetNonEmpty
        && (row.staleLowerRevision === undefined || row.staleLowerRevision === flags.staleLowerRevision)
        && (
          row.unrequestedSameRevisionConflict === undefined
          || row.unrequestedSameRevisionConflict === flags.unrequestedSameRevisionConflict
        )
        && (
          row.revisionGapSparseWindow === undefined
          || row.revisionGapSparseWindow === flags.revisionGapSparseWindow
        )
        && (
          row.requestedSameRevisionOverwrite === undefined
          || row.requestedSameRevisionOverwrite === flags.requestedSameRevisionOverwrite
        )
      )).gate,
    ),
  ],
);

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

export const BUFFER_POST_APPLY_FOLLOWUP_CHIPS: CompositeChip<
  typeof BUFFER_POST_APPLY_FOLLOWUP_TABLE,
  BufferPostApplyFollowupInput,
  BufferPostApplyFollowupAction
> = bindTypedChips(
  'buffer.post_apply_followup.chips',
  'post_apply_gap_facts',
  'post_apply_followup_action',
  [
    chip<
      typeof BUFFER_POST_APPLY_FOLLOWUP_TABLE, BufferPostApplyFollowupInput, BufferPostApplyFollowupInput>(
      'inspect_post_apply_gaps',
      'post_apply_gap_facts',
      'normalized_post_apply_facts',
      'Pure',
      (_ctx, input) => ({
        needsFollowTailCatchup: Boolean(input.needsFollowTailCatchup),
        dispatchedVisibleNonGapRepair: Boolean(input.dispatchedVisibleNonGapRepair),
        needsVisibleRangeRepair: Boolean(input.needsVisibleRangeRepair),
      }),
    ),
    chip<
      typeof BUFFER_POST_APPLY_FOLLOWUP_TABLE, BufferPostApplyFollowupInput, BufferPostApplyFollowupAction>(
      'decide_post_apply_followup',
      'normalized_post_apply_facts',
      'post_apply_followup_action',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.needsFollowTailCatchup === facts.needsFollowTailCatchup
        && (
          row.dispatchedVisibleNonGapRepair === undefined
          || row.dispatchedVisibleNonGapRepair === facts.dispatchedVisibleNonGapRepair
        )
        && (
          row.needsVisibleRangeRepair === undefined
          || row.needsVisibleRangeRepair === facts.needsVisibleRangeRepair
        )
      )).followup,
    ),
  ],
);
