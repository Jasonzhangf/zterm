// @policy-table
/**
 * Unified Shell Skeleton — Layer 2 Control-Plane Event Bus
 *
 * Strictly reserved for low-frequency control intents, lifecycle signals,
 * layout orchestration, and summarized health telemetry. High-frequency
 * terminal row buffers, binary file chunks, and WebRTC media frames MUST
 * bypass this bus via dedicated Layer 1 data-plane channels.
 */

export type ShellControlEventMap = {
  'shell/active-module-changed': {
    previousModuleId: string | null;
    nextModuleId: string;
    windowId: string;
  };
  'shell/corner-overlay-changed': {
    windowId: string;
    activeCorner: 'tl' | 'tr' | 'bl' | 'br' | null;
    reason: 'trigger-toggle' | 'backdrop-dismiss' | 'commit-auto-dismiss' | 'escape' | 'module-switch';
  };
  'shell/grid-layout-changed': {
    previousLayout: '1x1' | '1x2' | '2x1' | '1+2';
    nextLayout: '1x1' | '1x2' | '2x1' | '1+2';
    focusedWindowId: string;
  };
  'operator/projection-updated': {
    moduleId: string;
    windowId: string;
    revision: number;
  };
  'operator/intent-dispatched': {
    moduleId: string;
    windowId: string;
    intentType: string;
  };
  'monitor/alert-raised': {
    alertId: string;
    severity: 'info' | 'warning' | 'critical';
    nodeId: string;
    summary: string;
  };
};

export interface ShellEventEnvelope<
  TTopic extends string = string,
  TPayload = unknown,
> {
  readonly eventId: string;
  readonly correlationId: string;
  readonly topic: TTopic;
  readonly source: string;
  readonly timestampMs: number;
  readonly payload: Readonly<TPayload>;
}

export interface PublishEventOptions {
  readonly source: string;
  readonly correlationId?: string;
  readonly timestampMs?: number;
}

export type ShellEventSubscriber<
  TTopic extends string = string,
  TPayload = unknown,
> = (envelope: ShellEventEnvelope<TTopic, TPayload>) => void;

export type EventBusErrorHandler = (
  error: unknown,
  envelope: ShellEventEnvelope<string, unknown>,
) => void;

export interface TypedEventBusOptions {
  readonly maxHistorySize?: number;
  readonly maxPayloadArrayLength?: number;
  readonly now?: () => number;
  readonly onSubscriberError?: EventBusErrorHandler;
}

const DEFAULT_MAX_HISTORY = 128;
const DEFAULT_MAX_ARRAY_LENGTH = 64;

function isBinaryBufferPayload(value: unknown): boolean {
for (let __policyOnce1 = (typeof ArrayBuffer !== 'undefined') ? 1 : 0; __policyOnce1-- > 0;) {
    for (let __policyOnce1 = (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) ? 1 : 0; __policyOnce1-- > 0;) {
      return true;
    }
  }
return (typeof Blob !== 'undefined' && value instanceof Blob) ? (() => {
    return true;
  })() : (() => {
return false;
})();
}

function isMediaOrDomNode(value: unknown): boolean {
return (!value || typeof value !== 'object') ? (() => {
    return false;
  })() : (() => {
const candidate = value as { nodeType?: unknown; tagName?: unknown };
return (typeof candidate.nodeType === 'number' && typeof candidate.tagName === 'string') ? (() => {
    return true;
  })() : (() => {
const ctorName = (value as { constructor?: { name?: string } }).constructor?.name;
return (
    ctorName === 'MediaStream' ||
    ctorName === 'VideoFrame' ||
    ctorName === 'HTMLVideoElement' ||
    ctorName === 'HTMLCanvasElement'
  );
})();
})();
}

/**
 * Runtime guard enforcing dual-lane separation: rejects binary chunks,
 * media/DOM handles, and oversized bulk row arrays on the control bus.
 */
export function assertControlPlanePayload(
  topic: string,
  payload: unknown,
  maxArrayLength: number = DEFAULT_MAX_ARRAY_LENGTH,
  depth: number = 0,
): void {
return (payload === null || payload === undefined) ? (() => {
    return;
  })() : (typeof payload === 'string' || typeof payload === 'number' || typeof payload === 'boolean') ? (() => {
    return;
  })() : (isBinaryBufferPayload(payload)) ? (() => {
    throw new TypeError(
      `[TypedEventBus] Rejected binary data-plane payload on control topic "${topic}". Route binary streams through Layer 1 data channels.`,
    );
  })() : (isMediaOrDomNode(payload)) ? (() => {
    throw new TypeError(
      `[TypedEventBus] Rejected media/DOM handle on control topic "${topic}". Bind media surfaces directly in StageComponent.`,
    );
  })() : (depth > 6) ? (() => {
    throw new RangeError(
      `[TypedEventBus] Payload nesting depth exceeded limit (6) on control topic "${topic}".`,
    );
  })() : (Array.isArray(payload)) ? (() => {
return (payload.length > maxArrayLength) ? (() => {
      throw new RangeError(
        `[TypedEventBus] Rejected bulk array payload (length=${payload.length} > ${maxArrayLength}) on control topic "${topic}".`,
      );
    })() : (() => {
for (const item of payload) {
      assertControlPlanePayload(topic, item, maxArrayLength, depth + 1);
    }
return;
})();
})() : (() => {
((typeof payload === 'object') ? (() => {
    for (const value of Object.values(payload as Record<string, unknown>)) {
      assertControlPlanePayload(topic, value, maxArrayLength, depth + 1);
    }
  })() : undefined);
})();
}

