// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { SurfaceTouchMode } from './useRemoteWindowTouchMode';
import { REMOTE_WINDOW_DOUBLE_TAP_MS, REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX } from './remote-window-overlay-constants';

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}


export interface CompositeWindowSlot { windowId: string; offsetX: number; offsetY: number; width: number; height: number; }
export interface CompositeCanvasLayout { windows: CompositeWindowSlot[]; canvasWidth: number; canvasHeight: number; }

export const SURFACE_LONG_PRESS_MODE_TABLE = Object.freeze({ actionPending: 'actionPending', pan: 'pan' } as const);
export const BROWSER_PINCH_PAGE_ZOOM_TABLE = Object.freeze({
  in: { key: '+', code: 'Equal', shiftKey: true },
  out: { key: '-', code: 'Minus', shiftKey: false },
} as const);

export type SurfaceSourceRectProjectionMode = 'single-window-source' | 'dual-stream-focus-window-bounds' | 'single-stream-atlas-focus-slot' | 'composite-overview-canvas';
export interface SurfaceSourceRectRow {
  readonly hasCompositeLayout: boolean;
  readonly hasFocusedSlot: boolean | undefined;
  readonly hasDualStreamWindowRect: boolean | undefined;
  readonly mode: SurfaceSourceRectProjectionMode;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceSourceProjection
export const SURFACE_SOURCE_RECT_TABLE: readonly SurfaceSourceRectRow[] = Object.freeze([
  { hasCompositeLayout: false, hasFocusedSlot: undefined, hasDualStreamWindowRect: undefined, mode: 'single-window-source' },
  { hasCompositeLayout: true, hasFocusedSlot: true, hasDualStreamWindowRect: true, mode: 'dual-stream-focus-window-bounds' },
  { hasCompositeLayout: true, hasFocusedSlot: true, hasDualStreamWindowRect: false, mode: 'single-stream-atlas-focus-slot' },
  { hasCompositeLayout: true, hasFocusedSlot: false, hasDualStreamWindowRect: undefined, mode: 'composite-overview-canvas' },
]);

export interface SurfaceSourceRectInput {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly compositeLayout: CompositeCanvasLayout | null;
  readonly focusedWindowSlot: CompositeWindowSlot | null;
  readonly hasOverviewMediaStream: boolean;
  readonly displaySourceSize: { readonly width: number; readonly height: number };
}

export interface SurfaceSourceRectOutput {
  readonly mode: SurfaceSourceRectProjectionMode;
  readonly sourceRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly atlasNormCrop: { readonly nx: number; readonly ny: number; readonly nw: number; readonly nh: number } | null;
}

export const SURFACE_SOURCE_RECT_CHIPS: WasmTerminalChip<readonly SurfaceSourceRectRow[], SurfaceSourceRectInput, SurfaceSourceRectOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly SurfaceSourceRectRow[]; input: SurfaceSourceRectInput }, SurfaceSourceRectOutput>('android_terminal_remote_window_surface_source_rect', { table: table, input: input });
  },
};

export const decideSurfaceSourceRectProjection = (
  input: SurfaceSourceRectInput,
  table: readonly SurfaceSourceRectRow[] = SURFACE_SOURCE_RECT_TABLE,
): SurfaceSourceRectOutput => SURFACE_SOURCE_RECT_CHIPS.run(table, input);

export type SurfacePinchMoveDisposition =
  | 'abort-insufficient-pointers'
  | 'apply-anchored-viewport-scale'
  | 'apply-unanchored-viewport-scale';

export interface SurfacePinchMoveRow {
  readonly hasTwoPointers: boolean;
  readonly canAnchorViewport: boolean | undefined;
  readonly disposition: SurfacePinchMoveDisposition;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfacePinchDisposition
export const SURFACE_PINCH_DISPOSITION_TABLE: readonly SurfacePinchMoveRow[] = Object.freeze([
  { hasTwoPointers: false, canAnchorViewport: undefined, disposition: 'abort-insufficient-pointers' },
  { hasTwoPointers: true, canAnchorViewport: true, disposition: 'apply-anchored-viewport-scale' },
  { hasTwoPointers: true, canAnchorViewport: false, disposition: 'apply-unanchored-viewport-scale' },
]);

export interface SurfacePinchDispositionInput {
  readonly adjusting: boolean;
  readonly browserPageZoomEnabled: boolean;
  readonly webpageZoomUnavailable: boolean;
  readonly commit: boolean;
  readonly remoteWindowInteractionEnabled: boolean;
  readonly scaleRatio: number;
  readonly touchMode: SurfaceTouchMode;
  readonly activePointerCount: number;
  readonly isTargetLocked: boolean;
  readonly hasPositiveSurfaceRect: boolean;
}

export const SURFACE_PINCH_DISPOSITION_CHIPS: WasmTerminalChip<readonly SurfacePinchMoveRow[], SurfacePinchDispositionInput, SurfacePinchMoveDisposition> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly SurfacePinchMoveRow[]; input: SurfacePinchDispositionInput }, SurfacePinchMoveDisposition>('android_terminal_remote_window_surface_pinch_disposition', { table: table, input: input });
  },
};

