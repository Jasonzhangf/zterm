// @policy-table
import {
  encoderBudgetConflictSignalChannel,
  type RpcTransactionSpec,
  evalNetworkWasm,
} from '@zterm/shared';
import type {
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowCloseResultPayload,
  RemoteWindowLaunchResultPayload,
  RemoteWindowUnlockResponsePayload,
  RemoteWindowUnlockStatusResponsePayload,
  RemoteWindowInputDeliveryControl,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamCleanupResult,
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from './types';
import type { BridgeTransportSocket } from './traversal/types';

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}


export const REMOTE_WINDOW_INPUT_PERMISSION_DENIED = 'remote_window_input_permission_denied';
export const REMOTE_WINDOW_INPUT_NOT_DISPATCHED_NACK_CODES = new Set([
  REMOTE_WINDOW_INPUT_PERMISSION_DENIED,
  'remote_window_input_delivery_invalid',
  'remote_window_input_stream_missing',
]);

export const REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS = 30_000;
export const REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS = 60_000;
export const REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS = 20_000;
export const REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS = 30_000;
export const REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS = 45_000;

export const REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS = 2;
export const REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS = 2_000;
export const REMOTE_WINDOW_INPUT_MAX_PIPELINED_KEYS = 16;
export const REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS =
  REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS * REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS;
export const REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS = Math.ceil(1_000 / 90);

export function canPipelineReliableInput(options: {
  readonly inFlightKinds: readonly string[];
  readonly nextKind: string;
  readonly sameScope: boolean;
  readonly maxPipelinedKeys?: number;
}): boolean {
  const limit = options.maxPipelinedKeys ?? REMOTE_WINDOW_INPUT_MAX_PIPELINED_KEYS;
  return (
    options.inFlightKinds.length > 0
    && options.inFlightKinds.length < limit
    && options.sameScope
    && options.nextKind === 'key'
    && options.inFlightKinds.every((kind) => kind === 'key')
  );
}

export type RemoteWindowRpcKind =
  | 'targets'
  | 'clipboard-text'
  | 'stream-start'
  | 'stream-stop'
  | 'stream-close'
  | 'stream-launch'
  | 'stream-quality'
  | 'workspace-focus'
  | 'browser-user-agent'
  | 'unlock-status'
  | 'unlock-host';

export interface RemoteWindowRpcMetaMap {
  'clipboard-text': { sessionId: string; ws: BridgeTransportSocket };
  targets: { sessionId: string; ws: BridgeTransportSocket };
  'stream-start': { sessionId: string; streamId: string };
  'workspace-focus': {
    sessionId: string;
    ws: BridgeTransportSocket;
    streamId: string;
    targetId: string;
    pid: number;
    windowId: number;
  };
  'stream-stop': { sessionId: string; streamId: string };
  'stream-close': { sessionId: string; streamId: string; targetId: string };
  'stream-launch': { sessionId: string };
  'stream-quality': {
    sessionId: string;
    streamId: string;
    streamGroupId: string;
    revision: number;
  };
  'browser-user-agent': { sessionId: string };
  'unlock-status': { sessionId: string; ws: BridgeTransportSocket };
  'unlock-host': { sessionId: string; ws: BridgeTransportSocket };
}

export interface RemoteWindowRpcResultMap {
  'clipboard-text': string;
  targets: RemoteWindowStreamTargetsResponsePayload;
  'stream-start': RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
  'workspace-focus': void;
  'stream-stop': RemoteWindowStreamStatusPayload;
  'stream-close': RemoteWindowCloseResultPayload;
  'stream-launch': RemoteWindowLaunchResultPayload;
  'stream-quality': RemoteWindowStreamQualityResultPayload;
  'browser-user-agent': RemoteWindowBrowserUserAgentResultPayload;
  'unlock-status': RemoteWindowUnlockStatusResponsePayload;
  'unlock-host': RemoteWindowUnlockResponsePayload;
}

export const REMOTE_WINDOW_WORKSPACE_FOCUS_TIMEOUT_MESSAGE = '主机未确认窗口焦点，请重新选择窗口';

