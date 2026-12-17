import { describe, expect, it, vi } from 'vitest';
import {
  decideRemoteWindowAspectResizePolicy,
  REMOTE_WINDOW_ASPECT_RESIZE_TABLE,
  decideRemoteWindowCloseDialogPolicy,
  REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE,
  decideRemoteWindowLockedSlicePhase,
  REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE,
  decideRemoteWindowRenderSurface,
  REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS,
  REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE,
  REMOTE_WINDOW_RENDER_SURFACE_TABLE,
  type RemoteWindowControllerDispositionRow,
  type RemoteWindowAspectResizeRow,
  type RemoteWindowCloseDialogPolicyRow,
  type RemoteWindowLockedSlicePhaseRow,
  type RemoteWindowRenderSurfaceRow,
} from '../components/terminal/remote-window-overlay-projection-policy';
import {
  projectRemoteWindowLockedSlice,
  resolveRemoteWindowCloseDialogProjection,
  resolveRemoteWindowCloseResult,
  resolveRemoteWindowRenderProjection,
} from '../components/terminal/remote-window-overlay-projection';

describe('Wave 18C: remote-window-overlay-projection Chip Spec 4-slot circuits', () => {
  it('enforces frozen Cold Tables and 2-stage Pure execution graphs across all 4 circuits', () => {
    expect(Object.isFrozen(REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE)).toBe(true);
    expect(Object.isFrozen(REMOTE_WINDOW_ASPECT_RESIZE_TABLE)).toBe(true);
    expect(Object.isFrozen(REMOTE_WINDOW_RENDER_SURFACE_TABLE)).toBe(true);
    expect(Object.isFrozen(REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE)).toBe(true);

    for (const fn of [
      decideRemoteWindowCloseDialogPolicy,
      decideRemoteWindowAspectResizePolicy,
      decideRemoteWindowRenderSurface,
      decideRemoteWindowLockedSlicePhase,
    ]) {
      expect(typeof fn).toBe('function');
    }
  });

  it('proves Cold-Table swap flips close dialog & outcome projection without touching Chip code', () => {
    const hotInput = {
      rawPhaseOrStatus: 'unsupported',
      stateOrPayloadMessage: null,
    };

    const basePlan = decideRemoteWindowCloseDialogPolicy(REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE,
      hotInput,
    );
    expect(basePlan.confirmSlot).toBe('exit-local');
    expect(basePlan.tone).toBe('warning');

    const customTable: readonly RemoteWindowCloseDialogPolicyRow[] = Object.freeze(
      REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE.map(
        (row): RemoteWindowCloseDialogPolicyRow =>
          row.phaseKind === 'unsupported'
            ? {
                ...row,
                tone: 'error',
                confirmSlot: 'confirm',
              }
            : row,
      ),
    );

    const swappedPlan = decideRemoteWindowCloseDialogPolicy(customTable,
      hotInput,
    );
    expect(swappedPlan.confirmSlot).toBe('confirm');
    expect(swappedPlan.tone).toBe('error');
  });

  it('proves Cold-Table swap flips aspect resize PPI scale & width bounds', () => {
    const hotInput = {
      resizePolicy: 'resize-remote-ppi' as const,
      targetEligibleForAdapt: true,
      hasValidSurfaceSize: true,
      surfaceWidthPx: 412,
      aspectDeltaExceedsThresholdOrForced: true,
      isBrowserTarget: true,
    };

    expect(
      decideRemoteWindowAspectResizePolicy(REMOTE_WINDOW_ASPECT_RESIZE_TABLE,
        hotInput,
      ),
    ).toEqual({
      resizeMode: 'ppi-scaled-width',
      ppiScale: 1.15,
      minWidthPx: 390,
      maxWidthPx: 540,
    });

    const customTable: readonly RemoteWindowAspectResizeRow[] = Object.freeze(
      REMOTE_WINDOW_ASPECT_RESIZE_TABLE.map(
        (row): RemoteWindowAspectResizeRow =>
          row.isNarrowSurface === true && row.isBrowserTarget === true
            ? {
                ...row,
                ppiScale: 1.4,
                maxWidthPx: 720,
              }
            : row,
      ),
    );

    expect(
      decideRemoteWindowAspectResizePolicy(customTable, hotInput),
    ).toEqual({
      resizeMode: 'ppi-scaled-width',
      ppiScale: 1.4,
      minWidthPx: 390,
      maxWidthPx: 720,
    });
  });

  it('proves Cold-Table swap flips render surface mode & floating resize handles', () => {
    const hotInput = {
      phase: 'targetLocked' as const,
      mode: 'floating' as const,
      pipActive: false,
      landscapeFullscreen: false,
      embedded: false,
      embeddedFullscreen: false,
      showEmbeddedLockedToolbar: false,
      isDesktopTarget: false,
      networkHudOpen: true,
      hasCompositeLayout: false,
      hasLockedAppWindowGroup: false,
      inputModeIsMouse: true,
    };

    const basePlan = decideRemoteWindowRenderSurface(REMOTE_WINDOW_RENDER_SURFACE_TABLE,
      hotInput,
    );
    expect(basePlan.surfaceMode).toBe('floating');
    expect(basePlan.showFloatingResizeHandles).toBe(true);

    const customTable: readonly RemoteWindowRenderSurfaceRow[] = Object.freeze(
      REMOTE_WINDOW_RENDER_SURFACE_TABLE.map(
        (row): RemoteWindowRenderSurfaceRow =>
          row.mode === 'floating' && row.embedded === false
            ? {
                ...row,
                surfaceMode: 'embedded',
                showFloatingResizeHandles: false,
              }
            : row,
      ),
    );

    const swappedPlan = decideRemoteWindowRenderSurface(customTable,
      hotInput,
    );
    expect(swappedPlan.surfaceMode).toBe('embedded');
    expect(swappedPlan.showFloatingResizeHandles).toBe(false);
  });

  it('proves Cold-Table swap flips locked slice phase traits', () => {
    const hotInput = {
      phase: 'pickerOpen' as const,
      lockedMode: 'fullscreen' as const,
      streamStarted: true,
      hasNonEmptyStreamId: true,
      dualStreamSwitchPhase: 'overview-crop-visible',
    };

    const basePlan = decideRemoteWindowLockedSlicePhase(REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE,
      hotInput,
    );
    expect(basePlan.isPickerOrEnumerating).toBe(true);
    expect(basePlan.activeStreamReady).toBe(false);

    const customTable: readonly RemoteWindowLockedSlicePhaseRow[] = Object.freeze(
      REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE.map(
        (row): RemoteWindowLockedSlicePhaseRow =>
          row.phase === 'pickerOpen'
            ? {
                ...row,
                isPickerOrEnumerating: false,
                useLockedTargetFields: true,
              }
            : row,
      ),
    );

    const swappedPlan = decideRemoteWindowLockedSlicePhase(customTable,
      hotInput,
    );
    expect(swappedPlan.isPickerOrEnumerating).toBe(false);
    expect(swappedPlan.activeStreamReady).toBe(true);
  });

  it('integrates with host remote-window-overlay-projection helpers', () => {
    const onConfirm = vi.fn();
    const onCancelConfirm = vi.fn();
    const onExitLocal = vi.fn();

    const dialog = resolveRemoteWindowCloseDialogProjection(
      { phase: 'confirming' },
      { onConfirm, onCancelConfirm, onExitLocal },
    );
    expect(dialog.open).toBe(true);
    expect(dialog.onConfirm).toBe(onConfirm);
    expect(dialog.onCancel).toBe(onCancelConfirm);

    expect(resolveRemoteWindowCloseResult({ status: 'closed' })).toEqual({
      kind: 'closed',
    });

    const renderProj = resolveRemoteWindowRenderProjection({
      phase: 'targetLocked',
      mode: 'fullscreen',
      pipActive: true,
      embedded: false,
      embeddedFullscreen: false,
      showEmbeddedLockedToolbar: false,
      hasRenderStreamQuickBar: true,
      isDesktopTarget: true,
      networkHudOpen: true,
      hasCompositeLayout: true,
      hasLockedAppWindowGroup: false,
      inputMode: 'mouse',
      fullscreenOverlayStyle: {},
      floatingOverlayStyle: {},
      embeddedOverlayStyle: {},
      baseFullscreenOverlayStyle: {},
    });
    expect(renderProj.surfaceMode).toBe('pip-pure-video');
    expect(renderProj.showNetworkHud).toBe(false);

    const slice = projectRemoteWindowLockedSlice(
      { phase: 'closed', requestEpoch: 0 },
      'idle',
    );
    expect(slice.isLocked).toBe(false);
    expect(slice.isActiveOverlayPhase).toBe(false);

    const dispInput = {
      browserOnly: true,
      isBrowserTarget: false,
      hasWorkspaceAtlas: true,
      closeEmbedded: true,
      embedded: true,
      canStopStreams: true,
      lockedStreamId: 'st-1',
      canvasStreamId: 'st-2',
      focusStreamId: 'st-1',
      pendingFocusStreamId: null,
    };
    expect(REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS.run(REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE, dispInput)).toEqual({
      pickRoute: 'reject-non-browser',
      suppressEmbeddedReopen: true,
      notifyCloseEmbedded: true,
      streamIdsToStop: ['st-1', 'st-2'],
    });
    const swappedDispTable: readonly RemoteWindowControllerDispositionRow[] = Object.freeze(
      REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE.map((row): RemoteWindowControllerDispositionRow =>
        row.pickRoute === 'reject-non-browser' ? { ...row, pickRoute: 'route-workspace-atlas' } : row,
      ),
    );
    expect(REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS.run(swappedDispTable, dispInput).pickRoute).toBe('route-workspace-atlas');
  });
});
