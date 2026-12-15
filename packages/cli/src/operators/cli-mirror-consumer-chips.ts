import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';
import type {
  BufferFrameAssemblyError,
} from '../../../shared/src/terminal/buffer-frame-assembly/session-buffer-frame-assembly.js';

// ---------------------------------------------------------------------------
// 1. CLI Mirror Effective Bounds Policy
//    Chip Spec §2.1 Cold Slot = readonly CliMirrorEffectiveBoundsRow[]
// ---------------------------------------------------------------------------

export type CliMirrorBoundsSource =
  | 'use-head-bounds'
  | 'use-current-body-bounds'
  | 'no-bounds-available';

export interface CliMirrorEffectiveBoundsRow {
  readonly hasHead: boolean;
  readonly headNotBehindCurrentBody: boolean | undefined;
  readonly bodyMatchesSessionEpoch: boolean | undefined;
  readonly source: CliMirrorBoundsSource;
}

// @table:decisions module=cli_mirror_consumer_chips object=CliMirrorEffectiveBoundsPolicy
export const CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE: readonly CliMirrorEffectiveBoundsRow[] =
  Object.freeze([
    {
      hasHead: true,
      headNotBehindCurrentBody: true,
      bodyMatchesSessionEpoch: undefined,
      source: 'use-head-bounds',
    },
    {
      hasHead: true,
      headNotBehindCurrentBody: false,
      bodyMatchesSessionEpoch: undefined,
      source: 'use-current-body-bounds',
    },
    {
      hasHead: false,
      headNotBehindCurrentBody: undefined,
      bodyMatchesSessionEpoch: true,
      source: 'use-current-body-bounds',
    },
    {
      hasHead: false,
      headNotBehindCurrentBody: undefined,
      bodyMatchesSessionEpoch: false,
      source: 'no-bounds-available',
    },
  ]);

export interface CliMirrorEffectiveBoundsHotInput {
  readonly hasHead: boolean;
  readonly headRevision: number;
  readonly bodyMatchesSessionEpoch: boolean;
  readonly bodyRevision: number;
}

interface ClassifiedMirrorEffectiveBoundsFacts {
  readonly hasHead: boolean;
  readonly headNotBehindCurrentBody: boolean;
  readonly bodyMatchesSessionEpoch: boolean;
}

export const CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS: CompositeChip<
  readonly CliMirrorEffectiveBoundsRow[],
  CliMirrorEffectiveBoundsHotInput,
  CliMirrorBoundsSource
