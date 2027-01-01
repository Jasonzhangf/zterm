import { REMOTE_WINDOW_INPUT_ENQUEUE_TABLE, REMOTE_WINDOW_INPUT_ACK_TABLE, REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE, REMOTE_WINDOW_QUALITY_SETTLE_TABLE } from './remote-window-message-chips.tables.generated';
// @policy-table
import {
  classifyRemoteWindowConflictError,
  encoderBudgetConflictSignalChannel,
  type RpcTransactionSpec,
  evalNetworkWasm,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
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

const evalCanPipelineReliableInput = makeV3Chip<
  {
    readonly op: 'can-pipeline-reliable-input';
    readonly inFlightKinds: readonly string[];
    readonly nextKind: string;
    readonly sameScope: boolean;
    readonly maxPipelinedOverride?: number | null;
  },
  { readonly allowed: boolean }
>('remote_window_message_misc_eval');

export function canPipelineReliableInput(options: {
  readonly inFlightKinds: readonly string[];
  readonly nextKind: string;
  readonly sameScope: boolean;
  readonly maxPipelinedKeys?: number;
}): boolean {
  return evalCanPipelineReliableInput({
    op: 'can-pipeline-reliable-input',
    inFlightKinds: options.inFlightKinds,
    nextKind: options.nextKind,
    sameScope: options.sameScope,
    maxPipelinedOverride: options.maxPipelinedKeys ?? null,
  }).allowed;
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

function matchesStreamIdError(
  meta: { readonly streamId: string },
  err: RemoteWindowStreamErrorPayload,
): boolean {
  return !err.streamId || err.streamId === meta.streamId;
}

function publishConflictOnStreamStartError(
  meta: { readonly sessionId: string; readonly streamId: string },
  payload: RemoteWindowStreamErrorPayload,
): void {
  const activeGroupsPatch: Record<'true' | 'false', Record<string, unknown>> = {
    true: { activeGroups: payload.activeGroups },
    false: {},
  };
  const notify: Record<'true' | 'false', { (): void }> = {
    true: function publishConflict() {
      encoderBudgetConflictSignalChannel.publish({
        failedStreamId: meta.streamId,
        maxEncoders: payload.maxEncoders ?? 2,
        activeStreams: payload.activeStreams ?? [],
        ...activeGroupsPatch[String(Boolean(payload.activeGroups?.length)) as 'true' | 'false'],
        message: payload.message,
      });
    },
    false: function noop() {},
  };
  notify[String(classifyRemoteWindowConflictError(payload).isConflict) as 'true' | 'false']();
}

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
    matchesError: matchesStreamIdError,
  },
  {
    kind: 'stream-start',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window stream start timed out',
    matchesError: matchesStreamIdError,
    onErrorMatched: publishConflictOnStreamStartError,
  },
  {
    kind: 'stream-stop',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window stream stop timed out',
    matchesError: matchesStreamIdError,
  },
  {
    kind: 'stream-close',
    defaultTimeoutMs: REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
    timeoutMessage: 'Remote window close result timed out',
    matchesError: matchesStreamIdError,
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
    matchesError: matchesStreamIdError,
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

function cloneCleanupError(
  error: RemoteWindowStreamCleanupResult['errors'][number],
): RemoteWindowStreamCleanupResult['errors'][number] {
  return { ...error };
}

function cloneCleanupErrors(
  errors: NonNullable<RemoteWindowStreamStatusPayload['cleanup']>['errors'],
): RemoteWindowStreamCleanupResult['errors'] {
  const out: RemoteWindowStreamCleanupResult['errors'] = [];
  function step(index: number): RemoteWindowStreamCleanupResult['errors'] {
    const pick: Record<'true' | 'false', { (): RemoteWindowStreamCleanupResult['errors'] }> = {
      true: function done() { return out; },
      false: function next() {
        out.push(cloneCleanupError(errors[index]!));
        return step(index + 1);
      },
    };
    return pick[String(index >= errors.length) as 'true' | 'false']();
  }
  return step(0);
}

function projectReportedCleanup(cleanup: NonNullable<RemoteWindowStreamStatusPayload['cleanup']>): RemoteWindowStreamCleanupResult {
  return {
    status: cleanup.status,
    remainingResources: [...cleanup.remainingResources],
    errors: cloneCleanupErrors(cleanup.errors),
  };
}

const UNVERIFIED_CLEANUP_RESULT: RemoteWindowStreamCleanupResult = {
  status: 'unverified',
  remainingResources: [],
  errors: [
    {
      code: 'remote_window_cleanup_unreported',
      message: 'Daemon did not report remote resource cleanup for this stream',
    },
  ],
};

export function projectRemoteWindowCleanupResult(
  status: Pick<RemoteWindowStreamStatusPayload, 'phase' | 'cleanup'>,
): RemoteWindowStreamCleanupResult {
  const cleanup = status.cleanup;
  const pick: Record<'true' | 'false', { (): RemoteWindowStreamCleanupResult }> = {
    true: function reported() {
      return projectReportedCleanup(cleanup as NonNullable<RemoteWindowStreamStatusPayload['cleanup']>);
    },
    false: function unreported() {
      return UNVERIFIED_CLEANUP_RESULT;
    },
  };
  return pick[String(Boolean(cleanup)) as 'true' | 'false']();
}

export function isRemoteWindowStreamCleanupReleased(cleanup: RemoteWindowStreamCleanupResult) {
  return cleanup.status === 'released';
}

function optionalFieldPatch(key: string, value: unknown, include: boolean): Record<string, unknown> {
  const pick: Record<'true' | 'false', Record<string, unknown>> = {
    true: { [key]: value },
    false: {},
  };
  return pick[String(include) as 'true' | 'false'];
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
  Object.assign(
    error,
    optionalFieldPatch('failureStage', payload.failureStage, Boolean(payload.failureStage)),
    optionalFieldPatch('unlockSupported', payload.unlockSupported, typeof payload.unlockSupported === 'boolean'),
    optionalFieldPatch('hasSavedCredential', payload.hasSavedCredential, typeof payload.hasSavedCredential === 'boolean'),
    optionalFieldPatch('autoUnlockEnabled', payload.autoUnlockEnabled, typeof payload.autoUnlockEnabled === 'boolean'),
    optionalFieldPatch('username', payload.username, typeof payload.username === 'string'),
  );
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

function failWorkspacePreparationAck(reason: string): never {
  throw new Error(reason);
}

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
  void (invalid && failWorkspacePreparationAck(ack.reason || '主机未确认本次分区操作'));
}
export { REMOTE_WINDOW_INPUT_ENQUEUE_TABLE, REMOTE_WINDOW_INPUT_ACK_TABLE, REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE, REMOTE_WINDOW_QUALITY_SETTLE_TABLE };
