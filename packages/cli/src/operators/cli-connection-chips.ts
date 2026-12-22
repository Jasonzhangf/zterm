// @policy-table
import { evalNetworkWasm } from '../../../shared/src/remote-window/zterm-network-wasm.js';

interface WasmCliConnectionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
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

// ---------------------------------------------------------------------------
// Attempt Failure Error Mapping Table
// ---------------------------------------------------------------------------

export interface CliAttemptFailureMapping {
  readonly code: SessionConnectionErrorCode;
  readonly serverCode?: string;
}

export type CliAttemptFailureTable = {
  readonly [K in AttemptFailure['kind']]: (
    failure: Extract<AttemptFailure, { kind: K }>,
  ) => CliAttemptFailureMapping;
};

const RAW_CLI_ATTEMPT_FAILURE_ERROR_TABLE: CliAttemptFailureTable = {
  http: (failure) => ({
    code:
      failure.status === 401 || failure.status === 403
        ? 'auth_failed'
        : failure.status === undefined
          ? 'unknown_failure'
          : 'service_error',
  }),
  system: () => ({ code: 'socket_error' }),
  'ws-close': (failure) => ({
    code: failure.code === 4001 ? 'auth_failed' : 'socket_closed',
  }),
  'rtc-state': () => ({ code: 'socket_error' }),
  'rtc-rejection': (failure) => ({
    code: 'service_error',
    serverCode: typeof failure.code === 'string' ? failure.code : undefined,
  }),
  timeout: (failure) => ({
    code: failure.stage === 'mux' ? 'handshake_timeout' : 'timeout',
  }),
  protocol: () => ({ code: 'protocol_error' }),
  binding: () => ({ code: 'identity_mismatch' }),
  'mux-rejection': (failure) => ({
    code: 'service_error',
    serverCode: failure.code,
  }),
  unknown: () => ({ code: 'unknown_failure' }),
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

// @table:decisions module=cli-connection object=CliTargetResponsePolicy
export const CLI_TARGET_RESPONSE_DECISION_TABLE: readonly CliTargetResponseDecisionRow[] = Object.freeze([
  {
    isServerError: true,
    isCatalogSessions: undefined,
    isSnapshotIdentityMismatch: undefined,
    isValidSnapshotResult: undefined,
    action: 'reject-server-error',
  },
  {
    isServerError: false,
    isCatalogSessions: true,
    isSnapshotIdentityMismatch: undefined,
    isValidSnapshotResult: undefined,
    action: 'resolve-catalog-sessions',
  },
  {
    isServerError: false,
    isCatalogSessions: false,
    isSnapshotIdentityMismatch: true,
    isValidSnapshotResult: undefined,
    action: 'reject-snapshot-identity-mismatch',
  },
  {
    isServerError: false,
    isCatalogSessions: false,
    isSnapshotIdentityMismatch: false,
    isValidSnapshotResult: true,
    action: 'resolve-snapshot-result',
  },
  {
    isServerError: false,
    isCatalogSessions: false,
    isSnapshotIdentityMismatch: false,
    isValidSnapshotResult: false,
    action: 'reject-protocol-mismatch',
  },]);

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

export const CLI_TARGET_RESPONSE_SETTLE_CHIPS: WasmCliConnectionChip<
  typeof CLI_TARGET_RESPONSE_COLD_SLOT,
  CliTargetResponseChipInput,
  CliTargetResponseSettlementAction
> = {
  run(coldSlot, input) {
    return evalNetworkWasm<
      {
        table: readonly CliTargetResponseDecisionRow[];
        catalogRequestKinds: readonly string[];
        input: CliTargetResponseChipInput;
      },
      CliTargetResponseSettlementAction
    >('cli_connection_target_response_settle', {
      table: coldSlot.table,
      catalogRequestKinds: [...coldSlot.catalogRequestKinds],
      input,
    });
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

// @table:decisions module=cli_connection_chips object=CliMuxReadyAdmission
export const CLI_MUX_READY_ADMISSION_TABLE: readonly CliMuxReadyAdmissionRow[] = Object.freeze([
  {
    isExpectedAttemptState: false,
    isHostIdentityMatched: undefined,
    action: 'fail-unexpected-mux-ready',
  },
  {
    isExpectedAttemptState: true,
    isHostIdentityMatched: false,
    action: 'fail-daemon-binding-mismatch',
  },
  {
    isExpectedAttemptState: true,
    isHostIdentityMatched: true,
    action: 'confirm-and-commit-ready',
  },]);

export interface CliMuxReadyAdmissionInput {
  readonly attemptId: AttemptId;
  readonly currentAttemptId: AttemptId | null;
  readonly readyCommitted: boolean;
  readonly state: SessionConnectionState;
  readonly helloSendInFlight: boolean;
  readonly expectedDaemonHostId: string;
  readonly actualDaemonHostId?: string;
}

export const CLI_MUX_READY_ADMISSION_CHIPS: WasmCliConnectionChip<
  typeof CLI_MUX_READY_ADMISSION_TABLE,
  CliMuxReadyAdmissionInput,
  CliMuxReadyAdmissionAction
> = {
  run(table, input) {
    return evalNetworkWasm<
      { table: readonly CliMuxReadyAdmissionRow[]; input: CliMuxReadyAdmissionInput },
      CliMuxReadyAdmissionAction
    >('cli_connection_mux_ready_admission', { table, input });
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

// @table:decisions module=cli_connection_chips object=CliChannelOpenedAdmission
export const CLI_CHANNEL_OPENED_ADMISSION_TABLE: readonly CliChannelOpenedAdmissionRow[] = Object.freeze([
  {
    hasPendingOpen: false,
    identityMatches: undefined,
    action: 'close-unexpected-channel',
  },
  {
    hasPendingOpen: true,
    identityMatches: false,
    action: 'reject-identity-mismatch',
  },
  {
    hasPendingOpen: true,
    identityMatches: true,
    action: 'admit-opened-channel',
  },]);

export interface CliChannelOpenedAdmissionInput {
  readonly hasPendingOpen: boolean;
  readonly expectedSessionName?: string;
  readonly expectedStableId?: string;
  readonly actualSessionName: string;
  readonly actualStableId?: string;
}

export const CLI_CHANNEL_OPENED_ADMISSION_CHIPS: WasmCliConnectionChip<
  typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  CliChannelOpenedAdmissionInput,
  CliChannelOpenedAdmissionAction
> = {
  run(table, input) {
    return evalNetworkWasm<
      { table: readonly CliChannelOpenedAdmissionRow[]; input: CliChannelOpenedAdmissionInput },
      CliChannelOpenedAdmissionAction
    >('cli_connection_channel_opened_admission', { table, input });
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

// @table:decisions module=cli_connection_chips object=CliMuxErrorDisposition
export const CLI_MUX_ERROR_DISPOSITION_TABLE: readonly CliMuxErrorDispositionRow[] = Object.freeze([
  {
    hasPendingChannelOpen: true,
    isConnectionReady: undefined,
    action: 'reject-pending-channel-open',
  },
  {
    hasPendingChannelOpen: false,
    isConnectionReady: false,
    action: 'fail-initial-mux-attempt',
  },
  {
    hasPendingChannelOpen: false,
    isConnectionReady: true,
    action: 'fail-ready-connection',
  },]);

export interface CliMuxErrorDispositionInput {
  readonly hasPendingChannelOpenForId: boolean;
  readonly state: SessionConnectionState;
}

export const CLI_MUX_ERROR_DISPOSITION_CHIPS: WasmCliConnectionChip<
  typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
  CliMuxErrorDispositionInput,
  CliMuxErrorDispositionAction
> = {
  run(table, input) {
    return evalNetworkWasm<
      { table: readonly CliMuxErrorDispositionRow[]; input: CliMuxErrorDispositionInput },
      CliMuxErrorDispositionAction
    >('cli_connection_mux_error_disposition', { table, input });
  },
};
