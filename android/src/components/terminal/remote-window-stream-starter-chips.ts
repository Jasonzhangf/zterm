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

// @table:decisions module=remote_window_stream_starter_chips object=RemoteWindowStreamStartAdmissionPolicy
export const STREAM_START_ADMISSION_INTENT_TABLE: readonly StreamStartAdmissionIntentRow[] =
  Object.freeze([
    {
      useSwitchTargetEvent: true,
      previousHadStream: true,
      sameTargetRetry: undefined,
      admissionEventKind: 'SWITCH_TARGET',
      clearUntrackedState: false,
      resetUntrackedViewport: false,
    },
    {
      useSwitchTargetEvent: true,
      previousHadStream: false,
      sameTargetRetry: true,
      admissionEventKind: 'SWITCH_TARGET',
      clearUntrackedState: true,
      resetUntrackedViewport: false,
    },
    {
      useSwitchTargetEvent: true,
      previousHadStream: false,
      sameTargetRetry: false,
      admissionEventKind: 'SWITCH_TARGET',
      clearUntrackedState: true,
      resetUntrackedViewport: true,
    },
    {
      useSwitchTargetEvent: false,
      previousHadStream: true,
      sameTargetRetry: undefined,
      admissionEventKind: 'START_STREAM',
      clearUntrackedState: false,
      resetUntrackedViewport: false,
    },
    {
      useSwitchTargetEvent: false,
      previousHadStream: false,
      sameTargetRetry: true,
      admissionEventKind: 'START_STREAM',
      clearUntrackedState: true,
      resetUntrackedViewport: false,
    },
    {
      useSwitchTargetEvent: false,
      previousHadStream: false,
      sameTargetRetry: false,
      admissionEventKind: 'START_STREAM',
      clearUntrackedState: true,
      resetUntrackedViewport: true,
    },
  ]);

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

// @table:decisions module=remote_window_stream_starter_chips object=RemoteWindowStreamVideoProfileModePolicy
export const STREAM_START_VIDEO_PROFILE_MODE_TABLE: readonly StreamStartVideoProfileModeRow[] =
  Object.freeze([
    {
      hasWorkspaceAtlasTargets: true,
      resolutionScaleIsNative: undefined,
      hasMaxBitrateCap: undefined,
      resolverKind: 'workspace-atlas',
      computeAreaScaledProfile: false,
      applyAreaScaledBitrate: false,
      useNativeCaptureDimensions: false,
    },
    {
      hasWorkspaceAtlasTargets: false,
      resolutionScaleIsNative: true,
      hasMaxBitrateCap: false,
      resolverKind: 'single-target-policy',
      computeAreaScaledProfile: true,
      applyAreaScaledBitrate: true,
      useNativeCaptureDimensions: true,
    },
    {
      hasWorkspaceAtlasTargets: false,
      resolutionScaleIsNative: true,
      hasMaxBitrateCap: true,
      resolverKind: 'single-target-policy',
      computeAreaScaledProfile: true,
      applyAreaScaledBitrate: false,
      useNativeCaptureDimensions: true,
    },
    {
      hasWorkspaceAtlasTargets: false,
      resolutionScaleIsNative: false,
      hasMaxBitrateCap: false,
      resolverKind: 'single-target-policy',
      computeAreaScaledProfile: true,
      applyAreaScaledBitrate: true,
      useNativeCaptureDimensions: false,
    },
    {
      hasWorkspaceAtlasTargets: false,
      resolutionScaleIsNative: false,
      hasMaxBitrateCap: true,
      resolverKind: 'single-target-policy',
      computeAreaScaledProfile: false,
      applyAreaScaledBitrate: false,
      useNativeCaptureDimensions: false,
    },
  ]);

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

// @table:decisions module=remote_window_stream_starter_chips object=RemoteWindowStreamLaunchDispatchPolicy
export const STREAM_START_LAUNCH_DISPATCH_TABLE: readonly StreamStartLaunchDispatchRow[] =
  Object.freeze([
    {
      hasStartStreamCallback: false,
      hasTargetSessionId: undefined,
      hasPreviousStreamId: undefined,
      dispatchAction: 'select-only-without-starter',
    },
    {
      hasStartStreamCallback: true,
      hasTargetSessionId: false,
      hasPreviousStreamId: true,
      dispatchAction: 'fail-missing-session-handoff',
    },
    {
      hasStartStreamCallback: true,
      hasTargetSessionId: false,
      hasPreviousStreamId: false,
      dispatchAction: 'fail-missing-session-direct',
    },
    {
      hasStartStreamCallback: true,
      hasTargetSessionId: true,
      hasPreviousStreamId: true,
      dispatchAction: 'begin-handoff-and-start',
    },
    {
      hasStartStreamCallback: true,
      hasTargetSessionId: true,
      hasPreviousStreamId: false,
      dispatchAction: 'begin-direct-and-start',
    },
  ]);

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

// @table:decisions module=remote_window_stream_starter_chips object=RemoteWindowStreamSettlementPolicy
export const STREAM_START_SETTLEMENT_POLICY_TABLE: readonly StreamStartSettlementPolicyRow[] =
  Object.freeze([
    {
      outcomeKind: 'resolved',
      requestStillOwned: false,
      hasHandoff: undefined,
      activeHandoffMatches: undefined,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'abort-stop-inactive',
    },
    {
      outcomeKind: 'resolved',
      requestStillOwned: true,
      hasHandoff: true,
      activeHandoffMatches: false,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'abort-stop-inactive',
    },
    {
      outcomeKind: 'resolved',
      requestStillOwned: true,
      hasHandoff: true,
      activeHandoffMatches: true,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'commit-handoff',
    },
    {
      outcomeKind: 'resolved',
      requestStillOwned: true,
      hasHandoff: false,
      activeHandoffMatches: undefined,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'commit-direct',
    },
    {
      outcomeKind: 'rejected',
      requestStillOwned: false,
      hasHandoff: undefined,
      activeHandoffMatches: undefined,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'ignore-stale-rejection',
    },
    {
      outcomeKind: 'rejected',
      requestStillOwned: true,
      hasHandoff: true,
      activeHandoffMatches: false,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'ignore-stale-rejection',
    },
    {
      outcomeKind: 'rejected',
      requestStillOwned: true,
      hasHandoff: true,
      activeHandoffMatches: true,
      downgradeHandoffFailureToDirect: true,
      settlementAction: 'downgrade-handoff-to-direct-failure',
    },
    {
      outcomeKind: 'rejected',
      requestStillOwned: true,
      hasHandoff: true,
      activeHandoffMatches: true,
      downgradeHandoffFailureToDirect: false,
      settlementAction: 'rollback-handoff-to-previous',
    },
    {
      outcomeKind: 'rejected',
      requestStillOwned: true,
      hasHandoff: false,
      activeHandoffMatches: undefined,
      downgradeHandoffFailureToDirect: undefined,
      settlementAction: 'fail-direct-stream',
    },
  ]);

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
