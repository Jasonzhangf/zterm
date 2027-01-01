// @policy-table
import { makeV3Chip } from '../../../shared/src/chips/v3-chip-wasm.js';
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';
import type {
  AttemptFailure,
  AttemptId,
} from '../../../shared/src/connection/traversal/types.js';
import type {
  TerminalBackendKind,
  TerminalMuxServerFrame,
} from '../../../shared/src/connection/protocol.js';
import type {
  PendingTargetRequest,
  SessionConnectionErrorCode,
  SessionConnectionState,
} from '../connection-types.js';

interface WasmCliConnectionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

const evalCliPolicy = makeV3Chip<Record<string, unknown>, Record<string, unknown>>('cli_policy_eval');

// ---------------------------------------------------------------------------
// Attempt Failure Error Mapping Table
// ---------------------------------------------------------------------------

export interface CliAttemptFailureMapping {
  readonly code: SessionConnectionErrorCode;
  readonly serverCode?: string;
}

interface CliAttemptFailureMapper<K extends AttemptFailure['kind']> {
  (failure: Extract<AttemptFailure, { kind: K }>): CliAttemptFailureMapping;
}

export type CliAttemptFailureTable = {
  readonly [K in AttemptFailure['kind']]: CliAttemptFailureMapper<K>;
};

function mapAttemptFailureViaWasm(
  req: Record<string, unknown>,
): CliAttemptFailureMapping {
  const out = evalCliPolicy({ op: 'attempt-failure-map', ...req }) as {
    code: SessionConnectionErrorCode;
    serverCode: string | null;
  };
  return (typeof out.serverCode === 'string' && { code: out.code, serverCode: out.serverCode }) || { code: out.code };
}

function mapHttpAttemptFailure(failure: Extract<AttemptFailure, { kind: 'http' }>): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'http', httpStatus: failure.status ?? null });
}

function mapSystemAttemptFailure(): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'system' });
}

function mapWsCloseAttemptFailure(failure: Extract<AttemptFailure, { kind: 'ws-close' }>): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'ws-close', wsCloseCode: failure.code });
}

function mapRtcStateAttemptFailure(): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'rtc-state' });
}

function mapRtcRejectionAttemptFailure(failure: Extract<AttemptFailure, { kind: 'rtc-rejection' }>): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({
    kind: 'rtc-rejection',
    rawCode: (typeof failure.code === 'string' && failure.code) || null,
  });
}

function mapTimeoutAttemptFailure(failure: Extract<AttemptFailure, { kind: 'timeout' }>): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'timeout', timeoutStage: failure.stage });
}

function mapProtocolAttemptFailure(): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'protocol' });
}

function mapBindingAttemptFailure(): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'binding' });
}

function mapMuxRejectionAttemptFailure(failure: Extract<AttemptFailure, { kind: 'mux-rejection' }>): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'mux-rejection', rawCode: failure.code });
}

function mapUnknownAttemptFailure(): CliAttemptFailureMapping {
  return mapAttemptFailureViaWasm({ kind: 'unknown' });
}

const RAW_CLI_ATTEMPT_FAILURE_ERROR_TABLE: CliAttemptFailureTable = {
  http: mapHttpAttemptFailure,
  system: mapSystemAttemptFailure,
  'ws-close': mapWsCloseAttemptFailure,
  'rtc-state': mapRtcStateAttemptFailure,
  'rtc-rejection': mapRtcRejectionAttemptFailure,
  timeout: mapTimeoutAttemptFailure,
  protocol: mapProtocolAttemptFailure,
  binding: mapBindingAttemptFailure,
  'mux-rejection': mapMuxRejectionAttemptFailure,
  unknown: mapUnknownAttemptFailure,
};

export const CLI_ATTEMPT_FAILURE_ERROR_TABLE: CliAttemptFailureTable = Object.freeze(
  RAW_CLI_ATTEMPT_FAILURE_ERROR_TABLE,
);

// ---------------------------------------------------------------------------
// 1. CLI Target Response Settlement (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

const SESSION_CATALOG_REQUEST_KIND_SET: ReadonlySet<PendingTargetRequest['kind']> = new Set([
  'list-sessions',
  'create-session',
  'rename-session',
  'kill-session',
]);

export type CliTargetResponseSettlementAction =
  | 'reject-server-error'
  | 'resolve-catalog-sessions'
  | 'reject-snapshot-identity-mismatch'
  | 'resolve-snapshot-result'
  | 'reject-protocol-mismatch';

