import { bindTypedChips, chip, type CompositeChip } from '../../fsm/chips';
import { decideRow } from '../../fsm/table-engine';

// ---------------------------------------------------------------------------
// 1. Reliable Input CLI No-Replay Policy Decision Circuit
//    Chip Spec §2.1 Cold Slot = readonly ReliableInputCliNoReplayRow[]
// ---------------------------------------------------------------------------

export type ReliableInputPolicyEventKind =
  | 'ack'
  | 'timeout'
  | 'generation-change'
  | 'send-error'
  | 'protocol-error';

export type ReliableInputCliNoReplayFailureStage =
  | 'nack'
  | 'timeout'
  | 'generation'
  | 'send'
  | 'protocol';

export interface ReliableInputCliNoReplayRow {
  readonly eventKind: ReliableInputPolicyEventKind;
  readonly ackAccepted: boolean | undefined;
  readonly decisionKind: 'accept' | 'stop-uncertain';
  readonly failureStage: ReliableInputCliNoReplayFailureStage | null;
}

// @table:decisions module=reliable_input_queue_chips object=ReliableInputCliNoReplayPolicy
export const RELIABLE_INPUT_CLI_NO_REPLAY_TABLE: readonly ReliableInputCliNoReplayRow[] =
  Object.freeze([
    {
      eventKind: 'ack',
      ackAccepted: true,
      decisionKind: 'accept',
      failureStage: null,
    },
    {
      eventKind: 'ack',
      ackAccepted: false,
      decisionKind: 'stop-uncertain',
      failureStage: 'nack',
    },
    {
      eventKind: 'timeout',
      ackAccepted: undefined,
      decisionKind: 'stop-uncertain',
      failureStage: 'timeout',
    },
    {
      eventKind: 'generation-change',
      ackAccepted: undefined,
      decisionKind: 'stop-uncertain',
      failureStage: 'generation',
    },
    {
      eventKind: 'send-error',
      ackAccepted: undefined,
      decisionKind: 'stop-uncertain',
      failureStage: 'send',
    },
    {
      eventKind: 'protocol-error',
      ackAccepted: undefined,
      decisionKind: 'stop-uncertain',
      failureStage: 'protocol',
    },
  ]);

export interface ReliableInputCliNoReplayHotInput {
  readonly eventKind: ReliableInputPolicyEventKind;
  readonly ackAccepted: boolean;
}

export interface ReliableInputCliNoReplayOutput {
  readonly decisionKind: 'accept' | 'stop-uncertain';
  readonly failureStage: ReliableInputCliNoReplayFailureStage | null;
}

export const RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS: CompositeChip<
  readonly ReliableInputCliNoReplayRow[],
  ReliableInputCliNoReplayHotInput,
  ReliableInputCliNoReplayOutput
