import { describe, expect, it, vi } from 'vitest';
import {
  buildFrameDispatchSet,
  createRpcTransactionTable,
  evaluateFrameDispatchTable,
  type FrameDispatchRow,
} from './rpc-transaction-table';

type TestKind = 'catalog' | 'start';
interface TestMetaMap {
  catalog: { sessionId: string; socketTag: string };
  start: { sessionId: string; streamId: string };
}
interface TestResultMap {
  catalog: { items: string[] };
  start: { startedStreamId: string };
}
interface TestErrorPayload {
  requestId: string;
  streamId?: string;
  code: string;
}

describe('rpc-transaction-table', () => {
  it('settles correlated responses, enforces guards, and cleans up timers', async () => {
    vi.useFakeTimers();
    const matchedHook = vi.fn();
    const table = createRpcTransactionTable<TestKind, TestMetaMap, TestResultMap, TestErrorPayload>([
      {
        kind: 'catalog',
        defaultTimeoutMs: 500,
        timeoutMessage: 'catalog timed out',
      },
      {
        kind: 'start',
        defaultTimeoutMs: 1000,
        timeoutMessage: 'start timed out',
        matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
        onErrorMatched: matchedHook,
      },
    ]);

    const pCatalog = table.begin('catalog', 'req-1', { sessionId: 's1', socketTag: 'ws-a' }, () => {});
    expect(table.size()).toBe(1);

    // Mismatched socket guard must NOT settle
    expect(table.resolveIf('catalog', 'req-1', (m) => m.socketTag === 'ws-b', { items: ['wrong'] })).toBe(false);
    expect(table.size()).toBe(1);

    // Matching guard resolves and removes entry
    expect(table.resolveIf('catalog', 'req-1', (m) => m.socketTag === 'ws-a', { items: ['ok'] })).toBe(true);
    await expect(pCatalog).resolves.toEqual({ items: ['ok'] });
    expect(table.size()).toBe(0);

    // Error correlation + hook
    const pStart = table.begin('start', 'req-2', { sessionId: 's1', streamId: 'st-1' }, () => {});
    expect(table.rejectError({ requestId: 'req-2', streamId: 'st-other', code: 'busy' }, (e) => new Error(e.code))).toBe(false);
    expect(table.rejectError({ requestId: 'req-2', streamId: 'st-1', code: 'busy' }, (e) => new Error(e.code))).toBe(true);
    expect(matchedHook).toHaveBeenCalledTimes(1);
    await expect(pStart).rejects.toThrow('busy');
    vi.useRealTimers();
  });

  it('handles timeout, synchronous send throw, session teardown, and frame dispatch table', async () => {
    vi.useFakeTimers();
    const table = createRpcTransactionTable<TestKind, TestMetaMap, TestResultMap, TestErrorPayload>([
      { kind: 'catalog', defaultTimeoutMs: 100, timeoutMessage: 'catalog timed out' },
      { kind: 'start', defaultTimeoutMs: 100, timeoutMessage: 'start timed out' },
    ]);

    await expect(
      table.begin('catalog', 'req-throw', { sessionId: 's1', socketTag: 'ws' }, () => {
        throw new Error('wire closed');
      }),
    ).rejects.toThrow('wire closed');
    expect(table.size()).toBe(0);

    const pTimeout = table.begin('catalog', 'req-to', { sessionId: 's1', socketTag: 'ws' }, () => {});
    vi.advanceTimersByTime(101);
    await expect(pTimeout).rejects.toThrow('catalog timed out');

    const pS1 = table.begin('start', 'req-s1', { sessionId: 's1', streamId: 'st-1' }, () => {});
    const pS2 = table.begin('start', 'req-s2', { sessionId: 's2', streamId: 'st-2' }, () => {});
    expect(table.rejectBySession('s1', 's1 closed')).toBe(1);
    await expect(pS1).rejects.toThrow('s1 closed');
    expect(table.keys()).toEqual(['req-s2']);
    table.rejectAll('disposed');
    await expect(pS2).rejects.toThrow('disposed');

    type Msg = { type: 'ping' } | { type: 'pong' } | { type: 'data'; v: number };
    const dispatchRows: readonly FrameDispatchRow<Msg, { acc: string[] }>[] = [
      { on: ['ping', 'pong'], handle: (m, ctx) => { ctx.acc.push(m.type); return true; } },
      { on: 'data', handle: (m, ctx) => { if (m.type === 'data') ctx.acc.push(String(m.v)); return true; } },
    ];
    const known = buildFrameDispatchSet(dispatchRows);
    expect(known.has('ping')).toBe(true);
    expect(known.has('unknown')).toBe(false);
    const ctx = { acc: [] as string[] };
    expect(() => evaluateFrameDispatchTable([...dispatchRows, dispatchRows[0]], { type: 'pong' }, ctx))
      .toThrow('TABLE_RULE_AMBIGUOUS');
    expect(ctx.acc).toEqual([]);
    expect(evaluateFrameDispatchTable(dispatchRows, { type: 'pong' }, ctx)).toBe(true);
    expect(evaluateFrameDispatchTable(dispatchRows, { type: 'data', v: 42 }, ctx)).toBe(true);
    expect(ctx.acc).toEqual(['pong', '42']);
    vi.useRealTimers();
  });
});
