import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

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

interface ClassifiedBufferFrameRepairPreflightFacts {
  readonly hasPendingRepairRange: boolean;
  readonly repairRevision: number | null;
  readonly hasResolvedRepairRevision: boolean;
  readonly alreadyDispatchedForRevision: boolean;
}

export interface BufferFrameRepairPreflightOutput {
  readonly action: BufferFrameRepairPreflightAction;
  readonly repairRevision: number | null;
}

export const BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS: CompositeChip<
  readonly BufferFrameRepairPreflightRow[],
  BufferFrameRepairPreflightHotInput,
  BufferFrameRepairPreflightOutput
> = bindTypedChips(
  'session_buffer_helpers.frame_repair_preflight.chips',
  'buffer_frame_repair_preflight_facts',
  'buffer_frame_repair_preflight_plan',
  [
    chip<
      readonly BufferFrameRepairPreflightRow[],
      BufferFrameRepairPreflightHotInput,
      ClassifiedBufferFrameRepairPreflightFacts
    >(
      'classify_buffer_frame_repair_preflight_facts',
      'buffer_frame_repair_preflight_facts',
      'classified_buffer_frame_repair_preflight_facts',
      'Pure',
      (_table, input) => {
        const hasPendingRepairRange =
          input.hasResource
          && input.hasErrorTruth
          && input.repairStatus === 'pending'
          && input.hasRepairRange;
        const repairRevision =
          input.errorRevision
          ?? (
            Number.isSafeInteger(input.liveHeadRevision)
            && Number(input.liveHeadRevision) > 0
              ? Number(input.liveHeadRevision)
              : null
          );
        const hasResolvedRepairRevision = repairRevision !== null;
        return {
          hasPendingRepairRange,
          repairRevision,
          hasResolvedRepairRevision,
          alreadyDispatchedForRevision:
            hasResolvedRepairRevision
            && input.dispatchedRevisions.includes(repairRevision!),
        };
      },
    ),
    chip<
      readonly BufferFrameRepairPreflightRow[],
      ClassifiedBufferFrameRepairPreflightFacts,
      BufferFrameRepairPreflightOutput
    >(
      'decide_buffer_frame_repair_preflight_action',
      'classified_buffer_frame_repair_preflight_facts',
      'buffer_frame_repair_preflight_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasPendingRepairRange === facts.hasPendingRepairRange
            && (
              candidate.hasResolvedRepairRevision === undefined
              || candidate.hasResolvedRepairRevision
                === facts.hasResolvedRepairRevision
            )
            && (
              candidate.alreadyDispatchedForRevision === undefined
              || candidate.alreadyDispatchedForRevision
                === facts.alreadyDispatchedForRevision
            ),
        );
        return {
          action: row.action,
          repairRevision: facts.repairRevision,
        };
      },
    ),
  ],
);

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

interface ClassifiedBufferFrameRejectionFacts {
  readonly retainedRevision: number;
  readonly isStaleIncomingRejection: boolean;
  readonly repairAlreadyDispatched: boolean;
  readonly isStaleFrameError: boolean;
  readonly canSchedulePendingRepair: boolean;
}

export interface BufferFrameRejectionDispositionOutput {
  readonly status: BufferFrameRejectionRepairStatus;
  readonly retainedRevision: number;
  readonly triggerRepairDispatch: boolean;
}

export const BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS: CompositeChip<
  readonly BufferFrameRejectionDispositionRow[],
  BufferFrameRejectionDispositionHotInput,
  BufferFrameRejectionDispositionOutput