export const REMOTE_WINDOW_RPC_SPEC_TABLE: readonly {
  [K in RemoteWindowRpcKind]: RpcTransactionSpec<
    K,
    RemoteWindowRpcMetaMap[K],
    RemoteWindowStreamErrorPayload
  >;
}[RemoteWindowRpcKind][] = [
  {
    kind: 'targets',
    defaultTimeoutMs: REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window target catalog timed out',
  },
  {
    kind: 'clipboard-text',
    defaultTimeoutMs: 5000,
    timeoutMessage: '读取主机剪贴板超时',
  },
  {
    kind: 'workspace-focus',
    defaultTimeoutMs: 5000,
    timeoutMessage: REMOTE_WINDOW_WORKSPACE_FOCUS_TIMEOUT_MESSAGE,
    matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
  },
  {
    kind: 'stream-start',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window stream start timed out',
    matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
    onErrorMatched: (meta, payload) => {
      (payload.code === 'remote_window_encoder_budget_exceeded'
        || (payload.activeGroups?.length ?? 0) > 0)
        ? encoderBudgetConflictSignalChannel.publish({
            failedStreamId: meta.streamId,
            maxEncoders: payload.maxEncoders ?? 2,
            activeStreams: payload.activeStreams ?? [],
            ...(payload.activeGroups?.length ? { activeGroups: payload.activeGroups } : {}),
            message: payload.message,
          })
        : undefined;
    },
  },
  {
    kind: 'stream-stop',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window stream stop timed out',
    matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
  },
  {
    kind: 'stream-close',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window close result timed out',
    matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
  },
  {
    kind: 'stream-launch',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window launch result timed out',
  },
  {
    kind: 'stream-quality',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window stream quality timed out',
    matchesError: (meta, err) => !err.streamId || err.streamId === meta.streamId,
  },
  {
    kind: 'browser-user-agent',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Browser user-agent request timed out',
  },
  {
    kind: 'unlock-status',
    defaultTimeoutMs: 10_000,
    timeoutMessage: '读取 Windows 锁屏状态超时',
  },
  {
    kind: 'unlock-host',
    defaultTimeoutMs: 25_000,
    timeoutMessage: 'Windows 远程解锁超时',
  },
];

export function projectRemoteWindowCleanupResult(
  status: Pick<RemoteWindowStreamStatusPayload, 'phase' | 'cleanup'>,
): RemoteWindowStreamCleanupResult {
  const cleanup = status.cleanup;
  return cleanup ? {
    status: cleanup.status,
    remainingResources: [...cleanup.remainingResources],
    errors: cleanup.errors.map((error) => ({ ...error })),
  } : {
    status: 'unverified',
    remainingResources: [],
    errors: [
      {
        code: 'remote_window_cleanup_unreported',
        message: 'Daemon did not report remote resource cleanup for this stream',
      },
    ],
  };
}

export function isRemoteWindowStreamCleanupReleased(cleanup: RemoteWindowStreamCleanupResult) {
  return cleanup.status === 'released';
}

export function buildRemoteWindowError(payload: RemoteWindowStreamErrorPayload) {
  const message = payload.message || payload.code || 'remote window request failed';
  const error = new Error(message) as Error & {
    failureStage?: RemoteWindowStreamErrorPayload['failureStage'];
    unlockSupported?: boolean;
    hasSavedCredential?: boolean;
    autoUnlockEnabled?: boolean;
    username?: string;
  };
  error.name = payload.code || 'remote_window_error';
  Object.assign(error, {
    ...(payload.failureStage ? { failureStage: payload.failureStage } : {}),
    ...(typeof payload.unlockSupported === 'boolean' ? { unlockSupported: payload.unlockSupported } : {}),
    ...(typeof payload.hasSavedCredential === 'boolean' ? { hasSavedCredential: payload.hasSavedCredential } : {}),
    ...(typeof payload.autoUnlockEnabled === 'boolean' ? { autoUnlockEnabled: payload.autoUnlockEnabled } : {}),
    ...(typeof payload.username === 'string' ? { username: payload.username } : {}),
  });
  return error;
}

// ---------------------------------------------------------------------------
// 1. Remote Window Input Enqueue Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowInputEnqueueAction =
  | 'enqueue-reliable-action'
  | 'coalesce-continuous-scroll'
  | 'store-continuous-sample';