export const decideSurfacePinchDisposition = (
  input: SurfacePinchDispositionInput,
  table: readonly SurfacePinchMoveRow[] = SURFACE_PINCH_DISPOSITION_TABLE,
): SurfacePinchMoveDisposition => SURFACE_PINCH_DISPOSITION_CHIPS.run(table, input);

export type ClassicDoubleTapAction = 'pass-through-remote-events' | 'record-first-tap-and-pass' | 'consume-double-tap-fullscreen-zoom' | 'consume-double-tap-non-fullscreen';
export interface ClassicDoubleTapRow {
  readonly eligibleClassicTouchClick: boolean;
  readonly withinDoubleTapWindow: boolean | undefined;
  readonly isFullscreenMode: boolean | undefined;
  readonly action: ClassicDoubleTapAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowClassicDoubleTapPolicy
export const SURFACE_CLASSIC_DOUBLE_TAP_TABLE: readonly ClassicDoubleTapRow[] = Object.freeze([
  { eligibleClassicTouchClick: false, withinDoubleTapWindow: undefined, isFullscreenMode: undefined, action: 'pass-through-remote-events' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: false, isFullscreenMode: undefined, action: 'record-first-tap-and-pass' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: true, isFullscreenMode: true, action: 'consume-double-tap-fullscreen-zoom' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: true, isFullscreenMode: false, action: 'consume-double-tap-non-fullscreen' },
]);

export interface ClassicDoubleTapColdPolicy {
  readonly rules: readonly ClassicDoubleTapRow[];
  readonly doubleTapMs: number;
  readonly doubleTapSlopPx: number;
}

export const DEFAULT_CLASSIC_DOUBLE_TAP_POLICY: ClassicDoubleTapColdPolicy = Object.freeze({
  rules: SURFACE_CLASSIC_DOUBLE_TAP_TABLE,
  doubleTapMs: REMOTE_WINDOW_DOUBLE_TAP_MS,
  doubleTapSlopPx: REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX,
});

export interface ClassicDoubleTapInput {
  readonly isLeftClick: boolean;
  readonly isTargetLocked: boolean;
  readonly touchMode: SurfaceTouchMode;
  readonly pointerType: string;
  readonly isFullscreenMode: boolean;
  readonly nowMs: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly lastTap: { readonly atMs: number; readonly clientX: number; readonly clientY: number } | null;
}

export const SURFACE_CLASSIC_DOUBLE_TAP_CHIPS: WasmTerminalChip<ClassicDoubleTapColdPolicy, ClassicDoubleTapInput, ClassicDoubleTapAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: ClassicDoubleTapColdPolicy; input: ClassicDoubleTapInput }, ClassicDoubleTapAction>('android_terminal_remote_window_surface_classic_double_tap', { table: table, input: input });
  },
};

export const decideSurfaceClassicDoubleTap = (
  input: ClassicDoubleTapInput,
  policy: ClassicDoubleTapColdPolicy = DEFAULT_CLASSIC_DOUBLE_TAP_POLICY,
): ClassicDoubleTapAction => SURFACE_CLASSIC_DOUBLE_TAP_CHIPS.run(policy, input);

export type SurfaceWheelRouteAction = 'ignore-disabled-or-adjusting' | 'handle-ctrl-wheel-pinch' | 'pan-split-scroll-surface' | 'forward-remote-pixel-scroll';
export interface SurfaceWheelRouteRow { readonly activeForWheel: boolean; readonly isCtrlPinchWheel: boolean | undefined; readonly shouldPanSplitSurface: boolean | undefined; readonly action: SurfaceWheelRouteAction; }

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceWheelRoute
export const SURFACE_WHEEL_ROUTE_TABLE: readonly SurfaceWheelRouteRow[] = Object.freeze([
  { activeForWheel: false, isCtrlPinchWheel: undefined, shouldPanSplitSurface: undefined, action: 'ignore-disabled-or-adjusting' },
  { activeForWheel: true, isCtrlPinchWheel: true, shouldPanSplitSurface: undefined, action: 'handle-ctrl-wheel-pinch' },
  { activeForWheel: true, isCtrlPinchWheel: false, shouldPanSplitSurface: true, action: 'pan-split-scroll-surface' },
  { activeForWheel: true, isCtrlPinchWheel: false, shouldPanSplitSurface: false, action: 'forward-remote-pixel-scroll' },
]);

export interface SurfaceWheelRouteColdPolicy {
  readonly rules: readonly SurfaceWheelRouteRow[];
  readonly lineDeltaUnitPx: number;
}