> = bindTypedChips(
  'session_buffer_helpers.frame_rejection_disposition.chips',
  'buffer_frame_rejection_facts',
  'buffer_frame_rejection_disposition',
  [
    chip<
      readonly BufferFrameRejectionDispositionRow[],
      BufferFrameRejectionDispositionHotInput,
      ClassifiedBufferFrameRejectionFacts
    >(
      'classify_buffer_frame_rejection_facts',
      'buffer_frame_rejection_facts',
      'classified_buffer_frame_rejection_facts',
      'Pure',
      (_table, input) => {
        const retainedRevision = Math.max(
          input.preservePending ? -1 : input.pendingRevision ?? -1,
          input.errorRevision ?? -1,
        );
        return {
          retainedRevision,
          isStaleIncomingRejection:
            input.incomingRevision !== null
            && retainedRevision >= 0
            && input.incomingRevision < retainedRevision,
          repairAlreadyDispatched: input.repairAlreadyDispatched,
          isStaleFrameError: input.rejectionError === 'stale-frame',
          canSchedulePendingRepair: input.repairEligible && input.hasRepairRange,
        };
      },
    ),
    chip<
      readonly BufferFrameRejectionDispositionRow[],
      ClassifiedBufferFrameRejectionFacts,
      BufferFrameRejectionDispositionOutput
    >(
      'decide_buffer_frame_rejection_disposition',
      'classified_buffer_frame_rejection_facts',
      'buffer_frame_rejection_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isStaleIncomingRejection === facts.isStaleIncomingRejection
            && (
              candidate.repairAlreadyDispatched === undefined
              || candidate.repairAlreadyDispatched === facts.repairAlreadyDispatched
            )
            && (
              candidate.isStaleFrameError === undefined
              || candidate.isStaleFrameError === facts.isStaleFrameError
            )
            && (
              candidate.canSchedulePendingRepair === undefined
              || candidate.canSchedulePendingRepair === facts.canSchedulePendingRepair
            ),
        );
        return {
          status: row.status,
          retainedRevision: facts.retainedRevision,
          triggerRepairDispatch: row.triggerRepairDispatch,
        };
      },
    ),
  ],
);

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

interface ClassifiedBufferPostApplyVisibleRangeFacts {
  readonly hasCurrentVisibleRange: boolean;
  readonly wasFollowingAndTailChanged: boolean;
}

export const BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS: CompositeChip<
  readonly BufferPostApplyVisibleRangeRow[],
  BufferPostApplyVisibleRangeHotInput,
  BufferPostApplyVisibleRangeAction
> = bindTypedChips(
  'session_buffer_helpers.post_apply_visible_range.chips',
  'buffer_post_apply_visible_range_facts',
  'buffer_post_apply_visible_range_action',
  [
    chip<
      readonly BufferPostApplyVisibleRangeRow[],
      BufferPostApplyVisibleRangeHotInput,
      ClassifiedBufferPostApplyVisibleRangeFacts
    >(
      'classify_buffer_post_apply_visible_range_facts',
      'buffer_post_apply_visible_range_facts',
      'classified_buffer_post_apply_visible_range_facts',
      'Pure',
      (_table, input) => {
        const prevStart = Math.max(0, Math.floor(input.previousStartIndex || 0));
        const prevEnd = Math.max(0, Math.floor(input.previousEndIndex || 0));
        const prevTail = Math.max(0, Math.floor(input.previousTailEndIndex || 0));
        const nextTail = Math.max(0, Math.floor(input.nextTailEndIndex || 0));
        const visEnd = Math.max(0, Math.floor(input.visibleEndIndex || 0));
        const previousHasLocalWindow = prevEnd > prevStart;
        const wasFollowingPreviousTail =
          previousHasLocalWindow && visEnd >= prevTail - 1;
        return {
          hasCurrentVisibleRange: input.hasCurrentVisibleRange,
          wasFollowingAndTailChanged:
            input.hasCurrentVisibleRange
            && wasFollowingPreviousTail
            && nextTail !== prevTail,
        };
      },
    ),
    chip<
      readonly BufferPostApplyVisibleRangeRow[],
      ClassifiedBufferPostApplyVisibleRangeFacts,
      BufferPostApplyVisibleRangeAction
    >(
      'decide_buffer_post_apply_visible_range_action',
      'classified_buffer_post_apply_visible_range_facts',
      'buffer_post_apply_visible_range_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasCurrentVisibleRange === facts.hasCurrentVisibleRange
            && (
              candidate.wasFollowingAndTailChanged === undefined
              || candidate.wasFollowingAndTailChanged
                === facts.wasFollowingAndTailChanged
            ),
        ).action,
    ),
  ],
);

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

interface ClassifiedBufferFullTailAuthorityFacts {
  readonly hasValidOlderRevisionAndLines: boolean;
  readonly hasValidPayloadWindow: boolean;
  readonly frameShapeAndAvailableBoundsValid: boolean;
  readonly linesAreContiguousOverPayloadWindow: boolean;
}

export const BUFFER_FULL_TAIL_AUTHORITY_CHIPS: CompositeChip<
  readonly BufferFullTailAuthorityRow[],
  BufferFullTailAuthorityHotInput,
  boolean
