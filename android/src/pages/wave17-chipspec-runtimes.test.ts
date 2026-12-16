import { describe, expect, it } from 'vitest';
import {
  DRAWER_ACTIVE_FALLBACK_ROW_CHIPS,
  DRAWER_ACTIVE_FALLBACK_ROW_TABLE,
  DRAWER_CATALOG_BACKEND_INFER_CHIPS,
  DRAWER_CATALOG_BACKEND_INFER_TABLE,
  DRAWER_HOST_SUMMARY_BUCKET_CHIPS,
  DRAWER_HOST_SUMMARY_BUCKET_TABLE,
  DRAWER_MANUAL_GROUP_RETENTION_CHIPS,
  DRAWER_MANUAL_GROUP_RETENTION_TABLE,
  type DrawerActiveFallbackRow,
  type DrawerCatalogBackendInferRow,
  type DrawerHostSummaryBucketRow,
  type DrawerManualGroupRetentionRow,
} from './terminal-drawer-projection-chips';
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

describe('Wave 17B & 17C: Android Drawer Projection & RemoteWindow Stream Starter Chip Spec circuits', () => {
  it('freezes all 8 @table:decisions Cold Tables and exposes 2-stage Pure chip graphs', () => {
    for (const table of [
      DRAWER_CATALOG_BACKEND_INFER_TABLE,
      DRAWER_MANUAL_GROUP_RETENTION_TABLE,
      DRAWER_ACTIVE_FALLBACK_ROW_TABLE,
      DRAWER_HOST_SUMMARY_BUCKET_TABLE,
      STREAM_START_ADMISSION_INTENT_TABLE,
      STREAM_START_VIDEO_PROFILE_MODE_TABLE,
      STREAM_START_LAUNCH_DISPATCH_TABLE,
      STREAM_START_SETTLEMENT_POLICY_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      DRAWER_CATALOG_BACKEND_INFER_CHIPS,
      DRAWER_MANUAL_GROUP_RETENTION_CHIPS,
      DRAWER_ACTIVE_FALLBACK_ROW_CHIPS,
      DRAWER_HOST_SUMMARY_BUCKET_CHIPS,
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

  it('proves Cold-Table swap control on all 4 drawer projection circuits', () => {
    // 1. Catalog backend inference
    const backendInput = {
      explicitBackend: null,
      knownHistoricalBackend: null,
      sessionNameStartsWithRexPrefix: true,
    };
    expect(
      DRAWER_CATALOG_BACKEND_INFER_CHIPS.run(
        DRAWER_CATALOG_BACKEND_INFER_TABLE,
        backendInput,
      ),
    ).toBe('rex');
    const swappedBackendTable: readonly DrawerCatalogBackendInferRow[] = Object.freeze(
      DRAWER_CATALOG_BACKEND_INFER_TABLE.map((row): DrawerCatalogBackendInferRow =>
        row.explicitBackendKind === 'unspecified' && row.hasRexPrefix === true
          ? { ...row, resolvedBackend: 'herdr' }
          : row,
      ),
    );
    expect(
      DRAWER_CATALOG_BACKEND_INFER_CHIPS.run(swappedBackendTable, backendInput),
    ).toBe('herdr');

    // 2. Manual history group retention & shadow pruning
    const manualInput = {
      isTmuxGroup: true,
      coveredByExplicitBackendKey: false,
      coveredByResolvedBackendKey: false,
      coveredByRelaySessionNames: false,
      coveredByRelayHost: false,
      rexShadowMatchCount: 2,
      postShadowFilterSessionCount: 1,
    };
    expect(
      DRAWER_MANUAL_GROUP_RETENTION_CHIPS.run(
        DRAWER_MANUAL_GROUP_RETENTION_TABLE,
        manualInput,
      ),
    ).toBe('retain-stripped-rex-shadows');
    const swappedManualTable: readonly DrawerManualGroupRetentionRow[] = Object.freeze(
      DRAWER_MANUAL_GROUP_RETENTION_TABLE.map((row): DrawerManualGroupRetentionRow =>
        row.disposition === 'retain-stripped-rex-shadows'
          ? { ...row, disposition: 'drop-empty-tmux-group' }
          : row,
      ),
    );
    expect(
      DRAWER_MANUAL_GROUP_RETENTION_CHIPS.run(swappedManualTable, manualInput),
    ).toBe('drop-empty-tmux-group');

    // 3. Active fallback row gate
    const fallbackInput = {
      catalogItemCount: 0,
      hasActiveSession: true,
      activeAlreadyInCatalog: false,
      trimmedSessionNameLength: 4,
      activeSessionState: 'connected',
    };
    expect(
      DRAWER_ACTIVE_FALLBACK_ROW_CHIPS.run(
        DRAWER_ACTIVE_FALLBACK_ROW_TABLE,
        fallbackInput,
      ),
    ).toBe(true);
    const swappedFallbackTable: readonly DrawerActiveFallbackRow[] = Object.freeze(
      DRAWER_ACTIVE_FALLBACK_ROW_TABLE.map((row): DrawerActiveFallbackRow =>
        row.admitFallbackRow ? { ...row, admitFallbackRow: false } : row,
      ),
    );
    expect(
      DRAWER_ACTIVE_FALLBACK_ROW_CHIPS.run(swappedFallbackTable, fallbackInput),
    ).toBe(false);

    // 4. Host summary bucket accounting
    const summaryInput = {
      trimmedSessionNameLength: 5,
      isExplicitlyHiddenName: false,
      matchesRoleVisibilityMode: false,
    };
    expect(
      DRAWER_HOST_SUMMARY_BUCKET_CHIPS.run(
        DRAWER_HOST_SUMMARY_BUCKET_TABLE,
        summaryInput,
      ),
    ).toBe('count-role-filtered');
    const swappedSummaryTable: readonly DrawerHostSummaryBucketRow[] = Object.freeze(
      DRAWER_HOST_SUMMARY_BUCKET_TABLE.map((row): DrawerHostSummaryBucketRow =>
        row.bucket === 'count-role-filtered'
          ? { ...row, bucket: 'count-hidden' }
          : row,
      ),
    );
    expect(
      DRAWER_HOST_SUMMARY_BUCKET_CHIPS.run(swappedSummaryTable, summaryInput),
    ).toBe('count-hidden');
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
