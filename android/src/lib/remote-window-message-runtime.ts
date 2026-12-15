import {
  buildFrameDispatchSet,
  createRpcTransactionTable,
  createStorageSchemaTable,
  encoderBudgetConflictSignalChannel,
  evaluateFrameDispatchTable,
  type FrameDispatchRow,
  type RpcTransactionSpec,
} from '@zterm/shared';
import type {
  ClientMessage,
  RemoteWindowStreamIceCandidate,
  RemoteWindowStreamIceCandidatePayload,
  RemoteWindowInputDeliveryControl,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamStartRequestV2Payload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamCleanupResult,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamRequestPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowBrowserUserAgent,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowVideoProfile,
  RemoteWindowCloseRequestPayload,
  RemoteWindowCloseResultPayload,
  ServerMessage,
} from './types';
import type { BridgeTransportSocket } from './traversal/types';

export type WorkspacePreparation = (control: {
  commit: () => Promise<void>;
  cancel: () => Promise<void>;
}) => void;

export type RemoteWindowControlMessage = Extract<
  ServerMessage,
  | { type: 'remote-window-targets-response' }
  | { type: 'remote-clipboard-data' }
  | { type: 'remote-window-shortcuts-state' }
  | { type: 'remote-window-stream-started' }
  | { type: 'remote-window-stream-offer-v2' }
  | { type: 'remote-window-stream-ice-candidate' }
  | { type: 'remote-window-stream-status' }
  | { type: 'remote-window-atlas-expanding' }
  | { type: 'remote-window-atlas-layout' }
  | { type: 'remote-window-stream-focus-result' }
  | { type: 'remote-window-stream-switched' }
  | { type: 'remote-window-stream-quality-result' }
  | { type: 'remote-window-input-ack' }
  | { type: 'remote-window-error' }
  | { type: 'remote-window-browser-user-agent-result' }
  | { type: 'remote-window-close-result' }
>;

type RemoteWindowInputClientMessage = Extract<ClientMessage, { type: 'remote-window-input' }>;

interface PendingRemoteWindowReliableInput {
  sessionId: string;
  ws: BridgeTransportSocket;
  payload: RemoteWindowInputEventPayload;
  control: RemoteWindowInputDeliveryControl;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  /** True once this record has been handed to the physical socket at least once (even if send threw). */
  dispatchedToSocket?: boolean;
}

interface PendingRemoteWindowContinuousInput extends PendingRemoteWindowReliableInput {
  control: RemoteWindowInputDeliveryControl & { lane: 'continuous' };
}

type RemoteWindowRpcKind =
  | 'targets'
  | 'clipboard-text'
  | 'stream-start'
  | 'stream-stop'
  | 'stream-close'
  | 'stream-quality'
  | 'workspace-focus'
  | 'browser-user-agent';

interface RemoteWindowRpcMetaMap {
  'clipboard-text': { sessionId: string; ws: BridgeTransportSocket };
  targets: { sessionId: string; ws: BridgeTransportSocket };
  'stream-start': { sessionId: string; streamId: string };
  'workspace-focus': { sessionId: string; ws: BridgeTransportSocket; streamId: string; targetId: string; pid: number; windowId: number };
  'stream-stop': { sessionId: string; streamId: string };
  'stream-close': { sessionId: string; streamId: string; targetId: string };
  'stream-quality': { sessionId: string; streamId: string; streamGroupId: string; revision: number };
  'browser-user-agent': { sessionId: string };
}

interface RemoteWindowRpcResultMap {
  'clipboard-text': string;
  targets: RemoteWindowStreamTargetsResponsePayload;
  'stream-start': RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
  'workspace-focus': void;
  'stream-stop': RemoteWindowStreamStatusPayload;
  'stream-close': RemoteWindowCloseResultPayload;
  'stream-quality': RemoteWindowStreamQualityResultPayload;
  'browser-user-agent': RemoteWindowBrowserUserAgentResultPayload;
}

type RemoteWindowMessageSubscriber = (msg: RemoteWindowControlMessage) => void | Promise<unknown>;

export type RemoteWindowInputDeliveryOutcomeStatusV1 = 'delivered' | 'failed' | 'cancelled';
export type RemoteWindowInputDeliveryOutcomeSourceV1 =
  | 'daemon-ack'
  | 'client-send'
  | 'client-timeout'
  | 'client-teardown';
export type RemoteWindowInputDeliveryOutcomeExecutionV1 = 'confirmed' | 'not-dispatched' | 'unconfirmed';

/**
 * Client-local result of one reliable remote-window input delivery. This is the only settle result for a
 * reliable delivery record and is intentionally NOT part of `RemoteWindowControlMessage`, `ServerMessage`
 * or any shared wire union; it never travels on the wire.
 */
export interface RemoteWindowInputDeliveryOutcomeV1 {
  sequence: string;
  streamId: string;
  targetId: string;
  status: RemoteWindowInputDeliveryOutcomeStatusV1;
  source: RemoteWindowInputDeliveryOutcomeSourceV1;
  execution: RemoteWindowInputDeliveryOutcomeExecutionV1;
  error?: { code: string; message: string };
}

type RemoteWindowInputOutcomeSubscriber = (outcome: RemoteWindowInputDeliveryOutcomeV1) => void | Promise<unknown>;
type RemoteWindowListenerPhase = 'ice-candidate' | 'status' | 'input-outcome' | 'input-send';

