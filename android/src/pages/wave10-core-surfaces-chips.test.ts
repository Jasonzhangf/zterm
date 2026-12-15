import { describe, expect, it } from 'vitest';
import {
  SESSION_LIVE_BUFFER_ADMISSION_CHIPS,
  TARGET_NETWORK_PROBE_ADMISSION_CHIPS,
  TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS,
  TARGET_NETWORK_SIGNAL_SWEEP_CHIPS,
} from '../contexts/session-transport-orchestration-chips';
import {
  TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS,
  TERMINAL_MIRROR_FIXED_SCALE_BOUNDS_CHIPS,
  TERMINAL_SURFACE_CLICK_DISPOSITION_CHIPS,
  TERMINAL_SURFACE_LAYER_STYLE_CHIPS,
} from '../components/terminal-view-chips';
import {
  DRAWER_EMPTY_STATE_PROJECTION_CHIPS,
  DRAWER_FOCUS_RESTORE_PLAN_CHIPS,
  DRAWER_FOLDER_ROW_PROJECTION_CHIPS,
  DRAWER_SWIPE_CLOSE_GESTURE_CHIPS,
} from '../components/terminal/terminal-session-drawer-chips';

describe('Wave 10 Android compile-time CompositeChips (transport orchestration, TerminalView, SessionDrawer)', () => {
  it('routes target network signal sweeps, probe admissions, failure routes, and live buffer admission', () => {
    expect(
      TARGET_NETWORK_SIGNAL_SWEEP_CHIPS.run(undefined, {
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
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(undefined, {
        hasSocket: true,
        isServiceOwned: false,
        foreground: true,
        hasProbeStandbyPaths: true,
        readyState: 1,
        connectingStateValue: 0,
        openStateValue: 1,
      }),
    ).toBe('probe-foreground-open-standby-gate');

    expect(
      TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS.run(undefined, {
        foreground: false,
        failureType: 'TargetNetworkProbeError01GenerationTimeout',
      }),
    ).toBe('log-inconclusive-background-timeout');

    expect(
      SESSION_LIVE_BUFFER_ADMISSION_CHIPS.run(undefined, {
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
    const bounds = TERMINAL_MIRROR_FIXED_SCALE_BOUNDS_CHIPS.run(undefined, {
      widthMode: 'mirror-fixed',
      viewportClientWidthPx: 400,
      logicalWidthPx: 800,
    });
    expect(bounds.mode).toBe('wide-grid-ratio-min-scale');
    expect(bounds.autoFitScale).toBe(1);
    expect(bounds.minScale).toBe(0.5);
    expect(bounds.maxHorizontalOffsetPx).toBe(400);

    const guard = TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS.run(undefined, {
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
      TERMINAL_SURFACE_CLICK_DISPOSITION_CHIPS.run(undefined, {
        sessionId: 'sess-1',
        previewProjection: false,
        allowDomFocus: false,
      }),
    ).toBe('align-follow-and-activate-input');

    expect(
      TERMINAL_SURFACE_LAYER_STYLE_CHIPS.run(undefined, {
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
      DRAWER_FOCUS_RESTORE_PLAN_CHIPS.run(undefined, {
        isActiveInsideDrawer: true,
        returnTargetConnected: true,
        returnTargetInsideDrawer: false,
        returnTargetInertOrHidden: false,
      }),
    ).toBe('focus-return-target-with-blur-fallback');

    expect(
      DRAWER_SWIPE_CLOSE_GESTURE_CHIPS.run(undefined, {
        onHostRail: false,
        start: { x: 200, y: 120 },
        current: { x: 80, y: 130 },
        enforceVerticalTolerance: true,
        swipeCloseThresholdPx: 56,
        verticalTolerancePx: 48,
      }),
    ).toBe('commit-swipe-close');

    expect(
      DRAWER_FOLDER_ROW_PROJECTION_CHIPS.run(undefined, {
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
      DRAWER_EMPTY_STATE_PROJECTION_CHIPS.run(undefined, {
        groupCount: 0,
        activeFilterMode: 'all',
        hasKnownSessions: false,
        hostHiddenCount: 2,
      }),
    ).toBe('empty-all-sessions-hidden');
  });
});
