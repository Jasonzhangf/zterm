// @policy-table
import {
  evalNetworkWasm,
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

export interface RemoteWindowVideoPrimaryModeOutput {
  readonly primaryMode: RemoteWindowVideoPrimaryMode;
  readonly activeStep: RemoteWindowVideoActiveStep;
}

export const REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS: WasmTerminalChip<readonly RemoteWindowVideoPrimaryModeRow[], RemoteWindowVideoPrimaryModeHotInput, RemoteWindowVideoPrimaryModeOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowVideoPrimaryModeRow[]; input: RemoteWindowVideoPrimaryModeHotInput }, RemoteWindowVideoPrimaryModeOutput>('android_terminal_remote_window_overlay_video_primary_mode', { table: table, input: input });
  },
};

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

export interface RemoteWindowTargetSelectOutput {
  readonly disposition: RemoteWindowTargetSelectionDisposition;
  readonly shouldAutoComposite: boolean;
  readonly missingMessage: string | null;
}

export const REMOTE_WINDOW_TARGET_SELECT_CHIPS: WasmTerminalChip<readonly RemoteWindowTargetSelectionRow[], RemoteWindowTargetSelectHotInput, RemoteWindowTargetSelectOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowTargetSelectionRow[]; input: RemoteWindowTargetSelectHotInput }, RemoteWindowTargetSelectOutput>('android_terminal_remote_window_overlay_target_select', { table: table, input: input });
  },
};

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

export const REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS: WasmTerminalChip<readonly RemoteWindowFreshTargetMatchRow[], RemoteWindowFreshTargetMatchHotInput, RemoteWindowFreshTargetMatchSource> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowFreshTargetMatchRow[]; input: RemoteWindowFreshTargetMatchHotInput }, RemoteWindowFreshTargetMatchSource>('android_terminal_remote_window_overlay_fresh_target_match', { table: table, input: input });
  },
};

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

export interface RemoteWindowStreamSetupOutput {
  readonly action: RemoteWindowStreamSetupAction;
  readonly normalizedStreamId: string;
  readonly errorMessage: string | null;
}

export const REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS: WasmTerminalChip<readonly RemoteWindowStreamSetupRow[], RemoteWindowStreamSetupHotInput, RemoteWindowStreamSetupOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowStreamSetupRow[]; input: RemoteWindowStreamSetupHotInput }, RemoteWindowStreamSetupOutput>('android_terminal_remote_window_overlay_stream_setup_admit', { table: table, input: input });
  },
};

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
