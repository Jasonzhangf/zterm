// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { shouldAllowQuickBarShellPointerEvent } from './terminal-quickbar-shell-guards';
import {
  QUICKBAR_DRAFT_SYNC_CHIPS,
  QUICKBAR_FILE_ATTACH_CHIPS,
  QUICKBAR_ROW_LAYOUT_CHIPS,
  QUICKBAR_SHELL_SURFACE_CHIPS,
  QUICKBAR_SPLIT_TOOL_CHIPS,
  decideQuickbarDraftSyncPolicy,
  decideQuickbarFileAttachRoute,
  decideQuickbarRowLayoutPlan,
  decideQuickbarShellSurfaceState,
  decideQuickbarSplitToolPlan,
} from './terminal-quickbar-policy';

function makeElement(markup: string) {
  const host = document.createElement('div');
  host.innerHTML = markup.trim();
  return host.firstElementChild as HTMLElement;
}

describe('terminal-quickbar-shell-guards & 4-slot policy chips', () => {
  it('allows only quickbar-owned interactive targets through the shell guard', () => {
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<button>ok</button>'))).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<input />'))).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<label>ok</label>'))).toBe(true);
    expect(
      shouldAllowQuickBarShellPointerEvent(
        makeElement('<div data-quickbar-allow-pointer="true"></div>'),
      ),
    ).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<div></div>'))).toBe(false);
  });

  it('swaps Cold Tables across all 5 quickbar 4-slot CompositeChips without changing chip code', () => {
    const surfaceHot = {
      remoteWindowMode: false,
      cornerDocked: false,
      shellMode: 'inline' as const,
      collapsed: false,
      floatingMenuOpen: false,
      editorOpen: false,
      shortcutEditorOpen: false,
    };
    expect(decideQuickbarShellSurfaceState(surfaceHot).mode).toBe('inline-expanded-rows');
    expect(
      QUICKBAR_SHELL_SURFACE_CHIPS.run(
        [{ remoteWindowMode: false, isInlineMode: true, shellCollapsed: false, floatingMenuOpen: false, mode: 'floating-or-overlay-suppressed', showInlineRows: false, showCollapsedReveal: false }],
        surfaceHot,
      ).showInlineRows,
    ).toBe(false);

    const draftHot = {
      previousSessionId: 's1',
      nextSessionId: 's1',
      quickInputFocused: true,
      quickInputDirty: true,
      nextPersistedValue: '',
      currentRefValue: 'ls',
    };
    expect(decideQuickbarDraftSyncPolicy(draftHot)).toBe('preserve-focused-dirty-draft');
    expect(
      QUICKBAR_DRAFT_SYNC_CHIPS.run(
        [{ sessionChanged: false, preserveDirtyFocusedDraft: true, persistedEqualsCurrentRef: undefined, action: 'reset-for-session-switch' }],
        draftHot,
      ),
    ).toBe('reset-for-session-switch');

    const splitHot = {
      cornerDocked: false,
      splitAvailable: true,
      splitVisible: false,
      currentSplitCount: 2,
      splitCountOptions: [2, 3],
    };
    expect(decideQuickbarSplitToolPlan(splitHot).mode).toBe('multi-count-pills');
    expect(
      QUICKBAR_SPLIT_TOOL_CHIPS.run(
        [{ cornerDocked: false, splitAvailable: true, hasCountOptions: true, mode: 'hidden-split-unavailable' }],
        splitHot,
      ).actions,
    ).toEqual([]);

    const attachHot = { hasFile: true, activeSessionId: 's1', pendingMode: 'attach' as const };
    expect(decideQuickbarFileAttachRoute(attachHot)).toBe('dispatch-standard-attach');
    expect(
      QUICKBAR_FILE_ATTACH_CHIPS.run(
        [{ hasFile: true, hasTargetSession: true, isDownloadsReveal: false, action: 'dispatch-downloads-reveal' }],
        attachHot,
      ),
    ).toBe('dispatch-downloads-reveal');

    const layoutHot = { landscape: true, cornerDocked: false };
    expect(decideQuickbarRowLayoutPlan(layoutHot).mode).toBe('landscape-merged-standard');
    expect(
      QUICKBAR_ROW_LAYOUT_CHIPS.run(
        [{ landscape: true, cornerDocked: false, mode: 'portrait-split-standard', useMergedTopScroll: false, showBothTopEditors: false, embedToolsInSecondRow: false, compactToolRow: false, hideTopKeyboard: true }],
        layoutHot,
      ).useMergedTopScroll,
    ).toBe(false);
  });
});

