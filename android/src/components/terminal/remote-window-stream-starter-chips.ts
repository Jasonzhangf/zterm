import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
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

interface ClassifiedStreamStartAdmissionFacts {
  readonly useSwitchTargetEvent: boolean;
  readonly previousHadStream: boolean;
  readonly sameTargetRetry: boolean;
  readonly canAutoCompositeSameApp: boolean;
  readonly useFloatingPresentation: boolean;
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

export const STREAM_START_ADMISSION_INTENT_CHIPS: CompositeChip<
  readonly StreamStartAdmissionIntentRow[],
  StreamStartAdmissionIntentHotInput,
  StreamStartAdmissionIntentOutput
> = bindTypedChips(
  'remote_window_stream_starter.admission_intent.chips',
  'stream_start_admission_facts',
  'stream_start_admission_intent',
  [
    chip<
      readonly StreamStartAdmissionIntentRow[],
      StreamStartAdmissionIntentHotInput,
      ClassifiedStreamStartAdmissionFacts
    >(
      'classify_stream_start_admission_facts',
      'stream_start_admission_facts',
      'classified_stream_start_admission_facts',
      'Pure',
      (_table, input) => {
        const previousHadStream =
          input.isTargetLocked && input.streamStarted && input.hasStreamId;
        const switchPendingTarget =
          input.directLaunch
          && input.isTargetLocked
          && input.isConnectingFsm
          && !input.sameTargetId;
        return {
          useSwitchTargetEvent:
            (previousHadStream || switchPendingTarget) && !input.takeover,
          previousHadStream,
          sameTargetRetry: input.isTargetLocked && input.sameTargetId,
          canAutoCompositeSameApp: input.canAutoCompositeSameApp,
          useFloatingPresentation: input.embedded && !input.embeddedFullscreen,
        };
      },
    ),
    chip<
      readonly StreamStartAdmissionIntentRow[],
      ClassifiedStreamStartAdmissionFacts,
      StreamStartAdmissionIntentOutput
    >(
      'decide_stream_start_admission_intent',
      'classified_stream_start_admission_facts',
      'stream_start_admission_intent',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.useSwitchTargetEvent === facts.useSwitchTargetEvent
            && candidate.previousHadStream === facts.previousHadStream
            && (
              candidate.sameTargetRetry === undefined
              || candidate.sameTargetRetry === facts.sameTargetRetry
            ),
        );
        return {
          admissionEventKind: row.admissionEventKind,
          previousHadStream: facts.previousHadStream,
          sameTargetRetry: facts.sameTargetRetry,
          clearUntrackedState: row.clearUntrackedState,
          resetUntrackedViewport: row.resetUntrackedViewport,
          autoCompositeSameApp: facts.canAutoCompositeSameApp,
          selectionPresentationMode: facts.useFloatingPresentation
            ? 'floating'
            : 'fullscreen',
        };
      },
    ),
  ],
);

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

export const STREAM_START_VIDEO_PROFILE_MODE_CHIPS: CompositeChip<
  readonly StreamStartVideoProfileModeRow[],
  StreamStartVideoProfileModeHotInput,
  StreamStartVideoProfileModeOutput
> = bindTypedChips(
  'remote_window_stream_starter.video_profile_mode.chips',
  'stream_start_video_profile_facts',
  'stream_start_video_profile_mode',
  [
    chip<
      readonly StreamStartVideoProfileModeRow[],
      StreamStartVideoProfileModeHotInput,
      StreamStartVideoProfileModeHotInput
    >(
      'classify_stream_start_video_profile_facts',
      'stream_start_video_profile_facts',
      'classified_stream_start_video_profile_facts',
      'Pure',
      (_table, input) => ({
        hasWorkspaceAtlasTargets: input.hasWorkspaceAtlasTargets,
        resolutionScaleIsNative: input.resolutionScaleIsNative,
        hasMaxBitrateCap: input.hasMaxBitrateCap,
        ephemeralRecoverySmooth: input.ephemeralRecoverySmooth,
      }),
    ),
    chip<
      readonly StreamStartVideoProfileModeRow[],
      StreamStartVideoProfileModeHotInput,
      StreamStartVideoProfileModeOutput
    >(
      'decide_stream_start_video_profile_mode',
      'classified_stream_start_video_profile_facts',
      'stream_start_video_profile_mode',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasWorkspaceAtlasTargets === facts.hasWorkspaceAtlasTargets
            && (
              candidate.resolutionScaleIsNative === undefined
              || candidate.resolutionScaleIsNative
                === facts.resolutionScaleIsNative
            )
            && (
              candidate.hasMaxBitrateCap === undefined
              || candidate.hasMaxBitrateCap === facts.hasMaxBitrateCap
            ),
        );
        return {
          resolverKind: row.resolverKind,
          computeAreaScaledProfile: row.computeAreaScaledProfile,
          applyAreaScaledBitrate: row.applyAreaScaledBitrate,
          useNativeCaptureDimensions: row.useNativeCaptureDimensions,
          forceSmoothPreference: facts.ephemeralRecoverySmooth,
        };
      },
    ),
  ],
);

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