> = bindTypedChips(
  'cli_mirror.effective_bounds.chips',
  'mirror_bounds_authority_facts',
  'mirror_bounds_source',
  [
    chip<
      readonly CliMirrorEffectiveBoundsRow[],
      CliMirrorEffectiveBoundsHotInput,
      ClassifiedMirrorEffectiveBoundsFacts
    >(
      'classify_mirror_bounds_authority',
      'mirror_bounds_authority_facts',
      'classified_mirror_bounds_facts',
      'Pure',
      (_table, input) => ({
        hasHead: input.hasHead,
        headNotBehindCurrentBody:
          input.hasHead
          && (!input.bodyMatchesSessionEpoch || input.headRevision >= input.bodyRevision),
        bodyMatchesSessionEpoch: input.bodyMatchesSessionEpoch,
      }),
    ),
    chip<
      readonly CliMirrorEffectiveBoundsRow[],
      ClassifiedMirrorEffectiveBoundsFacts,
      CliMirrorBoundsSource
    >(
      'decide_mirror_bounds_source',
      'classified_mirror_bounds_facts',
      'mirror_bounds_source',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasHead === facts.hasHead
            && (
              candidate.headNotBehindCurrentBody === undefined
              || candidate.headNotBehindCurrentBody === facts.headNotBehindCurrentBody
            )
            && (
              candidate.bodyMatchesSessionEpoch === undefined
              || candidate.bodyMatchesSessionEpoch === facts.bodyMatchesSessionEpoch
            ),
        ).source,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. CLI Mirror Visible Buffer Request Route
//    Chip Spec §2.1 Cold Slot = readonly CliMirrorVisibleRequestRow[]
// ---------------------------------------------------------------------------

export type CliMirrorVisibleRequestRouteAction =
  | 'noop-no-demand'
  | 'request-debounced-head'
  | 'request-tail-refresh'
  | 'request-reading-gap-repair';

export interface CliMirrorVisibleRequestRow {
  readonly hasVisibleDemand: boolean;
  readonly hasHead: boolean | undefined;
  readonly needsTailRefresh: boolean | undefined;
  readonly route: CliMirrorVisibleRequestRouteAction;
}

// @table:decisions module=cli_mirror_consumer_chips object=CliMirrorVisibleRequestRoute
export const CLI_MIRROR_VISIBLE_REQUEST_TABLE: readonly CliMirrorVisibleRequestRow[] =
  Object.freeze([
    {
      hasVisibleDemand: false,
      hasHead: undefined,
      needsTailRefresh: undefined,
      route: 'noop-no-demand',
    },
    {
      hasVisibleDemand: true,
      hasHead: false,
      needsTailRefresh: undefined,
      route: 'request-debounced-head',
    },
    {
      hasVisibleDemand: true,
      hasHead: true,
      needsTailRefresh: true,
      route: 'request-tail-refresh',
    },
    {
      hasVisibleDemand: true,
      hasHead: true,
      needsTailRefresh: false,
      route: 'request-reading-gap-repair',
    },
  ]);

export interface CliMirrorVisibleRequestHotInput {
  readonly hasVisibleDemand: boolean;
  readonly hasHead: boolean;
  readonly bodyMatchesSessionEpoch: boolean;
  readonly shouldPullFollowTail: boolean;
}

interface ClassifiedMirrorVisibleRequestFacts {
  readonly hasVisibleDemand: boolean;
  readonly hasHead: boolean;
  readonly needsTailRefresh: boolean;
}

export const CLI_MIRROR_VISIBLE_REQUEST_CHIPS: CompositeChip<
  readonly CliMirrorVisibleRequestRow[],
  CliMirrorVisibleRequestHotInput,
  CliMirrorVisibleRequestRouteAction
> = bindTypedChips(
  'cli_mirror.visible_request_route.chips',
  'mirror_visible_demand_facts',
  'mirror_visible_request_route',
  [
    chip<
      readonly CliMirrorVisibleRequestRow[],
      CliMirrorVisibleRequestHotInput,
      ClassifiedMirrorVisibleRequestFacts
    >(
      'classify_mirror_visible_demand_facts',
      'mirror_visible_demand_facts',
      'classified_mirror_visible_facts',
      'Pure',
      (_table, input) => ({
        hasVisibleDemand: input.hasVisibleDemand,
        hasHead: input.hasHead,
        needsTailRefresh:
          !input.bodyMatchesSessionEpoch || input.shouldPullFollowTail,
      }),
    ),
    chip<
      readonly CliMirrorVisibleRequestRow[],
      ClassifiedMirrorVisibleRequestFacts,
      CliMirrorVisibleRequestRouteAction
    >(
      'decide_mirror_visible_request_route',
      'classified_mirror_visible_facts',
      'mirror_visible_request_route',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasVisibleDemand === facts.hasVisibleDemand
            && (
              candidate.hasHead === undefined
              || candidate.hasHead === facts.hasHead
            )
            && (
              candidate.needsTailRefresh === undefined
              || candidate.needsTailRefresh === facts.needsTailRefresh
            ),
        ).route,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. CLI Mirror Head Epoch Transition Policy
//    Chip Spec §2.1 Cold Slot = readonly CliMirrorHeadEpochRow[]
// ---------------------------------------------------------------------------

export type CliMirrorHeadEpochAction =
  | 'reset-epoch-with-ceiling'
  | 'reset-epoch-without-ceiling'
  | 'advance-head-and-clear-ceiling'
  | 'advance-head-keep-epoch';

export interface CliMirrorHeadEpochRow {
  readonly startsNewEpoch: boolean;
  readonly hasPositiveCeiling: boolean | undefined;
  readonly clearsRejectedCeiling: boolean | undefined;
  readonly action: CliMirrorHeadEpochAction;
}

// @table:decisions module=cli_mirror_consumer_chips object=CliMirrorHeadEpochTransition
export const CLI_MIRROR_HEAD_EPOCH_TABLE: readonly CliMirrorHeadEpochRow[] =
  Object.freeze([
    {
      startsNewEpoch: true,
      hasPositiveCeiling: true,
      clearsRejectedCeiling: undefined,
      action: 'reset-epoch-with-ceiling',
    },
    {
      startsNewEpoch: true,
      hasPositiveCeiling: false,
      clearsRejectedCeiling: undefined,
      action: 'reset-epoch-without-ceiling',
    },
    {
      startsNewEpoch: false,
      hasPositiveCeiling: undefined,
      clearsRejectedCeiling: true,
      action: 'advance-head-and-clear-ceiling',
    },
    {
      startsNewEpoch: false,
      hasPositiveCeiling: undefined,
      clearsRejectedCeiling: false,
      action: 'advance-head-keep-epoch',
    },
  ]);

export interface CliMirrorHeadEpochHotInput {
  readonly nextHeadRevision: number;
  readonly resetBoundaryRevision: number;
  readonly maxKnownRevision: number;
  readonly rejectedEpochRevisionCeiling: number | null;
}

interface ClassifiedMirrorHeadEpochFacts {
  readonly startsNewEpoch: boolean;
  readonly hasPositiveCeiling: boolean;
  readonly clearsRejectedCeiling: boolean;
  readonly computedCeiling: number | null;
}

export interface CliMirrorHeadEpochOutput {
  readonly action: CliMirrorHeadEpochAction;
  readonly startsNewEpoch: boolean;
  readonly nextRejectedCeiling: number | null;
}

export const CLI_MIRROR_HEAD_EPOCH_CHIPS: CompositeChip<
  readonly CliMirrorHeadEpochRow[],
  CliMirrorHeadEpochHotInput,
  CliMirrorHeadEpochOutput
> = bindTypedChips(
  'cli_mirror.head_epoch_transition.chips',
  'mirror_head_revision_facts',
  'mirror_head_epoch_transition',
  [
    chip<
      readonly CliMirrorHeadEpochRow[],
      CliMirrorHeadEpochHotInput,
      ClassifiedMirrorHeadEpochFacts
    >(
      'classify_mirror_head_epoch_boundary',
      'mirror_head_revision_facts',
      'classified_mirror_head_epoch_facts',
      'Pure',
      (_table, input) => ({
        startsNewEpoch: input.nextHeadRevision < input.resetBoundaryRevision,
        hasPositiveCeiling: input.maxKnownRevision > 0,
        clearsRejectedCeiling:
          input.rejectedEpochRevisionCeiling !== null
          && input.nextHeadRevision > input.rejectedEpochRevisionCeiling,
        computedCeiling: input.maxKnownRevision > 0 ? input.maxKnownRevision : null,
      }),
    ),
    chip<
      readonly CliMirrorHeadEpochRow[],
      ClassifiedMirrorHeadEpochFacts,
      CliMirrorHeadEpochOutput
    >(
      'decide_mirror_head_epoch_transition',
      'classified_mirror_head_epoch_facts',
      'mirror_head_epoch_transition',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.startsNewEpoch === facts.startsNewEpoch
            && (
              candidate.hasPositiveCeiling === undefined
              || candidate.hasPositiveCeiling === facts.hasPositiveCeiling
            )
            && (
              candidate.clearsRejectedCeiling === undefined
              || candidate.clearsRejectedCeiling === facts.clearsRejectedCeiling
            ),
        );
        return {
          action: row.action,
          startsNewEpoch: facts.startsNewEpoch,
          nextRejectedCeiling:
            row.action === 'reset-epoch-with-ceiling' ? facts.computedCeiling : null,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. CLI Mirror Frame Rejection Policy
//    Chip Spec §2.1 Cold Slot = readonly CliMirrorFrameRejectionRow[]
// ---------------------------------------------------------------------------

export type CliMirrorFrameRejectionDisposition =
  | 'keep-pending-only'
  | 'record-error-unavailable'
  | 'record-error-already-dispatched'
  | 'record-error-and-dispatch-repair';

export interface CliMirrorFrameRejectionRow {
  readonly isStaleFrame: boolean;
  readonly isOlderThanRecordedError: boolean | undefined;
  readonly hasRepairRange: boolean | undefined;
  readonly alreadyDispatchedForTarget: boolean | undefined;
  readonly disposition: CliMirrorFrameRejectionDisposition;
  readonly repairStatus: 'unavailable' | 'dispatched' | 'pending' | null;
}

// @table:decisions module=cli_mirror_consumer_chips object=CliMirrorFrameRejectionPolicy
export const CLI_MIRROR_FRAME_REJECTION_TABLE: readonly CliMirrorFrameRejectionRow[] =
  Object.freeze([
    {
      isStaleFrame: true,
      isOlderThanRecordedError: undefined,
      hasRepairRange: undefined,
      alreadyDispatchedForTarget: undefined,
      disposition: 'keep-pending-only',
      repairStatus: null,
    },
    {
      isStaleFrame: false,
      isOlderThanRecordedError: true,
      hasRepairRange: undefined,
      alreadyDispatchedForTarget: undefined,
      disposition: 'keep-pending-only',
      repairStatus: null,
    },
    {
      isStaleFrame: false,
      isOlderThanRecordedError: false,
      hasRepairRange: false,
      alreadyDispatchedForTarget: undefined,
      disposition: 'record-error-unavailable',
      repairStatus: 'unavailable',
    },
    {
      isStaleFrame: false,
      isOlderThanRecordedError: false,
      hasRepairRange: true,
      alreadyDispatchedForTarget: true,
      disposition: 'record-error-already-dispatched',
      repairStatus: 'dispatched',
    },
    {
      isStaleFrame: false,
      isOlderThanRecordedError: false,
      hasRepairRange: true,
      alreadyDispatchedForTarget: false,
      disposition: 'record-error-and-dispatch-repair',
      repairStatus: 'pending',
    },
  ]);

export interface CliMirrorFrameRejectionHotInput {
  readonly rejectionError: BufferFrameAssemblyError;
  readonly currentErrorRevision: number | null;
  readonly rejectionRepairRevision: number | null;
  readonly headRevision: number | null;
  readonly hasRepairRange: boolean;
  readonly dispatchedRevisions: readonly number[];
}

interface ClassifiedMirrorFrameRejectionFacts {
  readonly isStaleFrame: boolean;
  readonly isOlderThanRecordedError: boolean;
  readonly targetRevision: number | null;
  readonly hasRepairRange: boolean;
  readonly alreadyDispatchedForTarget: boolean;
}

export interface CliMirrorFrameRejectionOutput {
  readonly disposition: CliMirrorFrameRejectionDisposition;
  readonly targetRevision: number | null;
  readonly repairStatus: 'unavailable' | 'dispatched' | 'pending' | null;
}

export const CLI_MIRROR_FRAME_REJECTION_CHIPS: CompositeChip<
  readonly CliMirrorFrameRejectionRow[],
  CliMirrorFrameRejectionHotInput,
  CliMirrorFrameRejectionOutput
> = bindTypedChips(
  'cli_mirror.frame_rejection.chips',
  'mirror_frame_rejection_facts',
  'mirror_frame_rejection_plan',
  [
    chip<
      readonly CliMirrorFrameRejectionRow[],
      CliMirrorFrameRejectionHotInput,
      ClassifiedMirrorFrameRejectionFacts
    >(
      'classify_mirror_frame_rejection_facts',
      'mirror_frame_rejection_facts',
      'classified_mirror_frame_rejection_facts',
      'Pure',
      (_table, input) => {
        const targetRevision =
          input.rejectionRepairRevision
          ?? (input.headRevision !== null && input.headRevision > 0
            ? input.headRevision
            : null);
        return {
          isStaleFrame: input.rejectionError === 'stale-frame',
          isOlderThanRecordedError:
            input.currentErrorRevision !== null
            && input.rejectionRepairRevision !== null
            && input.rejectionRepairRevision < input.currentErrorRevision,
          targetRevision,
          hasRepairRange: input.hasRepairRange,
          alreadyDispatchedForTarget:
            targetRevision !== null
            && input.dispatchedRevisions.includes(targetRevision),
        };
      },
    ),
    chip<
      readonly CliMirrorFrameRejectionRow[],
      ClassifiedMirrorFrameRejectionFacts,
      CliMirrorFrameRejectionOutput
    >(
      'decide_mirror_frame_rejection_plan',
      'classified_mirror_frame_rejection_facts',
      'mirror_frame_rejection_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isStaleFrame === facts.isStaleFrame
            && (
              candidate.isOlderThanRecordedError === undefined
              || candidate.isOlderThanRecordedError === facts.isOlderThanRecordedError
            )
            && (
              candidate.hasRepairRange === undefined
              || candidate.hasRepairRange === facts.hasRepairRange
            )
            && (
              candidate.alreadyDispatchedForTarget === undefined
              || candidate.alreadyDispatchedForTarget === facts.alreadyDispatchedForTarget
            ),
        );
        return {
          disposition: row.disposition,
          targetRevision: facts.targetRevision,
          repairStatus: row.repairStatus,
        };
      },
    ),
  ],
);