export type RemoteWindowInputEnqueueRow = {
  readonly isContinuous: boolean;
  readonly canCoalesceScroll: boolean | undefined;
  readonly action: RemoteWindowInputEnqueueAction;
};

// @table:decisions module=remote_window_message_chips object=RemoteWindowInputEnqueuePlan
export const REMOTE_WINDOW_INPUT_ENQUEUE_TABLE: readonly RemoteWindowInputEnqueueRow[] = Object.freeze([
  {
    isContinuous: false,
    canCoalesceScroll: undefined,
    action: 'enqueue-reliable-action',
  },
  {
    isContinuous: true,
    canCoalesceScroll: true,
    action: 'coalesce-continuous-scroll',
  },
  {
    isContinuous: true,
    canCoalesceScroll: false,
    action: 'store-continuous-sample',
  },]);

export interface RemoteWindowInputEnqueueChipInput {
  readonly sessionId: string;
  readonly payload: RemoteWindowInputEventPayload;
  readonly existingContinuousPayload?: RemoteWindowInputEventPayload;
  readonly nowMs: number;
  readonly generatedSequence: string;
}

export interface RemoteWindowInputEnqueueChipOutput {
  readonly action: RemoteWindowInputEnqueueAction;
  readonly continuousKey: string;
  readonly normalizedPayload: RemoteWindowInputEventPayload;
  readonly control: RemoteWindowInputDeliveryControl;
}

export const REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT = Object.freeze({
  table: REMOTE_WINDOW_INPUT_ENQUEUE_TABLE,
  actionDeadlineMs: REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS,
});

