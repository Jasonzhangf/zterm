import { describe, expect, it } from 'vitest';
import {
  SESSION_LIVE_BUFFER_ADMISSION_CHIPS,
  SESSION_LIVE_BUFFER_ADMISSION_TABLE,
  TARGET_NETWORK_PROBE_ADMISSION_CHIPS,
  TARGET_NETWORK_PROBE_ADMISSION_TABLE,
  TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS,
  TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE,
  TARGET_NETWORK_SIGNAL_SWEEP_CHIPS,
  TARGET_NETWORK_SIGNAL_SWEEP_TABLE,
} from '../contexts/session-transport-orchestration-chips';
import {
  decideTerminalFollowScrollGuard,
  decideTerminalMirrorFixedScaleBounds,
  decideTerminalSurfaceClickDisposition,
  decideTerminalSurfaceLayerStyle,
  TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS,
  TERMINAL_FOLLOW_SCROLL_TARGET_TABLE,
  type TerminalFollowScrollTargetRow,
} from '../components/terminal-view-policy';
import {
  decideDrawerEmptyStateProjection,
  decideDrawerFocusRestorePlan,
  decideDrawerFolderRowProjection,
  decideDrawerSwipeCloseGesture,
} from '../components/terminal/terminal-session-drawer-policy';

describe('Wave 10 Android compile-time CompositeChips (transport orchestration, TerminalView, SessionDrawer)', () => {
  it('routes target network signal sweeps, probe admissions, failure routes, and live buffer admission', () => {
    expect(
      TARGET_NETWORK_SIGNAL_SWEEP_CHIPS.run(TARGET_NETWORK_SIGNAL_SWEEP_TABLE, {
        source: 'native-network-change',
        connected: true,
        fingerprintChanged: true,
        networkGeneration: 7,
      }),
    ).toEqual({
      mode: 'generation-changed-fail-sweep',
      foreground: false,
      shouldWakeReconnects: true,
      generationFailureMessage: 'client network generation changed to 7',
    });

    expect(
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(TARGET_NETWORK_PROBE_ADMISSION_TABLE, {
        hasSocket: true,
        isServiceOwned: false,
        foreground: true,
        hasProbeStandbyPaths: true,
        readyState: 1,
        connectingStateValue: 0,
        openStateValue: 1,
      }),
    ).toBe('probe-foreground-open');

    expect(
      TARGET_NETWORK_SIGNAL_SWEEP_CHIPS.run(TARGET_NETWORK_SIGNAL_SWEEP_TABLE, {
        source: 'foreground-resume',
        fingerprintChanged: true,
        networkGeneration: 9,
      }),
    ).toEqual({
      mode: 'generation-changed-fail-sweep',
      foreground: true,
      shouldWakeReconnects: true,
      generationFailureMessage: 'client network generation changed to 9',
    });

    expect(
      TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS.run(TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, {
        foreground: false,
        failureType: 'TargetNetworkProbeError01GenerationTimeout',
      }),
    ).toBe('log-inconclusive-background-timeout');

    expect(
      SESSION_LIVE_BUFFER_ADMISSION_CHIPS.run(SESSION_LIVE_BUFFER_ADMISSION_TABLE, {
        isActiveOrLive: false,
        sessionExists: true,
        hasLocalWindow: false,
      }),
    ).toEqual({
      action: 'accept-cold-without-local-window',
      accepted: true,
    });
  });

  it('projects TerminalView mirror-fixed bounds, follow-scroll guards, click actions, and layer CSS', () => {
    const bounds = decideTerminalMirrorFixedScaleBounds({
      widthMode: 'mirror-fixed',
      viewportClientWidthPx: 400,
      logicalWidthPx: 800,
    });
    expect(bounds.mode).toBe('wide-grid-ratio-min-scale');
    expect(bounds.autoFitScale).toBe(1);
    expect(bounds.minScale).toBe(0.5);
    expect(bounds.maxHorizontalOffsetPx).toBe(400);

    const guard = decideTerminalFollowScrollGuard({
      isReadingMode: false,
      hasRecentLayoutChange: false,
      hasPendingDriftGuard: true,
      pendingBottomTarget: null,
      hasPendingViewportRealign: false,
      hostScrollTop: 120,
      lastSettledScrollTop: 200,
      consumeIgnoredProgrammaticScroll: () => false,
      isStillAtBottom: false,
    });
    expect(guard).toEqual({
      action: 'cancel-broken-drift-guard',
      handled: false,
      pendingBottomTarget: null,
    });

    expect(
      decideTerminalSurfaceClickDisposition({
        sessionId: 'sess-1',
        previewProjection: false,
        allowDomFocus: false,
      }),
    ).toBe('align-follow-and-activate-input');

    expect(
      decideTerminalSurfaceLayerStyle({
        widthMode: 'mirror-fixed',
        copyModeActive: false,
        visualScaleValue: 1.5,
        horizontalShiftPx: 48,
      }),
    ).toEqual({
      mode: 'mirror-fixed-gesture-capture',
      touchAction: 'none',
      zoomCssValue: '1.5',
      zoomWillChange: 'transform',
      gridTransform: 'translateX(-48px)',
      gridWillChange: 'transform',
    });
  });

  it('evaluates SessionDrawer focus restore, swipe-close gestures, folder rows, and empty states', () => {
    expect(
      decideDrawerFocusRestorePlan({
        isActiveInsideDrawer: true,
        returnTargetConnected: true,
        returnTargetInsideDrawer: false,
        returnTargetInertOrHidden: false,
      }),
    ).toBe('focus-return-target-with-blur-fallback');

    expect(
      decideDrawerSwipeCloseGesture({
        onHostRail: false,
        start: { x: 200, y: 120 },
        current: { x: 80, y: 130 },
        enforceVerticalTolerance: true,
        swipeCloseThresholdPx: 56,
        verticalTolerancePx: 48,
      }),
    ).toBe('commit-swipe-close');

    expect(
      decideDrawerFolderRowProjection({
        activeFilterMode: 'only-master',
        folderCwd: '~/code/zterm',
        expandedFolderCwd: null,
        isCollapsedInMasterSet: false,
        isOthersExpandedInMasterSet: false,
        primaryItemCount: 0,
        otherItemCount: 3,
        unclassifiedItemCount: 1,
      }),
    ).toEqual({
      isFolderExpanded: true,
      othersExpanded: false,
      showExpandOthersButton: true,
      showNoMasterBanner: true,
      totalFolderCount: 4,
      toggleMode: 'toggle-master-collapse-set',
    });

    expect(
      decideDrawerEmptyStateProjection({
        groupCount: 0,
        activeFilterMode: 'all',
        hasKnownSessions: false,
        hostHiddenCount: 2,
      }),
    ).toBe('empty-all-sessions-hidden');

    const scrollTargetInput = {
      hasHost: true,
      widthMode: 'mirror-fixed',
      mirrorFixedVisualScale: 1.4,
      domScrollHeight: 1200,
      domClientHeight: 400,
      logicalScrollTop: 650,
    };
    expect(TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS.run(TERMINAL_FOLLOW_SCROLL_TARGET_TABLE, scrollTargetInput)).toEqual({
      targetMode: 'dom-scroll-bottom',
      resolvedScrollTop: 800,
    });
    const swappedTargetTable: readonly TerminalFollowScrollTargetRow[] = Object.freeze(
      TERMINAL_FOLLOW_SCROLL_TARGET_TABLE.map((row): TerminalFollowScrollTargetRow =>
        row.targetMode === 'dom-scroll-bottom' ? { ...row, zoomScaleThreshold: 2.0, targetMode: 'logical-render-bottom' } : row,
      ),
    );
    expect(TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS.run(swappedTargetTable, scrollTargetInput)).toEqual({
      targetMode: 'logical-render-bottom',
      resolvedScrollTop: 650,
    });
  });
});
