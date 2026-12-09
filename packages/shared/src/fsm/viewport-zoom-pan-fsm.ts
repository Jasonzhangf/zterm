/**
 * Pure zero-IO FSM operator for viewport display fitting, zoom, pan, IME lift, and PiP.
 * Enforces width-based FIT_WIDTH_CENTERED default on portrait phones (zero horizontal crop),
 * explicit bounds clamping, and deterministic reset on mode/target switch.
 */

import type { FsmEnabledOp } from './index';

export type ViewportZoomPanState =
  | 'FIT_WIDTH_CENTERED'
  | 'FILL_CONTAINER'
  | 'ZOOMED_INTERACTIVE'
  | 'IME_LIFTED'
  | 'PIP_LOCKED';

export type ViewportZoomPanOp =
  | 'zoomIn'
  | 'zoomOut'
  | 'pan'
  | 'resetZoom'
  | 'switchDisplayMode';

export type EnabledViewportZoomPanOp = FsmEnabledOp<ViewportZoomPanOp>;

export interface ViewportZoomPanMemory {
  state: ViewportZoomPanState;
  displayMode: 'fit' | 'fill';
  scale: number;
  minScale: number;
  maxScale: number;
  panX: number;
  panY: number;
  imeLiftPx: number;
  enteredStateAtMs: number;
}

export type ViewportZoomPanEvent =
  | { type: 'SET_DISPLAY_MODE'; mode: 'fit' | 'fill' }
  | { type: 'ZOOM_TO'; scale: number; panX?: number; panY?: number }
  | { type: 'PAN_BY'; deltaX: number; deltaY: number; maxPanX: number; maxPanY: number }
  | { type: 'RESET_VIEWPORT' }
  | { type: 'IME_LIFT_CHANGED'; imeLiftPx: number }
  | { type: 'SET_PIP'; active: boolean };

export function createInitialViewportZoomPanMemory(
  nowMs = Date.now(),
  displayMode: 'fit' | 'fill' = 'fit',
): ViewportZoomPanMemory {
  return {
    state: displayMode === 'fill' ? 'FILL_CONTAINER' : 'FIT_WIDTH_CENTERED',
    displayMode,
    scale: 1,
    minScale: 1,
    maxScale: 4,
    panX: 0,
    panY: 0,
    imeLiftPx: 0,
    enteredStateAtMs: nowMs,
  };
}

export function enabledViewportZoomPanOperations(
  memory: ViewportZoomPanMemory,
): EnabledViewportZoomPanOp[] {
  const inPip = memory.state === 'PIP_LOCKED';
  const zoomIn = !inPip && memory.scale < memory.maxScale;
  const zoomOut = !inPip && memory.scale > memory.minScale;
  const pan = !inPip && (memory.scale > 1.01 || memory.displayMode === 'fill' || memory.imeLiftPx > 0);
  const resetZoom = !inPip && (memory.scale > 1.01 || memory.panX !== 0 || memory.panY !== 0);
  const switchDisplayMode = !inPip;

  return [
    { op: 'zoomIn', enabled: zoomIn, ...(zoomIn ? {} : { reason: inPip ? 'locked in PiP' : 'at maxScale' }) },
    { op: 'zoomOut', enabled: zoomOut, ...(zoomOut ? {} : { reason: inPip ? 'locked in PiP' : 'at minScale' }) },
    { op: 'pan', enabled: pan, ...(pan ? {} : { reason: 'viewport fits without pan' }) },
    { op: 'resetZoom', enabled: resetZoom, ...(resetZoom ? {} : { reason: 'already at baseline viewport' }) },
    { op: 'switchDisplayMode', enabled: switchDisplayMode, ...(switchDisplayMode ? {} : { reason: 'locked in PiP' }) },
  ];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveBaseState(displayMode: 'fit' | 'fill', scale: number, imeLiftPx: number): ViewportZoomPanState {
  if (imeLiftPx > 0) return 'IME_LIFTED';
  if (scale > 1.01) return 'ZOOMED_INTERACTIVE';
  return displayMode === 'fill' ? 'FILL_CONTAINER' : 'FIT_WIDTH_CENTERED';
}

export function applyViewportZoomPanEvent(
  memory: ViewportZoomPanMemory,
  event: ViewportZoomPanEvent,
  nowMs = Date.now(),
): { memory: ViewportZoomPanMemory; refusedReason?: string } {
  if (event.type === 'SET_PIP') {
    if (event.active) {
      return {
        memory: { ...memory, state: 'PIP_LOCKED', scale: 1, panX: 0, panY: 0, enteredStateAtMs: nowMs },
      };
    }
    return {
      memory: {
        ...memory,
        state: resolveBaseState(memory.displayMode, memory.scale, memory.imeLiftPx),
        enteredStateAtMs: nowMs,
      },
    };
  }

  if (memory.state === 'PIP_LOCKED') {
    return { memory, refusedReason: 'viewport locked in PiP' };
  }

  switch (event.type) {
    case 'SET_DISPLAY_MODE':
      return {
        memory: {
          ...memory,
          displayMode: event.mode,
          scale: 1,
          panX: 0,
          panY: 0,
          state: resolveBaseState(event.mode, 1, memory.imeLiftPx),
          enteredStateAtMs: nowMs,
        },
      };
    case 'ZOOM_TO': {
      const nextScale = clamp(event.scale, memory.minScale, memory.maxScale);
      const nextPanX = nextScale <= 1.01 ? 0 : (event.panX ?? memory.panX);
      const nextPanY = nextScale <= 1.01 ? 0 : (event.panY ?? memory.panY);
      return {
        memory: {
          ...memory,
          scale: nextScale,
          panX: nextPanX,
          panY: nextPanY,
          state: resolveBaseState(memory.displayMode, nextScale, memory.imeLiftPx),
          enteredStateAtMs: nowMs,
        },
      };
    }
    case 'PAN_BY': {
      const ops = enabledViewportZoomPanOperations(memory);
      if (!ops.find((o) => o.op === 'pan')?.enabled) {
        return { memory, refusedReason: 'pan disabled at baseline fit' };
      }
      return {
        memory: {
          ...memory,
          panX: clamp(memory.panX + event.deltaX, -Math.abs(event.maxPanX), Math.abs(event.maxPanX)),
          panY: clamp(memory.panY + event.deltaY, -Math.abs(event.maxPanY), Math.abs(event.maxPanY)),
        },
      };
    }
    case 'RESET_VIEWPORT':
      return {
        memory: {
          ...memory,
          scale: 1,
          panX: 0,
          panY: 0,
          state: resolveBaseState(memory.displayMode, 1, memory.imeLiftPx),
          enteredStateAtMs: nowMs,
        },
      };
    case 'IME_LIFT_CHANGED': {
      const lift = Math.max(0, Math.round(event.imeLiftPx));
      return {
        memory: {
          ...memory,
          imeLiftPx: lift,
          state: resolveBaseState(memory.displayMode, memory.scale, lift),
          enteredStateAtMs: nowMs,
        },
      };
    }
  }
}