> = bindTypedChips(
  'reliable_input.cli_no_replay_policy.chips',
  'reliable_input_policy_event_facts',
  'reliable_input_cli_no_replay_decision',
  [
    chip<
      readonly ReliableInputCliNoReplayRow[],
      ReliableInputCliNoReplayHotInput,
      ReliableInputCliNoReplayHotInput
    >(
      'classify_cli_no_replay_event_facts',
      'reliable_input_policy_event_facts',
      'classified_cli_no_replay_event_facts',
      'Pure',
      (_table, input) => ({
        eventKind: input.eventKind,
        ackAccepted: input.ackAccepted,
      }),
    ),
    chip<
      readonly ReliableInputCliNoReplayRow[],
      ReliableInputCliNoReplayHotInput,
      ReliableInputCliNoReplayOutput
    >(
      'decide_cli_no_replay_action',
      'classified_cli_no_replay_event_facts',
      'reliable_input_cli_no_replay_decision',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.eventKind === facts.eventKind
            && (
              candidate.ackAccepted === undefined
              || candidate.ackAccepted === facts.ackAccepted
            ),
        );
        return {
          decisionKind: row.decisionKind,
          failureStage: row.failureStage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Reliable Input Policy Action Application & Retry Scheduling Circuit
//    Chip Spec §2.1 Cold Slot = readonly ReliableInputPolicyApplicationRow[]
// ---------------------------------------------------------------------------

export type ReliableInputActionKind = 'accept' | 'retry' | 'drop' | 'stop';

export type ReliableInputSettlementMode =
  | 'settle-accepted'
  | 'requeue-retry'
  | 'settle-drop'
  | 'stop-queue';

export interface ReliableInputPolicyApplicationRow {
  readonly actionKind: ReliableInputActionKind;
  readonly isZeroDelayRetry: boolean | undefined;
  readonly settlementMode: ReliableInputSettlementMode;
  readonly continuePump: boolean;
  readonly immediatePumpOnRetry: boolean;
}

// @table:decisions module=reliable_input_queue_chips object=ReliableInputPolicyActionApplication
export const RELIABLE_INPUT_POLICY_APPLICATION_TABLE: readonly ReliableInputPolicyApplicationRow[] =
  Object.freeze([
    {
      actionKind: 'accept',
      isZeroDelayRetry: undefined,
      settlementMode: 'settle-accepted',
      continuePump: true,
      immediatePumpOnRetry: false,
    },
    {
      actionKind: 'retry',
      isZeroDelayRetry: true,
      settlementMode: 'requeue-retry',
      continuePump: false,
      immediatePumpOnRetry: true,
    },
    {
      actionKind: 'retry',
      isZeroDelayRetry: false,
      settlementMode: 'requeue-retry',
      continuePump: false,
      immediatePumpOnRetry: false,
    },
    {
      actionKind: 'drop',
      isZeroDelayRetry: undefined,
      settlementMode: 'settle-drop',
      continuePump: true,
      immediatePumpOnRetry: false,
    },
    {
      actionKind: 'stop',
      isZeroDelayRetry: undefined,
      settlementMode: 'stop-queue',
      continuePump: false,
      immediatePumpOnRetry: false,
    },
  ]);

export interface ReliableInputPolicyApplicationHotInput {
  readonly actionKind: ReliableInputActionKind;
  readonly safeRetryDelayMs: number;
}

interface ClassifiedPolicyApplicationFacts {
  readonly actionKind: ReliableInputActionKind;
  readonly isZeroDelayRetry: boolean;
}

export interface ReliableInputPolicyApplicationOutput {
  readonly settlementMode: ReliableInputSettlementMode;
  readonly continuePump: boolean;
  readonly immediatePumpOnRetry: boolean;
}

export const RELIABLE_INPUT_POLICY_APPLICATION_CHIPS: CompositeChip<
  readonly ReliableInputPolicyApplicationRow[],
  ReliableInputPolicyApplicationHotInput,
  ReliableInputPolicyApplicationOutput
> = bindTypedChips(
  'reliable_input.policy_application.chips',
  'reliable_input_policy_action_facts',
  'reliable_input_policy_application_plan',
  [
    chip<
      readonly ReliableInputPolicyApplicationRow[],
      ReliableInputPolicyApplicationHotInput,
      ClassifiedPolicyApplicationFacts
    >(
      'classify_reliable_input_policy_action_facts',
      'reliable_input_policy_action_facts',
      'classified_reliable_input_policy_action_facts',
      'Pure',
      (_table, input) => ({
        actionKind: input.actionKind,
        isZeroDelayRetry: input.safeRetryDelayMs === 0,
      }),
    ),
    chip<
      readonly ReliableInputPolicyApplicationRow[],
      ClassifiedPolicyApplicationFacts,
      ReliableInputPolicyApplicationOutput
    >(
      'decide_reliable_input_policy_application',
      'classified_reliable_input_policy_action_facts',
      'reliable_input_policy_application_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.actionKind === facts.actionKind
            && (
              candidate.isZeroDelayRetry === undefined
              || candidate.isZeroDelayRetry === facts.isZeroDelayRetry
            ),
        );
        return {
          settlementMode: row.settlementMode,
          continuePump: row.continuePump,
          immediatePumpOnRetry: row.immediatePumpOnRetry,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Reliable Input Pump Transport Preflight & Post-Generation Gate Circuit
//    Chip Spec §2.1 Cold Slot = readonly ReliableInputPumpTransportGateRow[]
// ---------------------------------------------------------------------------

export type ReliableInputPumpEntryAction =
  | 'noop-closed'
  | 'emit-idle'
  | 'close-remaining'
  | 'check-generation-then-gate';

export type ReliableInputPumpPostGenAction =
  | 'none'
  | 'wait-transport-unavailable'
  | 'wait-backpressure'
  | 'proceed-timeout-and-send';

export interface ReliableInputPumpTransportGateRow {
  readonly queueClosed: boolean;
  readonly hasActiveItems: boolean | undefined;
  readonly transportClosed: boolean | undefined;
  readonly transportReadyAndAvailable: boolean | undefined;
  readonly transportBackpressured: boolean | undefined;
  readonly entryAction: ReliableInputPumpEntryAction;
  readonly postGenAction: ReliableInputPumpPostGenAction;
}

// @table:decisions module=reliable_input_queue_chips object=ReliableInputPumpTransportGate
export const RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE: readonly ReliableInputPumpTransportGateRow[] =
  Object.freeze([
    {
      queueClosed: true,
      hasActiveItems: undefined,
      transportClosed: undefined,
      transportReadyAndAvailable: undefined,
      transportBackpressured: undefined,
      entryAction: 'noop-closed',
      postGenAction: 'none',
    },
    {
      queueClosed: false,
      hasActiveItems: false,
      transportClosed: undefined,
      transportReadyAndAvailable: undefined,
      transportBackpressured: undefined,
      entryAction: 'emit-idle',
      postGenAction: 'none',
    },
    {
      queueClosed: false,
      hasActiveItems: true,
      transportClosed: true,
      transportReadyAndAvailable: undefined,
      transportBackpressured: undefined,
      entryAction: 'close-remaining',
      postGenAction: 'none',
    },
    {
      queueClosed: false,
      hasActiveItems: true,
      transportClosed: false,
      transportReadyAndAvailable: false,
      transportBackpressured: undefined,
      entryAction: 'check-generation-then-gate',
      postGenAction: 'wait-transport-unavailable',
    },
    {
      queueClosed: false,
      hasActiveItems: true,
      transportClosed: false,
      transportReadyAndAvailable: true,
      transportBackpressured: true,
      entryAction: 'check-generation-then-gate',
      postGenAction: 'wait-backpressure',
    },
    {
      queueClosed: false,
      hasActiveItems: true,
      transportClosed: false,
      transportReadyAndAvailable: true,
      transportBackpressured: false,
      entryAction: 'check-generation-then-gate',
      postGenAction: 'proceed-timeout-and-send',
    },
  ]);

export interface ReliableInputPumpTransportGateHotInput {
  readonly queueClosed: boolean;
  readonly activeItemCount: number;
  readonly transportClosed: boolean;
  readonly transportAvailable: boolean;
  readonly transportReady: boolean;
  readonly transportBackpressured: boolean;
}

interface ClassifiedPumpTransportGateFacts {
  readonly queueClosed: boolean;
  readonly hasActiveItems: boolean;
  readonly transportClosed: boolean;
  readonly transportReadyAndAvailable: boolean;
  readonly transportBackpressured: boolean;
}

export interface ReliableInputPumpTransportGateOutput {
  readonly entryAction: ReliableInputPumpEntryAction;
  readonly postGenAction: ReliableInputPumpPostGenAction;
}

export const RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS: CompositeChip<
  readonly ReliableInputPumpTransportGateRow[],
  ReliableInputPumpTransportGateHotInput,
  ReliableInputPumpTransportGateOutput
> = bindTypedChips(
  'reliable_input.pump_transport_gate.chips',
  'reliable_input_pump_transport_facts',
  'reliable_input_pump_transport_plan',
  [
    chip<
      readonly ReliableInputPumpTransportGateRow[],
      ReliableInputPumpTransportGateHotInput,
      ClassifiedPumpTransportGateFacts
    >(
      'classify_pump_transport_gate_facts',
      'reliable_input_pump_transport_facts',
      'classified_pump_transport_gate_facts',
      'Pure',
      (_table, input) => ({
        queueClosed: input.queueClosed,
        hasActiveItems: input.activeItemCount > 0,
        transportClosed: input.transportClosed,
        transportReadyAndAvailable:
          input.transportAvailable && input.transportReady,
        transportBackpressured: input.transportBackpressured,
      }),
    ),
    chip<
      readonly ReliableInputPumpTransportGateRow[],
      ClassifiedPumpTransportGateFacts,
      ReliableInputPumpTransportGateOutput
    >(
      'decide_pump_transport_gate_action',
      'classified_pump_transport_gate_facts',
      'reliable_input_pump_transport_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.queueClosed === facts.queueClosed
            && (
              candidate.hasActiveItems === undefined
              || candidate.hasActiveItems === facts.hasActiveItems
            )
            && (
              candidate.transportClosed === undefined
              || candidate.transportClosed === facts.transportClosed
            )
            && (
              candidate.transportReadyAndAvailable === undefined
              || candidate.transportReadyAndAvailable
                === facts.transportReadyAndAvailable
            )
            && (
              candidate.transportBackpressured === undefined
              || candidate.transportBackpressured
                === facts.transportBackpressured
            ),
        );
        return {
          entryAction: row.entryAction,
          postGenAction: row.postGenAction,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Reliable Input ACK Envelope & Protocol Integrity Admission Circuit
//    Chip Spec §2.1 Cold Slot = readonly ReliableInputAckAdmissionRow[]
// ---------------------------------------------------------------------------

export type ReliableInputAckAction =
  | 'ignore-invalid-payload'
  | 'ignore-unknown-seq'
  | 'ignore-stale-context'
  | 'apply-protocol-conflict'
  | 'apply-bytes-mismatch'
  | 'apply-ack-policy';

export interface ReliableInputAckAdmissionRow {
  readonly hasStringSeq: boolean;
  readonly sentItemFound: boolean | undefined;
  readonly contextMatched: boolean | undefined;
  readonly protocolEnvelopeValid: boolean | undefined;
  readonly acceptedBytesMismatch: boolean | undefined;
  readonly ackAction: ReliableInputAckAction;
  readonly fixedReason: string | null;
}

// @table:decisions module=reliable_input_queue_chips object=ReliableInputAckAdmissionPolicy
export const RELIABLE_INPUT_ACK_ADMISSION_TABLE: readonly ReliableInputAckAdmissionRow[] =
  Object.freeze([
    {
      hasStringSeq: false,
      sentItemFound: undefined,
      contextMatched: undefined,
      protocolEnvelopeValid: undefined,
      acceptedBytesMismatch: undefined,
      ackAction: 'ignore-invalid-payload',
      fixedReason: 'invalid-payload',
    },
    {
      hasStringSeq: true,
      sentItemFound: false,
      contextMatched: undefined,
      protocolEnvelopeValid: undefined,
      acceptedBytesMismatch: undefined,
      ackAction: 'ignore-unknown-seq',
      fixedReason: 'unknown-seq',
    },
    {
      hasStringSeq: true,
      sentItemFound: true,
      contextMatched: false,
      protocolEnvelopeValid: undefined,
      acceptedBytesMismatch: undefined,
      ackAction: 'ignore-stale-context',
      fixedReason: 'stale-context',
    },
    {
      hasStringSeq: true,
      sentItemFound: true,
      contextMatched: true,
      protocolEnvelopeValid: false,
      acceptedBytesMismatch: undefined,
      ackAction: 'apply-protocol-conflict',
      fixedReason: 'protocol-error',
    },
    {
      hasStringSeq: true,
      sentItemFound: true,
      contextMatched: true,
      protocolEnvelopeValid: true,
      acceptedBytesMismatch: true,
      ackAction: 'apply-bytes-mismatch',
      fixedReason: 'bytes-mismatch',
    },
    {
      hasStringSeq: true,
      sentItemFound: true,
      contextMatched: true,
      protocolEnvelopeValid: true,
      acceptedBytesMismatch: false,
      ackAction: 'apply-ack-policy',
      fixedReason: null,
    },
  ]);

export interface ReliableInputAckAdmissionHotInput {
  readonly hasStringSeq: boolean;
  readonly sentItemFound: boolean;
  readonly contextMatched: boolean;
  readonly payloadVersionIsV1: boolean;
  readonly payloadAcceptedIsBoolean: boolean;
  readonly payloadBytesIsNonNegativeSafeInt: boolean;
  readonly payloadAccepted: boolean;
  readonly payloadBytes: number;
  readonly sentItemBytes: number;
}

interface ClassifiedAckAdmissionFacts {
  readonly hasStringSeq: boolean;
  readonly sentItemFound: boolean;
  readonly contextMatched: boolean;
  readonly protocolEnvelopeValid: boolean;
  readonly acceptedBytesMismatch: boolean;
}

export interface ReliableInputAckAdmissionOutput {
  readonly ackAction: ReliableInputAckAction;
  readonly fixedReason: string | null;
}

export const RELIABLE_INPUT_ACK_ADMISSION_CHIPS: CompositeChip<
  readonly ReliableInputAckAdmissionRow[],
  ReliableInputAckAdmissionHotInput,
  ReliableInputAckAdmissionOutput
> = bindTypedChips(
  'reliable_input.ack_admission.chips',
  'reliable_input_ack_facts',
  'reliable_input_ack_admission_plan',
  [
    chip<
      readonly ReliableInputAckAdmissionRow[],
      ReliableInputAckAdmissionHotInput,
      ClassifiedAckAdmissionFacts
    >(
      'classify_reliable_input_ack_facts',
      'reliable_input_ack_facts',
      'classified_reliable_input_ack_facts',
      'Pure',
      (_table, input) => ({
        hasStringSeq: input.hasStringSeq,
        sentItemFound: input.sentItemFound,
        contextMatched: input.contextMatched,
        protocolEnvelopeValid:
          input.payloadVersionIsV1
          && input.payloadAcceptedIsBoolean
          && input.payloadBytesIsNonNegativeSafeInt,
        acceptedBytesMismatch:
          input.payloadAccepted && input.payloadBytes !== input.sentItemBytes,
      }),
    ),
    chip<
      readonly ReliableInputAckAdmissionRow[],
      ClassifiedAckAdmissionFacts,
      ReliableInputAckAdmissionOutput
    >(
      'decide_reliable_input_ack_admission',
      'classified_reliable_input_ack_facts',
      'reliable_input_ack_admission_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasStringSeq === facts.hasStringSeq
            && (
              candidate.sentItemFound === undefined
              || candidate.sentItemFound === facts.sentItemFound
            )
            && (
              candidate.contextMatched === undefined
              || candidate.contextMatched === facts.contextMatched
            )
            && (
              candidate.protocolEnvelopeValid === undefined
              || candidate.protocolEnvelopeValid === facts.protocolEnvelopeValid
            )
            && (
              candidate.acceptedBytesMismatch === undefined
              || candidate.acceptedBytesMismatch === facts.acceptedBytesMismatch
            ),
        );
        return {
          ackAction: row.ackAction,
          fixedReason: row.fixedReason,
        };
      },
    ),
  ],
);
