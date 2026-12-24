// @policy-table
import {
  buildFrameDispatchSet,
  createRpcTransactionTable,
  createStorageSchemaTable,
  evaluateFrameDispatchTable,
  readAutoRemoteAudioEnabled,
  type FrameDispatchRow,
} from '@zterm/shared';
import type {
  ClientMessage,
  RemoteWindowBrowserUserAgent,
  RemoteWindowCloseRequestPayload,
  RemoteWindowLaunchRequestPayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowInputDeliveryControl,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamIceCandidate,
  RemoteWindowStreamIceCandidatePayload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamRequestPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartRequestV2Payload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowVideoProfile,
  ServerMessage,
} from './types';
import type { BridgeTransportSocket } from './traversal/types';
import {
  REMOTE_WINDOW_INPUT_ACK_CHIPS,
  REMOTE_WINDOW_INPUT_ACK_COLD_SLOT,
  REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS,
  REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS,
  REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT,
  REMOTE_WINDOW_INPUT_MAX_PIPELINED_KEYS,
  REMOTE_WINDOW_INPUT_PERMISSION_DENIED,
  REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS,
  REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS,
  REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS,
  REMOTE_WINDOW_QUALITY_SETTLE_CHIPS,
  REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
  REMOTE_WINDOW_RPC_SPEC_TABLE,
  REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS,
  REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
  buildRemoteWindowError,
  canPipelineReliableInput,
  isRemoteWindowStreamCleanupReleased,
  projectRemoteWindowCleanupResult,
  verifyWorkspacePreparationDecisionAck,
  type RemoteWindowRpcKind,
  type RemoteWindowRpcMetaMap,
  type RemoteWindowRpcResultMap,
} from './remote-window-message-chips';

export {
  REMOTE_WINDOW_INPUT_ACTION_DEADLINE_MS,
  REMOTE_WINDOW_INPUT_PERMISSION_DENIED,
  REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS,
  REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS,
  REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS,
  REMOTE_WINDOW_RPC_SPEC_TABLE,
  REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_QUALITY_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_STOP_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS,
  isRemoteWindowStreamCleanupReleased,
  projectRemoteWindowCleanupResult,
};

export type WorkspacePreparation = (control: {
  commit: () => Promise<void>;
  cancel: () => Promise<void>;
}) => void;

export type RemoteWindowControlMessage = Extract<
  ServerMessage,
  | { type: 'remote-window-targets-response' }
  | { type: 'remote-clipboard-data' }
  | { type: 'remote-window-shortcuts-state' }
  | { type: 'remote-window-move-app-to-display-result' }
  | { type: 'remote-window-encoder-priority-result' }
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
  | { type: 'remote-window-launch-result' }
  | { type: 'remote-window-unlock-status-response' }
  | { type: 'remote-window-unlock-response' }
>;

type RemoteWindowInputClientMessage = Extract<ClientMessage, { type: 'remote-window-input' }>;

interface PendingRemoteWindowReliableInput {
  sessionId: string;
  ws: BridgeTransportSocket;
  payload: RemoteWindowInputEventPayload;
  control: RemoteWindowInputDeliveryControl;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  dispatchedToSocket?: boolean;
}

interface PendingRemoteWindowContinuousInput extends PendingRemoteWindowReliableInput {
  control: RemoteWindowInputDeliveryControl & { lane: 'continuous' };
}

type RemoteWindowMessageSubscriber = (msg: RemoteWindowControlMessage) => void | Promise<unknown>;

export type RemoteWindowInputDeliveryOutcomeStatusV1 = 'delivered' | 'failed' | 'cancelled';
export type RemoteWindowInputDeliveryOutcomeSourceV1 =
  | 'daemon-ack'
  | 'client-send'
  | 'client-timeout'
  | 'client-teardown';
export type RemoteWindowInputDeliveryOutcomeExecutionV1 =
  | 'confirmed'
  | 'not-dispatched'
  | 'unconfirmed';

export interface RemoteWindowInputDeliveryOutcomeV1 {
  sequence: string;
  streamId: string;
  targetId: string;
  status: RemoteWindowInputDeliveryOutcomeStatusV1;
  source: RemoteWindowInputDeliveryOutcomeSourceV1;
  execution: RemoteWindowInputDeliveryOutcomeExecutionV1;
  error?: { code: string; message: string };
}

