import { describe, expect, it } from 'vitest';
import {
  applyTerminalFollowScrollEvent,
  createInitialTerminalFollowScrollMemory,
  enabledTerminalFollowScrollOperations,
} from './terminal-follow-scroll-fsm';

describe('terminal-follow-scroll-fsm', () => {
  it('pauses auto-follow when user reads history and enables scrollToBottom button', () => {
    let mem = createInitialTerminalFollowScrollMemory(100);
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'scrollToBottom')?.enabled).toBe(false);

    mem = applyTerminalFollowScrollEvent(mem, { type: 'OUTPUT_APPENDED', totalLines: 100 }, 200).memory;
    expect(mem.renderBottomIndex).toBe(100);

    mem = applyTerminalFollowScrollEvent(mem, { type: 'USER_SCROLL_UP', renderBottomIndex: 60, totalLines: 100 }, 300).memory;
    expect(mem.state).toBe('USER_READING');
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'scrollToBottom')?.enabled).toBe(true);

    // New output must NOT yank viewport away from user reading position
    mem = applyTerminalFollowScrollEvent(mem, { type: 'OUTPUT_APPENDED', totalLines: 120 }, 400).memory;
    expect(mem.renderBottomIndex).toBe(60);

    mem = applyTerminalFollowScrollEvent(mem, { type: 'USER_SCROLL_TO_BOTTOM', totalLines: 120 }, 500).memory;
    expect(mem.state).toBe('FOLLOWING_BOTTOM');
    expect(mem.renderBottomIndex).toBe(120);
  });

  it('projects disabled reasons and keeps programmatic/layout settles out of reading when atBottom', () => {
    let mem = createInitialTerminalFollowScrollMemory(100);
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'scrollToBottom')?.reason)
      .toBe('already following or settling (FOLLOWING_BOTTOM)');
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'enterReading')?.enabled).toBe(true);

    mem = applyTerminalFollowScrollEvent(mem, { type: 'PROGRAMMATIC_SCROLL_START' }, 200).memory;
    expect(mem.state).toBe('PROGRAMMATIC_SCROLLING');
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'enterReading')?.reason)
      .toBe('scroll locked in PROGRAMMATIC_SCROLLING');

    mem = applyTerminalFollowScrollEvent(mem, { type: 'PROGRAMMATIC_SCROLL_END', atBottom: true, renderBottomIndex: 50, totalLines: 50 }, 300).memory;
    expect(mem.state).toBe('FOLLOWING_BOTTOM');
    expect(mem.renderBottomIndex).toBe(50);

    mem = applyTerminalFollowScrollEvent(mem, { type: 'LAYOUT_SETTLE_START' }, 350).memory;
    expect(mem.state).toBe('LAYOUT_SETTLING');
    expect(enabledTerminalFollowScrollOperations(mem).find((o) => o.op === 'beginLayoutSettle')?.reason)
      .toBe('already settling');

    mem = applyTerminalFollowScrollEvent(mem, { type: 'LAYOUT_SETTLE_END', atBottom: false, renderBottomIndex: 42, totalLines: 60 }, 400).memory;
    expect(mem.state).toBe('USER_READING');
    expect(mem.renderBottomIndex).toBe(42);
    expect(mem.totalLines).toBe(60);

    const unknown = applyTerminalFollowScrollEvent(mem, { type: 'UNKNOWN_SCROLL_EVENT' } as never, 450);
    expect(unknown.refusedReason).toBe('event UNKNOWN_SCROLL_EVENT refused in state USER_READING');
    expect(unknown.memory).toEqual(mem);
  });
});
