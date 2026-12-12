/**
 * Declarative Storage Schema Table & Zero-DOM Typed Signal Channel Engine.
 *
 * 1. `createStorageSchemaTable`: Replaces scattered `typeof window === 'undefined'`,
 *    `try/catch`, `JSON.parse`, and `localStorage/sessionStorage` get/set/remove
 *    boilerplate with a single declarative schema table.
 * 2. `createTypedSignalChannel`: Pure zero-DOM pub/sub signal channel replacing
 *    ad-hoc `window.dispatchEvent(new CustomEvent(...))` side-channels (`ZT-A04`).
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type BrowserStorageScope = 'local' | 'session';

export type StorageCellSpec<T = unknown> =
  | {
      readonly kind: 'enum';
      readonly key: string;
      readonly fallback: T;
      readonly allowed: readonly T[];
      readonly strictWrite?: boolean;
      readonly scope?: BrowserStorageScope;
      readonly onWriteError?: 'ignore' | 'throw';
    }
  | {
      readonly kind: 'boolean';
      readonly key: string;
      readonly fallback: boolean;
      readonly trueLiteral?: string;
      readonly falseLiteral?: string;
      readonly scope?: BrowserStorageScope;
      readonly onWriteError?: 'ignore' | 'throw';
    }
  | {
      readonly kind: 'custom';
      readonly key: string;
      readonly fallback: T;
      readonly parse: (raw: string | null) => T;
      readonly serialize: (value: T) => string | null;
      readonly scope?: BrowserStorageScope;
      readonly onWriteError?: 'ignore' | 'throw';
    };

export interface StorageCellAccessor<T> {
  readonly key: string;
  read(storageOverride?: StorageLike | null): T;
  write(value: T, storageOverride?: StorageLike | null): boolean;
  clear(storageOverride?: StorageLike | null): void;
  consume(storageOverride?: StorageLike | null): T;
  subscribe(listener: (next: T) => void): () => void;
}

export function resolveDefaultBrowserStorage(scope: BrowserStorageScope = 'local'): StorageLike | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const candidate = scope === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

function createSingleStorageCell<T>(
  spec: StorageCellSpec<T>,
  defaultScope: BrowserStorageScope = 'local',
): StorageCellAccessor<T> {
  const listeners = new Set<(next: T) => void>();
  const allowedSet = spec.kind === 'enum' ? new Set<unknown>(spec.allowed) : null;
  const trueLit = spec.kind === 'boolean' ? (spec.trueLiteral ?? 'true') : 'true';
  const falseLit = spec.kind === 'boolean' ? (spec.falseLiteral ?? 'false') : 'false';
  const effectiveScope = spec.scope ?? defaultScope;

  const resolveStorage = (storageOverride?: StorageLike | null): StorageLike | null => (
    storageOverride === undefined ? resolveDefaultBrowserStorage(effectiveScope) : storageOverride
  );

  const read = (storageOverride?: StorageLike | null): T => {
    const storage = resolveStorage(storageOverride);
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

  const notifyListeners = (nextValue: T) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(nextValue);
      } catch {
        // isolate subscriber errors from storage commit and peer subscribers
      }
    }
  };

  const write = (value: T, storageOverride?: StorageLike | null): boolean => {
    const storage = resolveStorage(storageOverride);
    if (!storage) return false;
    let committed = false;
    try {
      if (spec.kind === 'enum') {
        if (spec.strictWrite && !allowedSet!.has(value)) return false;
        storage.setItem(spec.key, String(value));
      } else if (spec.kind === 'boolean') {
        storage.setItem(spec.key, value ? trueLit : falseLit);
      } else {
        const serialized = spec.serialize(value);
        if (serialized === null) storage.removeItem(spec.key);
        else storage.setItem(spec.key, serialized);
      }
      committed = true;
    } catch (error) {
      if (spec.onWriteError === 'throw') throw error;
    }
    if (committed) notifyListeners(value);
    return committed;
  };

  const clear = (storageOverride?: StorageLike | null): void => {
    const storage = resolveStorage(storageOverride);
    if (!storage) return;
    let committed = false;
    try {
      storage.removeItem(spec.key);
      committed = true;
    } catch (error) {
      if (spec.onWriteError === 'throw') throw error;
    }
    if (committed) notifyListeners(spec.fallback as T);
  };

  return {
    key: spec.key,
    read,
    write,
    clear,
    consume(storageOverride?: StorageLike | null): T {
      const value = read(storageOverride);
      clear(storageOverride);
      return value;
    },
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
  options?: { readonly scope?: BrowserStorageScope },
): {
  [K in keyof TSchema]: TSchema[K] extends { readonly kind: 'boolean' }
    ? StorageCellAccessor<boolean>
    : TSchema[K] extends StorageCellSpec<infer V>
      ? StorageCellAccessor<V>
      : never;
} {
  const defaultScope = options?.scope ?? 'local';
  const out: Record<string, StorageCellAccessor<unknown>> = {};
  for (const [field, spec] of Object.entries(schema)) {
    out[field] = createSingleStorageCell(spec, defaultScope);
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
