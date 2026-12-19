import { describe, expect, it } from 'vitest';
import {
  applyRemoteWindowStreamEvent,
  createInitialRemoteWindowStreamMemory,
  enabledRemoteWindowStreamOperations,
  REMOTE_WINDOW_STREAM_TRANSITION_SPEC,
  REMOTE_WINDOW_STREAM_TRANSITION_TABLE,
  type RemoteWindowStreamEvent,
  type RemoteWindowStreamState,
} from './remote-window-stream-fsm';

describe('remote-window-stream-fsm', () => {
  it('exposes the complete executable definition, including catalog start and connecting stop', () => {
    const rows = REMOTE_WINDOW_STREAM_TRANSITION_SPEC;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows).toContainEqual(expect.objectContaining({ from: 'LOADING_TARGETS', op: 'START_STREAM', to: 'CONNECTING' }));
    expect(rows).toContainEqual(expect.objectContaining({ from: 'CONNECTING', op: 'STOP_REQUESTED', to: 'CLEANUP_PENDING' }));
    expect(REMOTE_WINDOW_STREAM_TRANSITION_TABLE.map(row => ({ from: row.from, op: row.on, to: row.to })))
      .toEqual(rows.map(row => ({ from: row.from, op: row.op, to: row.to })));
  });

  it('matches declared edges and guards to public execution and preserves every refusal', () => {
    const states: RemoteWindowStreamState[] = ['IDLE', 'LOADING_TARGETS', 'CONNECTING', 'AWAITING_FIRST_FRAME', 'STREAMING', 'SWITCHING_TARGET', 'STOPPING', 'CLEANUP_PENDING', 'OCCUPIED', 'ERROR'];
    const events: RemoteWindowStreamEvent[] = [
      { type: 'LOAD_TARGETS' }, { type: 'TARGETS_LOADED' },
      { type: 'START_STREAM', targetId: 'new-target', streamId: 'new-stream' },
      { type: 'START_STREAM', targetId: 'new-target', streamId: 'new-stream', takeover: true },
      { type: 'OFFER_ACCEPTED' }, { type: 'FIRST_FRAME_RENDERED' },
      { type: 'SWITCH_TARGET', targetId: 'new-target', streamId: 'new-stream' },
      { type: 'STREAM_OCCUPIED', message: 'busy' }, { type: 'STREAM_ERROR', message: 'failed' },
      { type: 'STOP_REQUESTED' }, { type: 'STOP_REQUESTED', awaitCleanup: true },
      { type: 'CLEANUP_CONFIRMED' }, { type: 'CLEANUP_TIMEOUT' },
      { type: 'RETRY', targetId: 'new-target', streamId: 'new-stream' },
    ];
    const visited = new Set<unknown>();
    for (const state of states) for (const event of events) for (const hasTarget of [false, true]) for (const occupiedByOther of [false, true]) {
      const memory = { ...createInitialRemoteWindowStreamMemory(0), state, occupiedByOther, activeTargetId: 'old-target', streamId: 'old-stream' };
      const guards: Record<string, boolean> = {
        '-': true,
        hasTarget,
        ordinary_and_hasTarget: event.type === 'START_STREAM' && !event.takeover && hasTarget,
        takeover_and_hasTarget: event.type === 'START_STREAM' && Boolean(event.takeover) && hasTarget,
        hasTarget_and_unoccupied: hasTarget && !occupiedByOther,
        awaitCleanup: event.type === 'STOP_REQUESTED' && Boolean(event.awaitCleanup),
        immediate: event.type === 'STOP_REQUESTED' && !event.awaitCleanup,
      };
      const matching = REMOTE_WINDOW_STREAM_TRANSITION_SPEC.filter(row => row.from === state && row.op === event.type && guards[row.guard]);
      expect(matching.length).toBeLessThanOrEqual(1);
      const result = applyRemoteWindowStreamEvent(memory, event, { nowMs: 10, hasTarget });
      if (matching.length === 0) {
        expect(result).toEqual({ memory, refusedReason: `${event.type} invalid in ${state}` });
        expect(result.memory).toBe(memory);
      } else {
        visited.add(matching[0]);
        expect(result.refusedReason).toBeUndefined();
        expect(result.plan?.nextState).toBe(matching[0].to);
        expect(result.memory.state).toBe(matching[0].to);
        expect(result.plan?.shouldFinalizeResources).toBe(['STREAM_OCCUPIED', 'STREAM_ERROR', 'STOP_REQUESTED', 'CLEANUP_CONFIRMED', 'CLEANUP_TIMEOUT'].includes(event.type));
      }
    }
    expect(visited.size).toBe(REMOTE_WINDOW_STREAM_TRANSITION_SPEC.length);
  });

  it('initializes in IDLE and preserves cleanup behavior for caller-supplied STOPPING memory', () => {
    const initial = createInitialRemoteWindowStreamMemory(0);
    expect(initial.state).toBe('IDLE');
    // No production entry into STOPPING is established. This is an API compatibility input.
    const memory = { ...initial, state: 'STOPPING' as const, streamId: 'old-stream' };
    const ctx = { nowMs: 10, hasTarget: true };
    expect(applyRemoteWindowStreamEvent(memory, { type: 'START_STREAM', targetId: 'new', streamId: 'new-stream' }, ctx))
      .toEqual({ memory, refusedReason: 'START_STREAM invalid in STOPPING' });
    expect(enabledRemoteWindowStreamOperations(memory, ctx).find(op => op.op === 'confirmCleanup')?.enabled).toBe(true);
    for (const type of ['CLEANUP_CONFIRMED', 'CLEANUP_TIMEOUT'] as const) {
      const result = applyRemoteWindowStreamEvent(memory, { type }, ctx);
      expect(result.refusedReason).toBeUndefined();
      expect(result.memory).toMatchObject({ state: 'IDLE', streamId: null });
      expect(result.plan?.shouldFinalizeResources).toBe(true);
    }
  });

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

  it('starts from catalog loading, refuses reentry during cleanup, and accepts an explicit retry after cleanup', () => {
    const ctx = { nowMs: 10, hasTarget: true };
    let memory = applyRemoteWindowStreamEvent(createInitialRemoteWindowStreamMemory(0), { type: 'LOAD_TARGETS' }, ctx).memory;
    memory = applyRemoteWindowStreamEvent(memory, { type: 'START_STREAM', targetId: 'old', streamId: 'old-stream' }, ctx).memory;
    expect(memory.state).toBe('CONNECTING');
    memory = applyRemoteWindowStreamEvent(memory, { type: 'STOP_REQUESTED', awaitCleanup: true }, ctx).memory;
    expect(memory.state).toBe('CLEANUP_PENDING');
    const start = { type: 'START_STREAM', targetId: 'new', streamId: 'new-stream' } as const;
    expect(applyRemoteWindowStreamEvent(memory, start, ctx)).toEqual({ memory, refusedReason: 'START_STREAM invalid in CLEANUP_PENDING' });
    memory = applyRemoteWindowStreamEvent(memory, { type: 'CLEANUP_CONFIRMED' }, ctx).memory;
    const retry = applyRemoteWindowStreamEvent(memory, start, ctx);
    expect(retry.refusedReason).toBeUndefined();
    expect(retry.memory).toMatchObject({ state: 'CONNECTING', activeTargetId: 'new', streamId: 'new-stream' });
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

  it('allows explicit RETRY out of stuck CONNECTING, AWAITING_FIRST_FRAME, SWITCHING_TARGET, STOPPING, and CLEANUP_PENDING', () => {
    const ctx = { nowMs: 500, hasTarget: true };
    const stuckStates: RemoteWindowStreamState[] = [
      'CONNECTING',
      'AWAITING_FIRST_FRAME',
      'SWITCHING_TARGET',
      'STOPPING',
      'CLEANUP_PENDING',
      'ERROR',
    ];
    for (const state of stuckStates) {
      const mem = {
        ...createInitialRemoteWindowStreamMemory(100),
        state,
        activeTargetId: 'win-1',
        streamId: 'stale-stream',
        occupiedByOther: false,
      };
      const ops = enabledRemoteWindowStreamOperations(mem, ctx);
      expect(ops.find((o) => o.op === 'retry')?.enabled).toBe(true);
      const res = applyRemoteWindowStreamEvent(mem, { type: 'RETRY', targetId: 'win-2', streamId: 'fresh-stream' }, ctx);
      expect(res.refusedReason).toBeUndefined();
      expect(res.memory).toMatchObject({
        state: 'CONNECTING',
        activeTargetId: 'win-2',
        streamId: 'fresh-stream',
        occupiedByOther: false,
        errorMessage: null,
      });
    }
  });
});
