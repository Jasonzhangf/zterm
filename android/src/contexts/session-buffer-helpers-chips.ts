// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// 1. Buffer Frame Repair Preflight Policy
//    Chip Spec §2.1 Cold Slot = readonly BufferFrameRepairPreflightRow[]
// ---------------------------------------------------------------------------

export type BufferFrameRepairPreflightAction =
  | 'noop-no-pending-repair'
  | 'await-head-revision'
  | 'mark-already-dispatched'
  | 'dispatch-repair-sync';

export interface BufferFrameRepairPreflightRow {
  readonly hasPendingRepairRange: boolean;
  readonly hasResolvedRepairRevision: boolean | undefined;
  readonly alreadyDispatchedForRevision: boolean | undefined;
  readonly action: BufferFrameRepairPreflightAction;
}

// @table:decisions module=session_buffer_helpers_chips object=BufferFrameRepairPreflightPolicy
export const BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE: readonly BufferFrameRepairPreflightRow[] =
  Object.freeze([
    {
      hasPendingRepairRange: false,
      hasResolvedRepairRevision: undefined,
      alreadyDispatchedForRevision: undefined,
      action: 'noop-no-pending-repair',
    },
    {
      hasPendingRepairRange: true,
      hasResolvedRepairRevision: false,
      alreadyDispatchedForRevision: undefined,
      action: 'await-head-revision',
    },
    {
      hasPendingRepairRange: true,
      hasResolvedRepairRevision: true,
      alreadyDispatchedForRevision: true,
      action: 'mark-already-dispatched',
    },
    {
      hasPendingRepairRange: true,
      hasResolvedRepairRevision: true,
      alreadyDispatchedForRevision: false,
      action: 'dispatch-repair-sync',
    },
  ]);

export interface BufferFrameRepairPreflightHotInput {
  readonly hasResource: boolean;
  readonly hasErrorTruth: boolean;
  readonly repairStatus?: string | null;
  readonly hasRepairRange: boolean;
  readonly errorRevision: number | null;
  readonly liveHeadRevision?: number | null;
  readonly dispatchedRevisions: readonly number[];
}

export interface BufferFrameRepairPreflightOutput {
  readonly action: BufferFrameRepairPreflightAction;
  readonly repairRevision: number | null;
}

