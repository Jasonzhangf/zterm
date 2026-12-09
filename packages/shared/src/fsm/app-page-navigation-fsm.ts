/**
 * Pure zero-IO declarative table-driven FSM operator for Android / client top-level page navigation
 * (Table 1: CONNECTIONS <-> TERMINAL / STREAM / SETTINGS / CONNECTION_PROPERTIES).
 *
 * Explicitly separates STREAM from TERMINAL so launching a remote-window stream never requires
 * activating or hijacking a TUI session.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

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

export const APP_PAGE_NAV_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  AppPageNavState,
  AppPageNavMemory,
  AppPageNavOp
>[] = [
  { op: 'openTuiSession', allowedStates: ['CONNECTIONS', 'TERMINAL'], disabledReason: (m) => `cannot open TUI directly from ${m.state}` },
  { op: 'openStream', allowedStates: ['CONNECTIONS', 'TERMINAL'], disabledReason: (m) => `cannot open stream from ${m.state}` },
  { op: 'openSettings', allowedStates: ['CONNECTIONS', 'TERMINAL', 'STREAM'], disabledReason: (m) => `settings unavailable in ${m.state}` },
  { op: 'openHostProps', allowedStates: ['CONNECTIONS'], disabledReason: (m) => `host editor only opens from CONNECTIONS (${m.state})` },
  { op: 'closeStream', allowedStates: ['STREAM'], disabledReason: 'not in STREAM' },
  { op: 'switchToTui', allowedStates: ['STREAM'], disabledReason: 'not in STREAM' },
  { op: 'backToHome', allowedStates: ['TERMINAL', 'STREAM', 'SETTINGS', 'CONNECTION_PROPERTIES'], disabledReason: 'already on CONNECTIONS' },
];

export const APP_PAGE_NAV_TRANSITION_TABLE: readonly FsmTransitionRow<
  AppPageNavState,
  AppPageNavMemory,
  AppPageNavEvent,
  number
>[] = [
  {
    from: ['CONNECTIONS', 'TERMINAL'],
    on: 'OPEN_TUI_SESSION',
    guard: (_m, e) => e.type === 'OPEN_TUI_SESSION' && e.sessionId.trim().length > 0,
    to: 'TERMINAL',
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      activeTuiSessionId: e.type === 'OPEN_TUI_SESSION' ? e.sessionId : m.activeTuiSessionId,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: ['CONNECTIONS', 'TERMINAL', 'STREAM'],
    on: 'OPEN_STREAM',
    guard: (_m, e) => e.type === 'OPEN_STREAM' && e.streamSessionId.trim().length > 0,
    to: 'STREAM',
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      // Explicitly preserve activeTuiSessionId untouched; never hijack TUI on stream launch.
      activeStreamSessionId: e.type === 'OPEN_STREAM' ? e.streamSessionId : m.activeStreamSessionId,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: 'STREAM',
    on: 'CLOSE_STREAM',
    to: 'CONNECTIONS',
    reduce: (m, _e, nowMs, to) => ({
      ...m,
      state: to,
      activeStreamSessionId: null,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: 'STREAM',
    on: 'SWITCH_TO_TUI',
    guard: (_m, e) => e.type === 'SWITCH_TO_TUI' && !e.explicitUserIntent,
    refuse: 'implicit switch from STREAM to TUI is forbidden',
  },
  {
    from: 'STREAM',
    on: 'SWITCH_TO_TUI',
    guard: (_m, e) => e.type === 'SWITCH_TO_TUI' && e.explicitUserIntent && e.sessionId.trim().length > 0,
    to: 'TERMINAL',
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      activeStreamSessionId: null,
      activeTuiSessionId: e.type === 'SWITCH_TO_TUI' ? e.sessionId : m.activeTuiSessionId,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: ['CONNECTIONS', 'TERMINAL', 'STREAM'],
    on: 'OPEN_SETTINGS',
    to: 'SETTINGS',
    reduce: (m, _e, nowMs, to) => ({
      ...m,
      state: to,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: 'CONNECTIONS',
    on: 'OPEN_HOST_PROPS',
    to: 'CONNECTION_PROPERTIES',
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      editingHostId: e.type === 'OPEN_HOST_PROPS' ? e.hostId : m.editingHostId,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: ['TERMINAL', 'STREAM', 'SETTINGS', 'CONNECTION_PROPERTIES'],
    on: 'BACK_TO_HOME',
    to: 'CONNECTIONS',
    reduce: (m, _e, nowMs, to) => ({
      ...m,
      state: to,
      activeStreamSessionId: m.state === 'STREAM' ? null : m.activeStreamSessionId,
      editingHostId: null,
      previousState: m.state,
      enteredStateAtMs: nowMs,
    }),
  },
];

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
  return evaluateEnabledOpsTable(APP_PAGE_NAV_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyAppPageNavEvent(
  memory: AppPageNavMemory,
  event: AppPageNavEvent,
  nowMs = Date.now(),
): { memory: AppPageNavMemory; refusedReason?: string } {
  const result = evaluateFsmTable(APP_PAGE_NAV_TRANSITION_TABLE, memory, event, nowMs);
  return result.refusedReason !== undefined
    ? { memory: result.memory, refusedReason: result.refusedReason }
    : { memory: result.memory };
}