export const REMOTE_WINDOW_INPUT_PERMISSION_DENIED = 'remote_window_input_permission_denied';
const REMOTE_WINDOW_INPUT_NOT_DISPATCHED_NACK_CODES = new Set([
  REMOTE_WINDOW_INPUT_PERMISSION_DENIED,
  'remote_window_input_delivery_invalid',
  'remote_window_input_stream_missing',
]);

export const REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS = 30_000;
export const REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS = 60_000;
export const REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS = 20_000;
export const REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS = 30_000;
export const REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS = 45_000;

export const REMOTE_WINDOW_RPC_SPEC_TABLE: readonly {
  [K in RemoteWindowRpcKind]: RpcTransactionSpec<K, RemoteWindowRpcMetaMap[K], RemoteWindowStreamErrorPayload>;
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
    timeoutMessage: '主机未确认窗口焦点，请重新选择窗口',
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
];

export function projectRemoteWindowCleanupResult(
  status: Pick<RemoteWindowStreamStatusPayload, 'phase' | 'cleanup'>,
): RemoteWindowStreamCleanupResult {
  const cleanup = status.cleanup;
  if (!cleanup) {
    return {
      status: 'unverified',
      remainingResources: [],
      errors: [{
        code: 'remote_window_cleanup_unreported',
        message: 'Daemon did not report remote resource cleanup for this stream',
      }],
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

export const REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS = 2;
export const REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS = 8_000;
export const REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS =
  REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS * REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS;
export const REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS = Math.ceil(1_000 / 45);

const REMOTE_WINDOW_CONTROL_TYPE_SCHEMA: readonly FrameDispatchRow<RemoteWindowControlMessage, unknown>[] = [
  { on: 'remote-window-targets-response', handle: () => true },
  { on: 'remote-clipboard-data', handle: () => true },
  { on: 'remote-window-shortcuts-state', handle: () => true },
  { on: 'remote-window-stream-started', handle: () => true },
  { on: 'remote-window-stream-offer-v2', handle: () => true },
  { on: 'remote-window-stream-ice-candidate', handle: () => true },
  { on: 'remote-window-stream-status', handle: () => true },
  { on: ['remote-window-atlas-expanding', 'remote-window-atlas-layout'], handle: () => true },
  { on: 'remote-window-stream-focus-result', handle: () => true },
  { on: 'remote-window-stream-switched', handle: () => true },
  { on: 'remote-window-stream-quality-result', handle: () => true },
  { on: 'remote-window-input-ack', handle: () => true },
  { on: 'remote-window-error', handle: () => true },
  { on: 'remote-window-browser-user-agent-result', handle: () => true },
  { on: 'remote-window-close-result', handle: () => true },
];

const REMOTE_WINDOW_CONTROL_TYPES = buildFrameDispatchSet(REMOTE_WINDOW_CONTROL_TYPE_SCHEMA);

export function isRemoteWindowControlMessage(msg: ServerMessage): msg is RemoteWindowControlMessage {
  return REMOTE_WINDOW_CONTROL_TYPES.has(msg.type);
}

const FALLBACK_CLIENT_INSTANCE_ID = `rw-client-${Math.random().toString(36).slice(2, 10)}`;

const RELAY_ANDROID_DEVICE_ID_STORAGE_TABLE = createStorageSchemaTable({
  deviceId: {
    kind: 'custom',
    key: 'zterm:relay-device-id:android',
    fallback: '',
    parse: (raw) => raw?.trim() || '',
    serialize: (val) => (val ? val : null),
  },
});

function resolveDefaultRemoteWindowClientInstanceId(): string {
  return RELAY_ANDROID_DEVICE_ID_STORAGE_TABLE.deviceId.read() || FALLBACK_CLIENT_INSTANCE_ID;
}

function buildRemoteWindowError(payload: RemoteWindowStreamErrorPayload) {
  const message = payload.message || payload.code || 'remote window request failed';
  const error = new Error(message) as Error & {
    failureStage?: RemoteWindowStreamErrorPayload['failureStage'];
  };
  error.name = payload.code || 'remote_window_error';
  if (payload.failureStage) {
    error.failureStage = payload.failureStage;
  }
  return error;
}

export function createRemoteWindowMessageRuntime(input?: {
  timeoutMs?: number;
  setTimeoutFn?: typeof window.setTimeout;
  clearTimeoutFn?: typeof window.clearTimeout;
  now?: () => number;
  onStreamIceCandidate?: (payload: RemoteWindowStreamIceCandidatePayload) => void | Promise<unknown>;
  onStreamStatus?: (payload: RemoteWindowStreamStatusPayload) => void | Promise<unknown>;
  onListenerError?: (phase: RemoteWindowListenerPhase, error: unknown) => void;
}) {
  const setTimeoutFn = input?.setTimeoutFn ?? globalThis.setTimeout.bind(globalThis);
  const clearTimeoutFn = input?.clearTimeoutFn ?? globalThis.clearTimeout.bind(globalThis);
  const now = input?.now ?? (() => Date.now());

  const rpcTable = createRpcTransactionTable<
    RemoteWindowRpcKind,
    RemoteWindowRpcMetaMap,
    RemoteWindowRpcResultMap,
    RemoteWindowStreamErrorPayload
  >(REMOTE_WINDOW_RPC_SPEC_TABLE, {
    setTimeoutFn: (fn, ms) => setTimeoutFn(fn, ms),
    clearTimeoutFn: (handle) => clearTimeoutFn(handle as number),
    timeoutOverrideMs: input?.timeoutMs,
  });

  const pendingContinuousInput = new Map<string, PendingRemoteWindowContinuousInput>();
  const reliableInputQueue: PendingRemoteWindowReliableInput[] = [];
  let reliableInputInFlight: PendingRemoteWindowReliableInput | null = null;
  let reliableInputAckTimer: number | null = null;
  let continuousFlushTimer: number | null = null;
  let nextInputSequence = 1;
  const subscribers = new Set<RemoteWindowMessageSubscriber>();
  const inputOutcomeSubscribers = new Set<RemoteWindowInputOutcomeSubscriber>();

  const dispatchListener = <TPayload,>(
    phase: RemoteWindowListenerPhase,
    handler: ((payload: TPayload) => void | Promise<unknown>) | undefined,
    payload: TPayload,
  ) => {
    if (!handler) {
      return false;
    }
    try {
      void Promise.resolve(handler(payload)).catch((error) => {
        input?.onListenerError?.(phase, error);
      });
    } catch (error) {
      input?.onListenerError?.(phase, error);
    }
    return true;
  };
  const notifyInputOutcomeSubscribers = (outcome: RemoteWindowInputDeliveryOutcomeV1) => {
    inputOutcomeSubscribers.forEach((handler) => {
      dispatchListener('input-outcome', handler, outcome);
    });
  };
  const notifySubscribers = (msg: RemoteWindowControlMessage) => {
    if (subscribers.size === 0) {
      return false;
    }
    subscribers.forEach((handler) => {
      dispatchListener('status', handler, msg);
    });
    return true;
  };

  const sendClientMessage = (
    sessionId: string,
    ws: BridgeTransportSocket,
    sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void,
    message: ClientMessage,
  ) => {
    sendSocketPayload(sessionId, ws, JSON.stringify(message));
  };

  const sendRemoteWindowInputMessage = (pending: PendingRemoteWindowReliableInput) => {
    pending.dispatchedToSocket = true;
    pending.control = {
      ...pending.control,
      sentAtMs: now(),
    };
    const message: RemoteWindowInputClientMessage = {
      type: 'remote-window-input',
      control: pending.control,
      payload: pending.payload,
    };
    sendClientMessage(pending.sessionId, pending.ws, pending.sendSocketPayload, message);
  };

  const clearReliableInputAckTimer = () => {
    if (reliableInputAckTimer !== null) {
      clearTimeoutFn(reliableInputAckTimer);
      reliableInputAckTimer = null;
    }
  };

  const settleReliableInput = (
    pending: PendingRemoteWindowReliableInput,
    result: {
      status: RemoteWindowInputDeliveryOutcomeStatusV1;
      source: RemoteWindowInputDeliveryOutcomeSourceV1;
      execution: RemoteWindowInputDeliveryOutcomeExecutionV1;
      error?: { code: string; message: string };
    },
  ) => {
    const queuedIndex = reliableInputQueue.indexOf(pending);
    const wasInFlight = reliableInputInFlight === pending;
    if (queuedIndex === -1 && !wasInFlight) {
      return false;
    }
    if (queuedIndex !== -1) {
      reliableInputQueue.splice(queuedIndex, 1);
    }
    if (wasInFlight) {
      clearReliableInputAckTimer();
      reliableInputInFlight = null;
    }
    notifyInputOutcomeSubscribers({
      sequence: pending.control.sequence,
      streamId: pending.payload.streamId,
      targetId: pending.payload.targetId,
      status: result.status,
      source: result.source,
      execution: result.execution,
      ...(result.error ? { error: result.error } : {}),
    });
    return true;
  };

  const retryReliableInput = (pending: PendingRemoteWindowReliableInput) => {
    pending.control = {
      ...pending.control,
      attempt: pending.control.attempt + 1,
      sentAtMs: now(),
    };
    sendReliableInput(pending);
  };

  const sendReliableInput = (pending: PendingRemoteWindowReliableInput, immediateSequence?: string) => {
    try {
      sendRemoteWindowInputMessage(pending);
    } catch (error) {
      settleReliableInput(pending, {
        status: 'failed',
        source: 'client-send',
        execution: 'unconfirmed',
        error: {
          code: 'remote_window_input_send_failed',
          message: error instanceof Error ? error.message : String(error),
        },
      });
      if (pending.control.sequence === immediateSequence) {
        throw error;
      }
      pumpReliableInput();
      return;
    }
    if (reliableInputInFlight === pending) {
      armReliableInputAckTimeout(pending);
    }
  };

  const armReliableInputAckTimeout = (pending: PendingRemoteWindowReliableInput) => {
    clearReliableInputAckTimer();
    reliableInputAckTimer = setTimeoutFn(() => {
      reliableInputAckTimer = null;
      if (reliableInputInFlight !== pending) {
        return;
      }
      if (pending.control.attempt < REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS) {
        retryReliableInput(pending);
        return;
      }
      settleReliableInput(pending, {
        status: 'failed',
        source: 'client-timeout',
        execution: 'unconfirmed',
        error: {
          code: 'remote_window_input_ack_timeout',
          message: 'Remote window input ACK timed out',
        },
      });
      pumpReliableInput();
    }, REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS) as unknown as number;
  };

  const clearContinuousFlushTimer = () => {
    if (continuousFlushTimer !== null) {
      clearTimeoutFn(continuousFlushTimer);
      continuousFlushTimer = null;
    }
  };

  const flushContinuousInput = (_force = false) => {
    clearContinuousFlushTimer();
    const pendingKeys = [...pendingContinuousInput.keys()];
    pendingKeys.forEach((key) => {
      const sample = pendingContinuousInput.get(key);
      if (!sample) return;
      pendingContinuousInput.delete(key);
      try {
        sendRemoteWindowInputMessage(sample);
      } catch (error) {
        input?.onListenerError?.('input-send', error);
      }
    });
    return pendingKeys.length > 0;
  };

  const pumpReliableInput = (immediateSequence?: string) => {
    if (reliableInputInFlight) {
      return;
    }
    const next = reliableInputQueue.shift();
    if (!next) {
      flushContinuousInput();
      return;
    }
    reliableInputInFlight = next;
    flushContinuousInput(true);
    if (reliableInputInFlight === next) {
      sendReliableInput(next, immediateSequence);
    }
  };

  const scheduleContinuousInputFlush = () => {
    if (continuousFlushTimer !== null) {
      return;
    }
    continuousFlushTimer = setTimeoutFn(() => {
      continuousFlushTimer = null;
      flushContinuousInput();
    }, REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS) as unknown as number;
  };

  const buildInputSequence = () => `rw-input-${now()}-${nextInputSequence++}`;

  const enqueueRemoteWindowInput = (pending: Omit<PendingRemoteWindowReliableInput, 'control'>) => {
    const event = pending.payload.event;
    const continuous = event.kind === 'scroll' || (event.kind === 'pointer' && event.phase === 'move');
    const sampledAtMs = pending.payload.sampledAtMs ?? now();
    const payload: RemoteWindowInputEventPayload = {
      ...pending.payload,
      deliveryKind: continuous ? 'sample' : 'action',
      sampledAtMs,
      ...(continuous ? {} : {
        deadlineMs: pending.payload.deadlineMs ?? sampledAtMs + REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS,
      }),
    };
    const explicitSeq = (pending.payload as RemoteWindowInputEventPayload & { requestId?: string }).requestId?.trim();
    const control: RemoteWindowInputDeliveryControl = {
      version: 1,
      sequence: explicitSeq || buildInputSequence(),
      lane: continuous ? 'continuous' : 'reliable',
      attempt: 1,
      sentAtMs: now(),
    };
    if (!continuous) {
      reliableInputQueue.push({ ...pending, payload, control });
      pumpReliableInput(control.sequence);
      return control.sequence;
    }
    const key = [
      pending.sessionId,
      pending.payload.streamId,
      pending.payload.targetId,
      pending.payload.layoutGeneration ?? '',
      event.kind,
    ].join('|');
    const existing = pendingContinuousInput.get(key);
    const mergedPayload = existing && event.kind === 'scroll' && existing.payload.event.kind === 'scroll'
      ? {
          ...payload,
          event: {
            ...event,
            deltaX: (existing.payload.event.deltaX ?? 0) + (event.deltaX ?? 0),
            deltaY: (existing.payload.event.deltaY ?? 0) + (event.deltaY ?? 0),
          },
        }
      : payload;
    pendingContinuousInput.set(key, {
      ...pending,
      payload: mergedPayload,
      control: { ...control, lane: 'continuous' },
    });
    scheduleContinuousInputFlush();
    return control.sequence;
  };

  const acceptRemoteWindowInputAck = (
    message: Extract<RemoteWindowControlMessage, { type: 'remote-window-input-ack' }>,
  ) => {
    const control = message.control;
    const inFlight = reliableInputInFlight;
    const carriesGeometry = Boolean(message.payload.target || message.payload.capture);
    if (!inFlight || inFlight.control.sequence !== control.sequence) {
      return notifySubscribers(message);
    }
    if (message.payload.streamId !== inFlight.payload.streamId
      || message.payload.targetId !== inFlight.payload.targetId
      || (carriesGeometry && inFlight.payload.event.kind !== 'window-resize')
      || (message.payload.target && message.payload.target.streamTargetId !== inFlight.payload.targetId)) {
      return false;
    }
    clearReliableInputAckTimer();
    if (
      !control.accepted
      && control.retryable
      && inFlight.control.attempt < REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS
    ) {
      retryReliableInput(inFlight);
      return true;
    }
    const nackCode = control.accepted ? undefined : control.error?.code;
    settleReliableInput(inFlight, {
      status: control.accepted ? 'delivered' : 'failed',
      source: 'daemon-ack',
      execution: control.accepted
        ? 'confirmed'
        : (nackCode && REMOTE_WINDOW_INPUT_NOT_DISPATCHED_NACK_CODES.has(nackCode)
          ? 'not-dispatched'
          : 'unconfirmed'),
      ...(control.accepted || !control.error
        ? {}
        : { error: { code: control.error.code, message: control.error.message } }),
    });
    notifySubscribers(message);
    pumpReliableInput();
    return true;
  };

  const settleReliableInputAsCancelled = (pending: PendingRemoteWindowReliableInput) => {
    settleReliableInput(pending, {
      status: 'cancelled',
      source: 'client-teardown',
      execution: pending.dispatchedToSocket ? 'unconfirmed' : 'not-dispatched',
    });
  };

  const cancelStreamInput = (streamId: string) => {
    [...reliableInputQueue]
      .filter((pending) => pending.payload.streamId === streamId)
      .forEach((pending) => settleReliableInputAsCancelled(pending));
    if (reliableInputInFlight?.payload.streamId === streamId) {
      settleReliableInputAsCancelled(reliableInputInFlight);
    }
    for (const [key, pending] of pendingContinuousInput) {
      if (pending.payload.streamId === streamId) {
        pendingContinuousInput.delete(key);
      }
    }
    if (pendingContinuousInput.size === 0) {
      clearContinuousFlushTimer();
    }
    pumpReliableInput();
  };

  const cancelSessionInput = (sessionId: string) => {
    [...reliableInputQueue]
      .filter((pending) => pending.sessionId === sessionId)
      .forEach((pending) => settleReliableInputAsCancelled(pending));
    if (reliableInputInFlight?.sessionId === sessionId) {
      settleReliableInputAsCancelled(reliableInputInFlight);
    }
    for (const [key, pending] of pendingContinuousInput) {
      if (pending.sessionId === sessionId) {
        pendingContinuousInput.delete(key);
      }
    }
    if (pendingContinuousInput.size === 0) {
      clearContinuousFlushTimer();
    }
    pumpReliableInput();
  };

  const controlDispatchTable: readonly FrameDispatchRow<
    RemoteWindowControlMessage,
    { ws?: BridgeTransportSocket }
  >[] = [
    {
      on: 'remote-window-targets-response',
      handle: (msg, ctx) =>
        msg.type === 'remote-window-targets-response' && runtime.handleTargetsResponse(msg.payload, ctx.ws),
    },
    {
      on: ['remote-window-shortcuts-state', 'remote-window-atlas-expanding', 'remote-window-atlas-layout', 'remote-window-stream-focus-result'],
      handle: (msg) => notifySubscribers(msg),
    },
    {
      on: 'remote-window-stream-started',
      handle: (msg) => msg.type === 'remote-window-stream-started' && runtime.handleStreamStarted(msg.payload),
    },
    {
      on: 'remote-window-stream-offer-v2',
      handle: (msg) => msg.type === 'remote-window-stream-offer-v2' && runtime.handleStreamOfferV2(msg.payload),
    },
    {
      on: 'remote-window-stream-ice-candidate',
      handle: (msg) =>
        msg.type === 'remote-window-stream-ice-candidate'
        && dispatchListener('ice-candidate', input?.onStreamIceCandidate, msg.payload),
    },
    {
      on: 'remote-window-stream-status',
      handle: (msg) => {
        if (msg.type !== 'remote-window-stream-status') return false;
        const settledStop = rpcTable.resolveIf(
          'stream-stop',
          msg.payload.requestId,
          (meta) => meta.streamId === msg.payload.streamId,
          msg.payload,
        );
        if (settledStop) {
          notifySubscribers(msg);
          return true;
        }
        const handled = dispatchListener('status', input?.onStreamStatus, msg.payload);
        const observed = notifySubscribers(msg);
        return handled || observed;
      },
    },
    {
      on: 'remote-window-close-result',
      handle: (msg) => {
        if (msg.type !== 'remote-window-close-result') return false;
        const handled = rpcTable.resolveIf(
          'stream-close',
          msg.payload.requestId,
          (meta) =>
            meta.sessionId === msg.payload.sessionId
            && meta.streamId === msg.payload.streamId
            && meta.targetId === msg.payload.targetId,
          msg.payload,
        );
        const observed = notifySubscribers(msg);
        return handled || observed;
      },
    },
    {
      on: 'remote-clipboard-data',
      handle: (msg, ctx) => {
        if (msg.type !== 'remote-clipboard-data' || !msg.payload.requestId) return false;
        const { requestId, text, unchanged } = msg.payload;
        return rpcTable.settleIf('clipboard-text', requestId, meta => meta.ws === ctx.ws,
          () => !unchanged && typeof text === 'string' && text.length > 0
            ? { ok: true, value: text }
            : { ok: false, error: new Error('主机剪贴板没有可取回的文字') });
      },
    },
    {
      on: 'remote-window-stream-switched',
      handle: (msg, ctx) => msg.type === 'remote-window-stream-switched' && rpcTable.settleIf(
        'workspace-focus', msg.payload.requestId,
        meta => meta.ws === ctx.ws && meta.streamId === msg.payload.streamId && meta.targetId === msg.payload.targetId
          && meta.pid === msg.payload.targetPid && meta.windowId === msg.payload.targetWindowId,
        () => msg.payload.switched === true ? { ok: true, value: undefined }
          : { ok: false, error: new Error('主机未切换到所选窗口：' + msg.payload.reason) },
      ),
    },
    {
      on: 'remote-window-stream-quality-result',
      handle: (msg) => {
        if (msg.type !== 'remote-window-stream-quality-result') return false;
        const handled = rpcTable.settleIf(
          'stream-quality',
          msg.payload.requestId,
          (meta) =>
            meta.streamId === msg.payload.streamId
            && meta.streamGroupId === msg.payload.streamGroupId
            && meta.revision === msg.payload.revision,
          () => {
            if (msg.payload.status === 'applied' || msg.payload.status === 'degraded-unknown-bitrate') {
              return { ok: true, value: msg.payload };
            }
            const error = new Error(msg.payload.error?.message || 'Remote window stream quality rejected');
            error.name = msg.payload.error?.code || 'remote_window_stream_quality_rejected';
            return { ok: false, error };
          },
        );
        const observed = notifySubscribers(msg);
        return handled || observed;
      },
    },
    {
      on: 'remote-window-input-ack',
      handle: (msg) => msg.type === 'remote-window-input-ack' && acceptRemoteWindowInputAck(msg),
    },
    {
      on: 'remote-window-browser-user-agent-result',
      handle: (msg) => {
        if (msg.type !== 'remote-window-browser-user-agent-result') return false;
        const handled = rpcTable.settleIf(
          'browser-user-agent',
          msg.payload.requestId,
          () => true,
          () => {
            if (msg.payload.status === 'applied') {
              return { ok: true, value: msg.payload };
            }
            const error = new Error(msg.payload.error?.message || 'Browser user-agent rejected');
            error.name = msg.payload.error?.code || 'remote_window_browser_cdp_failed';
            return { ok: false, error };
          },
        );
        return notifySubscribers(msg) || handled;
      },
    },
    {
      on: 'remote-window-error',
      handle: (msg) => {
        if (msg.type !== 'remote-window-error') return false;
        const handled = runtime.handleError(msg.payload);
        const observed = notifySubscribers(msg);
        return handled || observed;
      },
    },
  ];

  const runtime = {
    requestClipboardText(sessionId: string, options: {
      ws: BridgeTransportSocket;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const requestId = `rw-clip-${now()}-${Math.random().toString(36).slice(2)}`;
      return rpcTable.begin('clipboard-text', requestId, { sessionId, ws: options.ws }, () =>
        sendClientMessage(sessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-clipboard-get', payload: { requestId, explicitText: true },
        }));
    },

    requestTargets(sessionId: string, options: {
      ws: BridgeTransportSocket;
      request?: Omit<RemoteWindowStreamRequestPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      if (!targetSessionId) {
        throw new Error('No target session for remote window catalog');
      }
      const requestId = `rw-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      const payload: RemoteWindowStreamRequestPayload = {
        requestId,
        includeAppWindows: options.request?.includeAppWindows ?? true,
        includeIterm2: options.request?.includeIterm2 ?? true,
      };
      return rpcTable.begin('targets', requestId, { sessionId: targetSessionId, ws: options.ws }, () => {
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-targets-request',
          payload,
        });
      });
    },

    requestStreamStart(sessionId: string, options: {
      ws: BridgeTransportSocket;
      streamId: string;
      clientInstanceId?: string;
      takeover?: boolean;
      revision?: number;
      target: RemoteWindowStreamTargetManifest;
      selectedTargets?: RemoteWindowStreamTargetManifest[];
      workspaceAtlas?: boolean;
      workspaceAtlasSlots?: number[];
      workspacePreparation?: WorkspacePreparation;
      workspaceSocket?: () => BridgeTransportSocket;
      purpose?: RemoteWindowStreamPurpose;
      mediaPlan: RemoteWindowStreamStartRequestV2Payload['mediaPlan'];
      mediaPlanVersion: 2;
      iceServers?: Array<Record<string, unknown>>;
      iceTransportPolicy?: 'all' | 'relay';
      evictStreamId?: string;
      videoProfile: RemoteWindowVideoProfile;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      if (!targetSessionId) {
        throw new Error('No target session for remote window stream');
      }
      const streamId = options.streamId.trim();
      if (!streamId) {
        throw new Error('Remote window stream start requires streamId');
      }
      const requestId = `rw-start-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      const evictStreamId = options.evictStreamId?.trim();
      let epoch: string | undefined;
      let cancelled = false;
      const decide = async (action: 'commit' | 'cancel') => {
        if (action === 'commit' && (!epoch || cancelled)) throw new Error('候选分区尚未准备好或已取消');
        if (action === 'cancel') cancelled = true;
        const expectedEpoch = epoch;
        const ack = await runtime.sendStreamQuality(targetSessionId, {
          ws: options.workspaceSocket?.() ?? options.ws, sendSocketPayload: options.sendSocketPayload,
          payload: {
            streamId, streamGroupId: streamId, targetId: options.target.streamTargetId,
            mediaPlan: options.mediaPlan, mediaPlanVersion: 2, revision: 1,
            videoProfile: options.videoProfile, purpose: options.purpose,
            workspaceAction: action, workspaceRequestId: requestId, workspaceAttemptId: streamId,
            workspaceEpoch: expectedEpoch,
          },
        });
        if (ack.status !== 'applied' || ack.accepted !== true || ack.workspaceAction !== action
          || ack.workspaceRequestId !== requestId || ack.workspaceAttemptId !== streamId
          || ack.targetId !== options.target.streamTargetId || (expectedEpoch && ack.workspaceEpoch !== expectedEpoch)) {
          throw new Error(ack.reason || '主机未确认本次分区操作');
        }
      };
      return rpcTable.begin('stream-start', requestId, { sessionId: targetSessionId, streamId }, () => {
        options.workspacePreparation?.({ commit: () => decide('commit'), cancel: () => decide('cancel') });
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-stream-start-v2-request',
          payload: {
            requestId,
            streamId,
            clientInstanceId: options.clientInstanceId ?? resolveDefaultRemoteWindowClientInstanceId(),
            ...(options.workspacePreparation ? { workspaceAttemptId: streamId } : {}),
            ...(options.takeover ? { takeover: true } : {}),
            ...(options.purpose ? { purpose: options.purpose } : {}),
            mediaPlan: options.mediaPlan,
            mediaPlanVersion: 2,
            target: options.target,
            ...(options.selectedTargets ? { selectedTargets: options.selectedTargets } : {}),
            ...(options.workspaceAtlas ? { workspaceAtlas: true, workspaceAtlasSlots: options.workspaceAtlasSlots } : {}),
            ...(options.iceServers ? { iceServers: options.iceServers } : {}),
            ...(options.iceTransportPolicy ? { iceTransportPolicy: options.iceTransportPolicy } : {}),
            ...(evictStreamId ? { evictStreamId } : {}),
            videoProfile: options.videoProfile,
          } satisfies RemoteWindowStreamStartRequestV2Payload,
        });
      }).then(reply => {
        if (options.workspacePreparation) {
          if (cancelled) throw new Error('候选分区已取消');
          if (!('workspaceAttemptId' in reply) || reply.workspaceAttemptId !== streamId
            || typeof reply.workspaceEpoch !== 'string' || !reply.workspaceEpoch.trim()) {
            throw new Error('主机未返回本次候选分区的确认版本');
          }
          epoch = reply.workspaceEpoch;
        }
        if (!options.workspaceAtlas) return reply;
        const requested = options.selectedTargets;
        const positions = options.workspaceAtlasSlots;
        const layout = 'tiledLayout' in reply ? reply.tiledLayout : undefined;
        const confirmed = 'workspaceAtlasSlots' in reply ? reply.workspaceAtlasSlots : undefined;
        if (!requested || !positions || !layout || !Array.isArray(confirmed)
          || layout.cols !== 2 || layout.rows !== 2 || !Array.isArray(layout.slots)
          || layout.slots.length !== requested.length || confirmed.length !== requested.length
          || new Set(confirmed).size !== requested.length
          || layout.slots.some((tile, index) => {
            const member = requested[positions.indexOf(confirmed[index])];
            return !member || tile?.targetId !== member.streamTargetId || tile.pid !== member.videoTarget.pid
              || tile.windowId !== Number(member.videoTarget.windowId);
          })) throw new Error('主机确认的分区与请求的窗口或格号不一致');
        return reply;
      });
    },

    sendStreamAnswerV2(sessionId: string, options: {
      ws: BridgeTransportSocket;
      payload: RemoteWindowStreamAnswerV2Payload;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      if (!targetSessionId || !options.payload.streamId || !options.payload.requestId) {
        throw new Error('Remote window v2 answer requires sessionId, streamId, and requestId');
      }
      sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
        type: 'remote-window-stream-answer-v2',
        payload: options.payload,
      });
    },

    sendStreamQuality(sessionId: string, options: {
      ws: BridgeTransportSocket;
      payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.payload.streamId.trim();
      const targetId = options.payload.targetId.trim();
      if (!targetSessionId || !streamId || !targetId) {
        throw new Error('Remote window stream quality requires sessionId, streamId, and targetId');
      }
      const requestId = `rw-quality-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      return rpcTable.begin(
        'stream-quality',
        requestId,
        {
          sessionId: targetSessionId,
          streamId,
          streamGroupId: options.payload.streamGroupId,
          revision: options.payload.revision,
        },
        () => {
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-stream-quality-request',
            payload: {
              ...options.payload,
              streamId,
              targetId,
              requestId,
            },
          });
        },
      );
    },

    sendBrowserUserAgent(sessionId: string, options: {
      ws: BridgeTransportSocket;
      target: RemoteWindowStreamTargetManifest;
      userAgent: RemoteWindowBrowserUserAgent;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      if (!targetSessionId || !options.target.streamTargetId) {
        throw new Error('Browser user-agent requires sessionId and target');
      }
      const requestId = `rw-browser-ua-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      return rpcTable.begin('browser-user-agent', requestId, { sessionId: targetSessionId }, () => {
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-browser-user-agent-request',
          payload: { requestId, target: options.target, userAgent: options.userAgent },
        });
      });
    },

    sendStreamUpdateFocus(sessionId: string, options: {
      ws: BridgeTransportSocket;
      streamId: string;
      confirmWorkspaceFocus?: boolean;
      revision?: number;
      target: RemoteWindowStreamTargetManifest;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.streamId.trim();
      if (!targetSessionId || !streamId) {
        throw new Error('Remote window stream update focus requires sessionId and streamId');
      }
      const requestId = `rw-focus-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      const send = () => sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
        type: 'remote-window-stream-update-focus',
        payload: {
          requestId,
          streamId,
          revision: options.revision ?? 1,
          target: options.target,
        },
      });
      if (!options.confirmWorkspaceFocus) return send();
      return rpcTable.begin('workspace-focus', requestId, {
        sessionId: targetSessionId, ws: options.ws, streamId, targetId: options.target.streamTargetId,
        pid: options.target.videoTarget.pid, windowId: Number(options.target.videoTarget.windowId),
      }, send);
    },

    sendStreamIceCandidate(sessionId: string, options: {
      ws: BridgeTransportSocket;
      streamId: string;
      requestId?: string;
      purpose?: RemoteWindowStreamPurpose;
      candidate: RemoteWindowStreamIceCandidate;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.streamId.trim();
      if (!targetSessionId || !streamId) {
        throw new Error('Remote window stream candidate requires sessionId and streamId');
      }
      sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
        type: 'remote-window-stream-ice-candidate',
        payload: {
          streamId,
          ...(options.requestId ? { requestId: options.requestId } : {}),
          ...(options.purpose ? { purpose: options.purpose } : {}),
          candidate: options.candidate,
        },
      });
    },

    stopStream(sessionId: string, options: {
      ws: BridgeTransportSocket;
      streamId: string;
      purpose?: RemoteWindowStreamPurpose;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.streamId.trim();
      if (!targetSessionId || !streamId) {
        throw new Error('Remote window stream stop requires sessionId and streamId');
      }
      const requestId = `rw-stop-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      cancelStreamInput(streamId);
      return rpcTable.begin('stream-stop', requestId, { sessionId: targetSessionId, streamId }, () => {
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-stream-stop-request',
          payload: {
            requestId,
            streamId,
            ...(options.purpose ? { purpose: options.purpose } : {}),
          },
        });
      });
    },

    requestStreamClose(sessionId: string, options: {
      ws: BridgeTransportSocket;
      streamId: string;
      targetId: string;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.streamId.trim();
      const targetId = options.targetId.trim();
      if (!targetSessionId || !streamId || !targetId) {
        throw new Error('Remote window close requires sessionId, streamId, and targetId');
      }
      const requestId = `rw-close-${now()}-${Math.random().toString(36).slice(2, 8)}`;
      const payload: RemoteWindowCloseRequestPayload = {
        requestId,
        sessionId: targetSessionId,
        streamId,
        targetId,
      };
      return rpcTable.begin(
        'stream-close',
        requestId,
        { sessionId: targetSessionId, streamId, targetId },
        () => {
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-close-request',
            payload,
          });
        },
      );
    },

    sendInputEvent(sessionId: string, options: {
      ws: BridgeTransportSocket;
      payload: RemoteWindowInputEventPayload;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.payload.streamId.trim();
      if (!targetSessionId || !streamId || !options.payload.targetId.trim()) {
        throw new Error('Remote window input requires sessionId, streamId, and targetId');
      }
      return enqueueRemoteWindowInput({
        sessionId: targetSessionId,
        ws: options.ws,
        payload: {
          ...options.payload,
          streamId,
          targetId: options.payload.targetId.trim(),
        },
        sendSocketPayload: options.sendSocketPayload,
      });
    },

    sendWindowResizeEvent(sessionId: string, options: {
      ws: BridgeTransportSocket;
      payload: RemoteWindowInputEventPayload;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    }) {
      const targetSessionId = sessionId.trim();
      const streamId = options.payload.streamId.trim();
      if (
        !targetSessionId
        || !streamId
        || !options.payload.targetId.trim()
        || options.payload.event.kind !== 'window-resize'
      ) {
        throw new Error('Remote window resize requires sessionId, streamId, targetId, and window-resize event');
      }
      return enqueueRemoteWindowInput({
        sessionId: targetSessionId,
        ws: options.ws,
        payload: {
          ...options.payload,
          streamId,
          targetId: options.payload.targetId.trim(),
        },
        sendSocketPayload: options.sendSocketPayload,
      });
    },

    handleTargetsResponse(payload: RemoteWindowStreamTargetsResponsePayload, ws: BridgeTransportSocket | undefined) {
      return rpcTable.resolveIf('targets', payload.requestId, (meta) => meta.ws === ws, payload);
    },

    handleStreamStarted(payload: RemoteWindowStreamStartedPayload) {
      return rpcTable.resolveIf('stream-start', payload.requestId, (meta) => meta.streamId === payload.streamId, payload);
    },

    handleStreamOfferV2(payload: RemoteWindowStreamStartedOfferV2Payload) {
      return rpcTable.resolveIf('stream-start', payload.requestId, (meta) => meta.streamId === payload.streamId, payload);
    },

    handleError(payload: RemoteWindowStreamErrorPayload) {
      return rpcTable.rejectError(payload, buildRemoteWindowError);
    },

    dispatch(msg: RemoteWindowControlMessage, ws?: BridgeTransportSocket) {
      return evaluateFrameDispatchTable(controlDispatchTable, msg, { ws });
    },

    subscribe(handler: RemoteWindowMessageSubscriber) {
      subscribers.add(handler);
      return () => {
        subscribers.delete(handler);
      };
    },

    subscribeInputOutcome(handler: RemoteWindowInputOutcomeSubscriber) {
      inputOutcomeSubscribers.add(handler);
      return () => {
        inputOutcomeSubscribers.delete(handler);
      };
    },

    teardownTransport(sessionId: string, reason = 'Remote window transport torn down') {
      const targetSessionId = sessionId.trim();
      if (!targetSessionId) {
        return;
      }
      cancelSessionInput(targetSessionId);
      rpcTable.rejectBySession(targetSessionId, reason);
    },

    dispose(reason = 'Session provider disposed before remote window request completed') {
      rpcTable.rejectAll(reason);
      [...reliableInputQueue].forEach((pending) => settleReliableInputAsCancelled(pending));
      if (reliableInputInFlight) {
        settleReliableInputAsCancelled(reliableInputInFlight);
      }
      clearContinuousFlushTimer();
      pendingContinuousInput.clear();
      clearReliableInputAckTimer();
      reliableInputQueue.splice(0);
      reliableInputInFlight = null;
      subscribers.clear();
      inputOutcomeSubscribers.clear();
    },

    getPendingCount() {
      return rpcTable.size();
    },

    getPendingRequestIds() {
      return rpcTable.keys();
    },
  };

  return runtime;
}

export type RemoteWindowMessageRuntime = ReturnType<typeof createRemoteWindowMessageRuntime>;
