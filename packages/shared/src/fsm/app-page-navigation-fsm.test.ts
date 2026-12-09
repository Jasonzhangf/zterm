import { describe, expect, it } from 'vitest';
import {
  applyAppPageNavEvent,
  createInitialAppPageNavMemory,
  enabledAppPageNavOperations,
  isFsmOpEnabled,
} from './index';

describe('AppPageNavigationFSM (Table 1)', () => {
  it('opens STREAM directly from CONNECTIONS without touching activeTuiSessionId', () => {
    const m0 = createInitialAppPageNavMemory(100);
    expect(isFsmOpEnabled(enabledAppPageNavOperations(m0), 'openStream')).toBe(true);
    expect(isFsmOpEnabled(enabledAppPageNavOperations(m0), 'closeStream')).toBe(false);

    const r1 = applyAppPageNavEvent(m0, { type: 'OPEN_STREAM', streamSessionId: 'stream-ctrl-1' }, 200);
    expect(r1.refusedReason).toBeUndefined();
    expect(r1.memory.state).toBe('STREAM');
    expect(r1.memory.activeStreamSessionId).toBe('stream-ctrl-1');
    expect(r1.memory.activeTuiSessionId).toBeNull();
    expect(isFsmOpEnabled(enabledAppPageNavOperations(r1.memory), 'closeStream')).toBe(true);
  });

  it('forbids implicit switch from STREAM to TUI and allows explicit switch or clean close', () => {
    const m1 = applyAppPageNavEvent(
      createInitialAppPageNavMemory(100),
      { type: 'OPEN_STREAM', streamSessionId: 'stream-ctrl-1' },
      200,
    ).memory;

    const refused = applyAppPageNavEvent(
      m1,
      { type: 'SWITCH_TO_TUI', sessionId: 'tui-1', explicitUserIntent: false },
      300,
    );
    expect(refused.refusedReason).toContain('implicit switch');
    expect(refused.memory.state).toBe('STREAM');

    const closed = applyAppPageNavEvent(m1, { type: 'CLOSE_STREAM' }, 400);
    expect(closed.memory.state).toBe('CONNECTIONS');
    expect(closed.memory.activeStreamSessionId).toBeNull();
    expect(closed.memory.activeTuiSessionId).toBeNull();

    const explicit = applyAppPageNavEvent(
      m1,
      { type: 'SWITCH_TO_TUI', sessionId: 'tui-1', explicitUserIntent: true },
      500,
    );
    expect(explicit.memory.state).toBe('TERMINAL');
    expect(explicit.memory.activeTuiSessionId).toBe('tui-1');
    expect(explicit.memory.activeStreamSessionId).toBeNull();
  });
});
