import { describe, expect, it, vi } from 'vitest';
import { createDeadlineLeaseTable, createGenerationSnapshotTable } from './deadline-lease-table';

describe('deadline-lease-table & generation-snapshot-table', () => {
  it('keeps idempotent-per-identity deadline fixed across intermediate re-arms and settles exact generation once', () => {
    vi.useFakeTimers();
    const expired: Array<[string, number]> = [];
    const leases = createDeadlineLeaseTable([
      { key: 'bg-idle', durationMs: 60_000, mode: 'idempotent-per-identity' },
      { key: 'grace', durationMs: 3_000, mode: 'sliding' },
    ]);

    expect(leases.arm('bg-idle', 's1:st-1', (id, gen) => expired.push([id, gen]))).toBe(true);
    vi.advanceTimersByTime(45_000);
    // Intermediate state update re-arming same identity must NOT extend deadline to t=105s
    expect(leases.arm('bg-idle', 's1:st-1', (id, gen) => expired.push([id, gen]))).toBe(false);
    vi.advanceTimersByTime(15_000);
    expect(expired).toEqual([['s1:st-1', 1]]);
    expect(leases.isActive('bg-idle')).toBe(false);

    // Switching to a new stream generation cancels previous deadline cleanly
    leases.arm('bg-idle', 's1:st-2', (id, gen) => expired.push([id, gen]));
    vi.advanceTimersByTime(59_000);
    leases.arm('bg-idle', 's1:st-3', (id, gen) => expired.push([id, gen]));
    vi.advanceTimersByTime(2_000);
    expect(expired).toEqual([['s1:st-1', 1]]);
    vi.advanceTimersByTime(58_000);
    expect(expired).toEqual([['s1:st-1', 1], ['s1:st-3', 3]]);
    vi.useRealTimers();
  });

  it('publishes monotonic generation-stamped snapshots without DOM CustomEvent', () => {
    const store = createGenerationSnapshotTable<string | null>(null);
    const seen: Array<[number, string | null]> = [];
    const unsub = store.subscribe((rec) => seen.push([rec.generation, rec.snapshot]));
    store.publish('acct-1');
    store.publish(null);
    unsub();
    store.publish('acct-2');
    expect(seen).toEqual([[1, 'acct-1'], [2, null]]);
  });
});
