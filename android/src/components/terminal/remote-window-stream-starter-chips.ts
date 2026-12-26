import { STREAM_START_ADMISSION_INTENT_TABLE, STREAM_START_VIDEO_PROFILE_MODE_TABLE, STREAM_START_LAUNCH_DISPATCH_TABLE, STREAM_START_SETTLEMENT_POLICY_TABLE } from './remote-window-stream-starter-chips.tables.generated';
// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Remote Window Stream Start Admission & Pre-Launch Cleanup Intent Policy
//    Chip Spec §2.1 Cold Slot = readonly StreamStartAdmissionIntentRow[]
// ---------------------------------------------------------------------------

export type StreamStartAdmissionEventKind = 'SWITCH_TARGET' | 'START_STREAM';

export interface StreamStartAdmissionIntentRow {
  readonly useSwitchTargetEvent: boolean;
  readonly previousHadStream: boolean;
  readonly sameTargetRetry: boolean | undefined;
  readonly admissionEventKind: StreamStartAdmissionEventKind;
  readonly clearUntrackedState: boolean;
  readonly resetUntrackedViewport: boolean;
}


export interface StreamStartAdmissionIntentHotInput {
  readonly isTargetLocked: boolean;
  readonly streamStarted: boolean;
  readonly hasStreamId: boolean;
  readonly directLaunch: boolean;
  readonly isConnectingFsm: boolean;
  readonly sameTargetId: boolean;
  readonly takeover: boolean;
  readonly canAutoCompositeSameApp: boolean;
  readonly embedded: boolean;
  readonly embeddedFullscreen: boolean;
}

export interface StreamStartAdmissionIntentOutput {
  readonly admissionEventKind: StreamStartAdmissionEventKind;
  readonly previousHadStream: boolean;
  readonly sameTargetRetry: boolean;
  readonly clearUntrackedState: boolean;
  readonly resetUntrackedViewport: boolean;
  readonly autoCompositeSameApp: boolean;
  readonly selectionPresentationMode: 'floating' | 'fullscreen';
}

