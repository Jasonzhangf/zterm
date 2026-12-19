import { describe, expect, it } from 'vitest';
import {
  TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS,
  TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
  TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS,
  TRAVERSAL_INITIAL_CONTROL_GATE_TABLE,
  TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS,
  TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
  TRAVERSAL_RACE_FALLBACK_GATE_CHIPS,
  TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
  TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_CLOSE_TABLE,
  TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
  TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_OPEN_TABLE,
  TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS,
  TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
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
  it('compiles all 9 traversal socket CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS,
      TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS,
      TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS,
      TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS,
      TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS,
      TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS,
      TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS,
      TRAVERSAL_RACE_FALLBACK_GATE_CHIPS,
      TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS,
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

  it('routes standard messages, standby controls, race fallbacks, and initial lifecycle generation guards', () => {
    expect(
      TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS.run(TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, {
        transactionState: 'active',
        closedByClient: false,
        currentAttemptId: 7,
        requestedAttemptId: 7,
        settled: false,
        advanced: false,
        opened: true,
        requireOpened: true,
      }),
    ).toBe(true);
    expect(
      TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS.run(TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, {
        transactionState: 'active',
        closedByClient: false,
        currentAttemptId: 7,
        requestedAttemptId: 8,
        settled: false,
        advanced: false,
        opened: true,
        requireOpened: true,
      }),
    ).toBe(false);

    expect(
      TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
        isAdvanced: false,
        isSettled: false,
        closedByClient: false,
        hasRaceHello: true,
        isValidMuxReadyForStandby: true,
        requireOpenConfirmation: true,
        isProvisionalAttempt: false,
      }),
    ).toBe('promote-race-winner-and-forward');
    expect(
      TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
        isAdvanced: false,
        isSettled: false,
        closedByClient: false,
        hasRaceHello: true,
        isValidMuxReadyForStandby: false,
        requireOpenConfirmation: true,
        isProvisionalAttempt: false,
      }),
    ).toBe('fail-invalid-race-ready');
    expect(
      TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
        isAdvanced: false,
        isSettled: false,
        closedByClient: false,
        hasRaceHello: false,
        isValidMuxReadyForStandby: false,
        requireOpenConfirmation: true,
        isProvisionalAttempt: false,
      }),
    ).toBe('ignore');
    expect(
      TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
        isAdvanced: false,
        isSettled: false,
        closedByClient: false,
        hasRaceHello: false,
        isValidMuxReadyForStandby: false,
        requireOpenConfirmation: true,
        isProvisionalAttempt: true,
      }),
    ).toBe('forward');

    expect(
      TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
        op: 'race-mux-hello',
        hasStandbyHostId: true,
        hasPendingSettle: true,
        isStageOpen: false,
        closedByClient: false,
        hasStandbyRoutes: false,
      }),
    ).toBe(true);
    expect(
      TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
        op: 'probe-standby-paths',
        hasStandbyHostId: true,
        hasPendingSettle: false,
        isStageOpen: false,
        closedByClient: false,
        hasStandbyRoutes: true,
      }),
    ).toBe(false);
    expect(
      TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
        op: 'start-standby-monitor',
        hasStandbyHostId: true,
        hasPendingSettle: true,
        isStageOpen: true,
        closedByClient: false,
        hasStandbyRoutes: true,
      }),
    ).toBe(true);

    expect(
      TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
        phase: 'flush-batch',
        hasRaceHello: true,
        winnerSettled: false,
        closedByClient: false,
        hasAttempt: true,
        attemptSettled: false,
        attemptAdvanced: false,
      }),
    ).toBe('send-race-hello');
    expect(
      TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
        phase: 'confirm-timeout-fail',
        hasRaceHello: false,
        winnerSettled: false,
        closedByClient: false,
        hasAttempt: true,
        attemptSettled: false,
        attemptAdvanced: false,
      }),
    ).toBe('fail-timed-out-provisional');
    expect(
      TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
        phase: 'confirm-timeout-promote',
        hasRaceHello: false,
        winnerSettled: false,
        closedByClient: true,
        hasAttempt: true,
        attemptSettled: false,
        attemptAdvanced: false,
      }),
    ).toBe('skip');

    expect(
      TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
        eventKind: 'onopen',
        transactionState: 'active',
        closedByClient: false,
        hasCurrent: true,
        isCurrent: false,
        settled: false,
        advanced: false,
        invalidated: false,
      }),
    ).toBe('enqueue-fallback');
    expect(
      TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
        eventKind: 'onmessage',
        transactionState: 'active',
        closedByClient: false,
        hasCurrent: true,
        isCurrent: false,
        settled: false,
        advanced: false,
        invalidated: false,
      }),
    ).toBe('ignore');
    expect(
      TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
        eventKind: 'onclose',
        transactionState: 'committed',
        closedByClient: false,
        hasCurrent: true,
        isCurrent: true,
        settled: true,
        advanced: false,
        invalidated: false,
      }),
    ).toBe('settle-committed-failure');
    expect(
      TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
        eventKind: 'onpath',
        transactionState: 'active',
        closedByClient: false,
        hasCurrent: true,
        isCurrent: true,
        settled: false,
        advanced: false,
        invalidated: false,
      }),
    ).toBe('record-and-apply-path');
  });
});