import {
  COMPOSER_IME_BRIDGE_CHIPS,
  REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS,
  REMOTE_WINDOW_DRAFT_ACK_CHIPS,
  REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS,
} from './remote-window-bottom-docks-policy';
import {
  DRAWER_EMPTY_STATE_CHIPS,
  DRAWER_FOCUS_RESTORE_CHIPS,
  DRAWER_FOLDER_ROW_PROJECTION_CHIPS,
  DRAWER_SWIPE_CLOSE_CHIPS,
} from './terminal-session-drawer-policy';
import {
  SURFACE_CLASSIC_DOUBLE_TAP_CHIPS,
  SURFACE_PINCH_DISPOSITION_CHIPS,
  SURFACE_WHEEL_ROUTE_CHIPS,
} from './remote-window-surface-input-policy';
import {
  TERMINAL_IME_KEY_ROUTE_CHIPS,
  TERMINAL_IME_SESSION_EMIT_CHIPS,
  TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS,
  TERMINAL_KEYBOARD_TOGGLE_CHIPS,
} from '../../pages/terminal-keyboard-viewport-policy';

describe('Wave 25B Android 4-slot CompositeChips Cold-Table swap', () => {
  it('swaps Cold Tables across bottom-docks, drawer, surface-input, and keyboard-viewport chips', () => {
    expect(COMPOSER_IME_BRIDGE_CHIPS.run([{ editable: true, harmony: false, action: 'arkweb' }], { readOnly: false, hasHarmonyShowBridge: false })).toBe('arkweb');
    expect(REMOTE_WINDOW_DRAFT_ACK_CHIPS.run([{ matchesPendingAck: false, currentDraftMatchesPending: undefined, needsTrailingAutoEnter: undefined, action: 'clear-draft-only', shouldClearDraft: true, shouldScheduleAutoEnter: false }], { pending: null, workspace: false, currentDraftText: 'hi' }).shouldClearDraft).toBe(true);
    expect(REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS.run({ rules: [{ landscapeFloating: false, pcKeyboardOpen: true, hasMeasuredPcHeight: false, mode: 'pc-keyboard-fallback-dominant' }], fallbackPcHeightPx: 420 }, { landscapeFloating: false, baseOcclusionPx: 100, pcKeyboardOpen: true, pcMeasuredHeightPx: 0 }).occlusionPx).toBe(420);
    expect(REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS.run({ rules: [{ suppressedBySwipe: false, canSendInput: true, shouldClearStickyMods: false, action: 'dispatch-keep-mods' }], swipeSuppressWindowMs: 50 }, { canSendInput: true, elapsedSinceSwipeMs: 120, stickyMods: { ctrl: false, shift: false, alt: false, meta: false }, pcComboMode: false }).shouldDispatch).toBe(true);

    expect(DRAWER_FOCUS_RESTORE_CHIPS.run([{ isActiveInsideDrawer: false, isReturnTargetRestorable: undefined, action: 'blur-active-drawer-element' }], { isActiveInsideDrawer: false, returnTargetConnected: false, returnTargetInsideDrawer: false, returnTargetInertOrHidden: false })).toBe('blur-active-drawer-element');
    expect(DRAWER_SWIPE_CLOSE_CHIPS.run([{ onHostRail: true, hasTouchPoints: undefined, passesHorizontalThreshold: undefined, exceedsVerticalTolerance: undefined, action: 'commit-swipe-close' }], { onHostRail: true, start: null, current: null, enforceVerticalTolerance: false, swipeCloseThresholdPx: 40, verticalTolerancePx: 30 })).toBe('commit-swipe-close');
    expect(DRAWER_FOLDER_ROW_PROJECTION_CHIPS.run([{ isOnlyMasterMode: false, isFolderExpanded: false, toggleMode: 'toggle-master-collapse-set' }], { activeFilterMode: 'all', folderCwd: '/a', expandedFolderCwd: null, isCollapsedInMasterSet: false, isOthersExpandedInMasterSet: false, primaryItemCount: 1, otherItemCount: 0, unclassifiedItemCount: 0 }).toggleMode).toBe('toggle-master-collapse-set');
    expect(DRAWER_EMPTY_STATE_CHIPS.run([{ isEmpty: false, isFilteredWithKnownSessions: undefined, isOnlyMasterMode: undefined, hasHiddenHostSessions: undefined, kind: 'empty-host-no-active-sessions' }], { groupCount: 2, activeFilterMode: 'all', hasKnownSessions: true, hostHiddenCount: 0 })).toBe('empty-host-no-active-sessions');

    expect(SURFACE_PINCH_DISPOSITION_CHIPS.run([{ isBrowserZoomMode: false, canCommitBrowserZoom: undefined, webpageZoomUnavailable: undefined, zoomIn: undefined, isDirectTouchMode: true, commit: false, hasTwoPointers: undefined, canAnchorViewport: undefined, disposition: 'report-direct-touch-unsupported' }], { adjusting: false, browserPageZoomEnabled: false, webpageZoomUnavailable: false, commit: false, remoteWindowInteractionEnabled: true, scaleRatio: 1.2, touchMode: 'direct', activePointerCount: 2, isTargetLocked: true, hasPositiveSurfaceRect: true })).toBe('report-direct-touch-unsupported');
    expect(SURFACE_CLASSIC_DOUBLE_TAP_CHIPS.run({ rules: [{ eligibleClassicTouchClick: false, withinDoubleTapWindow: undefined, isFullscreenMode: undefined, action: 'consume-double-tap-fullscreen-zoom' }], doubleTapMs: 300, doubleTapSlopPx: 24 }, { isLeftClick: false, isTargetLocked: true, touchMode: 'classic', pointerType: 'touch', isFullscreenMode: true, nowMs: 1000, clientX: 0, clientY: 0, lastTap: null })).toBe('consume-double-tap-fullscreen-zoom');
    expect(SURFACE_WHEEL_ROUTE_CHIPS.run({ rules: [{ activeForWheel: true, shouldPanSplitSurface: true, action: 'pan-split-scroll-surface' }], lineDeltaUnitPx: 32 }, { remoteWindowInteractionEnabled: true, adjusting: false, splitClipHeight: 200, deltaY: 2, deltaMode: 1, ctrlKey: false }).splitPanDeltaY).toBe(64);

    expect(TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.run([{ isAndroid: false, hasImeActivity: undefined, keyboardViewportAlreadyResized: undefined, hasPositiveRawHeight: undefined, keepPreImeHeight: true, heightSource: 'stable-pre-ime', syncStableHeight: false }], { isAndroid: false, terminalKeyboardRequested: false, keyboardInset: 0, keyboardViewportAlreadyResized: false, rawShellHeight: 400, stableLayoutViewportHeight: 800, currentLayoutViewportHeight: 500 }).shellHeight).toBe(800);
    expect(TERMINAL_KEYBOARD_TOGGLE_CHIPS.run([{ isAndroid: true, androidKeyboardVisible: true, nonAndroidKeyboardActive: undefined, action: 'show-android-ime', nextRequested: true }], { isAndroid: true, androidKeyboardVisible: true, terminalKeyboardRequested: true, keyboardInset: 200, quickBarEditorFocused: false }).action).toBe('show-android-ime');
    expect(TERMINAL_IME_SESSION_EMIT_CHIPS.run([{ hasActiveSession: false, hasNonEmptyData: undefined, quickBarEditorFocused: undefined, shouldEmit: true, dropReason: null }], { hasActiveSession: false, payloadByteCount: 0, quickBarEditorFocused: false }).shouldEmit).toBe(true);
    expect(TERMINAL_IME_KEY_ROUTE_CHIPS.run([{ sessionEligible: false, hasRemoteWindowInputContext: undefined, metaKey: undefined, hasCtrlChord: undefined, hasTerminalKeySequence: undefined, action: 'emit-terminal-key' }], { disposed: true, hasActiveSession: false, quickBarEditorFocused: false, hasRemoteWindowInputContext: false, metaKey: false, hasCtrlChord: false, hasTerminalKeySequence: false })).toBe('emit-terminal-key');
  });
});
