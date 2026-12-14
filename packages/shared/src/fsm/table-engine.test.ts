import { describe, expect, it, vi } from 'vitest';
import {
  evaluateEnabledOpsTable,
  decideRow,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

type TestState = 'IDLE' | 'RUNNING' | 'LOCKED';
type TestOp = 'start' | 'stop';
interface TestMemory {
  state: TestState;
  count: number;
}
type TestEvent =
  | { type: 'START'; force?: boolean }
  | { type: 'STOP' }
  | { type: 'LOCK' };

const TABLE: readonly FsmTransitionRow<TestState, TestMemory, TestEvent, undefined, string>[] = [
  {
    from: 'LOCKED',
    on: 'START',
    guard: (_m, e) => e.type === 'START' && !e.force,
    refuse: 'locked requires force',
  },
  {
    from: ['IDLE', 'LOCKED'],
    on: 'START',
    to: 'RUNNING',
    reduce: (m, _e, _c, to) => ({ ...m, state: to, count: m.count + 1 }),
    actions: ['launch'],
  },
  {
    from: 'RUNNING',
    on: 'STOP',
    to: 'IDLE',
    actions: ['teardown'],
  },
  {
    from: '*',
    on: 'LOCK',
    to: 'LOCKED',
  },
];

const OPS_TABLE: readonly FsmEnabledOpRow<TestState, TestMemory, TestOp>[] = [
  { op: 'start', allowedStates: ['IDLE'], disabledReason: (m) => `cannot start in ${m.state}` },
  { op: 'stop', allowedStates: ['RUNNING'], disabledReason: 'not running' },
];

describe('generic declarative FSM table engine', () => {
  it('does not run operators when the shared engine is unavailable', async () => {
    vi.resetModules();
    vi.doMock('./table-binding.generated.js', () => ({ wasm: '' }));
    try {
      const isolated = await import('./table-engine');
      const reduce = vi.fn((): TestMemory => ({ state: 'RUNNING', count: 1 }));
      const memory: TestMemory = { state: 'IDLE', count: 0 };
      expect(() => isolated.evaluateFsmTable([{ ...TABLE[1], reduce }], memory, { type: 'START' }, undefined))
        .toThrow(WebAssembly.CompileError);
      expect(reduce).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('./table-binding.generated.js');
      vi.resetModules();
    }
  });

  it('keeps the outer rules active across nested authorization and guard failures', () => {
    const memory: TestMemory = { state: 'IDLE', count: 0 };
    expect(decideRow([0, 1], i => evaluateEnabledOpsTable(OPS_TABLE, memory, undefined)[i].enabled)).toBe(0);
    expect(() => decideRow([1], () => { throw new Error('broken guard'); })).toThrow('broken guard');
    expect(decideRow([1, 2], n => n === 2)).toBe(2);
  });

  it('rejects conflicts before reduction, action emission or authorization', () => {
    const memory: TestMemory = { state: 'IDLE', count: 0 };
    let writes = 0;
    const row = { ...TABLE[1], reduce: () => { writes++; return memory; } };
    expect(() => evaluateFsmTable([row, row], memory, { type: 'START' }, undefined))
      .toThrow('TABLE_RULE_AMBIGUOUS');
    expect(writes).toBe(0);
    expect(() => evaluateEnabledOpsTable([...OPS_TABLE, OPS_TABLE[0]], memory, undefined))
      .toThrow('TABLE_RULE_AMBIGUOUS');
  });

  it('uses changed destinations at the public entry', () => {
    const memory: TestMemory = { state: 'IDLE', count: 0 };
    const changed = { ...TABLE[1], to: 'LOCKED' as const };
    expect(evaluateFsmTable([changed], memory, { type: 'START' }, undefined).memory.state)
      .toBe('LOCKED');
  });

  it('matches state + event + guard rows in declaration order', () => {
    const m0: TestMemory = { state: 'IDLE', count: 0 };
    const r1 = evaluateFsmTable(TABLE, m0, { type: 'START' }, undefined);
    expect(r1.matched).toBe(true);
    expect(r1.memory).toEqual({ state: 'RUNNING', count: 1 });
    expect(r1.actions).toEqual(['launch']);
    expect(r1.refusedReason).toBeUndefined();

    const r2 = evaluateFsmTable(TABLE, r1.memory, { type: 'LOCK' }, undefined);
    expect(r2.memory.state).toBe('LOCKED');

    const r3 = evaluateFsmTable(TABLE, r2.memory, { type: 'START' }, undefined, undefined, 'ordered');
    expect(r3.matched).toBe(true);
    expect(r3.refusedReason).toBe('locked requires force');
    expect(r3.memory.state).toBe('LOCKED');

    const r4 = evaluateFsmTable(TABLE, r2.memory, { type: 'START', force: true }, undefined);
    expect(r4.memory.state).toBe('RUNNING');
    expect(r4.memory.count).toBe(2);
  });

  it('returns explicit refusal when no row matches', () => {
    const m0: TestMemory = { state: 'IDLE', count: 0 };
    const r = evaluateFsmTable(TABLE, m0, { type: 'STOP' }, undefined);
    expect(r.matched).toBe(false);
    expect(r.refusedReason).toBe('event STOP refused in state IDLE');
    expect(r.memory).toBe(m0);
  });

  it('evaluates declarative enabled-ops tables', () => {
    const idleOps = evaluateEnabledOpsTable(OPS_TABLE, { state: 'IDLE', count: 0 }, undefined);
    expect(idleOps).toEqual([
      { op: 'start', enabled: true },
      { op: 'stop', enabled: false, reason: 'not running' },
    ]);
    const runningOps = evaluateEnabledOpsTable(OPS_TABLE, { state: 'RUNNING', count: 1 }, undefined);
    expect(runningOps).toEqual([
      { op: 'start', enabled: false, reason: 'cannot start in RUNNING' },
      { op: 'stop', enabled: true },
    ]);
  });
});
