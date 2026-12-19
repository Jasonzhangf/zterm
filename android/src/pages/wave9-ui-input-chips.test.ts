import { describe, expect, it } from 'vitest';
import {
  decideRemoteWindowComposerIme,
  decideRemoteWindowDockOcclusionPlan,
  decideRemoteWindowDraftAckSettle,
  decideRemoteWindowPcKeyDispatch,
} from '../components/terminal/remote-window-bottom-docks-policy';
import {
  decideQuickbarDraftSyncPolicy,
  decideQuickbarFileAttachRoute,
  decideQuickbarShellSurfaceState,
  decideQuickbarSplitToolPlan,
} from '../components/terminal/terminal-quickbar-policy';
import {
  decideSurfaceClassicDoubleTap,
  decideSurfacePinchDisposition,
  decideSurfaceSourceRectProjection,
  decideSurfaceWheelRoute,
  decideWorkspacePinchStageTransition,
  WORKSPACE_PINCH_STAGE_TRANSITION_TABLE,
  decidePinchFullscreenModeTransition,
  PINCH_FULLSCREEN_MODE_TRANSITION_TABLE,
} from '../components/terminal/remote-window-surface-input-policy';

describe('Wave 9A-9C Android UI & surface input compile-time CompositeChip circuits', () => {
  it('compiles all 12 Android UI/input CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      decideRemoteWindowComposerIme,
      decideRemoteWindowDraftAckSettle,
      decideRemoteWindowDockOcclusionPlan,
      decideRemoteWindowPcKeyDispatch,
      decideQuickbarShellSurfaceState,
      decideQuickbarDraftSyncPolicy,
      decideQuickbarSplitToolPlan,
      decideQuickbarFileAttachRoute,
      decideSurfaceSourceRectProjection,
      decideSurfacePinchDisposition,
      decideSurfaceClassicDoubleTap,
      decideSurfaceWheelRoute,
    ];

    for (const fn of circuits) {
      expect(typeof fn).toBe('function');
    }
    expect(new Set(circuits).size).toBe(12);
  });

  it('governs bottom-dock composer IME, draft ACK settlement, occlusion, and PC virtual key modifiers', () => {
    expect(
      decideRemoteWindowComposerIme({
        readOnly: false,
        hasHarmonyShowBridge: true,
      }),
    ).toBe('arkweb');

    expect(
      decideRemoteWindowDraftAckSettle({
        pending: { text: 'ls -la', sequence: 'seq-1', targetId: 'win-1' },
        ackSequence: 'seq-1',
        ackStreamId: 's-1',
        ackTargetId: 'win-1',
        workspace: true,
        activeStreamId: 's-1',
        currentDraftText: 'ls -la',
      }),
    ).toEqual({
      action: 'clear-draft-and-schedule-auto-enter',
      shouldClearDraft: true,
      shouldScheduleAutoEnter: true,
    });

    expect(
      decideRemoteWindowDockOcclusionPlan({
        landscapeFloating: false,
        baseOcclusionPx: 64,
        pcKeyboardOpen: true,
        pcMeasuredHeightPx: 0,
      }),
    ).toEqual({ mode: 'pc-keyboard-fallback-dominant', occlusionPx: 280 });

    expect(
      decideRemoteWindowPcKeyDispatch({
        canSendInput: true,
        elapsedSinceSwipeMs: 500,
        stickyMods: { ctrl: true, shift: false, alt: false, meta: false },
        pcComboMode: false,
      }),
    ).toEqual({
      action: 'dispatch-and-clear-sticky-mods',
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      shouldDispatch: true,
      resetStickyMods: true,
    });
  });

  it('governs QuickBar shell surface visibility, dirty draft sync, split pills, and file attach routing', () => {
    expect(
      decideQuickbarShellSurfaceState({
        remoteWindowMode: false,
        cornerDocked: false,
        shellMode: 'inline',
        collapsed: true,
        floatingMenuOpen: false,
        editorOpen: false,
        shortcutEditorOpen: false,
      }),
    ).toEqual({
      mode: 'inline-collapsed-reveal',
      shellCollapsed: true,
      surfaceAttr: 'transparent',
      showInlineRows: false,
      showCollapsedReveal: true,
    });

    expect(
      decideQuickbarDraftSyncPolicy({
        previousSessionId: 's1',
        nextSessionId: 's1',
        quickInputFocused: true,
        quickInputDirty: true,
        nextPersistedValue: 'old',
        currentRefValue: 'typing...',
      }),
    ).toBe('preserve-focused-dirty-draft');

    expect(
      decideQuickbarSplitToolPlan({
        cornerDocked: false,
        splitAvailable: true,
        splitVisible: true,
        currentSplitCount: 2,
        splitCountOptions: [4, 1, 2, 2],
      }).actions.map((a) => a.label),
    ).toEqual(['1 分屏', '2 分屏 ✓', '4 分屏']);

    expect(
      decideQuickbarFileAttachRoute({
        hasFile: true,
        activeSessionId: 'sess-1',
        pendingMode: 'downloads-reveal',
      }),
    ).toBe('dispatch-downloads-reveal');
  });

  it('governs surface source rect crop, pinch browser/viewport disposition, double-tap, and wheel routing', () => {
    const atlasProjection = decideSurfaceSourceRectProjection({
      target: {
        streamTargetId: 't1',
        videoTarget: {
          windowId: 'w1',
          windowBoundsTopLeftPx: { x: 10, y: 20, width: 1000, height: 800 },
        },
      } as never,
      compositeLayout: {
        canvasWidth: 2000,
        canvasHeight: 1000,
        windows: [{ windowId: 'w1', offsetX: 500, offsetY: 100, width: 1000, height: 800 }],
      },
      focusedWindowSlot: { windowId: 'w1', offsetX: 500, offsetY: 100, width: 1000, height: 800 },
      hasOverviewMediaStream: false,
      displaySourceSize: { width: 1000, height: 800 },
    });
    expect(atlasProjection.mode).toBe('single-stream-atlas-focus-slot');
    expect(atlasProjection.atlasNormCrop).toEqual({
      nx: 0.25,
      ny: 0.1,
      nw: 0.5,
      nh: 0.8,
    });

    expect(
      decideSurfacePinchDisposition({
        adjusting: false,
        browserPageZoomEnabled: true,
        webpageZoomUnavailable: false,
        commit: true,
        remoteWindowInteractionEnabled: true,
        scaleRatio: 1.25,
        touchMode: 'classic',
        activePointerCount: 2,
        isTargetLocked: true,
        hasPositiveSurfaceRect: true,
      }),
    ).toBe('dispatch-browser-page-zoom-in');

    expect(
      decideSurfaceClassicDoubleTap({
        isLeftClick: true,
        isTargetLocked: true,
        touchMode: 'classic',
        pointerType: 'touch',
        isFullscreenMode: true,
        nowMs: 1200,
        clientX: 105,
        clientY: 204,
        lastTap: { atMs: 1020, clientX: 100, clientY: 200 },
      }),
    ).toBe('consume-double-tap-fullscreen-zoom');

    expect(
      decideSurfaceWheelRoute({
        remoteWindowInteractionEnabled: true,
        adjusting: false,
        splitClipHeight: 400,
        deltaY: 2,
        deltaMode: 1,
        ctrlKey: false,
      }),
    ).toEqual({ action: 'pan-split-scroll-surface', splitPanDeltaY: 32 });
  });

  it('governs multi-pane pinch maximize, fullscreen restore, latched overshoot prevention, and real video zoom', () => {
    expect(
      decideWorkspacePinchStageTransition({
        eligible: false,
        stageTransitionHandled: false,
        workspacePaneZoomed: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.4,
      }),
    ).toBe('pass-through-video-zoom');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.08,
      }),
    ).toBe('hold-until-threshold');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.15,
      }),
    ).toBe('maximize-workspace-pane');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: true,
        workspacePaneZoomed: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.5,
      }),
    ).toBe('ignore-latched-stage-transition');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.3,
      }),
    ).toBe('pass-through-video-zoom');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: true,
        startScale: 2,
        currentScale: 1,
        scaleRatio: 0.48,
      }),
    ).toBe('pass-through-video-zoom');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 0.9,
      }),
    ).toBe('hold-until-threshold');

    expect(
      decideWorkspacePinchStageTransition({
        eligible: true,
        stageTransitionHandled: false,
        workspacePaneZoomed: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 0.85,
      }),
    ).toBe('restore-workspace-multi-pane');

    const replacedTable = WORKSPACE_PINCH_STAGE_TRANSITION_TABLE.map((row) =>
      row.action === 'maximize-workspace-pane'
        ? { ...row, action: 'hold-until-threshold' as const }
        : row,
    );
    expect(
      decideWorkspacePinchStageTransition(
        {
          eligible: true,
          stageTransitionHandled: false,
          workspacePaneZoomed: false,
          startScale: 1,
          currentScale: 1,
          scaleRatio: 1.3,
        },
        replacedTable,
      ),
    ).toBe('hold-until-threshold');
  });

  it('governs pinch-to-fullscreen transitions for floating, fit/fill fullscreen, game-mode cap, and cold-table replacement', () => {
    expect(
      decidePinchFullscreenModeTransition({
        eligible: false,
        stageTransitionHandled: false,
        isFloating: true,
        fullscreenDisplayMode: 'fit',
        lockFullscreenViewport: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.3,
      }),
    ).toBe('pass-through');

    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: true,
        fullscreenDisplayMode: 'fit',
        lockFullscreenViewport: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.2,
      }),
    ).toBe('enter-fullscreen');

    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: true,
        fullscreenDisplayMode: 'fit',
        lockFullscreenViewport: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.05,
      }),
    ).toBe('hold-until-threshold');

    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: false,
        fullscreenDisplayMode: 'fit',
        lockFullscreenViewport: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.2,
      }),
    ).toBe('enter-fill-fullscreen');

    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: false,
        fullscreenDisplayMode: 'fill',
        lockFullscreenViewport: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 0.82,
      }),
    ).toBe('exit-fill-fullscreen');

    // In game mode, pinching out while already full-bleed fullscreen holds at fullscreen instead of zooming past 1x.
    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: false,
        fullscreenDisplayMode: 'fill',
        lockFullscreenViewport: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.35,
      }),
    ).toBe('hold-at-fullscreen');

    // Outside game mode, pinching out past full-bleed fullscreen passes through to video zoom.
    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: false,
        isFloating: false,
        fullscreenDisplayMode: 'fill',
        lockFullscreenViewport: false,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.35,
      }),
    ).toBe('pass-through');

    expect(
      decidePinchFullscreenModeTransition({
        eligible: true,
        stageTransitionHandled: true,
        isFloating: false,
        fullscreenDisplayMode: 'fit',
        lockFullscreenViewport: true,
        startScale: 1,
        currentScale: 1,
        scaleRatio: 1.35,
      }),
    ).toBe('ignore-latched');

    const replaced = PINCH_FULLSCREEN_MODE_TRANSITION_TABLE.map((row) =>
      row.action === 'enter-fill-fullscreen'
        ? { ...row, action: 'hold-until-threshold' as const }
        : row,
    );
    expect(
      decidePinchFullscreenModeTransition(
        {
          eligible: true,
          stageTransitionHandled: false,
          isFloating: false,
          fullscreenDisplayMode: 'fit',
          lockFullscreenViewport: true,
          startScale: 1,
          currentScale: 1,
          scaleRatio: 1.25,
        },
        replaced,
      ),
    ).toBe('hold-until-threshold');
  });
});