export const REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT, RemoteWindowInputEnqueueChipInput, RemoteWindowInputEnqueueChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT; input: RemoteWindowInputEnqueueChipInput }, RemoteWindowInputEnqueueChipOutput>('android_terminal_remote_window_message_input_enqueue', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 2. Remote Window Reliable Input ACK Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowInputAckAction =
  | 'notify-unmatched-only'
  | 'reject-mismatched-payload'
  | 'retry-reliable-input'
  | 'settle-delivered-confirmed'
  | 'settle-failed-not-dispatched'
  | 'settle-failed-unconfirmed';

export type RemoteWindowInputAckRow = {
  readonly sequenceMatchesInFlight: boolean;
  readonly payloadValid: boolean | undefined;
  readonly accepted: boolean | undefined;
  readonly canRetry: boolean | undefined;
  readonly notDispatchedNack: boolean | undefined;
  readonly action: RemoteWindowInputAckAction;
};

// @table:decisions module=remote_window_message_chips object=RemoteWindowInputAckDisposition
export const REMOTE_WINDOW_INPUT_ACK_TABLE: readonly RemoteWindowInputAckRow[] = Object.freeze([
  {
    sequenceMatchesInFlight: false,
    payloadValid: undefined,
    accepted: undefined,
    canRetry: undefined,
    notDispatchedNack: undefined,
    action: 'notify-unmatched-only',
  },
  {
    sequenceMatchesInFlight: true,
    payloadValid: false,
    accepted: undefined,
    canRetry: undefined,
    notDispatchedNack: undefined,
    action: 'reject-mismatched-payload',
  },
  {
    sequenceMatchesInFlight: true,
    payloadValid: true,
    accepted: false,
    canRetry: true,
    notDispatchedNack: undefined,
    action: 'retry-reliable-input',
  },
  {
    sequenceMatchesInFlight: true,
    payloadValid: true,
    accepted: true,
    canRetry: undefined,
    notDispatchedNack: undefined,
    action: 'settle-delivered-confirmed',
  },
  {
    sequenceMatchesInFlight: true,
    payloadValid: true,
    accepted: false,
    canRetry: false,
    notDispatchedNack: true,
    action: 'settle-failed-not-dispatched',
  },
  {
    sequenceMatchesInFlight: true,
    payloadValid: true,
    accepted: false,
    canRetry: false,
    notDispatchedNack: false,
    action: 'settle-failed-unconfirmed',
  },]);

export interface RemoteWindowInputAckChipInput {
  readonly inFlight: {
    readonly sequence: string;
    readonly attempt: number;
    readonly streamId: string;
    readonly targetId: string;
    readonly eventKind: string;
  } | null;
  readonly ackSequence: string;
  readonly ackAccepted: boolean;
  readonly ackRetryable?: boolean;
  readonly ackErrorCode?: string;
  readonly ackStreamId: string;
  readonly ackTargetId: string;
  readonly ackTargetManifestId?: string;
  readonly carriesGeometry: boolean;
  readonly maxAttempts?: number;
}

export const REMOTE_WINDOW_INPUT_ACK_COLD_SLOT = Object.freeze({
  table: REMOTE_WINDOW_INPUT_ACK_TABLE,
  maxReliableAttempts: REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS,
  notDispatchedNackCodes: REMOTE_WINDOW_INPUT_NOT_DISPATCHED_NACK_CODES,
});

export const REMOTE_WINDOW_INPUT_ACK_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_INPUT_ACK_COLD_SLOT, RemoteWindowInputAckChipInput, RemoteWindowInputAckAction> = {
  run(table, input) {
    return evalNetworkWasm<unknown, RemoteWindowInputAckAction>('android_terminal_remote_window_message_input_ack', { table: { ...table, notDispatchedNackCodes: [...table.notDispatchedNackCodes] }, input: input });
  },
};

// ---------------------------------------------------------------------------
// 3. Workspace Atlas Stream Start Reply Verification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type WorkspaceAtlasVerificationOutcome =
  | 'reject-preparation-cancelled'
  | 'reject-missing-epoch'
  | 'accept-non-atlas'
  | 'reject-atlas-mismatch'
  | 'accept-verified-atlas';

export type WorkspaceAtlasVerificationRow = {
  readonly hasWorkspacePreparation: boolean;
  readonly isCancelled: boolean | undefined;
  readonly hasValidEpoch: boolean | undefined;
  readonly requiresAtlasVerify: boolean | undefined;
  readonly atlasTopologyMatches: boolean | undefined;
  readonly outcome: WorkspaceAtlasVerificationOutcome;
};

// @table:decisions module=remote_window_message_chips object=RemoteWindowWorkspaceAtlasVerification
export const REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE: readonly WorkspaceAtlasVerificationRow[] = Object.freeze([
  {
    hasWorkspacePreparation: true,
    isCancelled: true,
    hasValidEpoch: undefined,
    requiresAtlasVerify: undefined,
    atlasTopologyMatches: undefined,
    outcome: 'reject-preparation-cancelled',
  },
  {
    hasWorkspacePreparation: true,
    isCancelled: false,
    hasValidEpoch: false,
    requiresAtlasVerify: undefined,
    atlasTopologyMatches: undefined,
    outcome: 'reject-missing-epoch',
  },
  {
    hasWorkspacePreparation: true,
    isCancelled: false,
    hasValidEpoch: true,
    requiresAtlasVerify: false,
    atlasTopologyMatches: undefined,
    outcome: 'accept-non-atlas',
  },
  {
    hasWorkspacePreparation: true,
    isCancelled: false,
    hasValidEpoch: true,
    requiresAtlasVerify: true,
    atlasTopologyMatches: false,
    outcome: 'reject-atlas-mismatch',
  },
  {
    hasWorkspacePreparation: true,
    isCancelled: false,
    hasValidEpoch: true,
    requiresAtlasVerify: true,
    atlasTopologyMatches: true,
    outcome: 'accept-verified-atlas',
  },
  {
    hasWorkspacePreparation: false,
    isCancelled: undefined,
    hasValidEpoch: undefined,
    requiresAtlasVerify: false,
    atlasTopologyMatches: undefined,
    outcome: 'accept-non-atlas',
  },
  {
    hasWorkspacePreparation: false,
    isCancelled: undefined,
    hasValidEpoch: undefined,
    requiresAtlasVerify: true,
    atlasTopologyMatches: false,
    outcome: 'reject-atlas-mismatch',
  },
  {
    hasWorkspacePreparation: false,
    isCancelled: undefined,
    hasValidEpoch: undefined,
    requiresAtlasVerify: true,
    atlasTopologyMatches: true,
    outcome: 'accept-verified-atlas',
  },]);

export interface WorkspaceAtlasVerifyChipInput {
  readonly streamId: string;
  readonly hasWorkspacePreparation: boolean;
  readonly isCancelled: boolean;
  readonly workspaceAtlas: boolean;
  readonly selectedTargets?: readonly RemoteWindowStreamTargetManifest[];
  readonly workspaceAtlasSlots?: readonly number[];
  readonly reply: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
}

export interface WorkspaceAtlasVerifyChipOutput {
  readonly outcome: WorkspaceAtlasVerificationOutcome;
  readonly workspaceEpoch?: string;
  readonly errorMessage: string | null;
}

export interface RemoteWindowWorkspaceAtlasVerifyChipContext {
  readonly verifyTable: readonly WorkspaceAtlasVerificationRow[];
}

export const REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_DEFAULT_CONTEXT: RemoteWindowWorkspaceAtlasVerifyChipContext = {
  verifyTable: REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
};

export const REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE, WorkspaceAtlasVerifyChipInput, WorkspaceAtlasVerifyChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE; input: WorkspaceAtlasVerifyChipInput }, WorkspaceAtlasVerifyChipOutput>('android_terminal_remote_window_message_atlas_verify', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 4. Stream Quality & Workspace Action ACK Settlement (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowQualitySettleOutcome =
  | 'resolve-applied'
  | 'resolve-degraded-bitrate'
  | 'reject-quality-error';

export type RemoteWindowQualitySettleRow = {
  readonly isApplied: boolean;
  readonly isDegradedUnknownBitrate: boolean | undefined;
  readonly outcome: RemoteWindowQualitySettleOutcome;
};

// @table:decisions module=remote_window_message_chips object=RemoteWindowQualitySettlePolicy
export const REMOTE_WINDOW_QUALITY_SETTLE_TABLE: readonly RemoteWindowQualitySettleRow[] = Object.freeze([
  {
    isApplied: true,
    isDegradedUnknownBitrate: undefined,
    outcome: 'resolve-applied',
  },
  {
    isApplied: false,
    isDegradedUnknownBitrate: true,
    outcome: 'resolve-degraded-bitrate',
  },
  {
    isApplied: false,
    isDegradedUnknownBitrate: false,
    outcome: 'reject-quality-error',
  },]);

export interface RemoteWindowQualitySettleChipContext {
  readonly settleTable: readonly RemoteWindowQualitySettleRow[];
}

export type RemoteWindowQualitySettleInput = Pick<RemoteWindowStreamQualityResultPayload, 'status'>;

export interface RemoteWindowQualitySettleFacts {
  readonly isApplied: boolean;
  readonly isDegradedUnknownBitrate: boolean;
}

export const REMOTE_WINDOW_QUALITY_SETTLE_DEFAULT_CONTEXT: RemoteWindowQualitySettleChipContext = {
  settleTable: REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
};

export const REMOTE_WINDOW_QUALITY_SETTLE_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_QUALITY_SETTLE_TABLE, RemoteWindowQualitySettleInput, RemoteWindowQualitySettleOutcome> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_QUALITY_SETTLE_TABLE; input: RemoteWindowQualitySettleInput }, RemoteWindowQualitySettleOutcome>('android_terminal_remote_window_message_quality_settle', { table: table, input: input });
  },
};

export function verifyWorkspacePreparationDecisionAck(options: {
  ack: RemoteWindowStreamQualityResultPayload;
  action: 'commit' | 'cancel';
  requestId: string;
  streamId: string;
  targetId: string;
  expectedEpoch?: string;
}) {
  const { ack, action, requestId, streamId, targetId, expectedEpoch } = options;
  const invalid = ack.status !== 'applied'
    || ack.accepted !== true
    || ack.workspaceAction !== action
    || ack.workspaceRequestId !== requestId
    || ack.workspaceAttemptId !== streamId
    || ack.targetId !== targetId
    || Boolean(expectedEpoch && ack.workspaceEpoch !== expectedEpoch);
  invalid
    ? (() => { throw new Error(ack.reason || '主机未确认本次分区操作'); })()
    : undefined;
}