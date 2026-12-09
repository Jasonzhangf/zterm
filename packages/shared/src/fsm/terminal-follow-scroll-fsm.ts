/**
 * Pure zero-IO FSM operator for terminal follow/reading scroll viewport state.
 * Unifies renderer follow-bottom logic and UI "jump to bottom" button enablement.
 */

import type { FsmEnabledOp } from './index';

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
  const s = memory.state;
  const scrollToBottom = s === 'USER_READING';
  const enterReading = s === 'FOLLOWING_BOTTOM' || s === 'USER_READING';
  const beginLayoutSettle = s !== 'LAYOUT_SETTLING';
  const autoFollowOutput = s === 'FOLLOWING_BOTTOM';

  return [
    { op: 'scrollToBottom', enabled: scrollToBottom, ...(scrollToBottom ? {} : { reason: `already following or settling (${s})` }) },
    { op: 'enterReading', enabled: enterReading, ...(enterReading ? {} : { reason: `scroll locked in ${s}` }) },
    { op: 'beginLayoutSettle', enabled: beginLayoutSettle, ...(beginLayoutSettle ? {} : { reason: 'already settling' }) },
    { op: 'autoFollowOutput', enabled: autoFollowOutput, ...(autoFollowOutput ? {} : { reason: `auto-follow paused in ${s}` }) },
  ];
}

export function applyTerminalFollowScrollEvent(
  memory: TerminalFollowScrollMemory,
  event: TerminalFollowScrollEvent,
  nowMs = Date.now(),
): { memory: TerminalFollowScrollMemory; refusedReason?: string } {
  switch (event.type) {
    case 'USER_SCROLL_UP':
      return {
        memory: {
          state: 'USER_READING',
          renderBottomIndex: event.renderBottomIndex,
          totalLines: event.totalLines,
          enteredStateAtMs: nowMs,
        },
      };
    case 'USER_SCROLL_TO_BOTTOM':
      return {
        memory: {
          state: 'FOLLOWING_BOTTOM',
          renderBottomIndex: event.totalLines,
          totalLines: event.totalLines,
          enteredStateAtMs: nowMs,
        },
      };
    case 'PROGRAMMATIC_SCROLL_START':
      return {
        memory: { ...memory, state: 'PROGRAMMATIC_SCROLLING', enteredStateAtMs: nowMs },
      };
    case 'PROGRAMMATIC_SCROLL_END':
      return {
        memory: {
          state: event.atBottom ? 'FOLLOWING_BOTTOM' : 'USER_READING',
          renderBottomIndex: event.renderBottomIndex,
          totalLines: event.totalLines,
          enteredStateAtMs: nowMs,
        },
      };
    case 'LAYOUT_SETTLE_START':
      return {
        memory: { ...memory, state: 'LAYOUT_SETTLING', enteredStateAtMs: nowMs },
      };
    case 'LAYOUT_SETTLE_END':
      return {
        memory: {
          state: event.atBottom ? 'FOLLOWING_BOTTOM' : 'USER_READING',
          renderBottomIndex: event.renderBottomIndex,
          totalLines: event.totalLines,
          enteredStateAtMs: nowMs,
        },
      };
    case 'OUTPUT_APPENDED': {
      const canFollow = enabledTerminalFollowScrollOperations(memory).find((o) => o.op === 'autoFollowOutput')?.enabled;
      return {
        memory: {
          ...memory,
          totalLines: event.totalLines,
          renderBottomIndex: canFollow ? event.totalLines : memory.renderBottomIndex,
        },
      };
    }
  }
}
