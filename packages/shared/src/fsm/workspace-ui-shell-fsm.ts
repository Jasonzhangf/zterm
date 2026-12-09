/**
 * Pure zero-IO declarative table-driven FSM operator for mutually exclusive workspace / right-rail UI panels
 * (Network HUD, Quality/Mode Popover, Control Center, Diagnostics, App Picker, PiP).
 * Eliminates conflicting open booleans across Mac and Android shells.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

export type WorkspaceUiPanelId =
  | 'NONE'
  | 'NETWORK_HUD'
  | 'QUALITY_MENU'
  | 'ROUTE_MENU'
  | 'CONTROL_CENTER'
  | 'DIAGNOSTICS'
  | 'APP_PICKER'
  | 'PIP_COMPACT';

export type WorkspaceUiShellOp =
  | 'openPanel'
  | 'togglePanel'
  | 'closePanel'
  | 'enterPip'
  | 'exitPip';

export type EnabledWorkspaceUiShellOp = FsmEnabledOp<WorkspaceUiShellOp>;

export interface WorkspaceUiShellMemory {
  state: WorkspaceUiPanelId;
  activePanel: WorkspaceUiPanelId;
  previousPanel: WorkspaceUiPanelId;
  enteredStateAtMs: number;
}

export type WorkspaceUiShellEvent =
  | { type: 'OPEN_PANEL'; panel: Exclude<WorkspaceUiPanelId, 'NONE' | 'PIP_COMPACT'> }
  | { type: 'TOGGLE_PANEL'; panel: Exclude<WorkspaceUiPanelId, 'NONE' | 'PIP_COMPACT'> }
  | { type: 'CLOSE_PANEL' }
  | { type: 'ENTER_PIP' }
  | { type: 'EXIT_PIP' };

const NON_PIP_PANELS: readonly WorkspaceUiPanelId[] = [
  'NONE',
  'NETWORK_HUD',
  'QUALITY_MENU',
  'ROUTE_MENU',
  'CONTROL_CENTER',
  'DIAGNOSTICS',
  'APP_PICKER',
];

const OPEN_PANELS: readonly WorkspaceUiPanelId[] = [
  'NETWORK_HUD',
  'QUALITY_MENU',
  'ROUTE_MENU',
  'CONTROL_CENTER',
  'DIAGNOSTICS',
  'APP_PICKER',
];

export const WORKSPACE_UI_SHELL_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  WorkspaceUiPanelId,
  WorkspaceUiShellMemory,
  WorkspaceUiShellOp
>[] = [
  { op: 'openPanel', allowedStates: NON_PIP_PANELS, disabledReason: 'panels disabled in PiP' },
  { op: 'togglePanel', allowedStates: NON_PIP_PANELS, disabledReason: 'panels disabled in PiP' },
  { op: 'closePanel', allowedStates: OPEN_PANELS, disabledReason: 'no open panel' },
  { op: 'enterPip', allowedStates: NON_PIP_PANELS, disabledReason: 'already in PiP' },
  { op: 'exitPip', allowedStates: ['PIP_COMPACT'], disabledReason: 'not in PiP' },
];

export const WORKSPACE_UI_SHELL_TRANSITION_TABLE: readonly FsmTransitionRow<
  WorkspaceUiPanelId,
  WorkspaceUiShellMemory,
  WorkspaceUiShellEvent,
  number
>[] = [
  { from: 'PIP_COMPACT', on: 'OPEN_PANEL', refuse: 'cannot open panel in PiP' },
  {
    from: NON_PIP_PANELS,
    on: 'OPEN_PANEL',
    to: (_m, e) => (e.type === 'OPEN_PANEL' ? e.panel : 'NONE'),
    reduce: (m, _e, nowMs, to) => ({ state: to, activePanel: to, previousPanel: m.activePanel, enteredStateAtMs: nowMs }),
  },
  { from: 'PIP_COMPACT', on: 'TOGGLE_PANEL', refuse: 'cannot toggle panel in PiP' },
  {
    from: NON_PIP_PANELS,
    on: 'TOGGLE_PANEL',
    to: (m, e) => (e.type === 'TOGGLE_PANEL' ? (m.activePanel === e.panel ? 'NONE' : e.panel) : m.activePanel),
    reduce: (m, _e, nowMs, to) => ({ state: to, activePanel: to, previousPanel: m.activePanel, enteredStateAtMs: nowMs }),
  },
  {
    from: OPEN_PANELS,
    on: 'CLOSE_PANEL',
    to: 'NONE',
    reduce: (m, _e, nowMs) => ({ state: 'NONE', activePanel: 'NONE', previousPanel: m.activePanel, enteredStateAtMs: nowMs }),
  },
  { from: ['NONE', 'PIP_COMPACT'], on: 'CLOSE_PANEL', refuse: 'no active panel to close' },
  {
    from: NON_PIP_PANELS,
    on: 'ENTER_PIP',
    to: 'PIP_COMPACT',
    reduce: (m, _e, nowMs) => ({ state: 'PIP_COMPACT', activePanel: 'PIP_COMPACT', previousPanel: m.activePanel, enteredStateAtMs: nowMs }),
  },
  { from: 'PIP_COMPACT', on: 'ENTER_PIP', refuse: 'already in PiP' },
  {
    from: 'PIP_COMPACT',
    on: 'EXIT_PIP',
    to: 'NONE',
    reduce: (_m, _e, nowMs) => ({ state: 'NONE', activePanel: 'NONE', previousPanel: 'PIP_COMPACT', enteredStateAtMs: nowMs }),
  },
  { from: NON_PIP_PANELS, on: 'EXIT_PIP', refuse: 'not in PiP' },
];

export function createInitialWorkspaceUiShellMemory(nowMs = Date.now()): WorkspaceUiShellMemory {
  return {
    state: 'NONE',
    activePanel: 'NONE',
    previousPanel: 'NONE',
    enteredStateAtMs: nowMs,
  };
}

export function enabledWorkspaceUiShellOperations(
  memory: WorkspaceUiShellMemory,
): EnabledWorkspaceUiShellOp[] {
  return evaluateEnabledOpsTable(WORKSPACE_UI_SHELL_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyWorkspaceUiShellEvent(
  memory: WorkspaceUiShellMemory,
  event: WorkspaceUiShellEvent,
  nowMs = Date.now(),
): { memory: WorkspaceUiShellMemory; refusedReason?: string } {
  const result = evaluateFsmTable(WORKSPACE_UI_SHELL_TRANSITION_TABLE, memory, event, nowMs);
  return result.refusedReason !== undefined
    ? { memory: result.memory, refusedReason: result.refusedReason }
    : { memory: result.memory };
}
