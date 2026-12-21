/**
 * Pure zero-IO mutually-exclusive workspace/right-rail UI panel FSM operator
 * (Network HUD, Quality/Mode Popover, Control Center, Diagnostics, App Picker, PiP).
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::workspace_ui_shell` through zero-import `network_wasm`;
 * exported tables below are compatibility/audit data only.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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

export const WORKSPACE_UI_SHELL_ENABLED_OPS_TABLE: readonly {
  readonly op: WorkspaceUiShellOp;
  readonly allowedStates: readonly WorkspaceUiPanelId[];
}[] = Object.freeze([
  { op: 'openPanel', allowedStates: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'] },
  { op: 'togglePanel', allowedStates: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'] },
  { op: 'closePanel', allowedStates: ['NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'] },
  { op: 'enterPip', allowedStates: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'] },
  { op: 'exitPip', allowedStates: ['PIP_COMPACT'] },
]);

export const WORKSPACE_UI_SHELL_TRANSITION_TABLE: readonly {
  readonly from: WorkspaceUiPanelId | readonly WorkspaceUiPanelId[] | '*';
  readonly on: WorkspaceUiShellEvent['type'];
}[] = Object.freeze([
  { from: 'PIP_COMPACT', on: 'OPEN_PANEL' },
  { from: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'], on: 'OPEN_PANEL' },
  { from: 'PIP_COMPACT', on: 'TOGGLE_PANEL' },
  { from: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'], on: 'TOGGLE_PANEL' },
  { from: ['NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'], on: 'CLOSE_PANEL' },
  { from: ['NONE', 'PIP_COMPACT'], on: 'CLOSE_PANEL' },
  { from: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'], on: 'ENTER_PIP' },
  { from: 'PIP_COMPACT', on: 'ENTER_PIP' },
  { from: 'PIP_COMPACT', on: 'EXIT_PIP' },
  { from: ['NONE', 'NETWORK_HUD', 'QUALITY_MENU', 'ROUTE_MENU', 'CONTROL_CENTER', 'DIAGNOSTICS', 'APP_PICKER'], on: 'EXIT_PIP' },
]);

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
  const outcome = evalNetworkWasm<
    { memory: WorkspaceUiShellMemory },
    { operations: EnabledWorkspaceUiShellOp[] }
  >('workspace_ui_shell_enabled_ops', { memory });
  return outcome.operations;
}

export function applyWorkspaceUiShellEvent(
  memory: WorkspaceUiShellMemory,
  event: WorkspaceUiShellEvent,
  nowMs = Date.now(),
): { memory: WorkspaceUiShellMemory; refusedReason?: string } {
  const outcome = evalNetworkWasm<
    { memory: WorkspaceUiShellMemory; event: WorkspaceUiShellEvent; ctx: { nowMs: number } },
    { memory: WorkspaceUiShellMemory; refusedReason?: string }
  >('workspace_ui_shell_transition', { memory, event, ctx: { nowMs } });
  return outcome.refusedReason !== undefined
    ? { memory: outcome.memory, refusedReason: outcome.refusedReason }
    : { memory: outcome.memory };
}
