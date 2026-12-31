// @policy-pep: Generic browser storage & typed signal channel runtime engine.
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

export type StorageReadResult<T> =
  | { readonly ok: true; readonly status: 'empty' | 'present'; readonly value: T }
  | { readonly ok: false; readonly status: 'unavailable' | 'parse_error'; readonly fallback: T; readonly error: unknown };

export interface StorageCellAccessor<T> {
  readonly key: string;
  read(storageOverride?: StorageLike | null): T;
  readResult(storageOverride?: StorageLike | null): StorageReadResult<T>;
  write(value: T, storageOverride?: StorageLike | null): boolean;
  /**
   * Safe read-modify-write: refuses to overwrite existing stored data when
   * storage is unavailable, getItem throws, or existing data fails parsing.
   */
  update(updater: (current: T) => T, storageOverride?: StorageLike | null): boolean;
  clear(storageOverride?: StorageLike | null): void;
  consume(storageOverride?: StorageLike | null): T;
  subscribe(listener: (next: T) => void): () => void;
}

export function resolveDefaultBrowserStorage(scope: BrowserStorageScope = 'local'): StorageLike | null {
  try {
    return typeof globalThis === 'undefined'
      ? null
      : ((scope === 'session' ? globalThis.sessionStorage : globalThis.localStorage) ?? null);
  } catch {
    return null;
  }
}

function handleWriteError(onWriteError: 'ignore' | 'throw' | undefined, error: unknown): void {
  const rethrow = onWriteError === 'throw'
    ? () => {
        throw error;
      }
    : () => undefined;
  rethrow();
}

function runStorageRead<T>(
  storage: StorageLike,
  spec: StorageCellSpec<T>,
  allowedSet: ReadonlySet<unknown> | null,
  trueLit: string,
  falseLit: string,
): StorageReadResult<T> {
  const customSpec = spec as Extract<StorageCellSpec<T>, { readonly kind: 'custom' }>;
  let raw: string | null;
  try {
    raw = storage.getItem(spec.key);
  } catch (error) {
    return { ok: false, status: 'unavailable', fallback: spec.fallback as T, error };
  }
  const parseEmpty = (): StorageReadResult<T> => {
    try {
      const emptyVal = spec.kind === 'custom' ? customSpec.parse(null) : (spec.fallback as T);
      return { ok: true, status: 'empty', value: emptyVal };
    } catch (error) {
      return { ok: false, status: 'parse_error', fallback: spec.fallback as T, error };
    }
  };
  const parseByKind: Record<StorageCellSpec['kind'], (value: string) => StorageReadResult<T>> = {
    enum: (value) => (
      allowedSet?.has(value)
        ? { ok: true, status: 'present', value: value as unknown as T }
        : { ok: false, status: 'parse_error', fallback: spec.fallback as T, error: new Error('invalid enum value: ' + value) }
    ),
    boolean: (value) => (
      value === trueLit || value === falseLit
        ? { ok: true, status: 'present', value: (value === trueLit) as unknown as T }
        : { ok: false, status: 'parse_error', fallback: spec.fallback as T, error: new Error('invalid boolean literal: ' + value) }
    ),
    custom: (value) => ({ ok: true, status: 'present', value: customSpec.parse(value) }),
  };
  try {
    return raw === null ? parseEmpty() : parseByKind[spec.kind](raw);
  } catch (error) {
    return { ok: false, status: 'parse_error', fallback: spec.fallback as T, error };
  }
}

