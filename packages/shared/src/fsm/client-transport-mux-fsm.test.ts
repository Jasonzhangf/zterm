import { describe, expect, it } from 'vitest';
import {
  CLIENT_TRANSPORT_MUX_TRANSITION_TABLE,
  applyClientTransportMuxEvent,
  createInitialClientTransportMuxMemory,
  enabledClientTransportMuxOperations,
} from './client-transport-mux-fsm';

describe('client-transport-mux-fsm', () => {
  it('keeps Rust WASM truth authoritative over the compatibility manifest', () => {
    const row = CLIENT_TRANSPORT_MUX_TRANSITION_TABLE.find(r => r.on === 'CONNECT')!;
    const original = row.on;
    try {
      Object.assign(row, { on: 'CONNECT_BROKEN' });
      expect(applyClientTransportMuxEvent(createInitialClientTransportMuxMemory(0), { type: 'CONNECT' }, { nowMs: 1 })
        .plan?.nextTransportState).toBe('CONNECTING');
    } finally {
      Object.assign(row, { on: original });
    }
  });

  it('enforces generation isolation, backpressure gating without reconnect, and atomic channel open cleanup', () => {
    let mem = createInitialClientTransportMuxMemory(100);
    mem = applyClientTransportMuxEvent(mem, { type: 'CONNECT' }, { nowMs: 200 }).memory;
    expect(mem.generation).toBe(1);
    mem = applyClientTransportMuxEvent(mem, { type: 'TRANSPORT_OPENED', generation: 1 }, { nowMs: 250 }).memory;
    expect(mem.transportState).toBe('OPEN');

    // Stale generation 0 close must be refused with zero side effect
    const stale = applyClientTransportMuxEvent(mem, { type: 'TRANSPORT_CLOSED', generation: 0, reason: 'old socket' }, { nowMs: 260 });
    expect(stale.refusedReason).toContain('stale generation');
    expect(stale.memory).toBe(mem);

    // Atomic channel open failure deletes phantom channel
    mem = applyClientTransportMuxEvent(mem, { type: 'CHANNEL_OPEN_START', channelId: 'ch-1' }, { nowMs: 300 }).memory;
    expect(mem.channels['ch-1']).toBe('OPENING');
    const failed = applyClientTransportMuxEvent(mem, { type: 'CHANNEL_OPEN_FAILED', generation: 1, channelId: 'ch-1', reason: 'target missing' }, { nowMs: 320 });
    expect(failed.plan?.shouldDropPhantomChannelId).toBe('ch-1');
    expect(failed.memory.channels['ch-1']).toBeUndefined();

    // Backpressure disables sendFrame without disconnecting transport
    mem = applyClientTransportMuxEvent(failed.memory, { type: 'CHANNEL_OPEN_START', channelId: 'ch-2' }, { nowMs: 350 }).memory;
    mem = applyClientTransportMuxEvent(mem, { type: 'CHANNEL_OPEN_ACK', generation: 1, channelId: 'ch-2' }, { nowMs: 360 }).memory;
    mem = applyClientTransportMuxEvent(mem, { type: 'BACKPRESSURE_HIGH', generation: 1 }, { nowMs: 400 }).memory;
    expect(enabledClientTransportMuxOperations(mem, { nowMs: 410, channelId: 'ch-2' }).find((o) => o.op === 'sendFrame')?.enabled).toBe(false);
    mem = applyClientTransportMuxEvent(mem, { type: 'BACKPRESSURE_CLEARED', generation: 1 }, { nowMs: 450 }).memory;
    expect(enabledClientTransportMuxOperations(mem, { nowMs: 460, channelId: 'ch-2' }).find((o) => o.op === 'sendFrame')?.enabled).toBe(true);
  });
});
