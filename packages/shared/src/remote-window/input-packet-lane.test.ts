import { describe, expect, it, vi } from 'vitest';
import { RemoteInputPacketLane, type RemoteInputPacketDispatch } from './input-packet-lane';

describe('RemoteInputPacketLane', () => {
  it('coalesces continuous pointer moves and accumulates scroll deltas within the micro-window', () => {
    vi.useFakeTimers();
    const sent: RemoteInputPacketDispatch[] = [];
    const lane = new RemoteInputPacketLane({
      coalesceWindowMs: 8,
      dispatch: (pkt) => sent.push(pkt),
    });

    lane.enqueue({ kind: 'pointer', phase: 'move', pointerId: 1, button: 'left', buttons: 0, x: 10, y: 10, normalizedX: 0.1, normalizedY: 0.1 }, 'continuous');
    lane.enqueue({ kind: 'pointer', phase: 'move', pointerId: 1, button: 'left', buttons: 0, x: 20, y: 30, normalizedX: 0.2, normalizedY: 0.3 }, 'continuous');
    lane.enqueue({ kind: 'scroll', phase: 'change', x: 20, y: 30, normalizedX: 0.2, normalizedY: 0.3, deltaX: 0, deltaY: 15 }, 'continuous');
    lane.enqueue({ kind: 'scroll', phase: 'change', x: 20, y: 30, normalizedX: 0.2, normalizedY: 0.3, deltaX: 5, deltaY: 25 }, 'continuous');

    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(8);

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ lane: 'continuous', event: { kind: 'pointer', phase: 'move', x: 20, y: 30 } });
    expect(sent[1]).toMatchObject({ lane: 'continuous', event: { kind: 'scroll', deltaX: 5, deltaY: 40 } });

    lane.dispose();
    vi.useRealTimers();
  });

  it('flushes pending continuous move on reliable lane immediately before discrete reliable actions', () => {
    vi.useFakeTimers();
    const sent: RemoteInputPacketDispatch[] = [];
    const lane = new RemoteInputPacketLane({
      coalesceWindowMs: 8,
      dispatch: (pkt) => sent.push(pkt),
    });

    lane.enqueue({ kind: 'pointer', phase: 'move', pointerId: 1, button: 'left', buttons: 0, x: 50, y: 60, normalizedX: 0.5, normalizedY: 0.6 }, 'continuous');
    lane.enqueue({ kind: 'pointer', phase: 'down', pointerId: 1, button: 'left', buttons: 1, x: 50, y: 60, normalizedX: 0.5, normalizedY: 0.6 }, 'reliable');

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ lane: 'reliable', event: { kind: 'pointer', phase: 'move', x: 50, y: 60 } });
    expect(sent[1]).toMatchObject({ lane: 'reliable', event: { kind: 'pointer', phase: 'down', x: 50, y: 60 } });

    lane.dispose();
    vi.useRealTimers();
  });
});
