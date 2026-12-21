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

  it('projects settings and host-properties routes and clears stale stream/host fields on home return', () => {
    const home = createInitialAppPageNavMemory(100);
    expect(isFsmOpEnabled(enabledAppPageNavOperations(home), 'backToHome')).toBe(false);
    expect(enabledAppPageNavOperations(home).find((o) => o.op === 'closeStream')?.reason).toBe('not in STREAM');

    const settings = applyAppPageNavEvent(home, { type: 'OPEN_SETTINGS' }, 200);
    expect(settings.memory.state).toBe('SETTINGS');
    expect(settings.memory.previousState).toBe('CONNECTIONS');
    expect(settings.memory.enteredStateAtMs).toBe(200);
    expect(settings.refusedReason).toBeUndefined();

    const props = applyAppPageNavEvent(home, { type: 'OPEN_HOST_PROPS', hostId: 'host-7' }, 300);
    expect(props.memory.state).toBe('CONNECTION_PROPERTIES');
    expect(props.memory.editingHostId).toBe('host-7');

    const backFromProps = applyAppPageNavEvent(props.memory, { type: 'BACK_TO_HOME' }, 400);
    expect(backFromProps.memory.state).toBe('CONNECTIONS');
    expect(backFromProps.memory.editingHostId).toBeNull();
    expect(backFromProps.memory.previousState).toBe('CONNECTION_PROPERTIES');

    const streamed = applyAppPageNavEvent(home, { type: 'OPEN_STREAM', streamSessionId: 'stream-1' }, 500).memory;
    const backFromStream = applyAppPageNavEvent(streamed, { type: 'BACK_TO_HOME' }, 600);
    expect(backFromStream.memory.state).toBe('CONNECTIONS');
    expect(backFromStream.memory.activeStreamSessionId).toBeNull();
    expect(backFromStream.memory.editingHostId).toBeNull();
  });

  it('refuses empty session ids without mutating memory', () => {
    const home = createInitialAppPageNavMemory(100);
    const refused = applyAppPageNavEvent(home, { type: 'OPEN_TUI_SESSION', sessionId: '   ' }, 200);
    expect(refused.refusedReason).toBe('event OPEN_TUI_SESSION refused in state CONNECTIONS');
    expect(refused.memory).toEqual(home);
  });
});
