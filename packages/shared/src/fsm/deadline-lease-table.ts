// @policy-table
/**
 * Declarative Deadline Lease & Generation Snapshot Table Engine.
 *
 * 1. `createDeadlineLeaseTable`: Detaches resource expiry timers from React View
 *    re-renders (closing ZT-A02). When `mode === "idempotent-per-identity"`,
 *    re-arming an already-active `(key, identity)` is a no-op so intermediate
 *    state updates never reset or postpone an active background deadline.
 *    Switching `identity` atomically cancels the previous generation timer.
 *
 * 2. `createGenerationSnapshotTable`: Typed generation-stamped atomic state
 *    publication table replacing unregistered global DOM `CustomEvent` edges (closing ZT-A04).
 */

export interface DeadlineLeaseSpec<TKey extends string> {
  readonly key: TKey;
  readonly durationMs: number;
  readonly mode: 'idempotent-per-identity' | 'sliding';
}

export interface DeadlineLeaseTimerDeps {
  readonly setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeoutFn?: (handle: unknown) => void;
}

interface ActiveLeaseEntry {
  readonly identity: string;
  readonly generation: number;
  handle: unknown;
}

export function createDeadlineLeaseTable<TKey extends string>(
  specs: readonly DeadlineLeaseSpec<TKey>[],
  deps?: DeadlineLeaseTimerDeps,
) {
  const specByKey = new Map<TKey, DeadlineLeaseSpec<TKey>>();
  for (const spec of specs) {
    specByKey.set(spec.key, spec);
  }
  const setTimeoutFn =
    deps?.setTimeoutFn ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn =
    deps?.clearTimeoutFn ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));

  const activeLeases = new Map<TKey, ActiveLeaseEntry>();
  let nextGeneration = 1;

  return {
    arm(key: TKey, identity: string, onExpire: (expiredIdentity: string, generation: number) => void): boolean {
const spec = specByKey.get(key);
return (!spec) ? (() => {
        throw new Error(`Undeclared deadline lease key: ${key}`);
      })() : (() => {
const existing = activeLeases.get(key);
return (existing && existing.identity === identity && spec.mode === 'idempotent-per-identity') ? (() => {
        // Idempotent: preserve original deadline across React re-renders.
        return false;
      })() : (() => {
((existing) ? (() => {
        clearTimeoutFn(existing.handle);
        activeLeases.delete(key);
      })() : undefined);
const generation = nextGeneration++;
const entry: ActiveLeaseEntry = {
        identity,
        generation,
        handle: null,
      };
entry.handle = setTimeoutFn(() => {
const current = activeLeases.get(key);
return (!current || current.generation !== generation || current.identity !== identity) ? (() => {
          return;
        })() : (() => {
activeLeases.delete(key);
onExpire(identity, generation);
})();
}, spec.durationMs);
activeLeases.set(key, entry);
return true;
})();
})();
},

    cancel(key: TKey, expectedIdentity?: string): boolean {
const existing = activeLeases.get(key);
return (!existing) ? (() => { return false; })() : (expectedIdentity !== undefined && existing.identity !== expectedIdentity) ? (() => {
        return false;
      })() : (() => {
clearTimeoutFn(existing.handle);
activeLeases.delete(key);
return true;
})();
},

    cancelAll(): void {
      for (const entry of activeLeases.values()) {
        clearTimeoutFn(entry.handle);
      }
      activeLeases.clear();
    },

    isActive(key: TKey, expectedIdentity?: string): boolean {
const existing = activeLeases.get(key);
return (!existing) ? (() => { return false; })() : (() => {
return expectedIdentity === undefined || existing.identity === expectedIdentity;
})();
},
  };
}

export interface GenerationSnapshotRecord<TSnapshot> {
  readonly generation: number;
  readonly snapshot: TSnapshot;
}

export type GenerationSnapshotListener<TSnapshot> = (
  record: GenerationSnapshotRecord<TSnapshot>,
) => void;

export function createGenerationSnapshotTable<TSnapshot>(initialSnapshot: TSnapshot) {
  let current: GenerationSnapshotRecord<TSnapshot> = {
    generation: 0,
    snapshot: initialSnapshot,
  };
  const listeners = new Set<GenerationSnapshotListener<TSnapshot>>();

  return {
    read(): GenerationSnapshotRecord<TSnapshot> {
      return current;
    },

    publish(nextSnapshot: TSnapshot): GenerationSnapshotRecord<TSnapshot> {
      current = {
        generation: current.generation + 1,
        snapshot: nextSnapshot,
      };
      for (const listener of Array.from(listeners)) {
        listener(current);
      }
      return current;
    },

    subscribe(listener: GenerationSnapshotListener<TSnapshot>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
