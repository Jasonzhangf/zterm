/**
 * Pure zero-IO terminal renderer follow/reading scroll viewport FSM operator.
 * Unifies renderer follow-bottom logic and UI "jump to bottom" button enablement.
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::terminal_follow_scroll` through zero-import `network_wasm`;
 * exported tables below are compatibility/audit data only. Renderer remains the
 * only owner of follow/reading/renderBottomIndex/visible range.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export type TerminalFollowScrollStateName =
  | 'FOLLOWING_BOTTOM'
  | 'USER_READING'
  | 'PROGRAMMATIC_SCROLLING'
  | 'LAYOUT_SETTLING';

export type TerminalFollowScrollOp =
  | 'scrollToBottom'
  | 'enterReading'
  | 'beginLayoutSettle'
  | 'autoFollowOutput';

export type EnabledTerminalFollowScrollOp = FsmEnabledOp<TerminalFollowScrollOp>;

export interface TerminalFollowScrollMemory {
  state: TerminalFollowScrollStateName;
  renderBottomIndex: number;
  totalLines: number;
  enteredStateAtMs: number;
}

export type TerminalFollowScrollEvent =
  | { type: 'USER_SCROLL_UP'; renderBottomIndex: number; totalLines: number }
  | { type: 'USER_SCROLL_TO_BOTTOM'; totalLines: number }
  | { type: 'PROGRAMMATIC_SCROLL_START' }
  | { type: 'PROGRAMMATIC_SCROLL_END'; atBottom: boolean; renderBottomIndex: number; totalLines: number }
  | { type: 'LAYOUT_SETTLE_START' }
  | { type: 'LAYOUT_SETTLE_END'; atBottom: boolean; renderBottomIndex: number; totalLines: number }
  | { type: 'OUTPUT_APPENDED'; totalLines: number };

export const TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_TABLE: readonly {
  readonly op: TerminalFollowScrollOp;
  readonly allowedStates: readonly TerminalFollowScrollStateName[];
}[] = Object.freeze([
  { op: 'scrollToBottom', allowedStates: ['USER_READING'] },
  { op: 'enterReading', allowedStates: ['FOLLOWING_BOTTOM', 'USER_READING'] },
  { op: 'beginLayoutSettle', allowedStates: ['FOLLOWING_BOTTOM', 'USER_READING', 'PROGRAMMATIC_SCROLLING'] },
  { op: 'autoFollowOutput', allowedStates: ['FOLLOWING_BOTTOM'] },
]);

export const TERMINAL_FOLLOW_SCROLL_TRANSITION_TABLE: readonly {
  readonly from: TerminalFollowScrollStateName | readonly TerminalFollowScrollStateName[] | '*';
  readonly on: TerminalFollowScrollEvent['type'] | readonly TerminalFollowScrollEvent['type'][];
}[] = Object.freeze([
  { from: '*', on: 'USER_SCROLL_UP' },
  { from: '*', on: 'USER_SCROLL_TO_BOTTOM' },
  { from: '*', on: 'PROGRAMMATIC_SCROLL_START' },
  { from: '*', on: ['PROGRAMMATIC_SCROLL_END', 'LAYOUT_SETTLE_END'] },
  { from: '*', on: 'LAYOUT_SETTLE_START' },
  { from: 'FOLLOWING_BOTTOM', on: 'OUTPUT_APPENDED' },
  { from: '*', on: 'OUTPUT_APPENDED' },
]);

export function createInitialTerminalFollowScrollMemory(nowMs = Date.now()): TerminalFollowScrollMemory {
  return {
    state: 'FOLLOWING_BOTTOM',
    renderBottomIndex: 0,
    totalLines: 0,
    enteredStateAtMs: nowMs,
  };
}

export function enabledTerminalFollowScrollOperations(
  memory: TerminalFollowScrollMemory,
): EnabledTerminalFollowScrollOp[] {
  const outcome = evalNetworkWasm<
    { memory: TerminalFollowScrollMemory },
    { operations: EnabledTerminalFollowScrollOp[] }
  >('terminal_follow_scroll_enabled_ops', { memory });
  return outcome.operations;
}

export function applyTerminalFollowScrollEvent(
  memory: TerminalFollowScrollMemory,
  event: TerminalFollowScrollEvent,
  nowMs = Date.now(),
): { memory: TerminalFollowScrollMemory; refusedReason?: string } {
  const outcome = evalNetworkWasm<
    { memory: TerminalFollowScrollMemory; event: TerminalFollowScrollEvent; ctx: { nowMs: number } },
    { memory: TerminalFollowScrollMemory; refusedReason?: string }
  >('terminal_follow_scroll_transition', { memory, event, ctx: { nowMs } });
  return outcome.refusedReason !== undefined
    ? { memory: outcome.memory, refusedReason: outcome.refusedReason }
    : { memory: outcome.memory };
}
