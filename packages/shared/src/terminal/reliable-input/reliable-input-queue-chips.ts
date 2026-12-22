interface WasmChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
import { evalTerminalWasm } from '../zterm-terminal-wasm';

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

export const RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS: WasmChip<
  readonly ReliableInputCliNoReplayRow[],
  ReliableInputCliNoReplayHotInput,
  ReliableInputCliNoReplayOutput
> = {
  run(table, input): ReliableInputCliNoReplayOutput {
    return evalTerminalWasm<
      { table: readonly ReliableInputCliNoReplayRow[]; input: ReliableInputCliNoReplayHotInput },
      ReliableInputCliNoReplayOutput
    >('terminal_reliable_input_cli_no_replay', { table, input });
  },
};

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

export const RELIABLE_INPUT_POLICY_APPLICATION_CHIPS: WasmChip<
  readonly ReliableInputPolicyApplicationRow[],
  ReliableInputPolicyApplicationHotInput,
  ReliableInputPolicyApplicationOutput
> = {
  run(table, input): ReliableInputPolicyApplicationOutput {
    return evalTerminalWasm<
      { table: readonly ReliableInputPolicyApplicationRow[]; input: ReliableInputPolicyApplicationHotInput },
      ReliableInputPolicyApplicationOutput
    >('terminal_reliable_input_policy_application', { table, input });
  },
};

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

export const RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS: WasmChip<
  readonly ReliableInputPumpTransportGateRow[],
  ReliableInputPumpTransportGateHotInput,
  ReliableInputPumpTransportGateOutput
> = {
  run(table, input): ReliableInputPumpTransportGateOutput {
    return evalTerminalWasm<
      { table: readonly ReliableInputPumpTransportGateRow[]; input: ReliableInputPumpTransportGateHotInput },
      ReliableInputPumpTransportGateOutput
    >('terminal_reliable_input_pump_transport_gate', { table, input });
  },
};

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

export const RELIABLE_INPUT_ACK_ADMISSION_CHIPS: WasmChip<
  readonly ReliableInputAckAdmissionRow[],
  ReliableInputAckAdmissionHotInput,
  ReliableInputAckAdmissionOutput
> = {
  run(table, input): ReliableInputAckAdmissionOutput {
    return evalTerminalWasm<
      { table: readonly ReliableInputAckAdmissionRow[]; input: ReliableInputAckAdmissionHotInput },
      ReliableInputAckAdmissionOutput
    >('terminal_reliable_input_ack_admission', { table, input });
  },
};
