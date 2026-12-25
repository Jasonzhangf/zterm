// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliMirrorConsumerChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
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

export const CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS: WasmCliMirrorConsumerChip<
  readonly CliMirrorEffectiveBoundsRow[],
  CliMirrorEffectiveBoundsHotInput,
  CliMirrorBoundsSource
> = {
  run(table, input) {
    return matchPolicyTable<CliMirrorBoundsSource>({
      table,
      input,
      factExprs: {
        hasHead: E.get('input.hasHead'),
        headNotBehindCurrentBody: E.and(
          E.get('input.hasHead'),
          E.or(
            E.not(E.get('input.bodyMatchesSessionEpoch')),
            E.gte(E.get('input.headRevision'), E.get('input.bodyRevision')),
          ),
        ),
        bodyMatchesSessionEpoch: E.get('input.bodyMatchesSessionEpoch'),
      },
      scalarField: 'source',
    });
  },
};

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

export const CLI_MIRROR_VISIBLE_REQUEST_CHIPS: WasmCliMirrorConsumerChip<
  readonly CliMirrorVisibleRequestRow[],
  CliMirrorVisibleRequestHotInput,
  CliMirrorVisibleRequestRouteAction
> = {
  run(table, input) {
    return matchPolicyTable<CliMirrorVisibleRequestRouteAction>({
      table,
      input,
      factExprs: {
        hasVisibleDemand: E.get('input.hasVisibleDemand'),
        hasHead: E.get('input.hasHead'),
        needsTailRefresh: E.or(
          E.not(E.get('input.bodyMatchesSessionEpoch')),
          E.get('input.shouldPullFollowTail'),
        ),
      },
      scalarField: 'route',
    });
  },
};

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

export const CLI_MIRROR_HEAD_EPOCH_CHIPS: WasmCliMirrorConsumerChip<
  readonly CliMirrorHeadEpochRow[],
  CliMirrorHeadEpochHotInput,
  CliMirrorHeadEpochOutput
> = {
  run(table, input) {
    const startsNewEpoch = E.lt(
      E.get('input.nextHeadRevision'),
      E.get('input.resetBoundaryRevision'),
    );
    const hasPositiveCeiling = E.gt(E.get('input.maxKnownRevision'), 0);
    const rejectedCeiling = E.get('input.rejectedEpochRevisionCeiling');
    return matchPolicyTable<CliMirrorHeadEpochOutput>({
      table,
      input,
      factExprs: {
        startsNewEpoch,
        hasPositiveCeiling,
        clearsRejectedCeiling: E.when(
          E.eq(rejectedCeiling, null),
          false,
          E.gt(E.get('input.nextHeadRevision'), rejectedCeiling),
        ),
      },
      outputExprs: {
        action: E.get('row.action'),
        startsNewEpoch,
        nextRejectedCeiling: E.when(
          E.eq(E.get('row.action'), 'reset-epoch-with-ceiling'),
          E.get('input.maxKnownRevision'),
          null,
        ),
      },
    });
  },
};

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

export const CLI_MIRROR_FRAME_REJECTION_CHIPS: WasmCliMirrorConsumerChip<
  readonly CliMirrorFrameRejectionRow[],
  CliMirrorFrameRejectionHotInput,
  CliMirrorFrameRejectionOutput
> = {
  run(table, input) {
    const currentError = E.get('input.currentErrorRevision');
    const repairRevision = E.get('input.rejectionRepairRevision');
    const headRevision = E.get('input.headRevision');
    const targetRevision = E.when(
      E.ne(repairRevision, null),
      repairRevision,
      E.when(E.and(E.ne(headRevision, null), E.gt(headRevision, 0)), headRevision, null),
    );
    return matchPolicyTable<CliMirrorFrameRejectionOutput>({
      table,
      input,
      factExprs: {
        isStaleFrame: E.eq(E.get('input.rejectionError'), 'stale-frame'),
        isOlderThanRecordedError: E.and(
          E.ne(currentError, null),
          E.ne(repairRevision, null),
          E.lt(repairRevision, currentError),
        ),
        hasRepairRange: E.get('input.hasRepairRange'),
        alreadyDispatchedForTarget: E.when(
          E.eq(targetRevision, null),
          false,
          E.contains(E.get('input.dispatchedRevisions'), targetRevision),
        ),
      },
      outputFields: ['disposition', 'repairStatus'],
      outputExprs: { targetRevision },
    });
  },
};