function createSingleStorageCell<T>(
  spec: StorageCellSpec<T>,
  defaultScope: BrowserStorageScope = 'local',
): StorageCellAccessor<T> {
  const listeners = new Set<(next: T) => void>();
  const enumSpec = spec as Extract<StorageCellSpec<T>, { readonly kind: 'enum' }>;
  const customSpec = spec as Extract<StorageCellSpec<T>, { readonly kind: 'custom' }>;
  const allowedSet = spec.kind === 'enum' ? new Set<unknown>(spec.allowed) : null;
  const trueLit = spec.kind === 'boolean' ? (spec.trueLiteral ?? 'true') : 'true';
  const falseLit = spec.kind === 'boolean' ? (spec.falseLiteral ?? 'false') : 'false';
  const effectiveScope = spec.scope ?? defaultScope;

  const resolveStorage = (storageOverride?: StorageLike | null): StorageLike | null => (
    storageOverride === undefined ? resolveDefaultBrowserStorage(effectiveScope) : storageOverride
  );

  const readResult = (storageOverride?: StorageLike | null): StorageReadResult<T> => {
    const storage = resolveStorage(storageOverride);
    return storage
      ? runStorageRead(storage, spec, allowedSet, trueLit, falseLit)
      : { ok: false, status: 'unavailable', fallback: spec.fallback as T, error: new Error('storage unavailable') };
  };

  const read = (storageOverride?: StorageLike | null): T => {
    const res = readResult(storageOverride);
    return res.ok ? res.value : res.fallback;
  };

  const notifyListeners = (nextValue: T) => {
    Array.from(listeners).forEach((listener) => {
      try {
        listener(nextValue);
      } catch {
        // isolate subscriber errors from storage commit and peer subscribers
      }
    });
  };

  const writeByKind: Record<StorageCellSpec['kind'], (storage: StorageLike, value: T) => boolean> = {
    enum: (storage, value) => {
      const rejected = Boolean(enumSpec.strictWrite && !allowedSet?.has(value));
      return rejected ? false : (storage.setItem(spec.key, String(value)), true);
    },
    boolean: (storage, value) => (
      storage.setItem(spec.key, value ? trueLit : falseLit),
      true
    ),
    custom: (storage, value) => {
      const serialized = customSpec.serialize(value);
      return serialized === null
        ? (storage.removeItem(spec.key), true)
        : (storage.setItem(spec.key, serialized), true);
    },
  };

  const write = (value: T, storageOverride?: StorageLike | null): boolean => {
    const storage = resolveStorage(storageOverride);
    const executeWrite = (target: StorageLike): boolean => {
      let committed = false;
      try {
        committed = writeByKind[spec.kind](target, value);
      } catch (error) {
        handleWriteError(spec.onWriteError, error);
      }
      const afterCommit = committed ? () => notifyListeners(value) : () => undefined;
      afterCommit();
      return committed;
    };
    return storage ? executeWrite(storage) : false;
  };

  const clear = (storageOverride?: StorageLike | null): void => {
    const storage = resolveStorage(storageOverride);
    const executeClear = (target: StorageLike): void => {
      let committed = false;
      try {
        target.removeItem(spec.key);
        committed = true;
      } catch (error) {
        handleWriteError(spec.onWriteError, error);
      }
      const afterCommit = committed ? () => notifyListeners(spec.fallback as T) : () => undefined;
      afterCommit();
    };
    const runner = storage ? () => executeClear(storage) : () => undefined;
    runner();
  };

  const update = (updater: (current: T) => T, storageOverride?: StorageLike | null): boolean => {
    const current = readResult(storageOverride);
    return current.ok ? write(updater(current.value), storageOverride) : false;
  };

  return {
    key: spec.key,
    read,
    readResult,
    write,
    update,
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
  const out = Object.fromEntries(
    Object.entries(schema).map(([field, spec]) => [field, createSingleStorageCell(spec, defaultScope)]),
  );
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
      Array.from(listeners).forEach((listener) => listener(payload));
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
  readonly failedStreamId: string;
  readonly maxEncoders: number;
  readonly activeStreams: ReadonlyArray<{
    streamId: string;
    targetId: string;
    title?: string;
    ownerName?: string;
  }>;
  readonly activeGroups?: ReadonlyArray<{
    readonly groupId: string;
    readonly kind: 'display' | 'app-group' | 'standalone-app';
    readonly title: string;
    readonly subscriberCount: number;
    readonly streamIds: ReadonlyArray<string>;
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly bitrateBps: number;
    readonly suggested?: boolean;
    readonly members: ReadonlyArray<{
      readonly targetId: string;
      readonly pid: number;
      readonly windowId: string;
      readonly title: string;
    }>;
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