> = bindTypedChips(
  'session_buffer_helpers.full_tail_authority.chips',
  'buffer_full_tail_authority_facts',
  'buffer_is_authoritative_full_tail',
  [
    chip<
      readonly BufferFullTailAuthorityRow[],
      BufferFullTailAuthorityHotInput,
      ClassifiedBufferFullTailAuthorityFacts
    >(
      'classify_buffer_full_tail_authority_facts',
      'buffer_full_tail_authority_facts',
      'classified_buffer_full_tail_authority_facts',
      'Pure',
      (_table, input) => {
        const hasValidOlderRevisionAndLines =
          input.incomingRevision !== null
          && input.localRevision !== null
          && input.incomingRevision > 0
          && input.localRevision > 0
          && input.incomingRevision < input.localRevision
          && input.rawLineCount > 0;
        const hasValidPayloadWindow =
          input.startIndex !== null
          && input.startIndex >= 0
          && input.endIndex !== null
          && input.endIndex > input.startIndex;
        let frameShapeAndAvailableBoundsValid = false;
        if (hasValidPayloadWindow) {
          const start = input.startIndex!;
          const end = input.endIndex!;
          if (!input.hasFrameMetadata) {
            frameShapeAndAvailableBoundsValid =
              input.availableStartIndex !== null
              && input.availableEndIndex !== null
              && start === input.availableStartIndex
              && end === input.availableEndIndex;
          } else if (input.frameChunkCount !== null && input.frameChunkCount >= 1) {
            const singleChunkValid =
              input.frameChunkCount === 1
              && (
                !input.hasFrameWindowMetadata
                || (
                  input.frameStartIndex === start
                  && input.frameEndIndex === end
                  && input.frameChunkIndex === 0
                )
              );
            const multiChunkValid =
              input.frameChunkCount > 1
              && input.frameStartIndex !== null
              && input.frameStartIndex >= 0
              && input.frameEndIndex !== null
              && input.frameEndIndex > input.frameStartIndex
              && input.frameChunkIndex !== null
              && input.frameChunkIndex >= 0
              && input.frameChunkIndex < input.frameChunkCount
              && input.generatedAt !== null
              && input.generatedAt > 0
              && start >= input.frameStartIndex
              && end <= input.frameEndIndex
              && input.frameChunkCount <= input.frameEndIndex - input.frameStartIndex;
            if (singleChunkValid || multiChunkValid) {
              const windowStart =
                input.frameChunkCount === 1 ? start : input.frameStartIndex!;
              const windowEnd =
                input.frameChunkCount === 1 ? end : input.frameEndIndex!;
              frameShapeAndAvailableBoundsValid =
                input.availableStartIndex !== null
                && input.availableEndIndex !== null
                && windowStart === input.availableStartIndex
                && windowEnd === input.availableEndIndex;
            }
          }
        }
        const linesAreContiguousOverPayloadWindow =
          hasValidPayloadWindow
          && input.normalizedLineCount === input.endIndex! - input.startIndex!
          && input.normalizedLinesContiguous;
        return {
          hasValidOlderRevisionAndLines,
          hasValidPayloadWindow,
          frameShapeAndAvailableBoundsValid,
          linesAreContiguousOverPayloadWindow,
        };
      },
    ),
    chip<
      readonly BufferFullTailAuthorityRow[],
      ClassifiedBufferFullTailAuthorityFacts,
      boolean
    >(
      'decide_buffer_full_tail_authority',
      'classified_buffer_full_tail_authority_facts',
      'buffer_is_authoritative_full_tail',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasValidOlderRevisionAndLines
              === facts.hasValidOlderRevisionAndLines
            && (
              candidate.hasValidPayloadWindow === undefined
              || candidate.hasValidPayloadWindow === facts.hasValidPayloadWindow
            )
            && (
              candidate.frameShapeAndAvailableBoundsValid === undefined
              || candidate.frameShapeAndAvailableBoundsValid
                === facts.frameShapeAndAvailableBoundsValid
            )
            && (
              candidate.linesAreContiguousOverPayloadWindow === undefined
              || candidate.linesAreContiguousOverPayloadWindow
                === facts.linesAreContiguousOverPayloadWindow
            ),
        ).authoritative,
    ),
  ],
);
