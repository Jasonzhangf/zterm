import { describe, expect, it } from 'vitest';
import { applyFrozenKeyOrder } from './frozen-list-order';
import { computeServerProbabilityScore } from '../pages/connections-page-helpers';
import type { Host } from './types';

function makeHost(id: string, overrides: Partial<Host> = {}): Host {
  return {
    id,
    name: id,
    bridgeHost: `192.168.0.${id.charCodeAt(0) % 200}`,
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'key',
    createdAt: 1000,
    ...overrides,
  } as Host;
}

describe('frozen-list-order', () => {
  it('sorts once on initial entry and keeps existing order across score changes', () => {
    const initial = [
      { id: 'a', score: 10 },
      { id: 'b', score: 30 },
      { id: 'c', score: 20 },
    ];
    const compare = (l: { score: number }, r: { score: number }) => r.score - l.score;

    const first = applyFrozenKeyOrder(initial, (x) => x.id, compare, []);
    expect(first.ordered.map((x) => x.id)).toEqual(['b', 'c', 'a']);

    // Mutate scores dramatically (e.g. user tapped 'a' 100 times): order must stay frozen!
    const updated = [
      { id: 'a', score: 999 },
      { id: 'b', score: 1 },
      { id: 'c', score: 500 },
    ];
    const second = applyFrozenKeyOrder(updated, (x) => x.id, compare, first.nextKeys);
    expect(second.ordered.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    // Values are fresh even though positions are frozen
    expect(second.ordered.find((x) => x.id === 'a')?.score).toBe(999);

    // Newly discovered items append at the end sorted among themselves without moving existing items
    const withNew = [...updated, { id: 'd', score: 5 }, { id: 'e', score: 5000 }];
    const third = applyFrozenKeyOrder(withNew, (x) => x.id, compare, second.nextKeys);
    expect(third.ordered.map((x) => x.id)).toEqual(['b', 'c', 'a', 'e', 'd']);
  });

  it('uses smoothed frequency + recency decay in computeServerProbabilityScore', () => {
    const now = 1_700_000_000_000;
    const hostA = makeHost('a');
    const hostB = makeHost('b');
    const score1 = computeServerProbabilityScore(hostA, { count: 1, lastUsedAt: now }, now);
    const score10 = computeServerProbabilityScore(hostB, { count: 10, lastUsedAt: now }, now);
    const score100 = computeServerProbabilityScore(hostB, { count: 100, lastUsedAt: now }, now);
    expect(score10).toBeGreaterThan(score1);
    expect(score100).toBeGreaterThan(score10);
    // Logarithmic smoothing: 10->100 gain is smaller than 10x linear jump
    expect(score100 - score10).toBeLessThan(200);
  });
});
