/**
 * Pure zero-IO FSM operator for mutually exclusive workspace / right-rail UI panels
 * (Network HUD, Quality/Mode Popover, Control Center, Diagnostics, App Picker, PiP).
 * Eliminates conflicting open booleans across Mac and Android shells.
 */

import type { FsmEnabledOp } from './index';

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

export function createInitialWorkspaceUiShellMemory(nowMs = Date.now()): WorkspaceUiShellMemory {
  return {
    activePanel: 'NONE',
    previousPanel: 'NONE',
    enteredStateAtMs: nowMs,
  };
}

export function enabledWorkspaceUiShellOperations(
  memory: WorkspaceUiShellMemory,
): EnabledWorkspaceUiShellOp[] {
  const inPip = memory.activePanel === 'PIP_COMPACT';
  const hasPanel = memory.activePanel !== 'NONE' && !inPip;

  return [
    { op: 'openPanel', enabled: !inPip, ...(inPip ? { reason: 'panels disabled in PiP' } : {}) },
    { op: 'togglePanel', enabled: !inPip, ...(inPip ? { reason: 'panels disabled in PiP' } : {}) },
    { op: 'closePanel', enabled: hasPanel, ...(hasPanel ? {} : { reason: 'no open panel' }) },
    { op: 'enterPip', enabled: !inPip, ...(inPip ? { reason: 'already in PiP' } : {}) },
    { op: 'exitPip', enabled: inPip, ...(inPip ? {} : { reason: 'not in PiP' }) },
  ];
}

export function applyWorkspaceUiShellEvent(
  memory: WorkspaceUiShellMemory,
  event: WorkspaceUiShellEvent,
  nowMs = Date.now(),
): { memory: WorkspaceUiShellMemory; refusedReason?: string } {
  const ops = enabledWorkspaceUiShellOperations(memory);
  const enabled = (op: WorkspaceUiShellOp) => ops.find((o) => o.op === op)?.enabled ?? false;

  switch (event.type) {
    case 'OPEN_PANEL':
      if (!enabled('openPanel')) return { memory, refusedReason: 'cannot open panel in PiP' };
      return {
        memory: { activePanel: event.panel, previousPanel: memory.activePanel, enteredStateAtMs: nowMs },
      };
    case 'TOGGLE_PANEL':
      if (!enabled('togglePanel')) return { memory, refusedReason: 'cannot toggle panel in PiP' };
      return {
        memory: {
          activePanel: memory.activePanel === event.panel ? 'NONE' : event.panel,
          previousPanel: memory.activePanel,
          enteredStateAtMs: nowMs,
        },
      };
    case 'CLOSE_PANEL':
      if (!enabled('closePanel')) return { memory, refusedReason: 'no active panel to close' };
      return {
        memory: { activePanel: 'NONE', previousPanel: memory.activePanel, enteredStateAtMs: nowMs },
      };
    case 'ENTER_PIP':
      if (!enabled('enterPip')) return { memory, refusedReason: 'already in PiP' };
      return {
        memory: { activePanel: 'PIP_COMPACT', previousPanel: memory.activePanel, enteredStateAtMs: nowMs },
      };
    case 'EXIT_PIP':
      if (!enabled('exitPip')) return { memory, refusedReason: 'not in PiP' };
      return {
        memory: { activePanel: 'NONE', previousPanel: 'PIP_COMPACT', enteredStateAtMs: nowMs },
      };
  }
}
