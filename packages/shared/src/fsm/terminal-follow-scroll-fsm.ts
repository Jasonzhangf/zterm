/**
 * Pure zero-IO declarative table-driven FSM operator for terminal follow/reading scroll viewport state.
 * Unifies renderer follow-bottom logic and UI "jump to bottom" button enablement.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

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

export const TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  TerminalFollowScrollStateName,
  TerminalFollowScrollMemory,
  TerminalFollowScrollOp
>[] = [
  {
    op: 'scrollToBottom',
    allowedStates: ['USER_READING'],
    disabledReason: (m) => `already following or settling (${m.state})`,
  },
  {
    op: 'enterReading',
    allowedStates: ['FOLLOWING_BOTTOM', 'USER_READING'],
    disabledReason: (m) => `scroll locked in ${m.state}`,
  },
  {
    op: 'beginLayoutSettle',
    allowedStates: ['FOLLOWING_BOTTOM', 'USER_READING', 'PROGRAMMATIC_SCROLLING'],
    disabledReason: 'already settling',
  },
  {
    op: 'autoFollowOutput',
    allowedStates: ['FOLLOWING_BOTTOM'],
    disabledReason: (m) => `auto-follow paused in ${m.state}`,
  },
];

export const TERMINAL_FOLLOW_SCROLL_TRANSITION_TABLE: readonly FsmTransitionRow<
  TerminalFollowScrollStateName,
  TerminalFollowScrollMemory,
  TerminalFollowScrollEvent,
  number
>[] = [
  {
    from: '*',
    on: 'USER_SCROLL_UP',
    to: 'USER_READING',
    reduce: (_m, e, nowMs, to) => ({
      state: to,
      renderBottomIndex: e.type === 'USER_SCROLL_UP' ? e.renderBottomIndex : 0,
      totalLines: e.type === 'USER_SCROLL_UP' ? e.totalLines : 0,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: '*',
    on: 'USER_SCROLL_TO_BOTTOM',
    to: 'FOLLOWING_BOTTOM',
    reduce: (_m, e, nowMs, to) => ({
      state: to,
      renderBottomIndex: e.type === 'USER_SCROLL_TO_BOTTOM' ? e.totalLines : 0,
      totalLines: e.type === 'USER_SCROLL_TO_BOTTOM' ? e.totalLines : 0,
      enteredStateAtMs: nowMs,
    }),
  },
  {
    from: '*',
    on: 'PROGRAMMATIC_SCROLL_START',
    to: 'PROGRAMMATIC_SCROLLING',
    reduce: (m, _e, nowMs, to) => ({ ...m, state: to, enteredStateAtMs: nowMs }),
  },
  {
    from: '*',
    on: ['PROGRAMMATIC_SCROLL_END', 'LAYOUT_SETTLE_END'],
    to: (_m, e) => ((e.type === 'PROGRAMMATIC_SCROLL_END' || e.type === 'LAYOUT_SETTLE_END') && e.atBottom ? 'FOLLOWING_BOTTOM' : 'USER_READING'),
    reduce: (m, e, nowMs, to) => {
      if (e.type !== 'PROGRAMMATIC_SCROLL_END' && e.type !== 'LAYOUT_SETTLE_END') return m;
      return {
        state: to,
        renderBottomIndex: e.renderBottomIndex,
        totalLines: e.totalLines,
        enteredStateAtMs: nowMs,
      };
    },
  },
  {
    from: '*',
    on: 'LAYOUT_SETTLE_START',
    to: 'LAYOUT_SETTLING',
    reduce: (m, _e, nowMs, to) => ({ ...m, state: to, enteredStateAtMs: nowMs }),
  },
  {
    from: 'FOLLOWING_BOTTOM',
    on: 'OUTPUT_APPENDED',
    to: 'FOLLOWING_BOTTOM',
    reduce: (m, e) => ({
      ...m,
      totalLines: e.type === 'OUTPUT_APPENDED' ? e.totalLines : m.totalLines,
      renderBottomIndex: e.type === 'OUTPUT_APPENDED' ? e.totalLines : m.renderBottomIndex,
    }),
  },
  {
    from: '*',
    on: 'OUTPUT_APPENDED',
    reduce: (m, e) => ({
      ...m,
      totalLines: e.type === 'OUTPUT_APPENDED' ? e.totalLines : m.totalLines,
    }),
  },
];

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
  return evaluateEnabledOpsTable(TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyTerminalFollowScrollEvent(
  memory: TerminalFollowScrollMemory,
  event: TerminalFollowScrollEvent,
  nowMs = Date.now(),
): { memory: TerminalFollowScrollMemory; refusedReason?: string } {
  // The follow guard precedes the ordinary output update.
  const result = evaluateFsmTable(TERMINAL_FOLLOW_SCROLL_TRANSITION_TABLE, memory, event, nowMs, undefined, 'ordered');
  return result.refusedReason !== undefined
    ? { memory: result.memory, refusedReason: result.refusedReason }
    : { memory: result.memory };
}
