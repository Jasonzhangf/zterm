/**
 * Pure zero-IO declarative table-driven FSM operator for viewport display fitting, zoom, pan, IME lift, and PiP.
 * Enforces width-based FIT_WIDTH_CENTERED default on portrait phones (zero horizontal crop),
 * explicit bounds clamping, and deterministic reset on mode/target switch.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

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

const NON_PIP_STATES: readonly ViewportZoomPanState[] = [
  'FIT_WIDTH_CENTERED',
  'FILL_CONTAINER',
  'ZOOMED_INTERACTIVE',
  'IME_LIFTED',
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveBaseState(displayMode: 'fit' | 'fill', scale: number, imeLiftPx: number): ViewportZoomPanState {
  if (imeLiftPx > 0) return 'IME_LIFTED';
  if (scale > 1.01) return 'ZOOMED_INTERACTIVE';
  return displayMode === 'fill' ? 'FILL_CONTAINER' : 'FIT_WIDTH_CENTERED';
}

export const VIEWPORT_ZOOM_PAN_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  ViewportZoomPanState,
  ViewportZoomPanMemory,
  ViewportZoomPanOp
>[] = [
  {
    op: 'zoomIn',
    allowedStates: NON_PIP_STATES,
    guard: (m) => m.scale < m.maxScale,
    disabledReason: (m) => (m.state === 'PIP_LOCKED' ? 'locked in PiP' : 'at maxScale'),
  },
  {
    op: 'zoomOut',
    allowedStates: NON_PIP_STATES,
    guard: (m) => m.scale > m.minScale,
    disabledReason: (m) => (m.state === 'PIP_LOCKED' ? 'locked in PiP' : 'at minScale'),
  },
  {
    op: 'pan',
    allowedStates: NON_PIP_STATES,
    guard: (m) => m.scale > 1.01 || m.displayMode === 'fill' || m.imeLiftPx > 0,
    disabledReason: 'viewport fits without pan',
  },
  {
    op: 'resetZoom',
    allowedStates: NON_PIP_STATES,
    guard: (m) => m.scale > 1.01 || m.panX !== 0 || m.panY !== 0,
    disabledReason: 'already at baseline viewport',
  },
  {
    op: 'switchDisplayMode',
    allowedStates: NON_PIP_STATES,
    disabledReason: 'locked in PiP',
  },
];

export const VIEWPORT_ZOOM_PAN_TRANSITION_TABLE: readonly FsmTransitionRow<
  ViewportZoomPanState,
  ViewportZoomPanMemory,
  ViewportZoomPanEvent,
  number
>[] = [
  {
    from: '*',
    on: 'SET_PIP',
    guard: (_m, e) => e.type === 'SET_PIP' && e.active,
    to: 'PIP_LOCKED',
    reduce: (m, _e, nowMs) => ({ ...m, state: 'PIP_LOCKED', scale: 1, panX: 0, panY: 0, enteredStateAtMs: nowMs }),
  },
  {
    from: '*',
    on: 'SET_PIP',
    to: (m) => resolveBaseState(m.displayMode, m.scale, m.imeLiftPx),
    reduce: (m, _e, nowMs, to) => ({ ...m, state: to, enteredStateAtMs: nowMs }),
  },
  {
    from: 'PIP_LOCKED',
    on: ['SET_DISPLAY_MODE', 'ZOOM_TO', 'PAN_BY', 'RESET_VIEWPORT', 'IME_LIFT_CHANGED'],
    refuse: 'viewport locked in PiP',
  },
  {
    from: NON_PIP_STATES,
    on: 'SET_DISPLAY_MODE',
    to: (m, e) => resolveBaseState(e.type === 'SET_DISPLAY_MODE' ? e.mode : m.displayMode, 1, m.imeLiftPx),
    reduce: (m, e, nowMs, to) => ({
      ...m,
      displayMode: e.type === 'SET_DISPLAY_MODE' ? e.mode : m.displayMode,
      scale: 1,
      panX: 0,
      panY: 0,
      state: to,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: NON_PIP_STATES,
    on: 'ZOOM_TO',
    reduce: (m, e, nowMs) => {
      if (e.type !== 'ZOOM_TO') return m;
      const nextScale = clamp(e.scale, m.minScale, m.maxScale);
      const nextPanX = nextScale <= 1.01 ? 0 : (e.panX ?? m.panX);
      const nextPanY = nextScale <= 1.01 ? 0 : (e.panY ?? m.panY);
      return {
        ...m,
        scale: nextScale,
        panX: nextPanX,
        panY: nextPanY,
        state: resolveBaseState(m.displayMode, nextScale, m.imeLiftPx),
        enteredStateAtMs: nowMs,
      };
    },
  },
  {
    from: NON_PIP_STATES,
    on: 'PAN_BY',
    guard: (m) => !(m.scale > 1.01 || m.displayMode === 'fill' || m.imeLiftPx > 0),
    refuse: 'pan disabled at baseline fit',
  },
  {
    from: NON_PIP_STATES,
    on: 'PAN_BY',
    reduce: (m, e) => {
      if (e.type !== 'PAN_BY') return m;
      return {
        ...m,
        panX: clamp(m.panX + e.deltaX, -Math.abs(e.maxPanX), Math.abs(e.maxPanX)),
        panY: clamp(m.panY + e.deltaY, -Math.abs(e.maxPanY), Math.abs(e.maxPanY)),
      };
    },
  },
  {
    from: NON_PIP_STATES,
    on: 'RESET_VIEWPORT',
    to: (m) => resolveBaseState(m.displayMode, 1, m.imeLiftPx),
    reduce: (m, _e, nowMs, to) => ({
      ...m,
      scale: 1,
      panX: 0,
      panY: 0,
      state: to,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: NON_PIP_STATES,
    on: 'IME_LIFT_CHANGED',
    reduce: (m, e, nowMs) => {
      const lift = e.type === 'IME_LIFT_CHANGED' ? Math.max(0, Math.round(e.imeLiftPx)) : m.imeLiftPx;
      return {
        ...m,
        imeLiftPx: lift,
        state: resolveBaseState(m.displayMode, m.scale, lift),
        enteredStateAtMs: nowMs,
      };
    },
  },
];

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
  return evaluateEnabledOpsTable(VIEWPORT_ZOOM_PAN_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyViewportZoomPanEvent(
  memory: ViewportZoomPanMemory,
  event: ViewportZoomPanEvent,
  nowMs = Date.now(),
): { memory: ViewportZoomPanMemory; refusedReason?: string } {
  // Refusal rows precede general pan and PiP actions.
  const result = evaluateFsmTable(VIEWPORT_ZOOM_PAN_TRANSITION_TABLE, memory, event, nowMs, undefined, 'ordered');
  return result.refusedReason !== undefined
    ? { memory: result.memory, refusedReason: result.refusedReason }
    : { memory: result.memory };
}