type RemoteWindowInputOutcomeSubscriber = (
  outcome: RemoteWindowInputDeliveryOutcomeV1,
) => void | Promise<unknown>;
type RemoteWindowListenerPhase = 'ice-candidate' | 'status' | 'input-outcome' | 'input-send';

const REMOTE_WINDOW_CONTROL_TYPE_SCHEMA: readonly FrameDispatchRow<
  RemoteWindowControlMessage,
  unknown
>[] = [
  { on: 'remote-window-targets-response', handle: () => true },
  { on: 'remote-clipboard-data', handle: () => true },
  { on: 'remote-window-shortcuts-state', handle: () => true },
  { on: 'remote-window-move-app-to-display-result', handle: () => true },
  { on: 'remote-window-encoder-priority-result', handle: () => true },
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
  { on: 'remote-window-launch-result', handle: () => true },
  { on: 'remote-window-unlock-status-response', handle: () => true },
  { on: 'remote-window-unlock-response', handle: () => true },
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
  const reliableInputInFlightList: PendingRemoteWindowReliableInput[] = [];
  const reliableInputAckTimers = new Map<string, number>();
  let continuousFlushTimer: number | null = null;
  let nextInputSequence = 1;
  const subscribers = new Set<RemoteWindowMessageSubscriber>();
  const inputOutcomeSubscribers = new Set<RemoteWindowInputOutcomeSubscriber>();

  const dispatchListener = <TPayload,>(
    phase: RemoteWindowListenerPhase,
    handler: ((payload: TPayload) => void | Promise<unknown>) | undefined,
    payload: TPayload,
  ) => {
return (!handler) ? (() => { return false; })() : (() => {
try {
      void Promise.resolve(handler(payload)).catch((error) => {
        input?.onListenerError?.(phase, error);
      });
    } catch (error) {
      input?.onListenerError?.(phase, error);
    }
return true;
})();
};

  const notifyInputOutcomeSubscribers = (outcome: RemoteWindowInputDeliveryOutcomeV1) => {
    inputOutcomeSubscribers.forEach((handler) => {
      dispatchListener('input-outcome', handler, outcome);
    });
  };

  const notifySubscribers = (msg: RemoteWindowControlMessage) => {
return (subscribers.size === 0) ? (() => { return false; })() : (() => {
subscribers.forEach((handler) => {
      dispatchListener('status', handler, msg);
    });
return true;
})();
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

  const clearReliableInputAckTimer = (sequence: string) => {
    const timer = reliableInputAckTimers.get(sequence);
    ((timer !== undefined) ? (() => {
      clearTimeoutFn(timer);
      reliableInputAckTimers.delete(sequence);
    })() : undefined);
  };

  const clearAllReliableInputAckTimers = () => {
    for (const timer of reliableInputAckTimers.values()) {
      clearTimeoutFn(timer);
    }
    reliableInputAckTimers.clear();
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
const inFlightIndex = reliableInputInFlightList.indexOf(pending);
return (queuedIndex === -1 && inFlightIndex === -1) ? (() => { return false; })() : (() => {
((queuedIndex !== -1) ? (() => {
      reliableInputQueue.splice(queuedIndex, 1);
    })() : undefined);
((inFlightIndex !== -1) ? (() => {
      clearReliableInputAckTimer(pending.control.sequence);
      reliableInputInFlightList.splice(inFlightIndex, 1);
    })() : undefined);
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
})();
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
      ((pending.control.sequence === immediateSequence) ? (() => {
        throw error;
      })() : undefined);
      pumpReliableInput();
      return;
    }
    ((reliableInputInFlightList.includes(pending)) ? (() => {
      armReliableInputAckTimeout(pending);
    })() : undefined);
  };

  const armReliableInputAckTimeout = (pending: PendingRemoteWindowReliableInput) => {
    const seq = pending.control.sequence;
    clearReliableInputAckTimer(seq);
    const timer = setTimeoutFn(() => {
reliableInputAckTimers.delete(seq);
return (!reliableInputInFlightList.includes(pending)) ? (() => { return; })() : (pending.control.attempt < REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS) ? (() => {
        retryReliableInput(pending);
        return;
      })() : (() => {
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
})();
}, REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS) as unknown as number;
    reliableInputAckTimers.set(seq, timer);
  };

  const clearContinuousFlushTimer = () => {
    ((continuousFlushTimer !== null) ? (() => {
      clearTimeoutFn(continuousFlushTimer);
      continuousFlushTimer = null;
    })() : undefined);
  };

  const flushContinuousInput = (_force = false) => {
    clearContinuousFlushTimer();
    const pendingKeys = [...pendingContinuousInput.keys()];
    pendingKeys.forEach((key) => {
const sample = pendingContinuousInput.get(key);
return (!sample) ? (() => { return; })() : (() => {
pendingContinuousInput.delete(key);
try {
        sendRemoteWindowInputMessage(sample);
      } catch (error) {
        input?.onListenerError?.('input-send', error);
      }
})();
});
    return pendingKeys.length > 0;
  };

  const pumpReliableInput = (immediateSequence?: string) => {
return (reliableInputQueue.length === 0) ? (() => {
      ((reliableInputInFlightList.length === 0) ? (() => {
        flushContinuousInput();
      })() : undefined);
      return;
    })() : (() => {
while (reliableInputQueue.length > 0) {
      const head = reliableInputQueue[0]!;
      const canDispatch = reliableInputInFlightList.length === 0
        || canPipelineReliableInput({
          inFlightKinds: reliableInputInFlightList.map((item) => item.payload.event.kind),
          nextKind: head.payload.event.kind,
          sameScope: reliableInputInFlightList.every(
            (item) =>
              item.sessionId === head.sessionId
              && item.payload.streamId === head.payload.streamId
              && item.payload.targetId === head.payload.targetId,
          ),
          maxPipelinedKeys: REMOTE_WINDOW_INPUT_MAX_PIPELINED_KEYS,
        });
      for (let __policyOnce8 = (!canDispatch) ? 1 : 0; __policyOnce8-- > 0;) { return; }
      const next = reliableInputQueue.shift()!;
      reliableInputInFlightList.push(next);
      flushContinuousInput(true);
      ((reliableInputInFlightList.includes(next)) ? (() => {
        sendReliableInput(next, immediateSequence);
      })() : undefined);
    }
})();
};

  const scheduleContinuousInputFlush = () => {
return (continuousFlushTimer !== null) ? (() => { return; })() : (() => {
continuousFlushTimer = setTimeoutFn(() => {
      continuousFlushTimer = null;
      flushContinuousInput();
    }, REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS) as unknown as number;
})();
};

  const buildInputSequence = () => `rw-input-${now()}-${nextInputSequence++}`;

  const enqueueRemoteWindowInput = (pending: Omit<PendingRemoteWindowReliableInput, 'control'>) => {
const existingKey = [
      pending.sessionId,
      pending.payload.streamId,
      pending.payload.targetId,
      pending.payload.layoutGeneration ?? '',
      pending.payload.event.kind,
      ...(pending.payload.event.kind === 'gamepad' ? [String(pending.payload.event.padIndex)] : []),
    ].join('|');
const existingContinuous = pendingContinuousInput.get(existingKey);
const plan = REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS.run(REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT, {
      sessionId: pending.sessionId,
      payload: pending.payload,
      existingContinuousPayload: existingContinuous?.payload,
      nowMs: now(),
      generatedSequence: buildInputSequence(),
    });
return (plan.action === 'enqueue-reliable-action') ? (() => {
      reliableInputQueue.push({
        ...pending,
        payload: plan.normalizedPayload,
        control: plan.control,
      });
      pumpReliableInput(plan.control.sequence);
      return plan.control.sequence;
    })() : (() => {
pendingContinuousInput.set(plan.continuousKey, {
      ...pending,
      payload: plan.normalizedPayload,
      control: { ...plan.control, lane: 'continuous' },
    });
scheduleContinuousInputFlush();
return plan.control.sequence;
})();
};

  const acceptRemoteWindowInputAck = (
    message: Extract<RemoteWindowControlMessage, { type: 'remote-window-input-ack' }>,
  ) => {
const control = message.control;
const inFlight = reliableInputInFlightList.find((item) => item.control.sequence === control.sequence)
      ?? reliableInputInFlightList[0]
      ?? null;
const ackAction = REMOTE_WINDOW_INPUT_ACK_CHIPS.run(REMOTE_WINDOW_INPUT_ACK_COLD_SLOT, {
      inFlight: inFlight
        ? {
            sequence: inFlight.control.sequence,
            attempt: inFlight.control.attempt,
            streamId: inFlight.payload.streamId,
            targetId: inFlight.payload.targetId,
            eventKind: inFlight.payload.event.kind,
          }
        : null,
      ackSequence: control.sequence,
      ackAccepted: control.accepted,
      ackRetryable: control.retryable,
      ackErrorCode: control.error?.code,
      ackStreamId: message.payload.streamId,
      ackTargetId: message.payload.targetId,
      ackTargetManifestId: message.payload.target?.streamTargetId,
      carriesGeometry: Boolean(message.payload.target || message.payload.capture),
      maxAttempts: REMOTE_WINDOW_INPUT_RELIABLE_MAX_ATTEMPTS,
    });
return (ackAction === 'notify-unmatched-only') ? (() => {
      return notifySubscribers(message);
    })() : (ackAction === 'reject-mismatched-payload' || !inFlight) ? (() => {
      return false;
    })() : (() => {
clearReliableInputAckTimer(inFlight.control.sequence);
return (ackAction === 'retry-reliable-input') ? (() => {
      retryReliableInput(inFlight);
      return true;
    })() : (() => {
settleReliableInput(inFlight, {
      status: ackAction === 'settle-delivered-confirmed' ? 'delivered' : 'failed',
      source: 'daemon-ack',
      execution:
        ackAction === 'settle-delivered-confirmed'
          ? 'confirmed'
          : ackAction === 'settle-failed-not-dispatched'
            ? 'not-dispatched'
            : 'unconfirmed',
      ...(control.accepted || !control.error
        ? {}
        : { error: { code: control.error.code, message: control.error.message } }),
    });
notifySubscribers(message);
pumpReliableInput();
return true;
})();
})();
};

  const settleReliableInputAsCancelled = (pending: PendingRemoteWindowReliableInput) => {
    settleReliableInput(pending, {
      status: 'cancelled',
      source: 'client-teardown',
      execution: pending.dispatchedToSocket ? 'unconfirmed' : 'not-dispatched',
    });
  };

  const cancelInputsByPredicate = (
    matches: (pending: PendingRemoteWindowReliableInput) => boolean,
  ) => {
    [...reliableInputQueue].filter(matches).forEach((pending) => settleReliableInputAsCancelled(pending));
    [...reliableInputInFlightList].filter(matches).forEach((pending) => settleReliableInputAsCancelled(pending));
    for (const [key, pending] of pendingContinuousInput) {
      ((matches(pending)) ? (() => {
        pendingContinuousInput.delete(key);
      })() : undefined);
    }
    ((pendingContinuousInput.size === 0) ? (() => {
      clearContinuousFlushTimer();
    })() : undefined);
    pumpReliableInput();
  };

  const controlDispatchTable: readonly FrameDispatchRow<
    RemoteWindowControlMessage,
    { ws?: BridgeTransportSocket }
  >[] = [
    {
      on: 'remote-window-targets-response',
      handle: (msg, ctx) =>
        msg.type === 'remote-window-targets-response'
        && runtime.handleTargetsResponse(msg.payload, ctx.ws),
    },
    {
      on: [
        'remote-window-shortcuts-state',
        'remote-window-move-app-to-display-result',
        'remote-window-encoder-priority-result',
        'remote-window-atlas-expanding',
        'remote-window-atlas-layout',
        'remote-window-stream-focus-result',
      ],
      handle: (msg) => notifySubscribers(msg),
    },
    {
      on: 'remote-window-stream-started',
      handle: (msg) =>
        msg.type === 'remote-window-stream-started' && runtime.handleStreamStarted(msg.payload),
    },
    {
      on: 'remote-window-stream-offer-v2',
      handle: (msg) =>
        msg.type === 'remote-window-stream-offer-v2' && runtime.handleStreamOfferV2(msg.payload),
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
return (msg.type !== 'remote-window-stream-status') ? (() => { return false; })() : (() => {
const settledStop = rpcTable.resolveIf(
          'stream-stop',
          msg.payload.requestId,
          (meta) => meta.streamId === msg.payload.streamId,
          msg.payload,
        );
return (settledStop) ? (() => {
          notifySubscribers(msg);
          return true;
        })() : (() => {
const handled = dispatchListener('status', input?.onStreamStatus, msg.payload);
const observed = notifySubscribers(msg);
return handled || observed;
})();
})();
},
    },
    {
      on: 'remote-window-close-result',
      handle: (msg) => {
return (msg.type !== 'remote-window-close-result') ? (() => { return false; })() : (() => {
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
})();
},
    },
    {
      on: 'remote-window-launch-result',
      handle: (msg) => {
return (msg.type !== 'remote-window-launch-result') ? (() => { return false; })() : (() => {
const handled = rpcTable.resolveIf(
          'stream-launch',
          msg.payload.requestId,
          (meta) => meta.sessionId === msg.payload.sessionId,
          msg.payload,
        );
const observed = notifySubscribers(msg);
return handled || observed;
})();
},
    },
    {
      on: 'remote-clipboard-data',
      handle: (msg, ctx) => {
return (msg.type !== 'remote-clipboard-data' || !msg.payload.requestId) ? (() => { return false; })() : (() => {
const { requestId, text, unchanged } = msg.payload;
return rpcTable.settleIf(
          'clipboard-text',
          requestId,
          (meta) => meta.ws === ctx.ws,
          () =>
            !unchanged && typeof text === 'string' && text.length > 0
              ? { ok: true, value: text }
              : { ok: false, error: new Error('主机剪贴板没有可取回的文字') },
        );
})();
},
    },
    {
      on: 'remote-window-stream-switched',
      handle: (msg, ctx) =>
        msg.type === 'remote-window-stream-switched'
        && rpcTable.settleIf(
          'workspace-focus',
          msg.payload.requestId,
          (meta) =>
            meta.ws === ctx.ws
            && meta.streamId === msg.payload.streamId
            && meta.targetId === msg.payload.targetId
            && meta.pid === msg.payload.targetPid
            && meta.windowId === msg.payload.targetWindowId,
          () =>
            msg.payload.switched === true
              ? { ok: true, value: undefined }
              : {
                  ok: false,
                  error: Object.assign(new Error('主机未切换到所选窗口：' + msg.payload.reason), {
                    focusSwitchReason: msg.payload.reason,
                  }),
                },
        ),
    },
    {
      on: 'remote-window-stream-quality-result',
      handle: (msg) => {
return (msg.type !== 'remote-window-stream-quality-result') ? (() => { return false; })() : (() => {
const handled = rpcTable.settleIf(
          'stream-quality',
          msg.payload.requestId,
          (meta) =>
            meta.streamId === msg.payload.streamId
            && meta.streamGroupId === msg.payload.streamGroupId
            && meta.revision === msg.payload.revision,
          () => {
const settleOutcome = REMOTE_WINDOW_QUALITY_SETTLE_CHIPS.run(REMOTE_WINDOW_QUALITY_SETTLE_TABLE, {
              status: msg.payload.status,
            });
return (settleOutcome !== 'reject-quality-error') ? (() => {
              return { ok: true, value: msg.payload };
            })() : (() => {
const error = new Error(
              msg.payload.error?.message || 'Remote window stream quality rejected',
            );
error.name = msg.payload.error?.code || 'remote_window_stream_quality_rejected';
return { ok: false, error };
})();
},
        );
const observed = notifySubscribers(msg);
return handled || observed;
})();
},
    },
    {
      on: 'remote-window-input-ack',
      handle: (msg) => msg.type === 'remote-window-input-ack' && acceptRemoteWindowInputAck(msg),
    },
    {
      on: 'remote-window-browser-user-agent-result',
      handle: (msg) => {
return (msg.type !== 'remote-window-browser-user-agent-result') ? (() => { return false; })() : (() => {
const handled = rpcTable.settleIf(
          'browser-user-agent',
          msg.payload.requestId,
          () => true,
          () => {
return (msg.payload.status === 'applied') ? (() => {
              return { ok: true, value: msg.payload };
            })() : (() => {
const error = new Error(msg.payload.error?.message || 'Browser user-agent rejected');
error.name = msg.payload.error?.code || 'remote_window_browser_cdp_failed';
return { ok: false, error };
})();
},
        );
return notifySubscribers(msg) || handled;
})();
},
    },
    {
      on: 'remote-window-unlock-status-response',
      handle: (msg, ctx) => {
return (msg.type !== 'remote-window-unlock-status-response') ? (() => { return false; })() : (() => {
const handled = rpcTable.resolveIf(
          'unlock-status',
          msg.payload.requestId,
          (meta) => meta.ws === ctx.ws,
          msg.payload,
        );
const observed = notifySubscribers(msg);
return handled || observed;
})();
},
    },
    {
      on: 'remote-window-unlock-response',
      handle: (msg, ctx) => {
return (msg.type !== 'remote-window-unlock-response') ? (() => { return false; })() : (() => {
const handled = rpcTable.resolveIf(
          'unlock-host',
          msg.payload.requestId,
          (meta) => meta.ws === ctx.ws,
          msg.payload,
        );
const observed = notifySubscribers(msg);
return handled || observed;
})();
},
    },
    {
      on: 'remote-window-error',
      handle: (msg) => {
return (msg.type !== 'remote-window-error') ? (() => { return false; })() : (() => {
const handled = runtime.handleError(msg.payload);
const observed = notifySubscribers(msg);
return handled || observed;
})();
},
    },
  ];

  const runtime = {
    requestClipboardText(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
      const requestId = `rw-clip-${now()}-${Math.random().toString(36).slice(2)}`;
      return rpcTable.begin('clipboard-text', requestId, { sessionId, ws: options.ws }, () =>
        sendClientMessage(sessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-clipboard-get',
          payload: { requestId, explicitText: true },
        }),
      );
    },

    requestTargets(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        request?: Omit<RemoteWindowStreamRequestPayload, 'requestId'>;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId) ? (() => {
        throw new Error('No target session for remote window catalog');
      })() : (() => {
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
})();
},

    requestStreamStart(
      sessionId: string,
      options: {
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
        joinGroupId?: string;
        networkPathHint?: 'lan' | 'wan';
        networkPriorityPreference?: 'lan' | 'wan';
        videoProfile: RemoteWindowVideoProfile;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId) ? (() => {
        throw new Error('No target session for remote window stream');
      })() : (() => {
const streamId = options.streamId.trim();
return (!streamId) ? (() => {
        throw new Error('Remote window stream start requires streamId');
      })() : (() => {
const requestId = `rw-start-${now()}-${Math.random().toString(36).slice(2, 8)}`;
const evictStreamId = options.evictStreamId?.trim();
const joinGroupId = options.joinGroupId?.trim();
let epoch: string | undefined;
let cancelled = false;
const decide = async (action: 'commit' | 'cancel') => {
return (action === 'commit' && (!epoch || cancelled)) ? (() => {
          throw new Error('候选分区尚未准备好或已取消');
        })() : (async () => {
((action === 'cancel') ? (() => { cancelled = true; })() : undefined);
const expectedEpoch = epoch;
const ack = await runtime.sendStreamQuality(targetSessionId, {
          ws: options.workspaceSocket?.() ?? options.ws,
          sendSocketPayload: options.sendSocketPayload,
          payload: {
            streamId,
            streamGroupId: streamId,
            targetId: options.target.streamTargetId,
            mediaPlan: options.mediaPlan,
            mediaPlanVersion: 2,
            revision: 1,
            videoProfile: options.videoProfile,
            purpose: options.purpose,
            workspaceAction: action,
            workspaceRequestId: requestId,
            workspaceAttemptId: streamId,
            workspaceEpoch: expectedEpoch,
          },
        });
verifyWorkspacePreparationDecisionAck({
          ack,
          action,
          requestId,
          streamId,
          targetId: options.target.streamTargetId,
          expectedEpoch,
        });
})();
};
return rpcTable
        .begin('stream-start', requestId, { sessionId: targetSessionId, streamId }, () => {
          options.workspacePreparation?.({
            commit: () => decide('commit'),
            cancel: () => decide('cancel'),
          });
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-stream-start-v2-request',
            payload: {
              requestId,
              streamId,
              clientInstanceId:
                options.clientInstanceId ?? resolveDefaultRemoteWindowClientInstanceId(),
              ...(options.workspacePreparation ? { workspaceAttemptId: streamId } : {}),
              ...(options.takeover ? { takeover: true } : {}),
              ...(options.purpose ? { purpose: options.purpose } : {}),
              mediaPlan: options.mediaPlan,
              mediaPlanVersion: 2,
              target: options.target,
              ...(options.selectedTargets ? { selectedTargets: options.selectedTargets } : {}),
              ...(options.workspaceAtlas
                ? { workspaceAtlas: true, workspaceAtlasSlots: options.workspaceAtlasSlots }
                : {}),
              ...(options.iceServers ? { iceServers: options.iceServers } : {}),
              ...(options.iceTransportPolicy
                ? { iceTransportPolicy: options.iceTransportPolicy }
                : {}),
              ...(evictStreamId ? { evictStreamId } : {}),
              ...(joinGroupId ? { joinGroupId } : {}),
              ...(options.networkPathHint ? { networkPathHint: options.networkPathHint } : {}),
              ...(options.networkPriorityPreference ? { networkPriorityPreference: options.networkPriorityPreference } : {}),
              audioEnabled: readAutoRemoteAudioEnabled(),
              videoProfile: options.videoProfile,
            } satisfies RemoteWindowStreamStartRequestV2Payload,
          });
        })
        .then((reply) => {
const verified = REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS.run(REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE, {
            streamId,
            hasWorkspacePreparation: Boolean(options.workspacePreparation) && !joinGroupId,
            isCancelled: cancelled,
            workspaceAtlas: Boolean(options.workspaceAtlas) && !joinGroupId,
            selectedTargets: options.selectedTargets,
            workspaceAtlasSlots: options.workspaceAtlasSlots,
            reply,
          });
return (verified.errorMessage) ? (() => {
            throw new Error(verified.errorMessage);
          })() : (() => {
((verified.workspaceEpoch) ? (() => {
            epoch = verified.workspaceEpoch;
          })() : undefined);
return reply;
})();
});
})();
})();
},

    sendStreamAnswerV2(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        payload: RemoteWindowStreamAnswerV2Payload;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId || !options.payload.streamId || !options.payload.requestId) ? (() => {
        throw new Error('Remote window v2 answer requires sessionId, streamId, and requestId');
      })() : (() => {
sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
        type: 'remote-window-stream-answer-v2',
        payload: options.payload,
      });
})();
},

    sendStreamQuality(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.payload.streamId.trim();
const targetId = options.payload.targetId.trim();
return (!targetSessionId || !streamId || !targetId) ? (() => {
        throw new Error('Remote window stream quality requires sessionId, streamId, and targetId');
      })() : (() => {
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
})();
},

    sendBrowserUserAgent(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        target: RemoteWindowStreamTargetManifest;
        userAgent: RemoteWindowBrowserUserAgent;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId || !options.target.streamTargetId) ? (() => {
        throw new Error('Browser user-agent requires sessionId and target');
      })() : (() => {
const requestId = `rw-browser-ua-${now()}-${Math.random().toString(36).slice(2, 8)}`;
return rpcTable.begin('browser-user-agent', requestId, { sessionId: targetSessionId }, () => {
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-browser-user-agent-request',
          payload: { requestId, target: options.target, userAgent: options.userAgent },
        });
      });
})();
},

    sendStreamUpdateFocus(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        streamId: string;
        confirmWorkspaceFocus?: boolean;
        revision?: number;
        target: RemoteWindowStreamTargetManifest;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.streamId.trim();
return (!targetSessionId || !streamId) ? (() => {
        throw new Error('Remote window stream update focus requires sessionId and streamId');
      })() : (() => {
const requestId = `rw-focus-${now()}-${Math.random().toString(36).slice(2, 8)}`;
const send = () =>
        sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
          type: 'remote-window-stream-update-focus',
          payload: {
            requestId,
            streamId,
            revision: options.revision ?? 1,
            target: options.target,
          },
        });
return (!options.confirmWorkspaceFocus) ? (() => { return send(); })() : (() => {
return rpcTable.begin(
        'workspace-focus',
        requestId,
        {
          sessionId: targetSessionId,
          ws: options.ws,
          streamId,
          targetId: options.target.streamTargetId,
          pid: options.target.videoTarget.pid,
          windowId: Number(options.target.videoTarget.windowId),
        },
        send,
      );
})();
})();
},

    sendStreamIceCandidate(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        streamId: string;
        requestId?: string;
        purpose?: RemoteWindowStreamPurpose;
        candidate: RemoteWindowStreamIceCandidate;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.streamId.trim();
return (!targetSessionId || !streamId) ? (() => {
        throw new Error('Remote window stream candidate requires sessionId and streamId');
      })() : (() => {
sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
        type: 'remote-window-stream-ice-candidate',
        payload: {
          streamId,
          ...(options.requestId ? { requestId: options.requestId } : {}),
          ...(options.purpose ? { purpose: options.purpose } : {}),
          candidate: options.candidate,
        },
      });
})();
},

    stopStream(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        streamId: string;
        purpose?: RemoteWindowStreamPurpose;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.streamId.trim();
return (!targetSessionId || !streamId) ? (() => {
        throw new Error('Remote window stream stop requires sessionId and streamId');
      })() : (() => {
const requestId = `rw-stop-${now()}-${Math.random().toString(36).slice(2, 8)}`;
cancelInputsByPredicate((pending) => pending.payload.streamId === streamId);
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
})();
},

    requestStreamClose(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        streamId: string;
        targetId: string;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.streamId.trim();
const targetId = options.targetId.trim();
return (!targetSessionId || !streamId || !targetId) ? (() => {
        throw new Error('Remote window close requires sessionId, streamId, and targetId');
      })() : (() => {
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
})();
},

    requestStreamLaunch(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        request: Omit<RemoteWindowLaunchRequestPayload, 'requestId' | 'sessionId'>;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId) ? (() => {
        throw new Error('No target session for remote window launch');
      })() : (() => {
const requestId = `rw-launch-${now()}-${Math.random().toString(36).slice(2, 8)}`;
const payload: RemoteWindowLaunchRequestPayload = {
        requestId,
        sessionId: targetSessionId,
        ...options.request,
      };
return rpcTable.begin(
        'stream-launch',
        requestId,
        { sessionId: targetSessionId },
        () => {
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-launch-request',
            payload,
          });
        },
      );
})();
},

    requestHostUnlockStatus(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId) ? (() => {
        throw new Error('No target session for host unlock status');
      })() : (() => {
const requestId = `rw-unlock-st-${now()}-${Math.random().toString(36).slice(2, 8)}`;
return rpcTable.begin(
        'unlock-status',
        requestId,
        { sessionId: targetSessionId, ws: options.ws },
        () => {
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-unlock-status-request',
            payload: { requestId },
          });
        },
      );
})();
},

    requestHostUnlock(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
return (!targetSessionId) ? (() => {
        throw new Error('No target session for host unlock');
      })() : (() => {
const requestId = `rw-unlock-${now()}-${Math.random().toString(36).slice(2, 8)}`;
return rpcTable.begin(
        'unlock-host',
        requestId,
        { sessionId: targetSessionId, ws: options.ws },
        () => {
          sendClientMessage(targetSessionId, options.ws, options.sendSocketPayload, {
            type: 'remote-window-unlock-request',
            payload: { requestId, ...options.request },
          });
        },
      );
})();
},

    sendInputEvent(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        payload: RemoteWindowInputEventPayload;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.payload.streamId.trim();
return (!targetSessionId || !streamId || !options.payload.targetId.trim()) ? (() => {
        throw new Error('Remote window input requires sessionId, streamId, and targetId');
      })() : (() => {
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
})();
},

    sendWindowResizeEvent(
      sessionId: string,
      options: {
        ws: BridgeTransportSocket;
        payload: RemoteWindowInputEventPayload;
        sendSocketPayload: (
          sessionId: string,
          ws: BridgeTransportSocket,
          data: string | ArrayBuffer,
        ) => void;
      },
    ) {
const targetSessionId = sessionId.trim();
const streamId = options.payload.streamId.trim();
return (!targetSessionId
        || !streamId
        || !options.payload.targetId.trim()
        || options.payload.event.kind !== 'window-resize') ? (() => {
        throw new Error(
          'Remote window resize requires sessionId, streamId, targetId, and window-resize event',
        );
      })() : (() => {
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
})();
},

    handleTargetsResponse(
      payload: RemoteWindowStreamTargetsResponsePayload,
      ws: BridgeTransportSocket | undefined,
    ) {
      return rpcTable.resolveIf('targets', payload.requestId, (meta) => meta.ws === ws, payload);
    },

    handleStreamStarted(payload: RemoteWindowStreamStartedPayload) {
      return rpcTable.resolveIf(
        'stream-start',
        payload.requestId,
        (meta) => meta.streamId === payload.streamId,
        payload,
      );
    },

    handleStreamOfferV2(payload: RemoteWindowStreamStartedOfferV2Payload) {
      return rpcTable.resolveIf(
        'stream-start',
        payload.requestId,
        (meta) => meta.streamId === payload.streamId,
        payload,
      );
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
return (!targetSessionId) ? (() => { return; })() : (() => {
cancelInputsByPredicate((pending) => pending.sessionId === targetSessionId);
rpcTable.rejectBySession(targetSessionId, reason);
})();
},

    dispose(reason = 'Session provider disposed before remote window request completed') {
      rpcTable.rejectAll(reason);
      [...reliableInputQueue].forEach((pending) => settleReliableInputAsCancelled(pending));
      [...reliableInputInFlightList].forEach((pending) => settleReliableInputAsCancelled(pending));
      clearContinuousFlushTimer();
      pendingContinuousInput.clear();
      clearAllReliableInputAckTimers();
      reliableInputQueue.splice(0);
      reliableInputInFlightList.splice(0);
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
