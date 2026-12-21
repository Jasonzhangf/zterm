/**
 * Pure zero-IO client top-level page navigation FSM operator
 * (CONNECTIONS <-> TERMINAL / STREAM / SETTINGS / CONNECTION_PROPERTIES).
 *
 * Explicitly separates STREAM from TERMINAL so launching a remote-window stream
 * never requires activating or hijacking a TUI session. Runtime truth is owned
 * by the pure Rust circuit module `zterm_network::app_page_navigation` through
 * zero-import `network_wasm`; exported tables below are compatibility/audit data.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export type AppPageNavState =
  | 'CONNECTIONS'
  | 'TERMINAL'
  | 'STREAM'
  | 'SETTINGS'
  | 'CONNECTION_PROPERTIES';

export type AppPageNavOp =
  | 'openTuiSession'
  | 'openStream'
  | 'openSettings'
  | 'openHostProps'
  | 'closeStream'
  | 'switchToTui'
  | 'backToHome';

export type EnabledAppPageNavOp = FsmEnabledOp<AppPageNavOp>;

export interface AppPageNavMemory {
  state: AppPageNavState;
  activeTuiSessionId: string | null;
  activeStreamSessionId: string | null;
  editingHostId: string | null;
  previousState: AppPageNavState;
  enteredStateAtMs: number;
}

export type AppPageNavEvent =
  | { type: 'OPEN_TUI_SESSION'; sessionId: string }
  | { type: 'OPEN_STREAM'; streamSessionId: string }
  | { type: 'OPEN_SETTINGS' }
  | { type: 'OPEN_HOST_PROPS'; hostId: string | null }
  | { type: 'CLOSE_STREAM' }
  | { type: 'SWITCH_TO_TUI'; sessionId: string; explicitUserIntent: boolean }
  | { type: 'BACK_TO_HOME' };

export const APP_PAGE_NAV_ENABLED_OPS_TABLE: readonly {
  readonly op: AppPageNavOp;
  readonly allowedStates: readonly AppPageNavState[];
}[] = Object.freeze([
  { op: 'openTuiSession', allowedStates: ['CONNECTIONS', 'TERMINAL'] },
  { op: 'openStream', allowedStates: ['CONNECTIONS', 'TERMINAL'] },
  { op: 'openSettings', allowedStates: ['CONNECTIONS', 'TERMINAL', 'STREAM'] },
  { op: 'openHostProps', allowedStates: ['CONNECTIONS'] },
  { op: 'closeStream', allowedStates: ['STREAM'] },
  { op: 'switchToTui', allowedStates: ['STREAM'] },
  { op: 'backToHome', allowedStates: ['TERMINAL', 'STREAM', 'SETTINGS', 'CONNECTION_PROPERTIES'] },
]);

export const APP_PAGE_NAV_TRANSITION_TABLE: readonly {
  readonly from: AppPageNavState | readonly AppPageNavState[] | '*';
  readonly on: AppPageNavEvent['type'] | readonly AppPageNavEvent['type'][];
}[] = Object.freeze([
  { from: ['CONNECTIONS', 'TERMINAL'], on: 'OPEN_TUI_SESSION' },
  { from: ['CONNECTIONS', 'TERMINAL', 'STREAM'], on: 'OPEN_STREAM' },
  { from: 'STREAM', on: 'CLOSE_STREAM' },
  { from: 'STREAM', on: 'SWITCH_TO_TUI' },
  { from: ['CONNECTIONS', 'TERMINAL', 'STREAM'], on: 'OPEN_SETTINGS' },
  { from: 'CONNECTIONS', on: 'OPEN_HOST_PROPS' },
  { from: ['TERMINAL', 'STREAM', 'SETTINGS', 'CONNECTION_PROPERTIES'], on: 'BACK_TO_HOME' },
]);

export function createInitialAppPageNavMemory(nowMs = Date.now()): AppPageNavMemory {
  return {
    state: 'CONNECTIONS',
    activeTuiSessionId: null,
    activeStreamSessionId: null,
    editingHostId: null,
    previousState: 'CONNECTIONS',
    enteredStateAtMs: nowMs,
  };
}

export function enabledAppPageNavOperations(memory: AppPageNavMemory): EnabledAppPageNavOp[] {
  const outcome = evalNetworkWasm<
    { memory: AppPageNavMemory },
    { operations: EnabledAppPageNavOp[] }
  >('app_page_nav_enabled_ops', { memory });
  return outcome.operations;
}

export function applyAppPageNavEvent(
  memory: AppPageNavMemory,
  event: AppPageNavEvent,
  nowMs = Date.now(),
): { memory: AppPageNavMemory; refusedReason?: string } {
  const outcome = evalNetworkWasm<
    { memory: AppPageNavMemory; event: AppPageNavEvent; ctx: { nowMs: number } },
    { memory: AppPageNavMemory; refusedReason?: string }
  >('app_page_nav_transition', { memory, event, ctx: { nowMs } });
  return outcome.refusedReason !== undefined
    ? { memory: outcome.memory, refusedReason: outcome.refusedReason }
    : { memory: outcome.memory };
}
