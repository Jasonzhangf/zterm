import { describe, expect, it } from 'vitest';
import {
  RELIABLE_INPUT_ACK_ADMISSION_CHIPS,
  RELIABLE_INPUT_ACK_ADMISSION_TABLE,
  RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS,
  RELIABLE_INPUT_CLI_NO_REPLAY_TABLE,
  RELIABLE_INPUT_POLICY_APPLICATION_CHIPS,
  RELIABLE_INPUT_POLICY_APPLICATION_TABLE,
  RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS,
  RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE,
  type ReliableInputAckAdmissionRow,
  type ReliableInputCliNoReplayRow,
  type ReliableInputPolicyApplicationRow,
  type ReliableInputPumpTransportGateRow,
} from './reliable-input-queue-chips';
import {
  cliNoReplayPolicy,
  createReliableInputQueue,
} from './reliable-input-queue';

describe('Wave 18A: reliable-input-queue Chip Spec 4-slot circuits', () => {
  it('enforces frozen Cold Tables and 2-stage Pure execution graphs across all 4 circuits', () => {
    expect(Object.isFrozen(RELIABLE_INPUT_CLI_NO_REPLAY_TABLE)).toBe(true);
    expect(Object.isFrozen(RELIABLE_INPUT_POLICY_APPLICATION_TABLE)).toBe(true);
    expect(Object.isFrozen(RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE)).toBe(true);
    expect(Object.isFrozen(RELIABLE_INPUT_ACK_ADMISSION_TABLE)).toBe(true);

    for (const circuit of [
      RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS,
      RELIABLE_INPUT_POLICY_APPLICATION_CHIPS,
      RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS,
      RELIABLE_INPUT_ACK_ADMISSION_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('proves Cold-Table swap flips CLI no-replay policy decision without touching Chip code', () => {
    const hotInput = {
      eventKind: 'timeout' as const,
      ackAccepted: false,
    };

    expect(
      RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS.run(
        RELIABLE_INPUT_CLI_NO_REPLAY_TABLE,
        hotInput,
      ),
    ).toEqual({
      decisionKind: 'stop-uncertain',
      failureStage: 'timeout',
    });

    const customTable: readonly ReliableInputCliNoReplayRow[] = Object.freeze(
      RELIABLE_INPUT_CLI_NO_REPLAY_TABLE.map(
        (row): ReliableInputCliNoReplayRow =>
          row.eventKind === 'timeout'
            ? {
                ...row,
                decisionKind: 'accept',
                failureStage: null,
              }
            : row,
      ),
    );

    expect(
      RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS.run(customTable, hotInput),
    ).toEqual({
      decisionKind: 'accept',
      failureStage: null,
    });
  });

  it('proves Cold-Table swap flips policy action application settlement & immediate retry plan', () => {
    const hotInput = {
      actionKind: 'retry' as const,
      safeRetryDelayMs: 0,
    };

    expect(
      RELIABLE_INPUT_POLICY_APPLICATION_CHIPS.run(
        RELIABLE_INPUT_POLICY_APPLICATION_TABLE,
        hotInput,
      ),
    ).toEqual({
      settlementMode: 'requeue-retry',
      continuePump: false,
      immediatePumpOnRetry: true,
    });

    const customTable: readonly ReliableInputPolicyApplicationRow[] = Object.freeze(
      RELIABLE_INPUT_POLICY_APPLICATION_TABLE.map(
        (row): ReliableInputPolicyApplicationRow =>
          row.actionKind === 'retry' && row.isZeroDelayRetry === true
            ? {
                ...row,
                settlementMode: 'stop-queue',
                immediatePumpOnRetry: false,
              }
            : row,
      ),
    );

    expect(
      RELIABLE_INPUT_POLICY_APPLICATION_CHIPS.run(customTable, hotInput),
    ).toEqual({
      settlementMode: 'stop-queue',
      continuePump: false,
      immediatePumpOnRetry: false,
    });
  });

  it('proves Cold-Table swap flips pump transport preflight & post-generation gate', () => {
    const hotInput = {
      queueClosed: false,
      activeItemCount: 2,
      transportClosed: false,
      transportAvailable: true,
      transportReady: true,
      transportBackpressured: true,
    };

    expect(
      RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS.run(
        RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE,
        hotInput,
      ),
    ).toEqual({
      entryAction: 'check-generation-then-gate',
      postGenAction: 'wait-backpressure',
    });

    const customTable: readonly ReliableInputPumpTransportGateRow[] = Object.freeze(
      RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE.map(
        (row): ReliableInputPumpTransportGateRow =>
          row.transportBackpressured === true
            ? {
                ...row,
                postGenAction: 'proceed-timeout-and-send',
              }
            : row,
      ),
    );

    expect(
      RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS.run(customTable, hotInput),
    ).toEqual({
      entryAction: 'check-generation-then-gate',
      postGenAction: 'proceed-timeout-and-send',
    });
  });

  it('proves Cold-Table swap flips ACK envelope & protocol integrity admission', () => {
    const hotInput = {
      hasStringSeq: true,
      sentItemFound: true,
      contextMatched: true,
      payloadVersionIsV1: true,
      payloadAcceptedIsBoolean: true,
      payloadBytesIsNonNegativeSafeInt: true,
      payloadAccepted: true,
      payloadBytes: 4,
      sentItemBytes: 8,
    };

    expect(
      RELIABLE_INPUT_ACK_ADMISSION_CHIPS.run(
        RELIABLE_INPUT_ACK_ADMISSION_TABLE,
        hotInput,
      ),
    ).toEqual({
      ackAction: 'apply-bytes-mismatch',
      fixedReason: 'bytes-mismatch',
    });

    const customTable: readonly ReliableInputAckAdmissionRow[] = Object.freeze(
      RELIABLE_INPUT_ACK_ADMISSION_TABLE.map(
        (row): ReliableInputAckAdmissionRow =>
          row.acceptedBytesMismatch === true
            ? {
                ...row,
                ackAction: 'apply-ack-policy',
                fixedReason: null,
              }
            : row,
      ),
    );

    expect(
      RELIABLE_INPUT_ACK_ADMISSION_CHIPS.run(customTable, hotInput),
    ).toEqual({
      ackAction: 'apply-ack-policy',
      fixedReason: null,
    });
  });

  it('integrates cleanly with cliNoReplayPolicy and createReliableInputQueue end-to-end', () => {
    const sentSeqs: string[] = [];
    const settledOutcomes: string[] = [];
    const queue = createReliableInputQueue({
      connectionId: 'conn-wave18',
      policy: cliNoReplayPolicy,
      readTransport: () => ({
        available: true,
        ready: true,
        backpressured: false,
        channel: 'webrtc',
        generation: 'gen-1',
        closed: false,
      }),
      send: (item) => {
        sentSeqs.push(item.seq);
      },
      onSettled: (settlement) => {
        settledOutcomes.push(settlement.outcome);
      },
    });

    const enq = queue.enqueueText('ls\n');
    expect(enq.enqueued).toBe(1);
    expect(sentSeqs).toHaveLength(1);

    const ackResult = queue.handleAck(
      {
        version: 1,
        seq: sentSeqs[0]!,
        accepted: true,
        bytes: 3,
      },
      {
        channel: 'webrtc',
        generation: 'gen-1',
      },
    );
    expect(ackResult).toEqual({
      kind: 'settled',
      reason: 'accepted',
    });
    expect(settledOutcomes).toEqual(['accepted']);
    queue.close();
  });
});
