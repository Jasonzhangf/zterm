import { expect, it, vi } from 'vitest';
import { FOREGROUND_MEDIA_HEALTH_ROWS, observePlayback, transitionPlaybackHealth } from '@zterm/shared';

it('uses the AppSDK resume row and rejects conflicting rules before any write', () => {
  const current = Object.freeze(observePlayback(7, false));
  const event = { type: 'resume' as const, presented: 8 };
  const rows = FOREGROUND_MEDIA_HEALTH_ROWS;
  const changed = rows.map(row => row.on === 'resume' ? { ...row, actions: ['read'] as const } : row);
  expect(transitionPlaybackHealth(current, event).actions).toEqual(['rearm']);
  expect(transitionPlaybackHealth(current, event, changed).actions).toEqual(['read']);
  const reduce = vi.fn(() => current);
  const duplicate = { from: '*' as const, on: 'resume' as const, reduce };
  expect(() => transitionPlaybackHealth(current, event, [...rows, duplicate])).toThrow('TABLE_RULE_AMBIGUOUS');
  expect(reduce).not.toHaveBeenCalled();
  expect(current).toEqual(observePlayback(7, false));
});

it('requests a single keyframe for sustained mute, retiring the sample on presentation', () => {
  let memory = observePlayback(7, true);
  const actions: string[] = [];
  for (let i = 1; i <= 30; i++) {
    const result = transitionPlaybackHealth(memory, { type: 'activity', muted: true, sample: {
      streamId: 'a', lane: 'focus', mediaEpoch: 1, trackId: 't', connectionState: 'connected',
      bytesReceived: 0, sampledAtMs: i * 1000,
    } });
    memory = result.memory;
    actions.push(...result.actions);
  }
  expect(actions).toEqual(['keyframe']);
  expect(transitionPlaybackHealth(memory, { type: 'tick', ended: false, error: null,
    presented: 8, now: 31000, visible: true, readable: true }).memory).toEqual(observePlayback(8, false));
});
