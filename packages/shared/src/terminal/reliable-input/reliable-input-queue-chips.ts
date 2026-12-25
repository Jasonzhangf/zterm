import { RELIABLE_INPUT_CLI_NO_REPLAY_TABLE, RELIABLE_INPUT_POLICY_APPLICATION_TABLE, RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE, RELIABLE_INPUT_ACK_ADMISSION_TABLE } from './reliable-input-queue-chips.tables.generated';
// @policy-table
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


export interface ReliableInputPolicyApplicationHotInput {
  readonly actionKind: ReliableInputActionKind;
  readonly safeRetryDelayMs: number;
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


export interface ReliableInputPumpTransportGateHotInput {
  readonly queueClosed: boolean;
  readonly activeItemCount: number;
  readonly transportClosed: boolean;
  readonly transportAvailable: boolean;
  readonly transportReady: boolean;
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

export { RELIABLE_INPUT_CLI_NO_REPLAY_TABLE, RELIABLE_INPUT_POLICY_APPLICATION_TABLE, RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE, RELIABLE_INPUT_ACK_ADMISSION_TABLE };
