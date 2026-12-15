import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Remote Window Video Render Primary Mode & Active Frame Step Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowVideoPrimaryModeRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowVideoPrimaryMode = 'detach' | 'failed' | 'active';
export type RemoteWindowVideoActiveStep =
  | 'none'
  | 'overviewCrop'
  | 'liveDecoded'
  | 'frozenReconnecting'
  | 'awaitingFirstFrame';

export interface RemoteWindowVideoPrimaryModeRow {
  readonly isDetachedIdle: boolean;
  readonly isUnbufferedError: boolean | undefined;
  readonly overviewCropVisible: boolean | undefined;
  readonly hasDecodedFrame: boolean | undefined;
  readonly frozenFrameAvailable: boolean | undefined;
  readonly primaryMode: RemoteWindowVideoPrimaryMode;
  readonly activeStep: RemoteWindowVideoActiveStep;
}

// @table:decisions module=remote_window_overlay_chips object=RemoteWindowVideoPrimaryModePolicy
export const REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE: readonly RemoteWindowVideoPrimaryModeRow[] =
  Object.freeze([
    {
      isDetachedIdle: true,
      isUnbufferedError: undefined,
      overviewCropVisible: undefined,
      hasDecodedFrame: undefined,
      frozenFrameAvailable: undefined,
      primaryMode: 'detach',
      activeStep: 'none',
    },
    {
      isDetachedIdle: false,
      isUnbufferedError: true,
      overviewCropVisible: undefined,
      hasDecodedFrame: undefined,
      frozenFrameAvailable: undefined,
      primaryMode: 'failed',
      activeStep: 'none',
    },
    {
      isDetachedIdle: false,
      isUnbufferedError: false,
      overviewCropVisible: true,
      hasDecodedFrame: undefined,
      frozenFrameAvailable: undefined,
      primaryMode: 'active',
      activeStep: 'overviewCrop',
    },
    {
      isDetachedIdle: false,
      isUnbufferedError: false,
      overviewCropVisible: false,
      hasDecodedFrame: true,
      frozenFrameAvailable: undefined,
      primaryMode: 'active',
      activeStep: 'liveDecoded',
    },
    {
      isDetachedIdle: false,
      isUnbufferedError: false,
      overviewCropVisible: false,
      hasDecodedFrame: false,
      frozenFrameAvailable: true,
      primaryMode: 'active',
      activeStep: 'frozenReconnecting',
    },
    {
      isDetachedIdle: false,
      isUnbufferedError: false,
      overviewCropVisible: false,
      hasDecodedFrame: false,
      frozenFrameAvailable: false,
      primaryMode: 'active',
      activeStep: 'awaitingFirstFrame',
    },
  ]);

export interface RemoteWindowVideoPrimaryModeHotInput {
  readonly streamStarted: boolean;
  readonly streamStatus: string;
  readonly overviewCropVisible: boolean;
  readonly hasDecodedFrame: boolean;
  readonly frozenFrameAvailable: boolean;
}

interface ClassifiedVideoPrimaryModeFacts {
  readonly isDetachedIdle: boolean;
  readonly isUnbufferedError: boolean;
  readonly overviewCropVisible: boolean;
  readonly hasDecodedFrame: boolean;
  readonly frozenFrameAvailable: boolean;
}

export interface RemoteWindowVideoPrimaryModeOutput {
  readonly primaryMode: RemoteWindowVideoPrimaryMode;
  readonly activeStep: RemoteWindowVideoActiveStep;
}

export const REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS: CompositeChip<
  readonly RemoteWindowVideoPrimaryModeRow[],
  RemoteWindowVideoPrimaryModeHotInput,
  RemoteWindowVideoPrimaryModeOutput