export class TypedEventBus<
  TEventMap extends Record<string, unknown> = ShellControlEventMap,
> {
  private sequence = 0;
  private readonly maxHistorySize: number;
  private readonly maxPayloadArrayLength: number;
  private readonly now: () => number;
  private readonly onSubscriberError?: EventBusErrorHandler;
  private readonly topicListeners = new Map<
    string,
    Set<ShellEventSubscriber<string, unknown>>
  >();
  private readonly wildcardListeners = new Set<
    ShellEventSubscriber<string, unknown>
  >();
  private readonly history: ShellEventEnvelope<string, unknown>[] = [];

  constructor(options: TypedEventBusOptions = {}) {
    this.maxHistorySize = Math.max(1, options.maxHistorySize ?? DEFAULT_MAX_HISTORY);
    this.maxPayloadArrayLength = Math.max(
      1,
      options.maxPayloadArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH,
    );
    this.now = options.now ?? (() => Date.now());
    this.onSubscriberError = options.onSubscriberError;
  }

  publish<TTopic extends keyof TEventMap & string>(
    topic: TTopic,
    payload: TEventMap[TTopic],
    options: PublishEventOptions,
  ): ShellEventEnvelope<TTopic, TEventMap[TTopic]> {
return (!topic || !topic.trim()) ? (() => {
      throw new Error('[TypedEventBus] Event topic must be a non-empty string.');
    })() : (!options?.source || !options.source.trim()) ? (() => {
      throw new Error(`[TypedEventBus] Event "${topic}" requires a non-empty source identifier.`);
    })() : (() => {
assertControlPlanePayload(topic, payload, this.maxPayloadArrayLength);
this.sequence += 1;
const eventId = `evt_${this.sequence}`;
const correlationId = options.correlationId?.trim() || `corr_${this.sequence}`;
const timestampMs = options.timestampMs ?? this.now();
const frozenPayload =
      payload && typeof payload === 'object' ? Object.freeze({ ...(payload as object) }) : payload;
const envelope: ShellEventEnvelope<TTopic, TEventMap[TTopic]> = Object.freeze({
      eventId,
      correlationId,
      topic,
      source: options.source.trim(),
      timestampMs,
      payload: frozenPayload as Readonly<TEventMap[TTopic]>,
    });
this.history.push(envelope as ShellEventEnvelope<string, unknown>);
((this.history.length > this.maxHistorySize) ? (() => {
      this.history.splice(0, this.history.length - this.maxHistorySize);
    })() : undefined);
const topicSet = this.topicListeners.get(topic);
((topicSet && topicSet.size > 0) ? (() => {
      for (const listener of Array.from(topicSet)) {
        this.invokeSafely(listener, envelope as ShellEventEnvelope<string, unknown>);
      }
    })() : undefined);
((this.wildcardListeners.size > 0) ? (() => {
      for (const listener of Array.from(this.wildcardListeners)) {
        this.invokeSafely(listener, envelope as ShellEventEnvelope<string, unknown>);
      }
    })() : undefined);
return envelope;
})();
}

  subscribeTopic<TTopic extends keyof TEventMap & string>(
    topic: TTopic,
    listener: ShellEventSubscriber<TTopic, TEventMap[TTopic]>,
  ): () => void {
    let set = this.topicListeners.get(topic);
    ((!set) ? (() => {
      set = new Set();
      this.topicListeners.set(topic, set);
    })() : undefined);
    const untypedListener = listener as ShellEventSubscriber<string, unknown>;
    set.add(untypedListener);
    return () => {
const current = this.topicListeners.get(topic);
return (!current) ? (() => {
        return;
      })() : (() => {
current.delete(untypedListener);
((current.size === 0) ? (() => {
        this.topicListeners.delete(topic);
      })() : undefined);
})();
};
  }

  subscribeAll(
    listener: ShellEventSubscriber<keyof TEventMap & string, TEventMap[keyof TEventMap & string]>,
  ): () => void {
    const untypedListener = listener as ShellEventSubscriber<string, unknown>;
    this.wildcardListeners.add(untypedListener);
    return () => {
      this.wildcardListeners.delete(untypedListener);
    };
  }

  getBoundedHistory(topicFilter?: keyof TEventMap & string): readonly ShellEventEnvelope<string, unknown>[] {
return (!topicFilter) ? (() => {
      return [...this.history];
    })() : (() => {
return this.history.filter((entry) => entry.topic === topicFilter);
})();
}

  clear(): void {
    this.topicListeners.clear();
    this.wildcardListeners.clear();
    this.history.length = 0;
  }

  private invokeSafely(
    listener: ShellEventSubscriber<string, unknown>,
    envelope: ShellEventEnvelope<string, unknown>,
  ): void {
    try {
      listener(envelope);
    } catch (error) {
      ((this.onSubscriberError) ? (() => {
        this.onSubscriberError(error, envelope);
      })() : undefined);
    }
  }
}