interface ClassifiedStreamStartLaunchFacts {
  readonly hasStartStreamCallback: boolean;
  readonly hasTargetSessionId: boolean;
  readonly hasPreviousStreamId: boolean;
}

export const STREAM_START_LAUNCH_DISPATCH_CHIPS: CompositeChip<
  readonly StreamStartLaunchDispatchRow[],
  StreamStartLaunchDispatchHotInput,
  StreamStartLaunchDispatchAction
> = bindTypedChips(
  'remote_window_stream_starter.launch_dispatch.chips',
  'stream_start_launch_facts',
  'stream_start_launch_action',
  [
    chip<
      readonly StreamStartLaunchDispatchRow[],
      StreamStartLaunchDispatchHotInput,
      ClassifiedStreamStartLaunchFacts
    >(
      'classify_stream_start_launch_facts',
      'stream_start_launch_facts',
      'classified_stream_start_launch_facts',
      'Pure',
      (_table, input) => ({
        hasStartStreamCallback: input.hasStartStreamCallback,
        hasTargetSessionId: input.trimmedTargetSessionIdLength > 0,
        hasPreviousStreamId: input.hasPreviousStreamId,
      }),
    ),
    chip<
      readonly StreamStartLaunchDispatchRow[],
      ClassifiedStreamStartLaunchFacts,
      StreamStartLaunchDispatchAction
    >(
      'decide_stream_start_launch_action',
      'classified_stream_start_launch_facts',
      'stream_start_launch_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasStartStreamCallback === facts.hasStartStreamCallback
            && (
              candidate.hasTargetSessionId === undefined
              || candidate.hasTargetSessionId === facts.hasTargetSessionId
            )
            && (
              candidate.hasPreviousStreamId === undefined
              || candidate.hasPreviousStreamId === facts.hasPreviousStreamId
            ),
        ).dispatchAction,
    ),
  ],
);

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

interface ClassifiedStreamStartSettlementFacts {
  readonly outcomeKind: StreamStartSettlementOutcomeKind;
  readonly requestStillOwned: boolean;
  readonly hasHandoff: boolean;
  readonly activeHandoffMatches: boolean;
  readonly downgradeHandoffFailureToDirect: boolean;
}

export const STREAM_START_SETTLEMENT_POLICY_CHIPS: CompositeChip<
  readonly StreamStartSettlementPolicyRow[],
  StreamStartSettlementPolicyHotInput,
  StreamStartSettlementAction
> = bindTypedChips(
  'remote_window_stream_starter.settlement_policy.chips',
  'stream_start_settlement_facts',
  'stream_start_settlement_action',
  [
    chip<
      readonly StreamStartSettlementPolicyRow[],
      StreamStartSettlementPolicyHotInput,
      ClassifiedStreamStartSettlementFacts
    >(
      'classify_stream_start_settlement_facts',
      'stream_start_settlement_facts',
      'classified_stream_start_settlement_facts',
      'Pure',
      (_table, input) => ({
        outcomeKind: input.outcomeKind,
        requestStillOwned:
          input.requestEpochMatches && input.pendingFocusStreamMatches,
        hasHandoff: input.hasHandoff,
        activeHandoffMatches: input.activeHandoffMatches,
        downgradeHandoffFailureToDirect:
          input.previousWasInvalidated || input.sameTargetRetry,
      }),
    ),
    chip<
      readonly StreamStartSettlementPolicyRow[],
      ClassifiedStreamStartSettlementFacts,
      StreamStartSettlementAction
    >(
      'decide_stream_start_settlement_action',
      'classified_stream_start_settlement_facts',
      'stream_start_settlement_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.outcomeKind === facts.outcomeKind
            && candidate.requestStillOwned === facts.requestStillOwned
            && (
              candidate.hasHandoff === undefined
              || candidate.hasHandoff === facts.hasHandoff
            )
            && (
              candidate.activeHandoffMatches === undefined
              || candidate.activeHandoffMatches === facts.activeHandoffMatches
            )
            && (
              candidate.downgradeHandoffFailureToDirect === undefined
              || candidate.downgradeHandoffFailureToDirect
                === facts.downgradeHandoffFailureToDirect
            ),
        ).settlementAction,
    ),
  ],
);
