import { describe, expect, it } from 'vitest';
import {
  TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS,
  TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
  TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_CLOSE_TABLE,
  TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_OPEN_TABLE,
} from './traversal-socket-chips';
import type { TraversalPlanCandidate } from './types';

function makeCandidate(
  id: string,
  kind: 'ws' | 'rtc',
  path: TraversalPlanCandidate['path'],
  url: string,
): TraversalPlanCandidate {
  return {
    id,
    kind,
    path,
    endpoint: url,
    url,
    label: id,
  } as TraversalPlanCandidate;
}

describe('Wave 8D @zterm/shared traversal socket compile-time CompositeChip circuits', () => {
  it('compiles all 4 traversal socket CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS,
      TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS,
      TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS,
      TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS,
    ];

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
    }
  });

  it('plans tier-scoped vs standby-monitored candidate batches and terminal empty actions', () => {
    const directA = makeCandidate('c1', 'ws', 'direct', 'ws://192.168.1.2:7681');
    const directB = makeCandidate('c2', 'ws', 'direct', 'ws://192.168.1.3:7681');
    const relayRtc = makeCandidate('c3', 'rtc', 'relay-p2p', 'wss://relay.example/ws/client');

    expect(
      TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS.run(TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE, {
        selected: null,
        diagnostics: [],
        remainingCandidates: [],
        hasStandbyHostId: false,
        boundInitial: true,
      }),
    ).toEqual({ action: 'emit-initial-terminal', batch: [] });

    const tierPlan = TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS.run(TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE, {
      selected: directA,
      diagnostics: [
        { candidateId: 'c1', path: 'direct', endpoint: directA.endpoint, selectable: true, tierCost: 1 },
        { candidateId: 'c2', path: 'direct', endpoint: directB.endpoint, selectable: true, tierCost: 1 },
        { candidateId: 'c3', path: 'relay-p2p', endpoint: relayRtc.endpoint, selectable: true, tierCost: 3 },
      ],
      remainingCandidates: [directA, directB, relayRtc],
      hasStandbyHostId: false,
      boundInitial: false,
    });
    expect(tierPlan.action).toBe('connect-standard-batch');
    expect(tierPlan.batch.map((item) => item.id)).toEqual(['c1', 'c2']);
  });

  it('routes standard open, standard close, and unauthenticated direct-ws to RTC initial fallback', () => {
    expect(
      TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_OPEN_TABLE, {
        isAdvanced: false,
        closedByClient: false,
        hasRaceHello: false,
        requireOpenConfirmation: true,
        hasPendingSettle: true,
      }),
    ).toBe('enqueue-opened-fallback');

    expect(
      TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_CLOSE_TABLE, {
        isAdvanced: true,
        isSettled: false,
        closedByClient: false,
        autoReconnect: true,
      }),
    ).toBe('ignore-superseded-close');

    expect(
      TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_CLOSE_TABLE, {
        isAdvanced: false,
        isSettled: true,
        closedByClient: false,
        autoReconnect: true,
      }),
    ).toBe('record-disconnect-and-reconnect');

    expect(
      TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS.run(TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE, {
        candidateKind: 'ws',
        candidateUrl: 'ws://127.0.0.1:7681/ws',
        failureAction: 'terminate',
        failureCategory: 'auth',
        hasRtcCandidateInPlan: true,
      }),
    ).toEqual({
      action: 'advance-past-unauthenticated-direct-ws',
      recordAuthFailure: true,
    });

    expect(
      TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS.run(TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE, {
        candidateKind: 'ws',
        candidateUrl: 'ws://127.0.0.1:7681/ws?token=secret',
        failureAction: 'terminate',
        failureCategory: 'auth',
        hasRtcCandidateInPlan: true,
      }),
    ).toEqual({
      action: 'terminate-initial-transaction',
      recordAuthFailure: true,
    });
  });
});