export const STREAM_START_ADMISSION_INTENT_CHIPS: WasmTerminalChip<readonly StreamStartAdmissionIntentRow[], StreamStartAdmissionIntentHotInput, StreamStartAdmissionIntentOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly StreamStartAdmissionIntentRow[]; input: StreamStartAdmissionIntentHotInput }, StreamStartAdmissionIntentOutput>('android_terminal_remote_window_stream_starter_admission_intent', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 2. Remote Window Initial Video Profile Sizing & Area-Scale Mode Policy
//    Chip Spec §2.1 Cold Slot = readonly StreamStartVideoProfileModeRow[]
// ---------------------------------------------------------------------------

export type StreamStartProfileResolverKind =
  | 'workspace-atlas'
  | 'single-target-policy';

export interface StreamStartVideoProfileModeRow {
  readonly hasWorkspaceAtlasTargets: boolean;
  readonly resolutionScaleIsNative: boolean | undefined;
  readonly hasMaxBitrateCap: boolean | undefined;
  readonly resolverKind: StreamStartProfileResolverKind;
  readonly computeAreaScaledProfile: boolean;
  readonly applyAreaScaledBitrate: boolean;
  readonly useNativeCaptureDimensions: boolean;
}


export interface StreamStartVideoProfileModeHotInput {
  readonly hasWorkspaceAtlasTargets: boolean;
  readonly resolutionScaleIsNative: boolean;
  readonly hasMaxBitrateCap: boolean;
  readonly ephemeralRecoverySmooth: boolean;
}

export interface StreamStartVideoProfileModeOutput {
  readonly resolverKind: StreamStartProfileResolverKind;
  readonly computeAreaScaledProfile: boolean;
  readonly applyAreaScaledBitrate: boolean;
  readonly useNativeCaptureDimensions: boolean;
  readonly forceSmoothPreference: boolean;
}

export const STREAM_START_VIDEO_PROFILE_MODE_CHIPS: WasmTerminalChip<readonly StreamStartVideoProfileModeRow[], StreamStartVideoProfileModeHotInput, StreamStartVideoProfileModeOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly StreamStartVideoProfileModeRow[]; input: StreamStartVideoProfileModeHotInput }, StreamStartVideoProfileModeOutput>('android_terminal_remote_window_stream_starter_video_profile_mode', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 3. Remote Window Stream Launch & Handoff Dispatch Policy
//    Chip Spec §2.1 Cold Slot = readonly StreamStartLaunchDispatchRow[]
// ---------------------------------------------------------------------------

export type StreamStartLaunchDispatchAction =
  | 'select-only-without-starter'
  | 'fail-missing-session-handoff'
  | 'fail-missing-session-direct'
  | 'begin-handoff-and-start'
  | 'begin-direct-and-start';

export interface StreamStartLaunchDispatchRow {
  readonly hasStartStreamCallback: boolean;
  readonly hasTargetSessionId: boolean | undefined;
  readonly hasPreviousStreamId: boolean | undefined;
  readonly dispatchAction: StreamStartLaunchDispatchAction;
}


export interface StreamStartLaunchDispatchHotInput {
  readonly hasStartStreamCallback: boolean;
  readonly trimmedTargetSessionIdLength: number;
  readonly hasPreviousStreamId: boolean;
}

export const STREAM_START_LAUNCH_DISPATCH_CHIPS: WasmTerminalChip<readonly StreamStartLaunchDispatchRow[], StreamStartLaunchDispatchHotInput, StreamStartLaunchDispatchAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly StreamStartLaunchDispatchRow[]; input: StreamStartLaunchDispatchHotInput }, StreamStartLaunchDispatchAction>('android_terminal_remote_window_stream_starter_launch_dispatch', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 4. Remote Window Stream Async Settlement Commit / Rollback Policy
//    Chip Spec §2.1 Cold Slot = readonly StreamStartSettlementPolicyRow[]
// ---------------------------------------------------------------------------

export type StreamStartSettlementOutcomeKind = 'resolved' | 'rejected';

export type StreamStartSettlementAction =
  | 'abort-stop-inactive'
  | 'commit-handoff'
  | 'commit-direct'
  | 'ignore-stale-rejection'
  | 'downgrade-handoff-to-direct-failure'
  | 'rollback-handoff-to-previous'
  | 'fail-direct-stream';

export interface StreamStartSettlementPolicyRow {
  readonly outcomeKind: StreamStartSettlementOutcomeKind;
  readonly requestStillOwned: boolean;
  readonly hasHandoff: boolean | undefined;
  readonly activeHandoffMatches: boolean | undefined;
  readonly downgradeHandoffFailureToDirect: boolean | undefined;
  readonly settlementAction: StreamStartSettlementAction;
}


export interface StreamStartSettlementPolicyHotInput {
  readonly outcomeKind: StreamStartSettlementOutcomeKind;
  readonly requestEpochMatches: boolean;
  readonly pendingFocusStreamMatches: boolean;
  readonly hasHandoff: boolean;
  readonly activeHandoffMatches: boolean;
  readonly previousWasInvalidated: boolean;
  readonly sameTargetRetry: boolean;
}

export const STREAM_START_SETTLEMENT_POLICY_CHIPS: WasmTerminalChip<readonly StreamStartSettlementPolicyRow[], StreamStartSettlementPolicyHotInput, StreamStartSettlementAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly StreamStartSettlementPolicyRow[]; input: StreamStartSettlementPolicyHotInput }, StreamStartSettlementAction>('android_terminal_remote_window_stream_starter_settlement_policy', { table: table, input: input });
  },
};

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export { STREAM_START_ADMISSION_INTENT_TABLE, STREAM_START_VIDEO_PROFILE_MODE_TABLE, STREAM_START_LAUNCH_DISPATCH_TABLE, STREAM_START_SETTLEMENT_POLICY_TABLE };