export type CliTargetResponseDecisionRow = {
  readonly isServerError: boolean;
  readonly isCatalogSessions: boolean | undefined;
  readonly isSnapshotIdentityMismatch: boolean | undefined;
  readonly isValidSnapshotResult: boolean | undefined;
  readonly action: CliTargetResponseSettlementAction;
};

// @table:decisions id=cli_connection.cli_target_response_decision_table module=cli-connection object=RemoteWindowStream
export const CLI_TARGET_RESPONSE_DECISION_TABLE: readonly CliTargetResponseDecisionRow[] = Object.freeze([
  { isServerError: true, isCatalogSessions: undefined, isSnapshotIdentityMismatch: undefined, isValidSnapshotResult: undefined, action: 'reject-server-error' },
  { isServerError: false, isCatalogSessions: true, isSnapshotIdentityMismatch: undefined, isValidSnapshotResult: undefined, action: 'resolve-catalog-sessions' },
  { isServerError: false, isCatalogSessions: false, isSnapshotIdentityMismatch: true, isValidSnapshotResult: undefined, action: 'reject-snapshot-identity-mismatch' },
  { isServerError: false, isCatalogSessions: false, isSnapshotIdentityMismatch: false, isValidSnapshotResult: true, action: 'resolve-snapshot-result' },
  { isServerError: false, isCatalogSessions: false, isSnapshotIdentityMismatch: false, isValidSnapshotResult: false, action: 'reject-protocol-mismatch' },
]);

export type CliTargetServerMessage = Extract<
  TerminalMuxServerFrame,
  { type: 'mux-target-message' }
>['payload']['message'];

export interface CliTargetResponseChipInput {
  readonly requestKind: PendingTargetRequest['kind'];
  readonly expectedStableId?: string;
  readonly expectedBackend?: TerminalBackendKind;
  readonly message: CliTargetServerMessage;
}

export const CLI_TARGET_RESPONSE_COLD_SLOT = Object.freeze({
  table: CLI_TARGET_RESPONSE_DECISION_TABLE,
  catalogRequestKinds: SESSION_CATALOG_REQUEST_KIND_SET,
});

function evalTargetResponseTable(
  coldSlot: typeof CLI_TARGET_RESPONSE_COLD_SLOT,
  input: CliTargetResponseChipInput,
): CliTargetResponseSettlementAction {
  const messageType = E.get('input.message.type');
  const snapshotPayload = E.and(
    E.eq(E.get('input.requestKind'), 'snapshot'),
    E.eq(messageType, 'terminal-snapshot-result'),
  );
  const availableSnapshot = E.and(
    snapshotPayload,
    E.eq(E.get('input.message.payload.status'), 'available'),
  );
  const snapshotMismatch = E.and(
    availableSnapshot,
    E.or(
      E.ne(E.get('input.message.payload.stableId'), E.get('input.expectedStableId')),
      E.ne(E.get('input.message.payload.backend'), E.get('input.expectedBackend')),
    ),
  );
  return matchPolicyTable<CliTargetResponseSettlementAction>({
    table: coldSlot.table,
    input: { ...input, catalogRequestKinds: [...coldSlot.catalogRequestKinds] },
    factExprs: {
      isServerError: E.eq(messageType, 'error'),
      isCatalogSessions: E.and(
        E.contains(E.get('input.catalogRequestKinds'), E.get('input.requestKind')),
        E.eq(messageType, 'sessions'),
      ),
      isSnapshotIdentityMismatch: snapshotMismatch,
      isValidSnapshotResult: E.and(snapshotPayload, E.not(snapshotMismatch)),
    },
    scalarField: 'action',
  });
}

export const CLI_TARGET_RESPONSE_SETTLE_CHIPS: WasmCliConnectionChip<
  typeof CLI_TARGET_RESPONSE_COLD_SLOT,
  CliTargetResponseChipInput,
  CliTargetResponseSettlementAction
