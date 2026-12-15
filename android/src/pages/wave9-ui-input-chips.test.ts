import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_COMPOSER_IME_CHIPS,
  REMOTE_WINDOW_DOCK_OCCLUSION_PLAN_CHIPS,
  REMOTE_WINDOW_DRAFT_ACK_SETTLE_CHIPS,
  REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS,
} from '../components/terminal/remote-window-bottom-docks-chips';
import {
  QUICKBAR_DRAFT_SYNC_POLICY_CHIPS,
  QUICKBAR_FILE_ATTACH_ROUTE_CHIPS,
  QUICKBAR_SHELL_SURFACE_STATE_CHIPS,
  QUICKBAR_SPLIT_TOOL_PLAN_CHIPS,
} from '../components/terminal/terminal-quickbar-chips';
import {
  SURFACE_CLASSIC_DOUBLE_TAP_CHIPS,
  SURFACE_PINCH_DISPOSITION_CHIPS,
  SURFACE_SOURCE_RECT_PROJECTION_CHIPS,
  SURFACE_WHEEL_ROUTE_CHIPS,
} from '../components/terminal/remote-window-surface-input-chips';

describe('Wave 9A-9C Android UI & surface input compile-time CompositeChip circuits', () => {
  it('compiles all 12 Android UI/input CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      REMOTE_WINDOW_COMPOSER_IME_CHIPS,
      REMOTE_WINDOW_DRAFT_ACK_SETTLE_CHIPS,
      REMOTE_WINDOW_DOCK_OCCLUSION_PLAN_CHIPS,
      REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS,
      QUICKBAR_SHELL_SURFACE_STATE_CHIPS,
      QUICKBAR_DRAFT_SYNC_POLICY_CHIPS,
      QUICKBAR_SPLIT_TOOL_PLAN_CHIPS,
      QUICKBAR_FILE_ATTACH_ROUTE_CHIPS,
      SURFACE_SOURCE_RECT_PROJECTION_CHIPS,
      SURFACE_PINCH_DISPOSITION_CHIPS,
      SURFACE_CLASSIC_DOUBLE_TAP_CHIPS,
      SURFACE_WHEEL_ROUTE_CHIPS,
    ];

    const ids = circuits.map((circuit) => {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
      return inspected.graph.id;
    });
    expect(new Set(ids).size).toBe(12);
  });

  it('governs bottom-dock composer IME, draft ACK settlement, occlusion, and PC virtual key modifiers', () => {
    expect(
      REMOTE_WINDOW_COMPOSER_IME_CHIPS.run(undefined, {
        readOnly: false,
        hasHarmonyShowBridge: true,
      }),
    ).toBe('arkweb');

    expect(
      REMOTE_WINDOW_DRAFT_ACK_SETTLE_CHIPS.run(undefined, {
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
      REMOTE_WINDOW_DOCK_OCCLUSION_PLAN_CHIPS.run(undefined, {
        landscapeFloating: false,
        baseOcclusionPx: 64,
        pcKeyboardOpen: true,
        pcMeasuredHeightPx: 0,
      }),
    ).toEqual({ mode: 'pc-keyboard-fallback-dominant', occlusionPx: 280 });

    expect(
      REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS.run(undefined, {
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
      QUICKBAR_SHELL_SURFACE_STATE_CHIPS.run(undefined, {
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
      QUICKBAR_DRAFT_SYNC_POLICY_CHIPS.run(undefined, {
        previousSessionId: 's1',
        nextSessionId: 's1',
        quickInputFocused: true,
        quickInputDirty: true,
        nextPersistedValue: 'old',
        currentRefValue: 'typing...',
      }),
    ).toBe('preserve-focused-dirty-draft');

    expect(
      QUICKBAR_SPLIT_TOOL_PLAN_CHIPS.run(undefined, {
        cornerDocked: false,
        splitAvailable: true,
        splitVisible: true,
        currentSplitCount: 2,
        splitCountOptions: [4, 1, 2, 2],
      }).actions.map((a) => a.label),
    ).toEqual(['1 分屏', '2 分屏 ✓', '4 分屏']);

    expect(
      QUICKBAR_FILE_ATTACH_ROUTE_CHIPS.run(undefined, {
        hasFile: true,
        activeSessionId: 'sess-1',
        pendingMode: 'downloads-reveal',
      }),
    ).toBe('dispatch-downloads-reveal');
  });

  it('governs surface source rect crop, pinch browser/viewport disposition, double-tap, and wheel routing', () => {
    const atlasProjection = SURFACE_SOURCE_RECT_PROJECTION_CHIPS.run(undefined, {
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
      SURFACE_PINCH_DISPOSITION_CHIPS.run(undefined, {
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
      SURFACE_CLASSIC_DOUBLE_TAP_CHIPS.run(undefined, {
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
      SURFACE_WHEEL_ROUTE_CHIPS.run(undefined, {
        remoteWindowInteractionEnabled: true,
        adjusting: false,
        splitClipHeight: 400,
        deltaY: 2,
        deltaMode: 1,
        ctrlKey: false,
      }),
    ).toEqual({ action: 'pan-split-scroll-surface', splitPanDeltaY: 32 });
  });
});
