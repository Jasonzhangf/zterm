import { SURFACE_SOURCE_RECT_TABLE, SURFACE_PINCH_DISPOSITION_TABLE, SURFACE_CLASSIC_DOUBLE_TAP_TABLE, SURFACE_WHEEL_ROUTE_TABLE, WORKSPACE_PINCH_STAGE_TRANSITION_TABLE, PINCH_FULLSCREEN_MODE_TRANSITION_TABLE, SURFACE_LONG_PRESS_ACTION_TABLE } from './remote-window-surface-input-policy.tables.generated';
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

export function decideSurfaceSourceRectProjection(
  input: SurfaceSourceRectInput,
  table: readonly SurfaceSourceRectRow[] = SURFACE_SOURCE_RECT_TABLE,
): SurfaceSourceRectOutput {
  return SURFACE_SOURCE_RECT_CHIPS.run(table, input);
}

export type SurfacePinchMoveDisposition =
  | 'abort-insufficient-pointers'
  | 'apply-anchored-viewport-scale'
  | 'apply-unanchored-viewport-scale';

export interface SurfacePinchMoveRow {
  readonly hasTwoPointers: boolean;
  readonly canAnchorViewport: boolean | undefined;
  readonly disposition: SurfacePinchMoveDisposition;
}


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

export function decideSurfacePinchDisposition(
  input: SurfacePinchDispositionInput,
  table: readonly SurfacePinchMoveRow[] = SURFACE_PINCH_DISPOSITION_TABLE,
): SurfacePinchMoveDisposition {
  return SURFACE_PINCH_DISPOSITION_CHIPS.run(table, input);
}

export type ClassicDoubleTapAction = 'pass-through-remote-events' | 'record-first-tap-and-pass' | 'consume-double-tap-fullscreen-zoom' | 'consume-double-tap-non-fullscreen';
export interface ClassicDoubleTapRow {
  readonly eligibleClassicTouchClick: boolean;
  readonly withinDoubleTapWindow: boolean | undefined;
  readonly isFullscreenMode: boolean | undefined;
  readonly action: ClassicDoubleTapAction;
}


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

export function decideSurfaceClassicDoubleTap(
  input: ClassicDoubleTapInput,
  policy: ClassicDoubleTapColdPolicy = DEFAULT_CLASSIC_DOUBLE_TAP_POLICY,
): ClassicDoubleTapAction {
  return SURFACE_CLASSIC_DOUBLE_TAP_CHIPS.run(policy, input);
}

export type SurfaceWheelRouteAction = 'ignore-disabled-or-adjusting' | 'handle-ctrl-wheel-pinch' | 'pan-split-scroll-surface' | 'forward-remote-pixel-scroll';
export interface SurfaceWheelRouteRow { readonly activeForWheel: boolean; readonly isCtrlPinchWheel: boolean | undefined; readonly shouldPanSplitSurface: boolean | undefined; readonly action: SurfaceWheelRouteAction; }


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

export function decideSurfaceWheelRoute(
  input: SurfaceWheelRouteInput,
  policy: SurfaceWheelRouteColdPolicy = DEFAULT_SURFACE_WHEEL_ROUTE_POLICY,
): SurfaceWheelRouteOutput {
  return SURFACE_WHEEL_ROUTE_CHIPS.run(policy, input);
}

export const WORKSPACE_PINCH_EXPAND_RATIO = 1.15;
export const WORKSPACE_PINCH_RESTORE_RATIO = 0.85;
export const WORKSPACE_PINCH_BASE_SCALE_EPSILON = 1.02;

export type WorkspacePinchStageAction =
  | 'pass-through-video-zoom'
  | 'ignore-latched-stage-transition'
  | 'hold-until-threshold'
  | 'maximize-workspace-pane'
  | 'restore-workspace-multi-pane'
  | 'reveal-workspace-add-bar';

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

export function decideWorkspacePinchStageTransition(
  input: WorkspacePinchStageTransitionInput,
  table: readonly WorkspacePinchStageTransitionRow[] = WORKSPACE_PINCH_STAGE_TRANSITION_TABLE,
): WorkspacePinchStageAction {
  return WORKSPACE_PINCH_STAGE_TRANSITION_CHIPS.run(table, input);
}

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

export function decidePinchFullscreenModeTransition(
  input: PinchFullscreenModeTransitionInput,
  table: readonly PinchFullscreenModeTransitionRow[] = PINCH_FULLSCREEN_MODE_TRANSITION_TABLE,
): PinchFullscreenModeAction {
  return PINCH_FULLSCREEN_MODE_TRANSITION_CHIPS.run(table, input);
}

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

export function decideSurfaceLongPressAction(
  input: SurfaceLongPressActionInput,
  table: readonly SurfaceLongPressActionRow[] = SURFACE_LONG_PRESS_ACTION_TABLE,
): SurfaceLongPressAction {
  return SURFACE_LONG_PRESS_ACTION_CHIPS.run(table, input);
}
export { SURFACE_SOURCE_RECT_TABLE, SURFACE_PINCH_DISPOSITION_TABLE, SURFACE_CLASSIC_DOUBLE_TAP_TABLE, SURFACE_WHEEL_ROUTE_TABLE, WORKSPACE_PINCH_STAGE_TRANSITION_TABLE, PINCH_FULLSCREEN_MODE_TRANSITION_TABLE, SURFACE_LONG_PRESS_ACTION_TABLE };
