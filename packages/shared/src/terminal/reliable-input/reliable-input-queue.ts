// @policy-table
import type { TerminalInputAckPayload } from '../../connection/protocol';
import {
  getTerminalInputUtf8ByteLength,
  splitTerminalInputUtf8Chunks,
  TERMINAL_INPUT_CHUNK_BYTES,
} from '../input-chunking';
import {
  RELIABLE_INPUT_ACK_ADMISSION_CHIPS,
  RELIABLE_INPUT_ACK_ADMISSION_TABLE,
  RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS,
  RELIABLE_INPUT_CLI_NO_REPLAY_TABLE,
  RELIABLE_INPUT_POLICY_APPLICATION_CHIPS,
  RELIABLE_INPUT_POLICY_APPLICATION_TABLE,
  RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS,
  RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE,
} from './reliable-input-queue-chips';

export const TERMINAL_RELIABLE_INPUT_RETRY_MS = 500;
export const TERMINAL_RELIABLE_INPUT_ACK_TIMEOUT_MS = 5000;
export const TERMINAL_RELIABLE_INPUT_SETTLED_HISTORY_MAX = 256;

export type ReliableInputItemState =
  | 'queued'
  | 'sent'
  | 'accepted'
  | 'rejected'
  | 'uncertain'
  | 'cancelled';

export type ReliableInputFailureStage =
  | 'ack'
  | 'nack'
  | 'timeout'
  | 'send'
  | 'generation'
  | 'protocol';

export interface ReliableInputFailure {
  stage: ReliableInputFailureStage;
  code: string;
  message: string;
  ack?: TerminalInputAckPayload;
}

export interface ReliableInputItemSnapshot {
  seq: string;
  data: string;
  bytes: number;
  attempt: number;
  state: ReliableInputItemState;
  sentAt: number | null;
  channel: string | null;
  generation: string | null;
  failure?: ReliableInputFailure;
}

export interface ReliableInputTransportSnapshot {
  available: boolean;
  ready: boolean;
  backpressured: boolean;
  channel: string | null;
  generation: string | null;
  closed?: boolean;
}

export interface ReliableInputAckContext {
  channel: string | null;
  generation: string | null;
}

export interface ReliableInputSendItem {
  seq: string;
  data: string;
  bytes: number;
  attempt: number;
  sentAt: number;
  channel: string;
  generation: string;
}

export type ReliableInputPolicyEvent =
  | {
      kind: 'ack';
      item: ReliableInputItemSnapshot;
      ack: TerminalInputAckPayload;
    }
  | {
      kind: 'timeout';
      item: ReliableInputItemSnapshot;
    }
  | {
      kind: 'generation-change';
      item: ReliableInputItemSnapshot;
      current: ReliableInputAckContext;
    }
  | {
      kind: 'send-error';
      item: ReliableInputItemSnapshot;
      error: unknown;
    }
  | {
      kind: 'protocol-error';
      item: ReliableInputItemSnapshot;
      ack: TerminalInputAckPayload;
      reason: string;
    };

export type ReliableInputPolicyAction =
  | { action: 'accept' }
  | { action: 'retry'; delayMs: number }
  | {
      action: 'drop';
      outcome: 'rejected';
      error?: ReliableInputFailure;
    }
  | {
      action: 'stop';
      outcome: 'rejected' | 'uncertain';
      error: ReliableInputFailure;
    };

export interface ReliableInputPolicy {
  maxInFlight: number;
  initialAttempt: 0 | 1;
  decide(event: ReliableInputPolicyEvent): ReliableInputPolicyAction;
  acknowledgePollDelayMs?(item: ReliableInputItemSnapshot): number;
}

export interface ReliableInputSettlement {
  item: ReliableInputItemSnapshot;
  outcome: 'accepted' | 'rejected' | 'uncertain' | 'cancelled';
  error?: ReliableInputFailure;
}

export interface ReliableInputQueueSnapshot {
  closed: boolean;
  activeDepth: number;
  items: readonly ReliableInputItemSnapshot[];
}

export interface ReliableInputEnqueueResult {
  enqueued: number;
  depth: number;
}

