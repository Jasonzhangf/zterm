import { expect, it, vi } from 'vitest';
import { executeResolveMuxChannelClosedWithControlStatus } from './session-transport-failure-chips';
import * as tables from './session-transport-failure-chips.tables.generated';

it('uses the control status table to decide whether to reconnect after query rejection', async () => {
  const options = {
    sessionId: 'session-1', sessionName: 'demo', channelId: 'channel-1',
    reason: 'closed', shouldReconnectNow: true,
    readSessionTerminalChannel: () => ({ channelId: 'channel-1', sessionName: 'demo', state: 'closed' as const }),
    queryTargetSessions: vi.fn().mockRejectedValue(new Error('timeout')),
    scheduleReconnect: vi.fn(), updateSessionSync: vi.fn(), emitSessionStatus: vi.fn(), runtimeDebug: vi.fn(),
  };
  await executeResolveMuxChannelClosedWithControlStatus(options);
  expect(options.scheduleReconnect.mock.calls).toEqual([['session-1', 'closed', true]]);
  options.scheduleReconnect.mockClear();

  const replacement = tables.MUX_CHANNEL_CONTROL_STATUS_TABLE.map(row =>
    row.outcome === 'unavailable-reconnect' ? { ...row, outcome: 'unavailable-noop' as const } : row,
  );
  const spy = vi.spyOn(tables, 'MUX_CHANNEL_CONTROL_STATUS_TABLE', 'get').mockReturnValue(replacement);
  try {
    await executeResolveMuxChannelClosedWithControlStatus(options);
    expect(options.queryTargetSessions).toHaveBeenCalledTimes(2);
    expect(options.scheduleReconnect).not.toHaveBeenCalled();
    expect(options.emitSessionStatus).not.toHaveBeenCalled();
    expect(options.updateSessionSync).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
