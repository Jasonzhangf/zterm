import { describe, expect, it } from 'vitest';
import {
  evaluateEnabledOpsTable,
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
  it('matches state + event + guard rows in declaration order', () => {
    const m0: TestMemory = { state: 'IDLE', count: 0 };
    const r1 = evaluateFsmTable(TABLE, m0, { type: 'START' }, undefined);
    expect(r1.matched).toBe(true);
    expect(r1.memory).toEqual({ state: 'RUNNING', count: 1 });
    expect(r1.actions).toEqual(['launch']);
    expect(r1.refusedReason).toBeUndefined();

    const r2 = evaluateFsmTable(TABLE, r1.memory, { type: 'LOCK' }, undefined);
    expect(r2.memory.state).toBe('LOCKED');

    const r3 = evaluateFsmTable(TABLE, r2.memory, { type: 'START' }, undefined);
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