export interface ReliableInputAckResult {
  kind: 'ignored' | 'retried' | 'settled' | 'closed';
  reason?: string;
}

export type ReliableInputRuntimeEvent =
  | { kind: 'enqueue'; count: number; depth: number }
  | { kind: 'send'; item: ReliableInputItemSnapshot }
  | {
      kind: 'wait';
      reason: 'transport-unavailable' | 'backpressure' | 'ack';
      item: ReliableInputItemSnapshot | null;
    }
  | {
      kind: 'retry';
      event: ReliableInputPolicyEvent;
      item: ReliableInputItemSnapshot;
      delayMs: number;
    }
  | { kind: 'ack-ignored'; seq: string; reason: string }
  | { kind: 'settled'; settlement: ReliableInputSettlement }
  | { kind: 'idle' };

export interface ReliableInputQueueOptions {
  policy: ReliableInputPolicy;
  readTransport(): ReliableInputTransportSnapshot;
  send(item: ReliableInputSendItem): void | Promise<void>;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancelTimer?: (handle: unknown) => void;
  onSettled?(settlement: ReliableInputSettlement): void;
  onEvent?(event: ReliableInputRuntimeEvent): void;
  connectionId?: string;
  retryIntervalMs?: number;
  ackTimeoutMs?: number;
}

export interface ReliableInputQueue {
  enqueueChunks(chunks: readonly string[]): ReliableInputEnqueueResult;
  enqueueText(text: string, maxChunkBytes?: number): ReliableInputEnqueueResult;
  handleAck(payload: TerminalInputAckPayload, context: ReliableInputAckContext): ReliableInputAckResult;
  pump(): void;
  close(): void;
  snapshot(): ReliableInputQueueSnapshot;
}

interface ReliableInputItem {
  seq: string;
  data: string;
  bytes: number;
  attempt: number;
  state: ReliableInputItemState;
  sentAt: number | null;
  channel: string | null;
  generation: string | null;
  failure?: ReliableInputFailure;
  ackWaitLogAt: number | null;
}

function failure(
  stage: ReliableInputFailureStage,
  code: string,
  message: string,
  ack?: TerminalInputAckPayload,
): ReliableInputFailure {
  return { stage, code, message, ...(ack ? { ack } : {}) };
}

function failureFromUnknown(stage: 'send', error: unknown): ReliableInputFailure {
return (error instanceof Error) ? (() => {
    return failure(stage, 'input_send_failed', error.message);
  })() : (() => {
return failure(stage, 'input_send_failed', String(error));
})();
}

export const cliNoReplayPolicy: ReliableInputPolicy = {
  maxInFlight: 1,
  initialAttempt: 0,
  decide(event) {
const plan = RELIABLE_INPUT_CLI_NO_REPLAY_POLICY_CHIPS.run(
      RELIABLE_INPUT_CLI_NO_REPLAY_TABLE,
      {
        eventKind: event.kind,
        ackAccepted: event.kind === 'ack' && event.ack.accepted === true,
      },
    );
return (plan.decisionKind === 'accept') ? (() => {
      return { action: 'accept' };
    })() : (() => {
__policySw1: {
const __policyDisc1 = (plan.failureStage);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('nack');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return {
          action: 'stop',
          outcome: 'uncertain',
          error: failure(
            'nack',
            event.kind === 'ack' ? (event.ack.error || 'input_rejected') : 'input_rejected',
            'input write result is unconfirmed',
            event.kind === 'ack' ? event.ack : undefined,
          ),
        };
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('timeout');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return {
          action: 'stop',
          outcome: 'uncertain',
          error: failure(
            'timeout',
            'input_ack_timeout',
            'input ACK was not received before the deadline',
          ),
        };
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('generation');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return {
          action: 'stop',
          outcome: 'uncertain',
          error: failure(
            'generation',
            'input_transport_generation_changed',
            'transport channel or generation changed after send',
          ),
        };
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('send');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return {
          action: 'stop',
          outcome: 'uncertain',
          error: failureFromUnknown(
            'send',
            event.kind === 'send-error' ? event.error : new Error('input_send_failed'),
          ),
        };
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('protocol');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || true;
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return {
          action: 'stop',
          outcome: 'uncertain',
          error: failure(
            'protocol',
            event.kind === 'protocol-error' ? event.reason : 'input_ack_protocol_conflict',
            'input ACK protocol fields conflicted with the sent item',
            event.kind === 'protocol-error' ? event.ack : undefined,
          ),
        };
}
}
return { action: 'stop', outcome: 'uncertain', error: failure('protocol', event.kind === 'protocol-error' ? event.reason : 'input_ack_protocol_conflict', 'input ACK protocol fields conflicted with the sent item', event.kind === 'protocol-error' ? event.ack : undefined) };
})();
},
  acknowledgePollDelayMs() {
    return TERMINAL_RELIABLE_INPUT_RETRY_MS;
  },
};

