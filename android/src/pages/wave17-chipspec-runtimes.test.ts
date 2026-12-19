import { describe, expect, it } from 'vitest';
import {
  STREAM_START_ADMISSION_INTENT_CHIPS,
  STREAM_START_ADMISSION_INTENT_TABLE,
  STREAM_START_LAUNCH_DISPATCH_CHIPS,
  STREAM_START_LAUNCH_DISPATCH_TABLE,
  STREAM_START_SETTLEMENT_POLICY_CHIPS,
  STREAM_START_SETTLEMENT_POLICY_TABLE,
  STREAM_START_VIDEO_PROFILE_MODE_CHIPS,
  STREAM_START_VIDEO_PROFILE_MODE_TABLE,
  type StreamStartAdmissionIntentRow,
  type StreamStartLaunchDispatchRow,
  type StreamStartSettlementPolicyRow,
  type StreamStartVideoProfileModeRow,
} from '../components/terminal/remote-window-stream-starter-chips';

describe('Wave 17C: RemoteWindow Stream Starter Chip Spec circuits', () => {
  it('freezes all 4 @table:decisions Cold Tables and exposes 2-stage Pure chip graphs', () => {
    for (const table of [
      STREAM_START_ADMISSION_INTENT_TABLE,
      STREAM_START_VIDEO_PROFILE_MODE_TABLE,
      STREAM_START_LAUNCH_DISPATCH_TABLE,
      STREAM_START_SETTLEMENT_POLICY_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      STREAM_START_ADMISSION_INTENT_CHIPS,
      STREAM_START_VIDEO_PROFILE_MODE_CHIPS,
      STREAM_START_LAUNCH_DISPATCH_CHIPS,
      STREAM_START_SETTLEMENT_POLICY_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('proves Cold-Table swap control on all 4 remote-window stream starter circuits', () => {
    // 1. Stream start admission intent
    const admissionInput = {
      isTargetLocked: true,
      streamStarted: false,
      hasStreamId: false,
      directLaunch: true,
      isConnectingFsm: true,
      sameTargetId: false,
      takeover: false,
      canAutoCompositeSameApp: true,
      embedded: true,
      embeddedFullscreen: false,
    };
    expect(
      STREAM_START_ADMISSION_INTENT_CHIPS.run(
        STREAM_START_ADMISSION_INTENT_TABLE,
        admissionInput,
      ),
    ).toEqual({
      admissionEventKind: 'SWITCH_TARGET',
      previousHadStream: false,
      sameTargetRetry: false,
      clearUntrackedState: true,
      resetUntrackedViewport: true,
      autoCompositeSameApp: true,
      selectionPresentationMode: 'floating',
    });
    const swappedAdmissionTable: readonly StreamStartAdmissionIntentRow[] =
      Object.freeze(
        STREAM_START_ADMISSION_INTENT_TABLE.map(
          (row): StreamStartAdmissionIntentRow =>
            row.useSwitchTargetEvent && !row.previousHadStream && row.sameTargetRetry === false
              ? {
                  ...row,
                  admissionEventKind: 'START_STREAM',
                  resetUntrackedViewport: false,
                }
              : row,
        ),
      );
    expect(
      STREAM_START_ADMISSION_INTENT_CHIPS.run(
        swappedAdmissionTable,
        admissionInput,
      ).admissionEventKind,
    ).toBe('START_STREAM');

    // 2. Video profile mode policy
    const profileInput = {
      hasWorkspaceAtlasTargets: false,
      resolutionScaleIsNative: true,
      hasMaxBitrateCap: true,
      ephemeralRecoverySmooth: false,
    };
    expect(
      STREAM_START_VIDEO_PROFILE_MODE_CHIPS.run(
        STREAM_START_VIDEO_PROFILE_MODE_TABLE,
        profileInput,
      ),
    ).toEqual({
      resolverKind: 'single-target-policy',
      computeAreaScaledProfile: true,
      applyAreaScaledBitrate: false,
      useNativeCaptureDimensions: true,
      forceSmoothPreference: false,
    });
    const swappedProfileTable: readonly StreamStartVideoProfileModeRow[] =
      Object.freeze(
        STREAM_START_VIDEO_PROFILE_MODE_TABLE.map(
          (row): StreamStartVideoProfileModeRow =>
            !row.hasWorkspaceAtlasTargets
            && row.resolutionScaleIsNative === true
            && row.hasMaxBitrateCap === true
              ? { ...row, applyAreaScaledBitrate: true }
              : row,
        ),
      );
    expect(
      STREAM_START_VIDEO_PROFILE_MODE_CHIPS.run(
        swappedProfileTable,
        profileInput,
      ).applyAreaScaledBitrate,
    ).toBe(true);

    // 3. Launch dispatch policy
    const launchInput = {
      hasStartStreamCallback: true,
      trimmedTargetSessionIdLength: 8,
      hasPreviousStreamId: true,
    };
    expect(
      STREAM_START_LAUNCH_DISPATCH_CHIPS.run(
        STREAM_START_LAUNCH_DISPATCH_TABLE,
        launchInput,
      ),
    ).toBe('begin-handoff-and-start');
    const swappedLaunchTable: readonly StreamStartLaunchDispatchRow[] =
      Object.freeze(
        STREAM_START_LAUNCH_DISPATCH_TABLE.map(
          (row): StreamStartLaunchDispatchRow =>
            row.dispatchAction === 'begin-handoff-and-start'
              ? { ...row, dispatchAction: 'begin-direct-and-start' }
              : row,
        ),
      );
    expect(
      STREAM_START_LAUNCH_DISPATCH_CHIPS.run(swappedLaunchTable, launchInput),
    ).toBe('begin-direct-and-start');

    // 4. Async settlement commit/rollback policy
    const settlementInput = {
      outcomeKind: 'rejected' as const,
      requestEpochMatches: true,
      pendingFocusStreamMatches: true,
      hasHandoff: true,
      activeHandoffMatches: true,
      previousWasInvalidated: false,
      sameTargetRetry: false,
    };
    expect(
      STREAM_START_SETTLEMENT_POLICY_CHIPS.run(
        STREAM_START_SETTLEMENT_POLICY_TABLE,
        settlementInput,
      ),
    ).toBe('rollback-handoff-to-previous');
    const swappedSettlementTable: readonly StreamStartSettlementPolicyRow[] =
      Object.freeze(
        STREAM_START_SETTLEMENT_POLICY_TABLE.map(
          (row): StreamStartSettlementPolicyRow =>
            row.settlementAction === 'rollback-handoff-to-previous'
              ? {
                  ...row,
                  settlementAction: 'downgrade-handoff-to-direct-failure',
                }
              : row,
        ),
      );
    expect(
      STREAM_START_SETTLEMENT_POLICY_CHIPS.run(
        swappedSettlementTable,
        settlementInput,
      ),
    ).toBe('downgrade-handoff-to-direct-failure');
  });
});