> = {
  run(coldSlot, input) {
    const useWasm = coldSlot === CLI_TARGET_RESPONSE_COLD_SLOT;
    const payload = (input.message as { payload?: { status?: string; stableId?: string; backend?: string } }).payload;
    const out = useWasm && evalCliPolicy({
      op: 'target-response-settle',
      requestKind: input.requestKind,
      messageType: input.message.type,
      snapshotStatus: payload?.status ?? null,
      expectedStableId: input.expectedStableId ?? null,
      actualStableId: payload?.stableId ?? null,
      expectedBackend: input.expectedBackend ?? null,
      actualBackend: payload?.backend ?? null,
    });
    return ((out && out.action) as CliTargetResponseSettlementAction | false) || evalTargetResponseTable(coldSlot, input);
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Mux Ready Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type CliMuxReadyAdmissionAction =
  | 'fail-unexpected-mux-ready'
  | 'fail-daemon-binding-mismatch'
  | 'confirm-and-commit-ready';

export type CliMuxReadyAdmissionRow = {
  readonly isExpectedAttemptState: boolean;
  readonly isHostIdentityMatched: boolean | undefined;
  readonly action: CliMuxReadyAdmissionAction;
};

// @table:decisions id=cli_connection_chips.cli_mux_ready_admission_table module=cli_connection_chips object=TransportMux
export const CLI_MUX_READY_ADMISSION_TABLE: readonly CliMuxReadyAdmissionRow[] = Object.freeze([
  { isExpectedAttemptState: false, isHostIdentityMatched: undefined, action: 'fail-unexpected-mux-ready' },
  { isExpectedAttemptState: true, isHostIdentityMatched: false, action: 'fail-daemon-binding-mismatch' },
  { isExpectedAttemptState: true, isHostIdentityMatched: true, action: 'confirm-and-commit-ready' },
]);

export interface CliMuxReadyAdmissionInput {
  readonly attemptId: AttemptId;
  readonly currentAttemptId: AttemptId | null;
  readonly readyCommitted: boolean;
  readonly state: SessionConnectionState;
  readonly helloSendInFlight: boolean;
  readonly expectedDaemonHostId: string;
  readonly actualDaemonHostId?: string;
}

interface FallbackActionFn<TTable, TInput, TAction> {
  (table: TTable, input: TInput): TAction;
}

function runActionOrTable<TTable, TInput, TAction extends string>(
  table: TTable,
  defaultTable: TTable,
  wasmReq: Record<string, unknown>,
  input: TInput,
  fallback: FallbackActionFn<TTable, TInput, TAction>,
): TAction {
  const out = table === defaultTable && evalCliPolicy(wasmReq);
  return ((out && out.action) as TAction | false) || fallback(table, input);
}

function evalActionTable<TAction extends string>(
  table: readonly Record<string, unknown>[],
  input: unknown,
  factExprs: Record<string, unknown>,
): TAction {
  return matchPolicyTable<TAction>({
    table,
    input,
    factExprs,
    scalarField: 'action',
  });
}

function evalMuxReadyTable(
  table: typeof CLI_MUX_READY_ADMISSION_TABLE,
  input: CliMuxReadyAdmissionInput,
): CliMuxReadyAdmissionAction {
  const isExpectedAttemptState = E.and(
    E.eq(E.get('input.currentAttemptId'), E.get('input.attemptId')),
    E.not(E.get('input.readyCommitted')),
    E.or(
      E.eq(E.get('input.state'), 'awaiting-mux-ready'),
      E.and(E.get('input.helloSendInFlight'), E.eq(E.get('input.state'), 'mux-hello')),
    ),
  );
  const isHostIdentityMatched = E.or(
    E.eq(E.get('input.actualDaemonHostId'), null),
    E.eq(E.get('input.actualDaemonHostId'), E.get('input.expectedDaemonHostId')),
  );
  return evalActionTable(table, input, { isExpectedAttemptState, isHostIdentityMatched });
}

export const CLI_MUX_READY_ADMISSION_CHIPS: WasmCliConnectionChip<
  typeof CLI_MUX_READY_ADMISSION_TABLE,
  CliMuxReadyAdmissionInput,
  CliMuxReadyAdmissionAction
> = {
  run(table, input) {
    const hasCurrent = input.currentAttemptId !== null && input.currentAttemptId !== undefined;
    return runActionOrTable(
      table,
      CLI_MUX_READY_ADMISSION_TABLE,
      {
        op: 'mux-ready-admission',
        attemptId: String(input.attemptId),
        currentAttemptId: (hasCurrent && String(input.currentAttemptId)) || null,
        readyCommitted: Boolean(input.readyCommitted),
        state: input.state,
        helloSendInFlight: Boolean(input.helloSendInFlight),
        expectedDaemonHostId: input.expectedDaemonHostId,
        actualDaemonHostId: input.actualDaemonHostId ?? null,
      },
      input,
      evalMuxReadyTable,
    );
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Channel Opened Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type CliChannelOpenedAdmissionAction =
  | 'close-unexpected-channel'
  | 'reject-identity-mismatch'
  | 'admit-opened-channel';

export type CliChannelOpenedAdmissionRow = {
  readonly hasPendingOpen: boolean;
  readonly identityMatches: boolean | undefined;
  readonly action: CliChannelOpenedAdmissionAction;
};

// @table:decisions id=cli_connection_chips.cli_channel_opened_admission_table module=cli_connection_chips object=TransportMux
export const CLI_CHANNEL_OPENED_ADMISSION_TABLE: readonly CliChannelOpenedAdmissionRow[] = Object.freeze([
  { hasPendingOpen: false, identityMatches: undefined, action: 'close-unexpected-channel' },
  { hasPendingOpen: true, identityMatches: false, action: 'reject-identity-mismatch' },
  { hasPendingOpen: true, identityMatches: true, action: 'admit-opened-channel' },
]);

export interface CliChannelOpenedAdmissionInput {
  readonly hasPendingOpen: boolean;
  readonly expectedSessionName?: string;
  readonly expectedStableId?: string;
  readonly actualSessionName: string;
  readonly actualStableId?: string;
}

function evalChannelOpenedTable(
  table: typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  input: CliChannelOpenedAdmissionInput,
): CliChannelOpenedAdmissionAction {
  const hasPendingOpen = E.get('input.hasPendingOpen');
  const identityMatches = E.and(
    hasPendingOpen,
    E.eq(E.get('input.actualStableId'), E.get('input.expectedStableId')),
    E.eq(E.get('input.actualSessionName'), E.get('input.expectedSessionName')),
  );
  return evalActionTable(table, input, { hasPendingOpen, identityMatches });
}

export const CLI_CHANNEL_OPENED_ADMISSION_CHIPS: WasmCliConnectionChip<
  typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  CliChannelOpenedAdmissionInput,
  CliChannelOpenedAdmissionAction
> = {
  run(table, input) {
    return runActionOrTable(
      table,
      CLI_CHANNEL_OPENED_ADMISSION_TABLE,
      {
        op: 'channel-opened-admission',
        hasPendingOpen: Boolean(input.hasPendingOpen),
        expectedSessionName: input.expectedSessionName ?? null,
        expectedStableId: input.expectedStableId ?? null,
        actualSessionName: input.actualSessionName,
        actualStableId: input.actualStableId ?? null,
      },
      input,
      evalChannelOpenedTable,
    );
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Mux Error Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type CliMuxErrorDispositionAction =
  | 'reject-pending-channel-open'
  | 'fail-initial-mux-attempt'
  | 'fail-ready-connection';

export type CliMuxErrorDispositionRow = {
  readonly hasPendingChannelOpen: boolean;
  readonly isConnectionReady: boolean | undefined;
  readonly action: CliMuxErrorDispositionAction;
};

// @table:decisions id=cli_connection_chips.cli_mux_error_disposition_table module=cli_connection_chips object=TransportMux
export const CLI_MUX_ERROR_DISPOSITION_TABLE: readonly CliMuxErrorDispositionRow[] = Object.freeze([
  { hasPendingChannelOpen: true, isConnectionReady: undefined, action: 'reject-pending-channel-open' },
  { hasPendingChannelOpen: false, isConnectionReady: false, action: 'fail-initial-mux-attempt' },
  { hasPendingChannelOpen: false, isConnectionReady: true, action: 'fail-ready-connection' },
]);

export interface CliMuxErrorDispositionInput {
  readonly hasPendingChannelOpenForId: boolean;
  readonly state: SessionConnectionState;
}

function evalMuxErrorTable(
  table: typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
  input: CliMuxErrorDispositionInput,
): CliMuxErrorDispositionAction {
  return evalActionTable(table, input, {
    hasPendingChannelOpen: E.get('input.hasPendingChannelOpenForId'),
    isConnectionReady: E.eq(E.get('input.state'), 'ready'),
  });
}

export const CLI_MUX_ERROR_DISPOSITION_CHIPS: WasmCliConnectionChip<
  typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
  CliMuxErrorDispositionInput,
  CliMuxErrorDispositionAction
> = {
  run(table, input) {
    return runActionOrTable(
      table,
      CLI_MUX_ERROR_DISPOSITION_TABLE,
      {
        op: 'mux-error-disposition',
        hasPendingChannelOpenForId: Boolean(input.hasPendingChannelOpenForId),
        state: input.state,
      },
      input,
      evalMuxErrorTable,
    );
  },
};