export const BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS: WasmSessionChip<readonly BufferFrameRepairPreflightRow[], BufferFrameRepairPreflightHotInput, BufferFrameRepairPreflightOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly BufferFrameRepairPreflightRow[]; input: BufferFrameRepairPreflightHotInput }, BufferFrameRepairPreflightOutput>('android_session_buffer_frame_repair_preflight', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 2. Buffer Frame Rejection Disposition
//    Chip Spec §2.1 Cold Slot = readonly BufferFrameRejectionDispositionRow[]
// ---------------------------------------------------------------------------

export type BufferFrameRejectionRepairStatus =
  | 'ignore-stale-rejection'
  | 'dispatched'
  | 'not-required'
  | 'pending'
  | 'unavailable';

export interface BufferFrameRejectionDispositionRow {
  readonly isStaleIncomingRejection: boolean;
  readonly repairAlreadyDispatched: boolean | undefined;
  readonly isStaleFrameError: boolean | undefined;
  readonly canSchedulePendingRepair: boolean | undefined;
  readonly status: BufferFrameRejectionRepairStatus;
  readonly triggerRepairDispatch: boolean;
}

// @table:decisions module=session_buffer_helpers_chips object=BufferFrameRejectionDisposition
export const BUFFER_FRAME_REJECTION_DISPOSITION_TABLE: readonly BufferFrameRejectionDispositionRow[] =
  Object.freeze([
    {
      isStaleIncomingRejection: true,
      repairAlreadyDispatched: undefined,
      isStaleFrameError: undefined,
      canSchedulePendingRepair: undefined,
      status: 'ignore-stale-rejection',
      triggerRepairDispatch: false,
    },
    {
      isStaleIncomingRejection: false,
      repairAlreadyDispatched: true,
      isStaleFrameError: undefined,
      canSchedulePendingRepair: undefined,
      status: 'dispatched',
      triggerRepairDispatch: false,
    },
    {
      isStaleIncomingRejection: false,
      repairAlreadyDispatched: false,
      isStaleFrameError: true,
      canSchedulePendingRepair: undefined,
      status: 'not-required',
      triggerRepairDispatch: false,
    },
    {
      isStaleIncomingRejection: false,
      repairAlreadyDispatched: false,
      isStaleFrameError: false,
      canSchedulePendingRepair: true,
      status: 'pending',
      triggerRepairDispatch: true,
    },
    {
      isStaleIncomingRejection: false,
      repairAlreadyDispatched: false,
      isStaleFrameError: false,
      canSchedulePendingRepair: false,
      status: 'unavailable',
      triggerRepairDispatch: false,
    },
  ]);

export interface BufferFrameRejectionDispositionHotInput {
  readonly incomingRevision: number | null;
  readonly preservePending: boolean;
  readonly pendingRevision: number | null;
  readonly errorRevision: number | null;
  readonly repairAlreadyDispatched: boolean;
  readonly rejectionError: string;
  readonly repairEligible: boolean;
  readonly hasRepairRange: boolean;
}

export interface BufferFrameRejectionDispositionOutput {
  readonly status: BufferFrameRejectionRepairStatus;
  readonly retainedRevision: number;
  readonly triggerRepairDispatch: boolean;
}

export const BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS: WasmSessionChip<readonly BufferFrameRejectionDispositionRow[], BufferFrameRejectionDispositionHotInput, BufferFrameRejectionDispositionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly BufferFrameRejectionDispositionRow[]; input: BufferFrameRejectionDispositionHotInput }, BufferFrameRejectionDispositionOutput>('android_session_frame_rejection_disposition', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 3. Buffer Post-Apply Visible Range Policy
//    Chip Spec §2.1 Cold Slot = readonly BufferPostApplyVisibleRangeRow[]
// ---------------------------------------------------------------------------

export type BufferPostApplyVisibleRangeAction =
  | 'build-default-without-current'
  | 'preserve-current-visible-range'
  | 'recompute-following-tail-range';

export interface BufferPostApplyVisibleRangeRow {
  readonly hasCurrentVisibleRange: boolean;
  readonly wasFollowingAndTailChanged: boolean | undefined;
  readonly action: BufferPostApplyVisibleRangeAction;
}

// @table:decisions module=session_buffer_helpers_chips object=BufferPostApplyVisibleRangePolicy
export const BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE: readonly BufferPostApplyVisibleRangeRow[] =
  Object.freeze([
    {
      hasCurrentVisibleRange: false,
      wasFollowingAndTailChanged: undefined,
      action: 'build-default-without-current',
    },
    {
      hasCurrentVisibleRange: true,
      wasFollowingAndTailChanged: false,
      action: 'preserve-current-visible-range',
    },
    {
      hasCurrentVisibleRange: true,
      wasFollowingAndTailChanged: true,
      action: 'recompute-following-tail-range',
    },
  ]);

export interface BufferPostApplyVisibleRangeHotInput {
  readonly hasCurrentVisibleRange: boolean;
  readonly previousStartIndex: number;
  readonly previousEndIndex: number;
  readonly previousTailEndIndex: number;
  readonly nextTailEndIndex: number;
  readonly visibleEndIndex: number;
}

export const BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS: WasmSessionChip<readonly BufferPostApplyVisibleRangeRow[], BufferPostApplyVisibleRangeHotInput, BufferPostApplyVisibleRangeAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly BufferPostApplyVisibleRangeRow[]; input: BufferPostApplyVisibleRangeHotInput }, BufferPostApplyVisibleRangeAction>('android_session_post_apply_visible_range', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 4. Buffer Full-Tail Authority Policy
//    Chip Spec §2.1 Cold Slot = readonly BufferFullTailAuthorityRow[]
// ---------------------------------------------------------------------------

export interface BufferFullTailAuthorityRow {
  readonly hasValidOlderRevisionAndLines: boolean;
  readonly hasValidPayloadWindow: boolean | undefined;
  readonly frameShapeAndAvailableBoundsValid: boolean | undefined;
  readonly linesAreContiguousOverPayloadWindow: boolean | undefined;
  readonly authoritative: boolean;
}

// @table:decisions module=session_buffer_helpers_chips object=BufferFullTailAuthorityPolicy
export const BUFFER_FULL_TAIL_AUTHORITY_TABLE: readonly BufferFullTailAuthorityRow[] =
  Object.freeze([
    {
      hasValidOlderRevisionAndLines: false,
      hasValidPayloadWindow: undefined,
      frameShapeAndAvailableBoundsValid: undefined,
      linesAreContiguousOverPayloadWindow: undefined,
      authoritative: false,
    },
    {
      hasValidOlderRevisionAndLines: true,
      hasValidPayloadWindow: false,
      frameShapeAndAvailableBoundsValid: undefined,
      linesAreContiguousOverPayloadWindow: undefined,
      authoritative: false,
    },
    {
      hasValidOlderRevisionAndLines: true,
      hasValidPayloadWindow: true,
      frameShapeAndAvailableBoundsValid: false,
      linesAreContiguousOverPayloadWindow: undefined,
      authoritative: false,
    },
    {
      hasValidOlderRevisionAndLines: true,
      hasValidPayloadWindow: true,
      frameShapeAndAvailableBoundsValid: true,
      linesAreContiguousOverPayloadWindow: false,
      authoritative: false,
    },
    {
      hasValidOlderRevisionAndLines: true,
      hasValidPayloadWindow: true,
      frameShapeAndAvailableBoundsValid: true,
      linesAreContiguousOverPayloadWindow: true,
      authoritative: true,
    },
  ]);

export interface BufferFullTailAuthorityHotInput {
  readonly incomingRevision: number | null;
  readonly localRevision: number | null;
  readonly rawLineCount: number;
  readonly startIndex: number | null;
  readonly endIndex: number | null;
  readonly hasFrameMetadata: boolean;
  readonly hasFrameWindowMetadata: boolean;
  readonly frameChunkCount: number | null;
  readonly frameStartIndex: number | null;
  readonly frameEndIndex: number | null;
  readonly frameChunkIndex: number | null;
  readonly generatedAt: number | null;
  readonly availableStartIndex: number | null;
  readonly availableEndIndex: number | null;
  readonly normalizedLineCount: number;
  readonly normalizedLinesContiguous: boolean;
}


export const BUFFER_FULL_TAIL_AUTHORITY_CHIPS: WasmSessionChip<readonly BufferFullTailAuthorityRow[], BufferFullTailAuthorityHotInput, boolean> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly BufferFullTailAuthorityRow[]; input: BufferFullTailAuthorityHotInput }, boolean>('android_session_full_tail_authority', { table, input });
  },
};
