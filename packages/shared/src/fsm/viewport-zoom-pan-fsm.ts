/**
 * Pure zero-IO viewport display fitting, zoom, pan, IME lift, and PiP FSM operator.
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::viewport_zoom_pan` through zero-import `network_wasm`; the
 * exported manifests below are compatibility/audit data only.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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

export const VIEWPORT_ZOOM_PAN_ENABLED_OPS_TABLE: readonly {
  readonly op: ViewportZoomPanOp;
  readonly allowedStates: readonly ViewportZoomPanState[];
}[] = Object.freeze([
  { op: 'zoomIn', allowedStates: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'] },
  { op: 'zoomOut', allowedStates: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'] },
  { op: 'pan', allowedStates: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'] },
  { op: 'resetZoom', allowedStates: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'] },
  { op: 'switchDisplayMode', allowedStates: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'] },
]);

export const VIEWPORT_ZOOM_PAN_TRANSITION_TABLE: readonly {
  readonly from: ViewportZoomPanState | readonly ViewportZoomPanState[] | '*';
  readonly on: ViewportZoomPanEvent['type'] | readonly ViewportZoomPanEvent['type'][];
}[] = Object.freeze([
  { from: '*', on: 'SET_PIP' },
  { from: 'PIP_LOCKED', on: ['SET_DISPLAY_MODE', 'ZOOM_TO', 'PAN_BY', 'RESET_VIEWPORT', 'IME_LIFT_CHANGED'] },
  {
    from: ['FIT_WIDTH_CENTERED', 'FILL_CONTAINER', 'ZOOMED_INTERACTIVE', 'IME_LIFTED'],
    on: ['SET_DISPLAY_MODE', 'ZOOM_TO', 'PAN_BY', 'RESET_VIEWPORT', 'IME_LIFT_CHANGED'],
  },
]);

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
  const outcome = evalNetworkWasm<
    { memory: ViewportZoomPanMemory },
    { operations: EnabledViewportZoomPanOp[] }
  >('viewport_zoom_pan_enabled_ops', { memory });
  return outcome.operations;
}

export function applyViewportZoomPanEvent(
  memory: ViewportZoomPanMemory,
  event: ViewportZoomPanEvent,
  nowMs = Date.now(),
): { memory: ViewportZoomPanMemory; refusedReason?: string } {
  const outcome = evalNetworkWasm<
    { memory: ViewportZoomPanMemory; event: ViewportZoomPanEvent; ctx: { nowMs: number } },
    { memory: ViewportZoomPanMemory; refusedReason?: string }
  >('viewport_zoom_pan_transition', { memory, event, ctx: { nowMs } });
  return outcome.refusedReason !== undefined
    ? { memory: outcome.memory, refusedReason: outcome.refusedReason }
    : { memory: outcome.memory };
}
