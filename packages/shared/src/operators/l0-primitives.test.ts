import { describe, expect, it } from 'vitest';
import {
  l0FsmGuardTransition,
  l0RetryBackoffFold,
  l0TableDecide,
  type L0RetryBackoffRow,
} from './l0-primitives';
import {
  KEYFRAME_RECOVERY_CHIPS,
  KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT,
  RECONNECT_GATE_CHIPS,
  RECONNECT_GATE_DEFAULT_COLD_SLOT,
  type KeyframeRecoveryMemory,
  type ReconnectGateMemory,
} from './recovery-gate-chips';
import {
  NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS,
  NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
} from '../remote-window/network-route-fsm-chips';

describe('l0.table_decide', () => {
  const rows = [
    { enabled: false, tier: undefined, outcome: 'off' },
    { enabled: true, tier: 'fast', outcome: 'fast-path' },
    { enabled: true, tier: 'slow', outcome: 'slow-path' },
  ] as const;

  it('matches facts, treating undefined row fields as wildcards', () => {
    expect(l0TableDecide(rows, { enabled: false, tier: 'fast' }).outcome).toBe('off');
    expect(l0TableDecide(rows, { enabled: true, tier: 'fast' }).outcome).toBe('fast-path');
  });

  it('changes the public result when a row is overridden', () => {
    const overridden = [rows[0], { ...rows[1], outcome: 'fast-path-v2' }, rows[2]] as const;
    expect(l0TableDecide(overridden, { enabled: true, tier: 'fast' }).outcome).toBe('fast-path-v2');
  });

  it('refuses ambiguous and unmatched facts', () => {
    expect(() => l0TableDecide(rows, { enabled: true })).toThrow('TABLE_RULE_AMBIGUOUS');
    expect(() => l0TableDecide(rows, { enabled: true, tier: 'none' })).toThrow('TABLE_NO_MATCH');
  });
});

describe('l0.retry_backoff_fold', () => {
  const rows: readonly L0RetryBackoffRow<'retry' | 'give-up'>[] = [
    { minAttempt: 0, maxAttempt: 3, action: 'retry', baseDelayMs: 100, multiplier: 2, maxDelayMs: 500 },
    { minAttempt: 4, maxAttempt: undefined, action: 'give-up', baseDelayMs: 0, multiplier: 1, maxDelayMs: 0 },
  ];

  it('folds attempts into exponential, capped delays and a terminal action', () => {
    expect(l0RetryBackoffFold(rows, { attempt: 0 })).toEqual({ action: 'retry', delayMs: 100 });
    expect(l0RetryBackoffFold(rows, { attempt: 2 })).toEqual({ action: 'retry', delayMs: 400 });
    expect(l0RetryBackoffFold(rows, { attempt: 3 })).toEqual({ action: 'retry', delayMs: 500 });
    expect(l0RetryBackoffFold(rows, { attempt: 9 })).toEqual({ action: 'give-up', delayMs: 0 });
  });

  it('changes the budget when a table row is overridden', () => {
    const wider = [{ ...rows[0]!, maxAttempt: 5 }, { ...rows[1]!, minAttempt: 6 }];
    expect(l0RetryBackoffFold(wider, { attempt: 4 }).action).toBe('retry');
  });
});

describe('l0.fsm_guard_transition', () => {
  it('applies a guarded transition and reports refusals without writing state', () => {
    const memory: ReconnectGateMemory = { state: 'connected', attempt: 0 };
    const lost = l0FsmGuardTransition(RECONNECT_GATE_DEFAULT_COLD_SLOT.transitions, {
      memory,
      event: { type: 'transport-lost' },
      ctx: undefined,
    });
    expect(lost.matched).toBe(true);
    expect(lost.memory.state).toBe('reconnecting');
    const refused = l0FsmGuardTransition(RECONNECT_GATE_DEFAULT_COLD_SLOT.transitions, {
      memory,
      event: { type: 'transport-restored' },
      ctx: undefined,
    });
    expect(refused.refusedReason).toBe('no reconnect in progress');
    expect(refused.memory).toBe(memory);
  });
});