function normalizeDelay(value: number, fallback: number) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function toSnapshot(item: ReliableInputItem): ReliableInputItemSnapshot {
  return {
    seq: item.seq,
    data: item.data,
    bytes: item.bytes,
    attempt: item.attempt,
    state: item.state,
    sentAt: item.sentAt,
    channel: item.channel,
    generation: item.generation,
    ...(item.failure ? { failure: item.failure } : {}),
  };
}

function activeItem(item: ReliableInputItem) {
  return item.state === 'queued' || item.state === 'sent';
}

function contextMatches(
  left: ReliableInputAckContext,
  right: ReliableInputAckContext,
) {
  return Boolean(left.channel)
    && Boolean(left.generation)
    && left.channel === right.channel
    && left.generation === right.generation;
}

function createConnectionId() {
const cryptoApi = globalThis.crypto;
return (!cryptoApi || typeof cryptoApi.randomUUID !== 'function') ? (() => {
    throw new Error('reliable input requires crypto.randomUUID');
  })() : (() => {
return cryptoApi.randomUUID();
})();
}

export function createReliableInputQueue(
  options: ReliableInputQueueOptions,
): ReliableInputQueue {
const now = options.now ?? (() => Date.now());
const schedule = options.schedule ?? ((callback, delayMs) => globalThis.setTimeout(callback, delayMs));
const cancelTimer = options.cancelTimer ?? ((handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  });
const retryIntervalMs = normalizeDelay(
    options.retryIntervalMs ?? TERMINAL_RELIABLE_INPUT_RETRY_MS,
    TERMINAL_RELIABLE_INPUT_RETRY_MS,
  );
const ackTimeoutMs = normalizeDelay(
    options.ackTimeoutMs ?? TERMINAL_RELIABLE_INPUT_ACK_TIMEOUT_MS,
    TERMINAL_RELIABLE_INPUT_ACK_TIMEOUT_MS,
  );
return (!Number.isSafeInteger(options.policy.maxInFlight) || options.policy.maxInFlight <= 0) ? (() => {
    throw new TypeError('reliable input maxInFlight must be a positive safe integer');
  })() : (options.policy.initialAttempt !== 0 && options.policy.initialAttempt !== 1) ? (() => {
    throw new TypeError('reliable input initialAttempt must be 0 or 1');
  })() : (() => {
const connectionId = options.connectionId ?? createConnectionId();
const activeItems: ReliableInputItem[] = [];
const settledItems: ReliableInputItem[] = [];
let sequence = 0;
let timer: unknown = null;
let closed = false;
const emit = (event: ReliableInputRuntimeEvent) => {
    options.onEvent?.(event);
  };
const clearTimer = () => {
    ((timer !== null) ? (() => {
      cancelTimer(timer);
      timer = null;
    })() : undefined);
  };
const scheduleNext = (delayMs: number) => {
clearTimer();
return (closed || activeItems.length === 0) ? (() => {
      ((!closed) ? (() => {
        emit({ kind: 'idle' });
      })() : undefined);
      return;
    })() : (() => {
const safeDelay = normalizeDelay(delayMs, retryIntervalMs);
timer = schedule(() => {
      timer = null;
      pump();
    }, safeDelay);
})();
};
const settle = (
    item: ReliableInputItem,
    outcome: ReliableInputSettlement['outcome'],
    error?: ReliableInputFailure,
  ) => {
return (!activeItem(item)) ? (() => {
      return;
    })() : (() => {
item.state = outcome;
((error) ? (() => {
      item.failure = error;
    })() : undefined);
const index = activeItems.indexOf(item);
((index >= 0) ? (() => {
      activeItems.splice(index, 1);
    })() : undefined);
settledItems.push(item);
((settledItems.length > TERMINAL_RELIABLE_INPUT_SETTLED_HISTORY_MAX) ? (() => {
      settledItems.splice(0, settledItems.length - TERMINAL_RELIABLE_INPUT_SETTLED_HISTORY_MAX);
    })() : undefined);
const settlement: ReliableInputSettlement = {
      item: toSnapshot(item),
      outcome,
      ...(error ? { error } : {}),
    };
emit({ kind: 'settled', settlement });
options.onSettled?.(settlement);
})();
};
const closeRemaining = (except?: ReliableInputItem) => {
    closed = true;
    clearTimer();
    const remaining = [...activeItems];
    __policyT1: for (const item of remaining) {
      for (let __policyOnce6 = (item === except) ? 1 : 0; __policyOnce6-- > 0;) {
        continue __policyT1;
      }
      ((item.state === 'sent') ? (() => {
        settle(
          item,
          'uncertain',
          failure('generation', 'input_queue_closed', 'input queue closed with an unconfirmed send'),
        );
      })() : (() => {
        settle(item, 'cancelled');
      })());
    }
  };
const stop = (
    item: ReliableInputItem,
    outcome: 'rejected' | 'uncertain',
    error: ReliableInputFailure,
  ) => {
    closed = true;
    clearTimer();
    settle(item, outcome, error);
    closeRemaining();
  };
const readTransportSafely = (): ReliableInputTransportSnapshot => {
    try {
      return options.readTransport();
    } catch {
      return {
        available: false,
        ready: false,
        backpressured: false,
        channel: null,
        generation: null,
      };
    }
  };
const applyRetry = (event: ReliableInputPolicyEvent, item: ReliableInputItem, delayMs: number) => {
    item.attempt += 1;
    item.state = 'queued';
    item.sentAt = null;
    item.channel = null;
    item.generation = null;
    item.ackWaitLogAt = null;
    const safeDelay = normalizeDelay(delayMs, retryIntervalMs);
    emit({
      kind: 'retry',
      event,
      item: toSnapshot(item),
      delayMs: safeDelay,
    });
    return safeDelay;
  };
const applyPolicy = (
    event: ReliableInputPolicyEvent,
    item: ReliableInputItem,
  ): {
    retryDelayMs: number | null;
    continuePump: boolean;
    immediatePumpOnRetry: boolean;
  } => {
    const action = options.policy.decide(event);
    const safeRetryDelayMs =
      action.action === 'retry'
        ? normalizeDelay(action.delayMs, retryIntervalMs)
        : 0;
    const applicationPlan = RELIABLE_INPUT_POLICY_APPLICATION_CHIPS.run(
      RELIABLE_INPUT_POLICY_APPLICATION_TABLE,
      {
        actionKind: action.action,
        safeRetryDelayMs,
      },
    );
    __policySw2: {
const __policyDisc2 = (applicationPlan.settlementMode);
let __policyActive2 = false;
__policyActive2 = __policyActive2 || __policyDisc2 === ('settle-accepted');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
settle(item, 'accepted');
return {
          retryDelayMs: null,
          continuePump: applicationPlan.continuePump,
          immediatePumpOnRetry: false,
        };
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('requeue-retry');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
{
        const delayMs = applyRetry(
          event,
          item,
          action.action === 'retry' ? action.delayMs : safeRetryDelayMs,
        );
        return {
          retryDelayMs: delayMs,
          continuePump: applicationPlan.continuePump,
          immediatePumpOnRetry: applicationPlan.immediatePumpOnRetry,
        };
      }
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('settle-drop');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
((action.action === 'drop') ? (() => {
          settle(item, action.outcome, action.error);
        })() : undefined);
return {
          retryDelayMs: null,
          continuePump: applicationPlan.continuePump,
          immediatePumpOnRetry: false,
        };
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('stop-queue');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
}
__policyActive2 = __policyActive2 || true;
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
((action.action === 'stop') ? (() => {
          stop(item, action.outcome, action.error);
        })() : undefined);
return {
          retryDelayMs: null,
          continuePump: applicationPlan.continuePump,
          immediatePumpOnRetry: false,
        };
}
}
return { retryDelayMs: null, continuePump: applicationPlan.continuePump, immediatePumpOnRetry: false };
  };
const handleSendFailure = (item: ReliableInputItem, error: unknown) => {
return (closed || item.state !== 'sent') ? (() => {
      return;
    })() : (() => {
applyPolicy({ kind: 'send-error', item: toSnapshot(item), error }, item);
})();
};
const sendItem = (
    item: ReliableInputItem,
    transport: ReliableInputTransportSnapshot,
  ) => {
return (!transport.channel || !transport.generation) ? (() => {
      return false;
    })() : (() => {
item.sentAt = now();
item.channel = transport.channel;
item.generation = transport.generation;
item.state = 'sent';
item.ackWaitLogAt = item.sentAt;
const snapshot = toSnapshot(item);
emit({ kind: 'send', item: snapshot });
try {
      const result = options.send({
        seq: item.seq,
        data: item.data,
        bytes: item.bytes,
        attempt: item.attempt,
        sentAt: item.sentAt,
        channel: item.channel,
        generation: item.generation,
      });
      ((result && typeof result.then === 'function') ? (() => {
        void result.catch((error) => handleSendFailure(item, error));
      })() : undefined);
      return true;
    } catch (error) {
      handleSendFailure(item, error);
      return false;
    }
})();
};
const pump = () => {
return (closed) ? (() => {
      return;
    })() : (() => {
clearTimer();
return (activeItems.length === 0) ? (() => {
      emit({ kind: 'idle' });
      return;
    })() : (() => {
const transport = readTransportSafely();
const gate = RELIABLE_INPUT_PUMP_TRANSPORT_GATE_CHIPS.run(
      RELIABLE_INPUT_PUMP_TRANSPORT_GATE_TABLE,
      {
        queueClosed: closed,
        activeItemCount: activeItems.length,
        transportClosed: Boolean(transport.closed),
        transportAvailable: transport.available,
        transportReady: transport.ready,
        transportBackpressured: transport.backpressured,
      },
    );
return (gate.entryAction === 'close-remaining') ? (() => {
      closeRemaining();
      return;
    })() : (gate.entryAction !== 'check-generation-then-gate') ? (() => {
      return;
    })() : (() => {
const sentItems = activeItems.filter((item) => item.state === 'sent');
__policyT2: for (const item of sentItems) {
      for (let __policyOnce11 = (item.channel === transport.channel
        && item.generation === transport.generation) ? 1 : 0; __policyOnce11-- > 0;) {
        continue __policyT2;
      }
      const event: ReliableInputPolicyEvent = {
        kind: 'generation-change',
        item: toSnapshot(item),
        current: {
          channel: transport.channel,
          generation: transport.generation,
        },
      };
      const decision = applyPolicy(event, item);
      for (let __policyOnce12 = (closed) ? 1 : 0; __policyOnce12-- > 0;) {
        return;
      }
      for (let __policyOnce1 = (decision.retryDelayMs !== null) ? 1 : 0; __policyOnce1-- > 0;) {
        ((decision.immediatePumpOnRetry) ? (() => {
          pump();
        })() : (() => {
          scheduleNext(decision.retryDelayMs!);
        })());
        return;
      }
    }
return (gate.postGenAction === 'wait-transport-unavailable') ? (() => {
      emit({
        kind: 'wait',
        reason: 'transport-unavailable',
        item: sentItems.length > 0 ? toSnapshot(sentItems[0]!) : null,
      });
      scheduleNext(retryIntervalMs);
      return;
    })() : (gate.postGenAction === 'wait-backpressure') ? (() => {
      emit({
        kind: 'wait',
        reason: 'backpressure',
        item: sentItems.length > 0 ? toSnapshot(sentItems[0]!) : null,
      });
      scheduleNext(retryIntervalMs);
      return;
    })() : (() => {
__policyT3: for (const sentItem of activeItems) {
      for (let __policyOnce14 = (sentItem.state !== 'sent' || sentItem.sentAt === null) ? 1 : 0; __policyOnce14-- > 0;) {
        continue __policyT3;
      }
      const ageMs = Math.max(0, now() - sentItem.sentAt!);
      for (let __policyOnce1 = (ageMs >= ackTimeoutMs) ? 1 : 0; __policyOnce1-- > 0;) {
        const decision = applyPolicy({
          kind: 'timeout',
          item: toSnapshot(sentItem),
        }, sentItem);
        for (let __policyOnce15 = (closed) ? 1 : 0; __policyOnce15-- > 0;) {
          return;
        }
        for (let __policyOnce2 = (decision.retryDelayMs !== null) ? 1 : 0; __policyOnce2-- > 0;) {
          ((decision.immediatePumpOnRetry) ? (() => {
            pump();
          })() : (() => {
            scheduleNext(decision.retryDelayMs!);
          })());
          return;
        }
      }
    }
let inFlight = activeItems.reduce(
      (count, item) => count + (item.state === 'sent' ? 1 : 0),
      0,
    );
let sentInPump = 0;
__policyT4: for (const item of activeItems) {
      for (let __policyOnce17 = (inFlight >= options.policy.maxInFlight) ? 1 : 0; __policyOnce17-- > 0;) {
        break __policyT4;
      }
      for (let __policyOnce18 = (item.state !== 'queued') ? 1 : 0; __policyOnce18-- > 0;) {
        continue __policyT4;
      }
      for (let __policyOnce19 = (!sendItem(item, transport)) ? 1 : 0; __policyOnce19-- > 0;) {
        return;
      }
      inFlight += 1;
      sentInPump += 1;
      const afterSend = readTransportSafely();
      for (let __policyOnce20 = (afterSend.closed
        || !afterSend.available
        || !afterSend.ready
        || afterSend.backpressured) ? 1 : 0; __policyOnce20-- > 0;) {
        break __policyT4;
      }
    }
return (closed) ? (() => {
      return;
    })() : (activeItems.length === 0) ? (() => {
      scheduleNext(0);
      return;
    })() : (() => {
const nextSent = activeItems.find((item) => item.state === 'sent') ?? null;
return (!nextSent) ? (() => {
      scheduleNext(sentInPump > 0 ? retryIntervalMs : 0);
      return;
    })() : (() => {
const configuredDelay = options.policy.acknowledgePollDelayMs?.(toSnapshot(nextSent))
      ?? retryIntervalMs;
const safeDelay = normalizeDelay(configuredDelay, retryIntervalMs);
const currentTime = now();
const ageMs = Math.max(0, currentTime - (nextSent.sentAt ?? currentTime));
const remainingAckMs = Math.max(0, ackTimeoutMs - ageMs);
((nextSent.ackWaitLogAt === null
      || currentTime - nextSent.ackWaitLogAt >= safeDelay) ? (() => {
      emit({ kind: 'wait', reason: 'ack', item: toSnapshot(nextSent) });
      nextSent.ackWaitLogAt = currentTime;
    })() : undefined);
scheduleNext(Math.min(retryIntervalMs, safeDelay, remainingAckMs));
})();
})();
})();
})();
})();
})();
};
const enqueueChunks = (chunks: readonly string[]): ReliableInputEnqueueResult => {
return (closed) ? (() => {
      return { enqueued: 0, depth: settledItems.length };
    })() : (() => {
let enqueued = 0;
__policyT5: for (const data of chunks) {
      for (let __policyOnce22 = (typeof data !== 'string' || data.length === 0) ? 1 : 0; __policyOnce22-- > 0;) {
        continue __policyT5;
      }
      sequence += 1;
      activeItems.push({
        seq: `${connectionId}:input:${sequence}`,
        data,
        bytes: getTerminalInputUtf8ByteLength(data),
        attempt: options.policy.initialAttempt,
        state: 'queued',
        sentAt: null,
        channel: null,
        generation: null,
        ackWaitLogAt: null,
      });
      enqueued += 1;
    }
const result = { enqueued, depth: activeItems.length };
((enqueued > 0) ? (() => {
      emit({ kind: 'enqueue', count: enqueued, depth: activeItems.length });
      pump();
    })() : undefined);
return result;
})();
};
const handleAck = (
    payload: TerminalInputAckPayload,
    context: ReliableInputAckContext,
  ): ReliableInputAckResult => {
const hasStringSeq = Boolean(payload && typeof payload.seq === 'string');
const item = hasStringSeq
      ? activeItems.find(
          (candidate) => candidate.seq === payload.seq && candidate.state === 'sent',
        )
      : undefined;
const ackPlan = RELIABLE_INPUT_ACK_ADMISSION_CHIPS.run(
      RELIABLE_INPUT_ACK_ADMISSION_TABLE,
      {
        hasStringSeq,
        sentItemFound: Boolean(item),
        contextMatched: item
          ? contextMatches(context, {
              channel: item.channel,
              generation: item.generation,
            })
          : false,
        payloadVersionIsV1: Boolean(payload && payload.version === 1),
        payloadAcceptedIsBoolean: Boolean(
          payload && typeof payload.accepted === 'boolean',
        ),
        payloadBytesIsNonNegativeSafeInt: Boolean(
          payload
          && Number.isSafeInteger(payload.bytes)
          && payload.bytes >= 0,
        ),
        payloadAccepted: Boolean(payload && payload.accepted === true),
        payloadBytes: payload && typeof payload.bytes === 'number' ? payload.bytes : -1,
        sentItemBytes: item?.bytes ?? -1,
      },
    );
return (ackPlan.ackAction === 'ignore-invalid-payload') ? (() => {
      return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'invalid-payload' };
    })() : (ackPlan.ackAction === 'ignore-unknown-seq') ? (() => {
      emit({ kind: 'ack-ignored', seq: payload.seq, reason: 'unknown-seq' });
      return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'unknown-seq' };
    })() : (ackPlan.ackAction === 'ignore-stale-context' || !item) ? (() => {
      emit({ kind: 'ack-ignored', seq: payload.seq, reason: 'stale-context' });
      return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'stale-context' };
    })() : (ackPlan.ackAction === 'apply-protocol-conflict') ? (() => {
      const decision = applyPolicy({
        kind: 'protocol-error',
        item: toSnapshot(item),
        ack: payload,
        reason: 'input_ack_protocol_conflict',
      }, item);
      return decision.continuePump
        ? { kind: 'settled', reason: 'protocol-error' }
        : { kind: closed ? 'closed' : 'settled', reason: 'protocol-error' };
    })() : (ackPlan.ackAction === 'apply-bytes-mismatch') ? (() => {
      const decision = applyPolicy({
        kind: 'protocol-error',
        item: toSnapshot(item),
        ack: payload,
        reason: 'input_ack_bytes_mismatch',
      }, item);
      return decision.continuePump
        ? { kind: 'settled', reason: 'bytes-mismatch' }
        : { kind: closed ? 'closed' : 'settled', reason: 'bytes-mismatch' };
    })() : (() => {
const decision = applyPolicy({
      kind: 'ack',
      item: toSnapshot(item),
      ack: payload,
    }, item);
return (closed) ? (() => {
      return {
        kind: 'closed',
        reason: payload.accepted ? 'accepted' : payload.error || 'rejected',
      };
    })() : (decision.retryDelayMs !== null) ? (() => {
      scheduleNext(decision.retryDelayMs!);
      return {
        kind: 'retried',
        reason: payload.error || 'retry',
      };
    })() : (() => {
pump();
return {
      kind: 'settled',
      reason: payload.accepted ? 'accepted' : payload.error || 'rejected',
    };
})();
})();
};
return {
    enqueueChunks,
    enqueueText(text, maxChunkBytes = TERMINAL_INPUT_CHUNK_BYTES) {
      return enqueueChunks(splitTerminalInputUtf8Chunks(text, maxChunkBytes));
    },
    handleAck,
    pump,
    close() {
      closeRemaining();
    },
    snapshot() {
      return {
        closed,
        activeDepth: activeItems.length,
        items: [...settledItems, ...activeItems].map(toSnapshot),
      };
    },
  };
})();
}
