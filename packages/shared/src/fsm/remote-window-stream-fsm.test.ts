import { describe, expect, it } from 'vitest';
import {
  applyRemoteWindowStreamEvent,
  createInitialRemoteWindowStreamMemory,
  enabledRemoteWindowStreamOperations,
} from './remote-window-stream-fsm';

describe('remote-window-stream-fsm', () => {
  it('enforces full happy path IDLE -> CONNECTING -> AWAITING_FIRST_FRAME -> STREAMING -> CLEANUP_PENDING -> IDLE', () => {
    let mem = createInitialRemoteWindowStreamMemory(100);
    mem = applyRemoteWindowStreamEvent(mem, { type: 'START_STREAM', targetId: 'win-1', streamId: 's1' }, { nowMs: 200, hasTarget: true }).memory;
    expect(mem.state).toBe('CONNECTING');

    mem = applyRemoteWindowStreamEvent(mem, { type: 'OFFER_ACCEPTED' }, { nowMs: 300, hasTarget: true }).memory;
    expect(mem.state).toBe('AWAITING_FIRST_FRAME');

    mem = applyRemoteWindowStreamEvent(mem, { type: 'FIRST_FRAME_RENDERED' }, { nowMs: 400, hasTarget: true }).memory;
    expect(mem.state).toBe('STREAMING');

    const stopRes = applyRemoteWindowStreamEvent(mem, { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs: 500, hasTarget: true });
    expect(stopRes.memory.state).toBe('CLEANUP_PENDING');
    expect(stopRes.plan?.shouldFinalizeResources).toBe(true);

    // Starting a new stream during CLEANUP_PENDING must be refused with zero side effect
    const blocked = applyRemoteWindowStreamEvent(stopRes.memory, { type: 'START_STREAM', targetId: 'win-2', streamId: 's2' }, { nowMs: 550, hasTarget: true });
    expect(blocked.refusedReason).toBeTruthy();
    expect(blocked.memory).toBe(stopRes.memory);

    mem = applyRemoteWindowStreamEvent(stopRes.memory, { type: 'CLEANUP_CONFIRMED' }, { nowMs: 600, hasTarget: true }).memory;
    expect(mem.state).toBe('IDLE');
  });

  it('disables automatic retry in OCCUPIED and requires explicit takeover', () => {
    let mem = createInitialRemoteWindowStreamMemory(100);
    mem = applyRemoteWindowStreamEvent(mem, { type: 'START_STREAM', targetId: 'win-1', streamId: 's1' }, { nowMs: 200, hasTarget: true }).memory;
    mem = applyRemoteWindowStreamEvent(mem, { type: 'STREAM_OCCUPIED' }, { nowMs: 300, hasTarget: true }).memory;
    expect(mem.state).toBe('OCCUPIED');

    const ops = enabledRemoteWindowStreamOperations(mem, { nowMs: 350, hasTarget: true });
    expect(ops.find((o) => o.op === 'retry')?.enabled).toBe(false);
    expect(ops.find((o) => o.op === 'takeover')?.enabled).toBe(true);

    const refusedRetry = applyRemoteWindowStreamEvent(mem, { type: 'RETRY', targetId: 'win-1', streamId: 's2' }, { nowMs: 360, hasTarget: true });
    expect(refusedRetry.refusedReason).toBeTruthy();

    const takeover = applyRemoteWindowStreamEvent(mem, { type: 'START_STREAM', targetId: 'win-1', streamId: 's3', takeover: true }, { nowMs: 400, hasTarget: true });
    expect(takeover.memory.state).toBe('CONNECTING');
    expect(takeover.memory.occupiedByOther).toBe(false);
  });
});