export const DEFAULT_SURFACE_WHEEL_ROUTE_POLICY: SurfaceWheelRouteColdPolicy = Object.freeze({
  rules: SURFACE_WHEEL_ROUTE_TABLE,
  lineDeltaUnitPx: 16,
});

export interface SurfaceWheelRouteInput {
  readonly remoteWindowInteractionEnabled: boolean;
  readonly adjusting: boolean;
  readonly splitClipHeight?: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}

export interface SurfaceWheelRouteOutput { readonly action: SurfaceWheelRouteAction; readonly splitPanDeltaY: number; }

export const SURFACE_WHEEL_ROUTE_CHIPS: WasmTerminalChip<SurfaceWheelRouteColdPolicy, SurfaceWheelRouteInput, SurfaceWheelRouteOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: SurfaceWheelRouteColdPolicy; input: SurfaceWheelRouteInput }, SurfaceWheelRouteOutput>('android_terminal_remote_window_surface_wheel_route', { table: table, input: input });
  },
};

export const decideSurfaceWheelRoute = (
  input: SurfaceWheelRouteInput,
  policy: SurfaceWheelRouteColdPolicy = DEFAULT_SURFACE_WHEEL_ROUTE_POLICY,
): SurfaceWheelRouteOutput => SURFACE_WHEEL_ROUTE_CHIPS.run(policy, input);

export const WORKSPACE_PINCH_EXPAND_RATIO = 1.15;
export const WORKSPACE_PINCH_RESTORE_RATIO = 0.85;
export const WORKSPACE_PINCH_BASE_SCALE_EPSILON = 1.02;

export type WorkspacePinchStageAction =
  | 'pass-through-video-zoom'
  | 'ignore-latched-stage-transition'
  | 'hold-until-threshold'
  | 'maximize-workspace-pane'
  | 'restore-workspace-multi-pane';

export type WorkspacePinchDirection = 'expand' | 'shrink' | 'neutral';

export interface WorkspacePinchStageTransitionRow {
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean | undefined;
  readonly workspacePaneZoomed: boolean | undefined;
  readonly atBaseScale: boolean | undefined;
  readonly direction: WorkspacePinchDirection | undefined;
  readonly crossedThreshold: boolean | undefined;
  readonly action: WorkspacePinchStageAction;
}

// @table:decisions id=remote_window_surface_input_policy.workspace_pinch_stage_transition_table module=remote_window_surface_input_policy object=RemoteWindowWorkspacePinchStageTransition
export const WORKSPACE_PINCH_STAGE_TRANSITION_TABLE: readonly WorkspacePinchStageTransitionRow[] = Object.freeze([
  { eligible: false, stageTransitionHandled: undefined, workspacePaneZoomed: undefined, atBaseScale: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: true, workspacePaneZoomed: undefined, atBaseScale: undefined, direction: undefined, crossedThreshold: undefined, action: 'ignore-latched-stage-transition' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'expand', crossedThreshold: true, action: 'maximize-workspace-pane' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: false, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'shrink', crossedThreshold: true, action: 'restore-workspace-multi-pane' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'expand', crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: false, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
]);

export interface WorkspacePinchStageTransitionInput {
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean;
  readonly workspacePaneZoomed: boolean;
  readonly startScale: number;
  readonly currentScale: number;
  readonly scaleRatio: number;
}

export const WORKSPACE_PINCH_STAGE_TRANSITION_CHIPS: WasmTerminalChip<readonly WorkspacePinchStageTransitionRow[], WorkspacePinchStageTransitionInput, WorkspacePinchStageAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly WorkspacePinchStageTransitionRow[]; input: WorkspacePinchStageTransitionInput }, WorkspacePinchStageAction>('android_terminal_remote_window_surface_workspace_pinch_stage', { table: table, input: input });
  },
};

export const decideWorkspacePinchStageTransition = (
  input: WorkspacePinchStageTransitionInput,
  table: readonly WorkspacePinchStageTransitionRow[] = WORKSPACE_PINCH_STAGE_TRANSITION_TABLE,
): WorkspacePinchStageAction => WORKSPACE_PINCH_STAGE_TRANSITION_CHIPS.run(table, input);

export type PinchFullscreenModeAction =
  | 'pass-through-local-zoom'
  | 'ignore-latched'
  | 'hold-until-threshold'
  | 'enter-immersive-fullscreen'
  | 'exit-immersive-fullscreen'
  | 'hold-at-fullscreen';

export interface PinchFullscreenModeTransitionRow {
  readonly gameMode: boolean | undefined;
  readonly eligible: boolean | undefined;
  readonly stageTransitionHandled: boolean | undefined;
  readonly isFloating: boolean | undefined;
  readonly atBaseScale: boolean | undefined;
  readonly immersiveFullscreen: boolean | undefined;
  readonly direction: WorkspacePinchDirection | undefined;
  readonly crossedThreshold: boolean | undefined;
  readonly action: PinchFullscreenModeAction;
}