> = bindTypedChips(
  'remote_window_overlay.video_primary_mode.chips',
  'video_render_hot_facts',
  'video_render_mode_plan',
  [
    chip<
      readonly RemoteWindowVideoPrimaryModeRow[],
      RemoteWindowVideoPrimaryModeHotInput,
      ClassifiedVideoPrimaryModeFacts
    >(
      'classify_video_render_pipeline_facts',
      'video_render_hot_facts',
      'classified_video_render_facts',
      'Pure',
      (_table, input) => {
        const isErrorStatus = input.streamStatus === 'error';
        return {
          isDetachedIdle:
            !input.streamStarted && !input.frozenFrameAvailable && !isErrorStatus,
          isUnbufferedError: isErrorStatus && !input.frozenFrameAvailable,
          overviewCropVisible: input.overviewCropVisible,
          hasDecodedFrame: input.hasDecodedFrame,
          frozenFrameAvailable: input.frozenFrameAvailable,
        };
      },
    ),
    chip<
      readonly RemoteWindowVideoPrimaryModeRow[],
      ClassifiedVideoPrimaryModeFacts,
      RemoteWindowVideoPrimaryModeOutput
    >(
      'decide_video_render_mode_plan',
      'classified_video_render_facts',
      'video_render_mode_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isDetachedIdle === facts.isDetachedIdle
            && (
              candidate.isUnbufferedError === undefined
              || candidate.isUnbufferedError === facts.isUnbufferedError
            )
            && (
              candidate.overviewCropVisible === undefined
              || candidate.overviewCropVisible === facts.overviewCropVisible
            )
            && (
              candidate.hasDecodedFrame === undefined
              || candidate.hasDecodedFrame === facts.hasDecodedFrame
            )
            && (
              candidate.frozenFrameAvailable === undefined
              || candidate.frozenFrameAvailable === facts.frozenFrameAvailable
            ),
        );
        return {
          primaryMode: row.primaryMode,
          activeStep: row.activeStep,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Target Selection Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowTargetSelectionRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowTargetSelectionDisposition =
  | 'ignore-unselectable-phase'
  | 'fail-locked-missing-target'
  | 'fail-picker-missing-target'
  | 'rebind-locked-target'
  | 'enter-locked-target';

export interface RemoteWindowTargetSelectionRow {
  readonly isSelectablePhase: boolean;
  readonly targetFound: boolean | undefined;
  readonly isLockedPhase: boolean | undefined;
  readonly disposition: RemoteWindowTargetSelectionDisposition;
  readonly missingMessage: string | null;
}

// @table:decisions module=remote_window_overlay_chips object=RemoteWindowTargetSelectionPolicy
export const REMOTE_WINDOW_TARGET_SELECT_TABLE: readonly RemoteWindowTargetSelectionRow[] =
  Object.freeze([
    {
      isSelectablePhase: false,
      targetFound: undefined,
      isLockedPhase: undefined,
      disposition: 'ignore-unselectable-phase',
      missingMessage: null,
    },
    {
      isSelectablePhase: true,
      targetFound: false,
      isLockedPhase: true,
      disposition: 'fail-locked-missing-target',
      missingMessage: 'Selected remote window target is no longer in the catalog',
    },
    {
      isSelectablePhase: true,
      targetFound: false,
      isLockedPhase: false,
      disposition: 'fail-picker-missing-target',
      missingMessage: 'Selected remote window target is no longer in the catalog',
    },
    {
      isSelectablePhase: true,
      targetFound: true,
      isLockedPhase: true,
      disposition: 'rebind-locked-target',
      missingMessage: null,
    },
    {
      isSelectablePhase: true,
      targetFound: true,
      isLockedPhase: false,
      disposition: 'enter-locked-target',
      missingMessage: null,
    },
  ]);

export interface RemoteWindowTargetSelectHotInput {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly targetFound: boolean;
  readonly targetKind?: string;
  readonly targetAppBundleId?: string | null;
  readonly nonCompositeBundleId: string;
}

interface ClassifiedTargetSelectFacts {
  readonly isSelectablePhase: boolean;
  readonly isLockedPhase: boolean;
  readonly targetFound: boolean;
  readonly shouldAutoComposite: boolean;
}

export interface RemoteWindowTargetSelectOutput {
  readonly disposition: RemoteWindowTargetSelectionDisposition;
  readonly shouldAutoComposite: boolean;
  readonly missingMessage: string | null;
}

export const REMOTE_WINDOW_TARGET_SELECT_CHIPS: CompositeChip<
  readonly RemoteWindowTargetSelectionRow[],
  RemoteWindowTargetSelectHotInput,
  RemoteWindowTargetSelectOutput
> = bindTypedChips(
  'remote_window_overlay.target_select.chips',
  'overlay_target_select_facts',
  'overlay_target_select_plan',
  [
    chip<
      readonly RemoteWindowTargetSelectionRow[],
      RemoteWindowTargetSelectHotInput,
      ClassifiedTargetSelectFacts
    >(
      'classify_overlay_target_select_facts',
      'overlay_target_select_facts',
      'classified_overlay_target_select_facts',
      'Pure',
      (_table, input) => ({
        isSelectablePhase:
          input.phase === 'pickerOpen' || input.phase === 'targetLocked',
        isLockedPhase: input.phase === 'targetLocked',
        targetFound: input.targetFound,
        shouldAutoComposite:
          input.targetFound
          && (
            input.targetKind !== 'app-window'
            || (input.targetAppBundleId?.trim() || '') !== input.nonCompositeBundleId
          ),
      }),
    ),
    chip<
      readonly RemoteWindowTargetSelectionRow[],
      ClassifiedTargetSelectFacts,
      RemoteWindowTargetSelectOutput
    >(
      'decide_overlay_target_select_plan',
      'classified_overlay_target_select_facts',
      'overlay_target_select_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isSelectablePhase === facts.isSelectablePhase
            && (
              candidate.targetFound === undefined
              || candidate.targetFound === facts.targetFound
            )
            && (
              candidate.isLockedPhase === undefined
              || candidate.isLockedPhase === facts.isLockedPhase
            ),
        );
        return {
          disposition: row.disposition,
          shouldAutoComposite: facts.shouldAutoComposite,
          missingMessage: row.missingMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Remote Window Fresh Target Resolution
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowFreshTargetMatchRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowFreshTargetMatchSource =
  | 'exact-stream-target-id'
  | 'unique-window-identity'
  | 'unique-app-bundle-pid'
  | 'no-match';

export interface RemoteWindowFreshTargetMatchRow {
  readonly hasExactTargetIdMatch: boolean;
  readonly hasUniqueWindowMatch: boolean | undefined;
  readonly eligibleForAppPidFallback: boolean | undefined;
  readonly hasUniqueAppPidMatch: boolean | undefined;
  readonly matchSource: RemoteWindowFreshTargetMatchSource;
}

// @table:decisions module=remote_window_overlay_chips object=RemoteWindowFreshTargetResolution
export const REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE: readonly RemoteWindowFreshTargetMatchRow[] =
  Object.freeze([
    {
      hasExactTargetIdMatch: true,
      hasUniqueWindowMatch: undefined,
      eligibleForAppPidFallback: undefined,
      hasUniqueAppPidMatch: undefined,
      matchSource: 'exact-stream-target-id',
    },
    {
      hasExactTargetIdMatch: false,
      hasUniqueWindowMatch: true,
      eligibleForAppPidFallback: undefined,
      hasUniqueAppPidMatch: undefined,
      matchSource: 'unique-window-identity',
    },
    {
      hasExactTargetIdMatch: false,
      hasUniqueWindowMatch: false,
      eligibleForAppPidFallback: false,
      hasUniqueAppPidMatch: undefined,
      matchSource: 'no-match',
    },
    {
      hasExactTargetIdMatch: false,
      hasUniqueWindowMatch: false,
      eligibleForAppPidFallback: true,
      hasUniqueAppPidMatch: true,
      matchSource: 'unique-app-bundle-pid',
    },
    {
      hasExactTargetIdMatch: false,
      hasUniqueWindowMatch: false,
      eligibleForAppPidFallback: true,
      hasUniqueAppPidMatch: false,
      matchSource: 'no-match',
    },
  ]);

export interface RemoteWindowFreshTargetMatchHotInput {
  readonly hasExactTargetIdMatch: boolean;
  readonly exactWindowMatchCount: number;
  readonly selectedKind: string;
  readonly appBundleId?: string | null;
  readonly pid?: number | null;
  readonly appPidMatchCount: number;
}

interface ClassifiedFreshTargetMatchFacts {
  readonly hasExactTargetIdMatch: boolean;
  readonly hasUniqueWindowMatch: boolean;
  readonly eligibleForAppPidFallback: boolean;
  readonly hasUniqueAppPidMatch: boolean;
}

export const REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS: CompositeChip<
  readonly RemoteWindowFreshTargetMatchRow[],
  RemoteWindowFreshTargetMatchHotInput,
  RemoteWindowFreshTargetMatchSource
> = bindTypedChips(
  'remote_window_overlay.fresh_target_match.chips',
  'fresh_target_candidate_counts',
  'fresh_target_match_source',
  [
    chip<
      readonly RemoteWindowFreshTargetMatchRow[],
      RemoteWindowFreshTargetMatchHotInput,
      ClassifiedFreshTargetMatchFacts
    >(
      'classify_fresh_target_candidate_counts',
      'fresh_target_candidate_counts',
      'classified_fresh_target_facts',
      'Pure',
      (_table, input) => ({
        hasExactTargetIdMatch: input.hasExactTargetIdMatch,
        hasUniqueWindowMatch: input.exactWindowMatchCount === 1,
        eligibleForAppPidFallback:
          input.selectedKind === 'app-window'
          && Boolean(input.appBundleId?.trim())
          && Boolean(input.pid),
        hasUniqueAppPidMatch: input.appPidMatchCount === 1,
      }),
    ),
    chip<
      readonly RemoteWindowFreshTargetMatchRow[],
      ClassifiedFreshTargetMatchFacts,
      RemoteWindowFreshTargetMatchSource
    >(
      'decide_fresh_target_match_source',
      'classified_fresh_target_facts',
      'fresh_target_match_source',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasExactTargetIdMatch === facts.hasExactTargetIdMatch
            && (
              candidate.hasUniqueWindowMatch === undefined
              || candidate.hasUniqueWindowMatch === facts.hasUniqueWindowMatch
            )
            && (
              candidate.eligibleForAppPidFallback === undefined
              || candidate.eligibleForAppPidFallback === facts.eligibleForAppPidFallback
            )
            && (
              candidate.hasUniqueAppPidMatch === undefined
              || candidate.hasUniqueAppPidMatch === facts.hasUniqueAppPidMatch
            ),
        ).matchSource,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Remote Window Stream Setup Admission
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowStreamSetupRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowStreamSetupAction =
  | 'ignore-not-locked'
  | 'fail-missing-stream-id'
  | 'noop-already-active-stream'
  | 'admit-and-start-stream';

export interface RemoteWindowStreamSetupRow {
  readonly isTargetLocked: boolean;
  readonly hasStreamId: boolean | undefined;
  readonly isDuplicateActiveStream: boolean | undefined;
  readonly action: RemoteWindowStreamSetupAction;
  readonly errorMessage: string | null;
}

// @table:decisions module=remote_window_overlay_chips object=RemoteWindowStreamSetupAdmission
export const REMOTE_WINDOW_STREAM_SETUP_TABLE: readonly RemoteWindowStreamSetupRow[] =
  Object.freeze([
    {
      isTargetLocked: false,
      hasStreamId: undefined,
      isDuplicateActiveStream: undefined,
      action: 'ignore-not-locked',
      errorMessage: null,
    },
    {
      isTargetLocked: true,
      hasStreamId: false,
      isDuplicateActiveStream: undefined,
      action: 'fail-missing-stream-id',
      errorMessage: 'Remote window stream requires streamId',
    },
    {
      isTargetLocked: true,
      hasStreamId: true,
      isDuplicateActiveStream: true,
      action: 'noop-already-active-stream',
      errorMessage: null,
    },
    {
      isTargetLocked: true,
      hasStreamId: true,
      isDuplicateActiveStream: false,
      action: 'admit-and-start-stream',
      errorMessage: null,
    },
  ]);

export interface RemoteWindowStreamSetupHotInput {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly rawStreamId: string;
  readonly currentStreamId?: string;
  readonly currentStreamStatus?: string;
}

interface ClassifiedStreamSetupFacts {
  readonly isTargetLocked: boolean;
  readonly normalizedStreamId: string;
  readonly hasStreamId: boolean;
  readonly isDuplicateActiveStream: boolean;
}

export interface RemoteWindowStreamSetupOutput {
  readonly action: RemoteWindowStreamSetupAction;
  readonly normalizedStreamId: string;
  readonly errorMessage: string | null;
}

export const REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS: CompositeChip<
  readonly RemoteWindowStreamSetupRow[],
  RemoteWindowStreamSetupHotInput,
  RemoteWindowStreamSetupOutput
> = bindTypedChips(
  'remote_window_overlay.stream_setup_admit.chips',
  'stream_setup_request_facts',
  'stream_setup_admission_plan',
  [
    chip<
      readonly RemoteWindowStreamSetupRow[],
      RemoteWindowStreamSetupHotInput,
      ClassifiedStreamSetupFacts
    >(
      'normalize_stream_setup_request_facts',
      'stream_setup_request_facts',
      'classified_stream_setup_facts',
      'Pure',
      (_table, input) => {
        const normalizedStreamId = input.rawStreamId.trim();
        return {
          isTargetLocked: input.phase === 'targetLocked',
          normalizedStreamId,
          hasStreamId: normalizedStreamId.length > 0,
          isDuplicateActiveStream:
            normalizedStreamId.length > 0
            && input.currentStreamId === normalizedStreamId
            && input.currentStreamStatus !== 'error',
        };
      },
    ),
    chip<
      readonly RemoteWindowStreamSetupRow[],
      ClassifiedStreamSetupFacts,
      RemoteWindowStreamSetupOutput
    >(
      'decide_stream_setup_admission_plan',
      'classified_stream_setup_facts',
      'stream_setup_admission_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isTargetLocked === facts.isTargetLocked
            && (
              candidate.hasStreamId === undefined
              || candidate.hasStreamId === facts.hasStreamId
            )
            && (
              candidate.isDuplicateActiveStream === undefined
              || candidate.isDuplicateActiveStream === facts.isDuplicateActiveStream
            ),
        );
        return {
          action: row.action,
          normalizedStreamId: facts.normalizedStreamId,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);