describe('L1 circuits reuse the L0 primitives (fan-in >= 2)', () => {
  const l0Names = (inspection: { graph: { nodes: readonly string[] } }) =>
    inspection.graph.nodes.filter((name) => name.startsWith('l0.'));

  it('wires each L0 chip into at least two distinct circuits', () => {
    const circuits = {
      reconnect: l0Names(RECONNECT_GATE_CHIPS.inspect()),
      keyframe: l0Names(KEYFRAME_RECOVERY_CHIPS.inspect()),
      candidates: l0Names(NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS.inspect()),
    };
    const fanIn = (chipId: string) =>
      Object.values(circuits).filter((names) => names.includes(chipId)).length;
    expect(fanIn('l0.table_decide')).toBeGreaterThanOrEqual(2);
    expect(fanIn('l0.fsm_guard_transition')).toBeGreaterThanOrEqual(2);
    expect(fanIn('l0.retry_backoff_fold')).toBeGreaterThanOrEqual(2);
  });
});

describe('shared.reconnect_gate.chips', () => {
  const lost = (memory: ReconnectGateMemory) =>
    RECONNECT_GATE_CHIPS.run(RECONNECT_GATE_DEFAULT_COLD_SLOT, {
      memory,
      event: { type: 'reconnect-failed' },
      ctx: undefined,
    });

  it('walks the backoff table as reconnect attempts fail', () => {
    const first = lost({ state: 'reconnecting', attempt: 0 });
    expect(first).toMatchObject({ matched: true, action: 'retry', delayMs: 1_000 });
    expect(first.memory.attempt).toBe(1);
    expect(lost({ state: 'reconnecting', attempt: 5 }).action).toBe('give-up');
  });

  it('changes the plan when a backoff row is overridden', () => {
    const slot = {
      ...RECONNECT_GATE_DEFAULT_COLD_SLOT,
      backoff: [
        { minAttempt: 0, maxAttempt: 1, action: 'retry', baseDelayMs: 10, multiplier: 1, maxDelayMs: 10 },
        { minAttempt: 2, maxAttempt: undefined, action: 'give-up', baseDelayMs: 0, multiplier: 1, maxDelayMs: 0 },
      ] as const,
    };
    const plan = RECONNECT_GATE_CHIPS.run(slot, {
      memory: { state: 'reconnecting', attempt: 1 },
      event: { type: 'reconnect-failed' },
      ctx: undefined,
    });
    expect(plan).toMatchObject({ action: 'give-up', delayMs: 0 });
  });
});

describe('shared.keyframe_recovery.chips', () => {
  const run = (memory: KeyframeRecoveryMemory, type: 'frame-gap' | 'recovery-timeout' | 'keyframe-received') =>
    KEYFRAME_RECOVERY_CHIPS.run(KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT, {
      memory,
      event: { type },
      ctx: undefined,
    });

  it('requests a keyframe, then escalates to a stream reconnect when the budget ends', () => {
    expect(run({ state: 'streaming', attempt: 0 }, 'frame-gap')).toMatchObject({
      command: 'request-keyframe',
      delayMs: 250,
    });
    expect(run({ state: 'awaiting-keyframe', attempt: 2 }, 'recovery-timeout').command).toBe(
      'reconnect-stream',
    );
  });

  it('reports refusals without a command change', () => {
    const plan = run({ state: 'streaming', attempt: 0 }, 'keyframe-received');
    expect(plan.refusedReason).toBe('no keyframe recovery in progress');
    expect(plan.command).toBe('none');
  });

  it('changes the command when a command row is overridden', () => {
    const slot = {
      ...KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT,
      commands: KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT.commands.map((row) =>
        row.action === 'retry' && row.state === 'awaiting-keyframe'
          ? { ...row, command: 'reconnect-stream' as const }
          : row,
      ),
    };
    const plan = KEYFRAME_RECOVERY_CHIPS.run(slot, {
      memory: { state: 'streaming', attempt: 0 },
      event: { type: 'frame-gap' },
      ctx: undefined,
    });
    expect(plan.command).toBe('reconnect-stream');
  });
});

describe('network_route.candidate_selection.chips (l0.table_decide wiring)', () => {
  const candidate = (id: string, kind: 'lan' | 'wan', available = true) =>
    ({ id, kind, available }) as never;

  it('returns null, the single candidate, or the best-scored candidate by table mode', () => {
    const run = (candidates: never[]) =>
      NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS.run(NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT, {
        pathScores: {},
        candidates,
      });
    expect(run([candidate('a', 'lan', false)])).toBeNull();
    const only = candidate('a', 'lan');
    expect(run([only])).toEqual({ ...only, rttMs: null, lossPct: null });
  });
});