// @table:decisions id=remote_window_surface_input_policy.pinch_fullscreen_mode_transition_table module=remote_window_surface_input_policy object=RemoteWindowWorkspacePinchStageTransition
export const PINCH_FULLSCREEN_MODE_TRANSITION_TABLE: readonly PinchFullscreenModeTransitionRow[] = Object.freeze([
  { gameMode: undefined, eligible: undefined, stageTransitionHandled: true, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'ignore-latched' },
  // Game mode: pinch ONLY enters/exits immersive fullscreen (desktop zoom past 1x strictly disabled)
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: true, action: 'exit-immersive-fullscreen' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'expand', crossedThreshold: undefined, action: 'hold-at-fullscreen' },
  // Non-game mode: allow local desktop zoom (never pass pinch to remote)
  { gameMode: false, eligible: false, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-local-zoom' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: false, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-local-zoom' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: true, action: 'exit-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'expand', crossedThreshold: undefined, action: 'pass-through-local-zoom' },
]);

export interface PinchFullscreenModeTransitionInput {
  readonly gameMode: boolean;
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean;
  readonly isFloating: boolean;
  readonly immersiveFullscreen: boolean;
  readonly startScale: number;
  readonly currentScale: number;
  readonly scaleRatio: number;
}

export const PINCH_FULLSCREEN_MODE_TRANSITION_CHIPS: WasmTerminalChip<readonly PinchFullscreenModeTransitionRow[], PinchFullscreenModeTransitionInput, PinchFullscreenModeAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly PinchFullscreenModeTransitionRow[]; input: PinchFullscreenModeTransitionInput }, PinchFullscreenModeAction>('android_terminal_remote_window_surface_pinch_fullscreen', { table: table, input: input });
  },
};

export const decidePinchFullscreenModeTransition = (
  input: PinchFullscreenModeTransitionInput,
  table: readonly PinchFullscreenModeTransitionRow[] = PINCH_FULLSCREEN_MODE_TRANSITION_TABLE,
): PinchFullscreenModeAction => PINCH_FULLSCREEN_MODE_TRANSITION_CHIPS.run(table, input);

export type SurfaceLongPressAction =
  | 'ignore'
  | 'start-touch-drag-select'
  | 'start-virtual-mouse-drag-select';

export interface SurfaceLongPressActionRow {
  readonly blocked: boolean;
  readonly inputMode: 'touch' | 'mouse' | undefined;
  readonly eligibleTouchPending: boolean | undefined;
  readonly eligibleTouchPan: boolean | undefined;
  readonly eligibleVirtualMouse: boolean | undefined;
  readonly action: SurfaceLongPressAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceLongPressPolicy
export const SURFACE_LONG_PRESS_ACTION_TABLE: readonly SurfaceLongPressActionRow[] = Object.freeze([
  { blocked: true, inputMode: undefined, eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: undefined, action: 'ignore' },
  { blocked: false, inputMode: 'mouse', eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: true, action: 'start-virtual-mouse-drag-select' },
  { blocked: false, inputMode: 'mouse', eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: false, action: 'ignore' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: true, eligibleTouchPan: undefined, eligibleVirtualMouse: undefined, action: 'start-touch-drag-select' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: false, eligibleTouchPan: true, eligibleVirtualMouse: undefined, action: 'start-touch-drag-select' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: false, eligibleTouchPan: false, eligibleVirtualMouse: undefined, action: 'ignore' },
]);

export interface SurfaceLongPressActionInput {
  readonly adjusting: boolean;
  readonly activePointerCount: number;
  readonly inputMode: 'touch' | 'mouse';
  readonly gestureMode: string | null;
  readonly suppressTap: boolean;
  readonly panMoved: boolean;
  readonly hasVirtualMouseGesture: boolean;
  readonly virtualMouseMoved: boolean;
  readonly virtualMouseDraggingSelection: boolean;
}

export const SURFACE_LONG_PRESS_ACTION_CHIPS: WasmTerminalChip<readonly SurfaceLongPressActionRow[], SurfaceLongPressActionInput, SurfaceLongPressAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly SurfaceLongPressActionRow[]; input: SurfaceLongPressActionInput }, SurfaceLongPressAction>('android_terminal_remote_window_surface_long_press', { table: table, input: input });
  },
};

export const decideSurfaceLongPressAction = (
  input: SurfaceLongPressActionInput,
  table: readonly SurfaceLongPressActionRow[] = SURFACE_LONG_PRESS_ACTION_TABLE,
): SurfaceLongPressAction => SURFACE_LONG_PRESS_ACTION_CHIPS.run(table, input);