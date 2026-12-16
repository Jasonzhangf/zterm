import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';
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

export const CLI_TARGET_RESPONSE_SETTLE_CHIPS: CompositeChip<
  typeof CLI_TARGET_RESPONSE_COLD_SLOT,
  CliTargetResponseChipInput,
  CliTargetResponseSettlementAction
> = bindTypedChips(
  'cli.target_response_settle.chips',
  'cli_target_response_context',
  'cli_target_response_action',
  [
    chip<
      typeof CLI_TARGET_RESPONSE_COLD_SLOT,
      CliTargetResponseChipInput,
      {
        readonly isServerError: boolean;
        readonly isCatalogSessions: boolean;
        readonly isSnapshotIdentityMismatch: boolean;
        readonly isValidSnapshotResult: boolean;
      }
    >(
      'classify_target_response_payload',
      'cli_target_response_context',
      'classified_target_response',
      'Pure',
      (ctx, input) => {
        const isServerError = input.message.type === 'error';
        const isCatalogSessions =
          ctx.catalogRequestKinds.has(input.requestKind)
          && input.message.type === 'sessions';
        const isSnapshotPayload =
          input.requestKind === 'snapshot'
          && input.message.type === 'terminal-snapshot-result';
        const isSnapshotIdentityMismatch =
          isSnapshotPayload
          && input.message.type === 'terminal-snapshot-result'
          && input.message.payload.status === 'available'
          && (
            input.message.payload.stableId !== input.expectedStableId
            || input.message.payload.backend !== input.expectedBackend
          );
        return {
          isServerError,
          isCatalogSessions,
          isSnapshotIdentityMismatch,
          isValidSnapshotResult: isSnapshotPayload && !isSnapshotIdentityMismatch,
        };
      },
    ),
    chip<
      typeof CLI_TARGET_RESPONSE_COLD_SLOT,
      {
        readonly isServerError: boolean;
        readonly isCatalogSessions: boolean;
        readonly isSnapshotIdentityMismatch: boolean;
        readonly isValidSnapshotResult: boolean;
      },
      CliTargetResponseSettlementAction
    >(
      'decide_target_response_settlement',
      'classified_target_response',
      'cli_target_response_action',
      'Pure',
      (ctx, facts) =>
        decideRow(
          ctx.table,
          (row) =>
            row.isServerError === facts.isServerError
            && (
              row.isCatalogSessions === undefined
              || row.isCatalogSessions === facts.isCatalogSessions
            )
            && (
              row.isSnapshotIdentityMismatch === undefined
              || row.isSnapshotIdentityMismatch === facts.isSnapshotIdentityMismatch
            )
            && (
              row.isValidSnapshotResult === undefined
              || row.isValidSnapshotResult === facts.isValidSnapshotResult
            ),
        ).action,
    ),
  ],
);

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

export const CLI_MUX_READY_ADMISSION_CHIPS: CompositeChip<
  typeof CLI_MUX_READY_ADMISSION_TABLE,
  CliMuxReadyAdmissionInput,
  CliMuxReadyAdmissionAction
> = bindTypedChips(
  'cli.mux_ready_admission.chips',
  'mux_ready_handshake_context',
  'mux_ready_admission_action',
  [
    chip<
      typeof CLI_MUX_READY_ADMISSION_TABLE,
      CliMuxReadyAdmissionInput,
      {
        readonly isExpectedAttemptState: boolean;
        readonly isHostIdentityMatched: boolean;
      }
    >(
      'inspect_mux_ready_handshake_guards',
      'mux_ready_handshake_context',
      'mux_ready_guard_facts',
      'Pure',
      (_ctx, input) => ({
        isExpectedAttemptState:
          input.attemptId === input.currentAttemptId
          && !input.readyCommitted
          && (
            input.state === 'awaiting-mux-ready'
            || (input.helloSendInFlight && input.state === 'mux-hello')
          ),
        isHostIdentityMatched:
          !input.actualDaemonHostId
          || input.actualDaemonHostId === input.expectedDaemonHostId,
      }),
    ),
    chip<
      typeof CLI_MUX_READY_ADMISSION_TABLE,
      {
        readonly isExpectedAttemptState: boolean;
        readonly isHostIdentityMatched: boolean;
      },
      CliMuxReadyAdmissionAction
    >(
      'decide_mux_ready_admission',
      'mux_ready_guard_facts',
      'mux_ready_admission_action',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.isExpectedAttemptState === facts.isExpectedAttemptState
            && (
              row.isHostIdentityMatched === undefined
              || row.isHostIdentityMatched === facts.isHostIdentityMatched
            ),
        ).action,
    ),
  ],
);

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

export const CLI_CHANNEL_OPENED_ADMISSION_CHIPS: CompositeChip<
  typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  CliChannelOpenedAdmissionInput,
  CliChannelOpenedAdmissionAction
> = bindTypedChips(
  'cli.channel_opened_admission.chips',
  'channel_opened_frame_context',
  'channel_opened_admission_action',
  [
    chip<
      typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
      CliChannelOpenedAdmissionInput,
      { readonly hasPendingOpen: boolean; readonly identityMatches: boolean }
    >(
      'verify_opened_channel_identity',
      'channel_opened_frame_context',
      'verified_channel_identity',
      'Pure',
      (_ctx, input) => ({
        hasPendingOpen: input.hasPendingOpen,
        identityMatches:
          input.hasPendingOpen
          && input.actualStableId === input.expectedStableId
          && input.actualSessionName === input.expectedSessionName,
      }),
    ),
    chip<
      typeof CLI_CHANNEL_OPENED_ADMISSION_TABLE,
      { readonly hasPendingOpen: boolean; readonly identityMatches: boolean },
      CliChannelOpenedAdmissionAction
    >(
      'decide_channel_opened_admission',
      'verified_channel_identity',
      'channel_opened_admission_action',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.hasPendingOpen === facts.hasPendingOpen
            && (
              row.identityMatches === undefined
              || row.identityMatches === facts.identityMatches
            ),
        ).action,
    ),
  ],
);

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

export const CLI_MUX_ERROR_DISPOSITION_CHIPS: CompositeChip<
  typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
  CliMuxErrorDispositionInput,
  CliMuxErrorDispositionAction
> = bindTypedChips(
  'cli.mux_error_disposition.chips',
  'mux_error_frame_context',
  'mux_error_disposition_action',
  [
    chip<
      typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
      CliMuxErrorDispositionInput,
      { readonly hasPendingChannelOpen: boolean; readonly isConnectionReady: boolean }
    >(
      'inspect_mux_error_routing_scope',
      'mux_error_frame_context',
      'mux_error_routing_facts',
      'Pure',
      (_ctx, input) => ({
        hasPendingChannelOpen: input.hasPendingChannelOpenForId,
        isConnectionReady: input.state === 'ready',
      }),
    ),
    chip<
      typeof CLI_MUX_ERROR_DISPOSITION_TABLE,
      { readonly hasPendingChannelOpen: boolean; readonly isConnectionReady: boolean },
      CliMuxErrorDispositionAction
    >(
      'decide_mux_error_disposition',
      'mux_error_routing_facts',
      'mux_error_disposition_action',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.hasPendingChannelOpen === facts.hasPendingChannelOpen
            && (
              row.isConnectionReady === undefined
              || row.isConnectionReady === facts.isConnectionReady
            ),
        ).action,
    ),
  ],
);
