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
});
