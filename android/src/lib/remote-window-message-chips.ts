import {
  bindTypedChips,
  chip,
  decideRow,
  encoderBudgetConflictSignalChannel,
  resolveWorkspaceAtlasGrid,
  type CompositeChip,
  type RpcTransactionSpec,
} from '@zterm/shared';
import type {
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowCloseResultPayload,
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
export const REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS = Math.ceil(1_000 / 45);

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
      if (payload.code === 'remote_window_encoder_budget_exceeded') {
        encoderBudgetConflictSignalChannel.publish({
          failedStreamId: meta.streamId,
          maxEncoders: payload.maxEncoders ?? 2,
          activeStreams: payload.activeStreams ?? [],
          message: payload.message,
        });
      }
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
  if (!cleanup) {
    return {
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
  return {
    status: cleanup.status,
    remainingResources: [...cleanup.remainingResources],
    errors: cleanup.errors.map((error) => ({ ...error })),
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
  if (payload.failureStage) {
    error.failureStage = payload.failureStage;
  }
  if (typeof payload.unlockSupported === 'boolean') {
    error.unlockSupported = payload.unlockSupported;
  }
  if (typeof payload.hasSavedCredential === 'boolean') {
    error.hasSavedCredential = payload.hasSavedCredential;
  }
  if (typeof payload.autoUnlockEnabled === 'boolean') {
    error.autoUnlockEnabled = payload.autoUnlockEnabled;
  }
  if (typeof payload.username === 'string') {
    error.username = payload.username;
  }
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

export const REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS: CompositeChip<
  typeof REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT,
  RemoteWindowInputEnqueueChipInput,
  RemoteWindowInputEnqueueChipOutput
> = bindTypedChips(
  'remote_window.input_enqueue_plan.chips',
  'raw_remote_window_input',
  'remote_window_input_enqueue_plan',
  [
    chip<
      typeof REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT,
      RemoteWindowInputEnqueueChipInput,
      {
        readonly isContinuous: boolean;
        readonly canCoalesceScroll: boolean;
        readonly continuousKey: string;
        readonly basePayload: RemoteWindowInputEventPayload;
        readonly existingContinuousPayload?: RemoteWindowInputEventPayload;
        readonly control: RemoteWindowInputDeliveryControl;
      }
    >(
      'classify_input_lane_and_key',
      'raw_remote_window_input',
      'classified_input_lane',
      'Pure',
      (ctx, input) => {
        const event = input.payload.event;
        const isContinuous =
          event.kind === 'scroll'
          || (event.kind === 'pointer' && event.phase === 'move')
          || (event.kind === 'gamepad' && event.connected);
        const sampledAtMs = input.payload.sampledAtMs ?? input.nowMs;
        const basePayload: RemoteWindowInputEventPayload = {
          ...input.payload,
          deliveryKind: isContinuous ? 'sample' : 'action',
          sampledAtMs,
          ...(isContinuous
            ? {}
            : {
                deadlineMs:
                  input.payload.deadlineMs
                  ?? sampledAtMs + ctx.actionDeadlineMs,
              }),
        };
        const explicitSeq = (
          input.payload as RemoteWindowInputEventPayload & { requestId?: string }
        ).requestId?.trim();
        const control: RemoteWindowInputDeliveryControl = {
          version: 1,
          sequence: explicitSeq || input.generatedSequence,
          lane: isContinuous ? 'continuous' : 'reliable',
          attempt: 1,
          sentAtMs: input.nowMs,
        };
        const continuousKey = [
          input.sessionId,
          input.payload.streamId,
          input.payload.targetId,
          input.payload.layoutGeneration ?? '',
          event.kind,
          ...(event.kind === 'gamepad' ? [String(event.padIndex)] : []),
        ].join('|');
        const canCoalesceScroll = Boolean(
          isContinuous
          && event.kind === 'scroll'
          && input.existingContinuousPayload?.event.kind === 'scroll',
        );
        return {
          isContinuous,
          canCoalesceScroll,
          continuousKey,
          basePayload,
          existingContinuousPayload: input.existingContinuousPayload,
          control,
        };
      },
    ),
    chip<
      typeof REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT,
      {
        readonly isContinuous: boolean;
        readonly canCoalesceScroll: boolean;
        readonly continuousKey: string;
        readonly basePayload: RemoteWindowInputEventPayload;
        readonly existingContinuousPayload?: RemoteWindowInputEventPayload;
        readonly control: RemoteWindowInputDeliveryControl;
      },
      RemoteWindowInputEnqueueChipOutput
    >(
      'decide_input_enqueue_plan',
      'classified_input_lane',
      'remote_window_input_enqueue_plan',
      'Pure',
      (ctx, classified) => {
        const row = decideRow(ctx.table, (candidate) => (
          candidate.isContinuous === classified.isContinuous
          && (
            candidate.canCoalesceScroll === undefined
            || candidate.canCoalesceScroll === classified.canCoalesceScroll
          )
        ));
        let normalizedPayload = classified.basePayload;
        if (
          row.action === 'coalesce-continuous-scroll'
          && classified.basePayload.event.kind === 'scroll'
          && classified.existingContinuousPayload?.event.kind === 'scroll'
        ) {
          normalizedPayload = {
            ...classified.basePayload,
            event: {
              ...classified.basePayload.event,
              deltaX:
                (classified.existingContinuousPayload.event.deltaX ?? 0)
                + (classified.basePayload.event.deltaX ?? 0),
              deltaY:
                (classified.existingContinuousPayload.event.deltaY ?? 0)
                + (classified.basePayload.event.deltaY ?? 0),
            },
          };
        }
        return {
          action: row.action,
          continuousKey: classified.continuousKey,
          normalizedPayload,
          control: classified.control,
        };
      },
    ),
  ],
);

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

export const REMOTE_WINDOW_INPUT_ACK_CHIPS: CompositeChip<
  typeof REMOTE_WINDOW_INPUT_ACK_COLD_SLOT,
  RemoteWindowInputAckChipInput,
  RemoteWindowInputAckAction
> = bindTypedChips(
  'remote_window.input_ack_disposition.chips',
  'remote_window_input_ack_frame',
  'remote_window_input_ack_action',
  [
    chip<
      typeof REMOTE_WINDOW_INPUT_ACK_COLD_SLOT,
      RemoteWindowInputAckChipInput,
      {
        readonly sequenceMatchesInFlight: boolean;
        readonly payloadValid: boolean;
        readonly accepted: boolean;
        readonly canRetry: boolean;
        readonly notDispatchedNack: boolean;
      }
    >(
      'verify_ack_against_in_flight',
      'remote_window_input_ack_frame',
      'verified_input_ack_facts',
      'Pure',
      (ctx, input) => {
        const inFlight = input.inFlight;
        const sequenceMatchesInFlight = Boolean(inFlight && inFlight.sequence === input.ackSequence);
        if (!sequenceMatchesInFlight || !inFlight) {
          return {
            sequenceMatchesInFlight: false,
            payloadValid: false,
            accepted: false,
            canRetry: false,
            notDispatchedNack: false,
          };
        }
        const payloadValid =
          input.ackStreamId === inFlight.streamId
          && input.ackTargetId === inFlight.targetId
          && (!input.carriesGeometry || inFlight.eventKind === 'window-resize')
          && (!input.ackTargetManifestId || input.ackTargetManifestId === inFlight.targetId);
        const maxAttempts = input.maxAttempts ?? ctx.maxReliableAttempts;
        const canRetry =
          !input.ackAccepted && Boolean(input.ackRetryable) && inFlight.attempt < maxAttempts;
        const notDispatchedNack = Boolean(
          !input.ackAccepted
          && input.ackErrorCode
          && ctx.notDispatchedNackCodes.has(input.ackErrorCode),
        );
        return {
          sequenceMatchesInFlight: true,
          payloadValid,
          accepted: input.ackAccepted,
          canRetry,
          notDispatchedNack,
        };
      },
    ),
    chip<
      typeof REMOTE_WINDOW_INPUT_ACK_COLD_SLOT,
      {
        readonly sequenceMatchesInFlight: boolean;
        readonly payloadValid: boolean;
        readonly accepted: boolean;
        readonly canRetry: boolean;
        readonly notDispatchedNack: boolean;
      },
      RemoteWindowInputAckAction
    >(
      'decide_input_ack_disposition',
      'verified_input_ack_facts',
      'remote_window_input_ack_action',
      'Pure',
      (ctx, facts) => decideRow(ctx.table, (row) => (
        row.sequenceMatchesInFlight === facts.sequenceMatchesInFlight
        && (row.payloadValid === undefined || row.payloadValid === facts.payloadValid)
        && (row.accepted === undefined || row.accepted === facts.accepted)
        && (row.canRetry === undefined || row.canRetry === facts.canRetry)
        && (row.notDispatchedNack === undefined || row.notDispatchedNack === facts.notDispatchedNack)
      )).action,
    ),
  ],
);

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

export const REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS: CompositeChip<
  typeof REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
  WorkspaceAtlasVerifyChipInput,
  WorkspaceAtlasVerifyChipOutput
> = bindTypedChips(
  'remote_window.workspace_atlas_verify.chips',
  'stream_start_reply_context',
  'workspace_atlas_verification',
  [
    chip<
      typeof REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
      WorkspaceAtlasVerifyChipInput,
      {
        readonly hasWorkspacePreparation: boolean;
        readonly isCancelled: boolean;
        readonly hasValidEpoch: boolean;
        readonly workspaceEpoch?: string;
        readonly requiresAtlasVerify: boolean;
        readonly atlasTopologyMatches: boolean;
      }
    >(
      'inspect_workspace_epoch_and_atlas_tiles',
      'stream_start_reply_context',
      'inspected_atlas_reply_facts',
      'Pure',
      (_ctx, input) => {
        const reply = input.reply;
        const replyEpoch =
          'workspaceAttemptId' in reply
          && reply.workspaceAttemptId === input.streamId
          && typeof reply.workspaceEpoch === 'string'
          && reply.workspaceEpoch.trim()
            ? reply.workspaceEpoch
            : undefined;
        const requested = input.selectedTargets;
        const positions = input.workspaceAtlasSlots;
        const layout = 'tiledLayout' in reply ? reply.tiledLayout : undefined;
        const confirmed = 'workspaceAtlasSlots' in reply ? reply.workspaceAtlasSlots : undefined;
        const expectedGrid = positions && positions.length > 0
          ? resolveWorkspaceAtlasGrid(Math.max(...positions))
          : null;
        const atlasTopologyMatches =
          !input.workspaceAtlas
          || Boolean(
            requested
            && positions
            && layout
            && expectedGrid
            && Array.isArray(confirmed)
            && layout.cols === expectedGrid.cols
            && layout.rows === expectedGrid.rows
            && Array.isArray(layout.slots)
            && layout.slots.length === requested.length
            && confirmed.length === requested.length
            && new Set(confirmed).size === requested.length
            && !layout.slots.some((tile, index) => {
              const member = requested[positions.indexOf(confirmed[index]!)];
              return (
                !member
                || tile?.targetId !== member.streamTargetId
                || tile.pid !== member.videoTarget.pid
                || tile.windowId !== Number(member.videoTarget.windowId)
              );
            }),
          );
        return {
          hasWorkspacePreparation: input.hasWorkspacePreparation,
          isCancelled: input.isCancelled,
          hasValidEpoch: Boolean(replyEpoch),
          workspaceEpoch: replyEpoch,
          requiresAtlasVerify: input.workspaceAtlas,
          atlasTopologyMatches,
        };
      },
    ),
    chip<
      typeof REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
      {
        readonly hasWorkspacePreparation: boolean;
        readonly isCancelled: boolean;
        readonly hasValidEpoch: boolean;
        readonly workspaceEpoch?: string;
        readonly requiresAtlasVerify: boolean;
        readonly atlasTopologyMatches: boolean;
      },
      WorkspaceAtlasVerifyChipOutput
    >(
      'decide_workspace_atlas_verification',
      'inspected_atlas_reply_facts',
      'workspace_atlas_verification',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (candidate) => (
          candidate.hasWorkspacePreparation === facts.hasWorkspacePreparation
          && (candidate.isCancelled === undefined || candidate.isCancelled === facts.isCancelled)
          && (candidate.hasValidEpoch === undefined || candidate.hasValidEpoch === facts.hasValidEpoch)
          && (
            candidate.requiresAtlasVerify === undefined
            || candidate.requiresAtlasVerify === facts.requiresAtlasVerify
          )
          && (
            candidate.atlasTopologyMatches === undefined
            || candidate.atlasTopologyMatches === facts.atlasTopologyMatches
          )
        ));
        const errorMessage =
          row.outcome === 'reject-preparation-cancelled'
            ? '候选分区已取消'
            : row.outcome === 'reject-missing-epoch'
              ? '主机未返回本次候选分区的确认版本'
              : row.outcome === 'reject-atlas-mismatch'
                ? '主机确认的分区与请求的窗口或格号不一致'
                : null;
        return {
          outcome: row.outcome,
          workspaceEpoch: facts.workspaceEpoch,
          errorMessage,
        };
      },
    ),
  ],
);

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

export const REMOTE_WINDOW_QUALITY_SETTLE_DEFAULT_CONTEXT: RemoteWindowQualitySettleChipContext = {
  settleTable: REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
};

export const REMOTE_WINDOW_QUALITY_SETTLE_CHIPS: CompositeChip<
  typeof REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
  Pick<RemoteWindowStreamQualityResultPayload, 'status'>,
  RemoteWindowQualitySettleOutcome
> = bindTypedChips(
  'remote_window.quality_settle_outcome.chips',
  'stream_quality_result_status',
  'stream_quality_settle_outcome',
  [
    chip<
      typeof REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
      Pick<RemoteWindowStreamQualityResultPayload, 'status'>,
      { readonly isApplied: boolean; readonly isDegradedUnknownBitrate: boolean }
    >(
      'classify_quality_result_status',
      'stream_quality_result_status',
      'classified_quality_status',
      'Pure',
      (_ctx, input) => ({
        isApplied: input.status === 'applied',
        isDegradedUnknownBitrate: input.status === 'degraded-unknown-bitrate',
      }),
    ),
    chip<
      typeof REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
      { readonly isApplied: boolean; readonly isDegradedUnknownBitrate: boolean },
      RemoteWindowQualitySettleOutcome
    >(
      'decide_quality_settle_outcome',
      'classified_quality_status',
      'stream_quality_settle_outcome',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.isApplied === facts.isApplied
        && (
          row.isDegradedUnknownBitrate === undefined
          || row.isDegradedUnknownBitrate === facts.isDegradedUnknownBitrate
        )
      )).outcome,
    ),
  ],
);

export function verifyWorkspacePreparationDecisionAck(options: {
  ack: RemoteWindowStreamQualityResultPayload;
  action: 'commit' | 'cancel';
  requestId: string;
  streamId: string;
  targetId: string;
  expectedEpoch?: string;
}) {
  const { ack, action, requestId, streamId, targetId, expectedEpoch } = options;
  if (
    ack.status !== 'applied'
    || ack.accepted !== true
    || ack.workspaceAction !== action
    || ack.workspaceRequestId !== requestId
    || ack.workspaceAttemptId !== streamId
    || ack.targetId !== targetId
    || (expectedEpoch && ack.workspaceEpoch !== expectedEpoch)
  ) {
    throw new Error(ack.reason || '主机未确认本次分区操作');
  }
}
