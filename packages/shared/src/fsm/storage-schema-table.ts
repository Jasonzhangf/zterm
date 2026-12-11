/**
 * Declarative Storage Schema Table & Zero-DOM Typed Signal Channel Engine.
 *
 * 1. `createStorageSchemaTable`: Replaces scattered `typeof window === 'undefined'`,
 *    `try/catch`, `JSON.parse`, and `localStorage.getItem/setItem/removeItem`
 *    boilerplate with a single declarative schema table.
 * 2. `createTypedSignalChannel`: Pure zero-DOM pub/sub signal channel replacing
 *    ad-hoc `window.dispatchEvent(new CustomEvent(...))` side-channels (`ZT-A04`).
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StorageCellSpec<T = unknown> =
  | {
      readonly kind: 'enum';
      readonly key: string;
      readonly fallback: T;
      readonly allowed: readonly T[];
      readonly strictWrite?: boolean;
    }
  | {
      readonly kind: 'boolean';
      readonly key: string;
      readonly fallback: boolean;
      readonly trueLiteral?: string;
      readonly falseLiteral?: string;
    }
  | {
      readonly kind: 'custom';
      readonly key: string;
      readonly fallback: T;
      readonly parse: (raw: string | null) => T;
      readonly serialize: (value: T) => string | null;
    };

export interface StorageCellAccessor<T> {
  readonly key: string;
  read(storageOverride?: StorageLike | null): T;
  write(value: T, storageOverride?: StorageLike | null): void;
  subscribe(listener: (next: T) => void): () => void;
}

function resolveDefaultBrowserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function createSingleStorageCell<T>(spec: StorageCellSpec<T>): StorageCellAccessor<T> {
  const listeners = new Set<(next: T) => void>();
  const allowedSet = spec.kind === 'enum' ? new Set<unknown>(spec.allowed) : null;
  const trueLit = spec.kind === 'boolean' ? (spec.trueLiteral ?? 'true') : 'true';
  const falseLit = spec.kind === 'boolean' ? (spec.falseLiteral ?? 'false') : 'false';

  const read = (storageOverride?: StorageLike | null): T => {
    const storage = storageOverride === undefined ? resolveDefaultBrowserStorage() : storageOverride;
    if (!storage) return spec.fallback as T;
    try {
      const raw = storage.getItem(spec.key);
      if (spec.kind === 'enum') {
        return raw !== null && allowedSet!.has(raw) ? (raw as unknown as T) : spec.fallback;
      }
      if (spec.kind === 'boolean') {
        return (raw === null ? spec.fallback : raw === trueLit) as unknown as T;
      }
      return spec.parse(raw);
    } catch {
      return spec.fallback as T;
    }
  };

  const write = (value: T, storageOverride?: StorageLike | null): void => {
    const storage = storageOverride === undefined ? resolveDefaultBrowserStorage() : storageOverride;
    if (!storage) return;
    try {
      if (spec.kind === 'enum') {
        if (spec.strictWrite && !allowedSet!.has(value)) return;
        storage.setItem(spec.key, String(value));
      } else if (spec.kind === 'boolean') {
        storage.setItem(spec.key, value ? trueLit : falseLit);
      } else {
        const serialized = spec.serialize(value);
        if (serialized === null) storage.removeItem(spec.key);
        else storage.setItem(spec.key, serialized);
      }
      for (const listener of Array.from(listeners)) {
        listener(value);
      }
    } catch {
      // ignore storage quota or security errors
    }
  };

  return {
    key: spec.key,
    read,
    write,
    subscribe(listener: (next: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createStorageSchemaTable<
  TSchema extends Record<string, StorageCellSpec<any>>,
>(
  schema: TSchema,
): {
  [K in keyof TSchema]: TSchema[K] extends { readonly kind: 'boolean' }
    ? StorageCellAccessor<boolean>
    : TSchema[K] extends StorageCellSpec<infer V>
      ? StorageCellAccessor<V>
      : never;
} {
  const out: Record<string, StorageCellAccessor<unknown>> = {};
  for (const [field, spec] of Object.entries(schema)) {
    out[field] = createSingleStorageCell(spec);
  }
  return out as any;
}

export interface TypedSignalChannel<TPayload> {
  publish(payload: TPayload): void;
  subscribe(listener: (payload: TPayload) => void): () => void;
  listenerCount(): number;
}

export function createTypedSignalChannel<TPayload = void>(): TypedSignalChannel<TPayload> {
  const listeners = new Set<(payload: TPayload) => void>();
  return {
    publish(payload: TPayload): void {
      for (const listener of Array.from(listeners)) {
        listener(payload);
      }
    },
    subscribe(listener: (payload: TPayload) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    listenerCount(): number {
      return listeners.size;
    },
  };
}

// ─── Shared Zero-DOM Runtime Signal Channels (Closes ZT-A04 & RW DOM buses) ──

export interface SessionStatusSignalPayload {
  readonly sessionId: string;
  readonly type: 'closed' | 'error';
  readonly message?: string;
}

export interface EncoderBudgetConflictSignalPayload {
  readonly maxEncoders: number;
  readonly activeStreams: ReadonlyArray<{
    streamId: string;
    targetId: string;
    title?: string;
    ownerName?: string;
  }>;
  readonly message: string;
}

export interface RemoteWindowInputAckSignalPayload {
  readonly sequence?: string;
  readonly streamId: string;
  readonly targetId: string;
  readonly duplicate: boolean;
}

export const sessionStatusSignalChannel = createTypedSignalChannel<SessionStatusSignalPayload>();
export const encoderBudgetConflictSignalChannel = createTypedSignalChannel<EncoderBudgetConflictSignalPayload>();
export const remoteWindowInputAckSignalChannel = createTypedSignalChannel<RemoteWindowInputAckSignalPayload>();
export const remoteWindowDirectImeSignalChannel = createTypedSignalChannel<boolean>();
export const remoteWindowFavoritesSignalChannel = createTypedSignalChannel<void>();
