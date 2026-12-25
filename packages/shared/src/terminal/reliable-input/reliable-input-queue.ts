// @policy-pep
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
if ((error instanceof Error)) return failure(stage, 'input_send_failed', error.message);
return failure(stage, 'input_send_failed', String(error));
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
if ((plan.decisionKind === 'accept')) return { action: 'accept' };
switchBlock1: switch ((plan.failureStage)) {
  case ('nack'):
    {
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
  case ('timeout'):
    {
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
  case ('generation'):
    {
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
  case ('send'):
    {
      return {
                action: 'stop',
                outcome: 'uncertain',
                error: failureFromUnknown(
                  'send',
                  event.kind === 'send-error' ? event.error : new Error('input_send_failed'),
                ),
              };
    }
  case ('protocol'):
  default:
    {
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
if ((!cryptoApi || typeof cryptoApi.randomUUID !== 'function')) throw new Error('reliable input requires crypto.randomUUID');
return cryptoApi.randomUUID();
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
if ((!Number.isSafeInteger(options.policy.maxInFlight) || options.policy.maxInFlight <= 0)) throw new TypeError('reliable input maxInFlight must be a positive safe integer');
if ((options.policy.initialAttempt !== 0 && options.policy.initialAttempt !== 1)) throw new TypeError('reliable input initialAttempt must be 0 or 1');
{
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
            if ((timer !== null)) {
      cancelTimer(timer);
      timer = null;
      }
    };
  const scheduleNext = (delayMs: number) => {
  clearTimer();
    if ((closed || activeItems.length === 0)) {
        if ((!closed)) {
    emit({ kind: 'idle' });
    }
    return;
  }
  {
    const safeDelay = normalizeDelay(delayMs, retryIntervalMs);
    timer = schedule(() => {
          timer = null;
          pump();
        }, safeDelay);
  }
  };
  const settle = (
      item: ReliableInputItem,
      outcome: ReliableInputSettlement['outcome'],
      error?: ReliableInputFailure,
    ) => {
    if ((!activeItem(item))) return;
  {
    item.state = outcome;
        if ((error)) {
    item.failure = error;
    }
    const index = activeItems.indexOf(item);
        if ((index >= 0)) {
    activeItems.splice(index, 1);
    }
    settledItems.push(item);
        if ((settledItems.length > TERMINAL_RELIABLE_INPUT_SETTLED_HISTORY_MAX)) {
    settledItems.splice(0, settledItems.length - TERMINAL_RELIABLE_INPUT_SETTLED_HISTORY_MAX);
    }
    const settlement: ReliableInputSettlement = {
          item: toSnapshot(item),
          outcome,
          ...(error ? { error } : {}),
        };
    emit({ kind: 'settled', settlement });
    options.onSettled?.(settlement);
  }
  };
  const closeRemaining = (except?: ReliableInputItem) => {
      closed = true;
      clearTimer();
      const remaining = [...activeItems];
      flowLabel1: for (const item of remaining) {
                if ((item === except)) {
          continue flowLabel1;
        }
                if ((item.state === 'sent')) {
        settle(
          item,
          'uncertain',
          failure('generation', 'input_queue_closed', 'input queue closed with an unconfirmed send'),
        );
        } else {
        settle(item, 'cancelled');
        }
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
            switchBlock2: switch ((applicationPlan.settlementMode)) {
        case ('settle-accepted'):
          {
            settle(item, 'accepted');
              return {
                        retryDelayMs: null,
                        continuePump: applicationPlan.continuePump,
                        immediatePumpOnRetry: false,
                      };
          }
        case ('requeue-retry'):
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
        case ('settle-drop'):
          {
                        if ((action.action === 'drop')) {
            settle(item, action.outcome, action.error);
            }
              return {
                        retryDelayMs: null,
                        continuePump: applicationPlan.continuePump,
                        immediatePumpOnRetry: false,
                      };
          }
        case ('stop-queue'):
        default:
          {
                        if ((action.action === 'stop')) {
            stop(item, action.outcome, action.error);
            }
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
    if ((closed || item.state !== 'sent')) return;
  applyPolicy({ kind: 'send-error', item: toSnapshot(item), error }, item);
  };
  const sendItem = (
      item: ReliableInputItem,
      transport: ReliableInputTransportSnapshot,
    ) => {
    if ((!transport.channel || !transport.generation)) return false;
  {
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
                    if ((result && typeof result.then === 'function')) {
          void result.catch((error) => handleSendFailure(item, error));
          }
          return true;
        } catch (error) {
          handleSendFailure(item, error);
          return false;
        }
  }
  };
  const pump = () => {
    if ((closed)) return;
  clearTimer();
    if ((activeItems.length === 0)) {
    emit({ kind: 'idle' });
    return;
  }
  {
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
        if ((gate.entryAction === 'close-remaining')) {
      closeRemaining();
      return;
    }
    if ((gate.entryAction !== 'check-generation-then-gate')) return;
    {
      const sentItems = activeItems.filter((item) => item.state === 'sent');
      flowLabel2: for (const item of sentItems) {
                        if ((item.channel === transport.channel
              && item.generation === transport.generation)) {
              continue flowLabel2;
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
                        if ((closed)) {
              return;
            }
                        if ((decision.retryDelayMs !== null)) {
                            if ((decision.immediatePumpOnRetry)) {
              pump();
              } else {
              scheduleNext(decision.retryDelayMs!);
              }
              return;
            }
          }
            if ((gate.postGenAction === 'wait-transport-unavailable')) {
        emit({
          kind: 'wait',
          reason: 'transport-unavailable',
          item: sentItems.length > 0 ? toSnapshot(sentItems[0]!) : null,
        });
        scheduleNext(retryIntervalMs);
        return;
      }
      if ((gate.postGenAction === 'wait-backpressure')) {
        emit({
          kind: 'wait',
          reason: 'backpressure',
          item: sentItems.length > 0 ? toSnapshot(sentItems[0]!) : null,
        });
        scheduleNext(retryIntervalMs);
        return;
      }
      {
        flowLabel3: for (const sentItem of activeItems) {
                            if ((sentItem.state !== 'sent' || sentItem.sentAt === null)) {
                continue flowLabel3;
              }
              const ageMs = Math.max(0, now() - sentItem.sentAt!);
                            if ((ageMs >= ackTimeoutMs)) {
                const decision = applyPolicy({
                  kind: 'timeout',
                  item: toSnapshot(sentItem),
                }, sentItem);
                                if ((closed)) {
                  return;
                }
                                if ((decision.retryDelayMs !== null)) {
                                    if ((decision.immediatePumpOnRetry)) {
                  pump();
                  } else {
                  scheduleNext(decision.retryDelayMs!);
                  }
                  return;
                }
              }
            }
        let inFlight = activeItems.reduce(
              (count, item) => count + (item.state === 'sent' ? 1 : 0),
              0,
            );
        let sentInPump = 0;
        flowLabel4: for (const item of activeItems) {
                            if ((inFlight >= options.policy.maxInFlight)) {
                break flowLabel4;
              }
                            if ((item.state !== 'queued')) {
                continue flowLabel4;
              }
                            if ((!sendItem(item, transport))) {
                return;
              }
              inFlight += 1;
              sentInPump += 1;
              const afterSend = readTransportSafely();
                            if ((afterSend.closed
                || !afterSend.available
                || !afterSend.ready
                || afterSend.backpressured)) {
                break flowLabel4;
              }
            }
                if ((closed)) return;
        if ((activeItems.length === 0)) {
          scheduleNext(0);
          return;
        }
        {
          const nextSent = activeItems.find((item) => item.state === 'sent') ?? null;
                    if ((!nextSent)) {
            scheduleNext(sentInPump > 0 ? retryIntervalMs : 0);
            return;
          }
          {
            const configuredDelay = options.policy.acknowledgePollDelayMs?.(toSnapshot(nextSent))
                  ?? retryIntervalMs;
            const safeDelay = normalizeDelay(configuredDelay, retryIntervalMs);
            const currentTime = now();
            const ageMs = Math.max(0, currentTime - (nextSent.sentAt ?? currentTime));
            const remainingAckMs = Math.max(0, ackTimeoutMs - ageMs);
                        if ((nextSent.ackWaitLogAt === null
                  || currentTime - nextSent.ackWaitLogAt >= safeDelay)) {
            emit({ kind: 'wait', reason: 'ack', item: toSnapshot(nextSent) });
            nextSent.ackWaitLogAt = currentTime;
            }
            scheduleNext(Math.min(retryIntervalMs, safeDelay, remainingAckMs));
          }
        }
      }
    }
  }
  };
  const enqueueChunks = (chunks: readonly string[]): ReliableInputEnqueueResult => {
    if ((closed)) return { enqueued: 0, depth: settledItems.length };
  {
    let enqueued = 0;
    flowLabel5: for (const data of chunks) {
                    if ((typeof data !== 'string' || data.length === 0)) {
            continue flowLabel5;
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
        if ((enqueued > 0)) {
    emit({ kind: 'enqueue', count: enqueued, depth: activeItems.length });
    pump();
    }
    return result;
  }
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
    if ((ackPlan.ackAction === 'ignore-invalid-payload')) return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'invalid-payload' };
  if ((ackPlan.ackAction === 'ignore-unknown-seq')) {
    emit({ kind: 'ack-ignored', seq: payload.seq, reason: 'unknown-seq' });
    return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'unknown-seq' };
  }
  if ((ackPlan.ackAction === 'ignore-stale-context' || !item)) {
    emit({ kind: 'ack-ignored', seq: payload.seq, reason: 'stale-context' });
    return { kind: 'ignored', reason: ackPlan.fixedReason ?? 'stale-context' };
  }
  if ((ackPlan.ackAction === 'apply-protocol-conflict')) {
    const decision = applyPolicy({
      kind: 'protocol-error',
      item: toSnapshot(item),
      ack: payload,
      reason: 'input_ack_protocol_conflict',
    }, item);
    return decision.continuePump
      ? { kind: 'settled', reason: 'protocol-error' }
      : { kind: closed ? 'closed' : 'settled', reason: 'protocol-error' };
  }
  if ((ackPlan.ackAction === 'apply-bytes-mismatch')) {
    const decision = applyPolicy({
      kind: 'protocol-error',
      item: toSnapshot(item),
      ack: payload,
      reason: 'input_ack_bytes_mismatch',
    }, item);
    return decision.continuePump
      ? { kind: 'settled', reason: 'bytes-mismatch' }
      : { kind: closed ? 'closed' : 'settled', reason: 'bytes-mismatch' };
  }
  {
    const decision = applyPolicy({
          kind: 'ack',
          item: toSnapshot(item),
          ack: payload,
        }, item);
        if ((closed)) {
      return {
        kind: 'closed',
        reason: payload.accepted ? 'accepted' : payload.error || 'rejected',
      };
    }
    if ((decision.retryDelayMs !== null)) {
      scheduleNext(decision.retryDelayMs!);
      return {
        kind: 'retried',
        reason: payload.error || 'retry',
      };
    }
    pump();
    return {
          kind: 'settled',
          reason: payload.accepted ? 'accepted' : payload.error || 'rejected',
        };
  }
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
}
}
