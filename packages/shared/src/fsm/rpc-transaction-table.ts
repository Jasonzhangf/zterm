// @policy-table
import { lookupRow } from './table-engine';

/**
 * Pending RPC transactions and inbound frame dispatch.
 *
 * Replaces hand-written per-request `Pending*Request` interfaces, duplicated `Map`s,
 * duplicated `armPending*Timeout` helpers, procedural `handleError` / `teardown` /
 * `dispose` loops, and ad-hoc `if (msg.type === ...)` dispatch cascades with two
 * static tables:
 *   1. `RPC_SPEC_TABLE`: declares timeout, error-correlation predicate, and error hook per RPC kind.
 *   2. `FRAME_DISPATCH_TABLE`: declares authoritative frame routing per wire `msg.type`.
 */

export interface RpcTransactionSpec<
  TKind extends string,
  TMeta extends { sessionId: string },
  TErrorPayload extends { requestId: string },
> {
  readonly kind: TKind;
  readonly defaultTimeoutMs: number;
  readonly timeoutMessage: string;
  /** Optional extra correlation guard when an error frame arrives for `requestId`. */
  readonly matchesError?: (meta: TMeta, errorPayload: TErrorPayload) => boolean;
  /** Optional side-effect descriptor / hook before rejecting on matched error frame. */
  readonly onErrorMatched?: (meta: TMeta, errorPayload: TErrorPayload) => void;
}

export interface RpcTimerDeps {
  readonly setTimeoutFn?: (handler: () => void, timeoutMs: number) => unknown;
  readonly clearTimeoutFn?: (handle: unknown) => void;
  /** Optional global override (used by deterministic tests passing a custom `timeoutMs`). */
  readonly timeoutOverrideMs?: number;
}

interface ActiveRpcRecord<TKind extends string, TMeta extends { sessionId: string }> {
  readonly kind: TKind;
  readonly requestId: string;
  readonly meta: TMeta;
  timeoutHandle: unknown | null;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export function createRpcTransactionTable<
  TKind extends string,
  TMetaMap extends { [K in TKind]: { sessionId: string } },
  TResultMap extends { [K in TKind]: unknown },
  TErrorPayload extends { requestId: string },
>(
  specs: readonly {
    [K in TKind]: RpcTransactionSpec<K, TMetaMap[K], TErrorPayload>;
  }[TKind][],
  deps?: RpcTimerDeps,
) {
  const specMap = new Map<TKind, RpcTransactionSpec<TKind, { sessionId: string }, TErrorPayload>>();
  for (const spec of specs) {
    specMap.set(
      spec.kind,
      spec as unknown as RpcTransactionSpec<TKind, { sessionId: string }, TErrorPayload>,
    );
  }

  const setTimeoutFn =
    deps?.setTimeoutFn ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn =
    deps?.clearTimeoutFn ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));

  const pendingById = new Map<string, ActiveRpcRecord<TKind, { sessionId: string }>>();

  const clearTimer = (record: ActiveRpcRecord<TKind, { sessionId: string }>) => {
    ((record.timeoutHandle !== null) ? (() => {
      clearTimeoutFn(record.timeoutHandle);
      record.timeoutHandle = null;
    })() : undefined);
  };

  return {
    begin<K extends TKind>(
      kind: K,
      requestId: string,
      meta: TMetaMap[K],
      sendFn: () => void,
    ): Promise<TResultMap[K]> {
const spec = specMap.get(kind);
return (!spec) ? (() => {
        return Promise.reject(new Error(`Undeclared RPC transaction kind: ${kind}`));
      })() : (() => {
const timeoutMs = deps?.timeoutOverrideMs ?? spec.defaultTimeoutMs;
return new Promise<TResultMap[K]>((resolve, reject) => {
        const record: ActiveRpcRecord<TKind, { sessionId: string }> = {
          kind,
          requestId,
          meta,
          timeoutHandle: null,
          resolve: resolve as (value: unknown) => void,
          reject,
        };
        pendingById.set(requestId, record);
        record.timeoutHandle = setTimeoutFn(() => {
const current = pendingById.get(requestId);
return (current !== record) ? (() => {
            return;
          })() : (() => {
pendingById.delete(requestId);
current.timeoutHandle = null;
current.reject(new Error(spec.timeoutMessage));
})();
}, timeoutMs);

        try {
          sendFn();
        } catch (error) {
          ((pendingById.get(requestId) === record) ? (() => {
            pendingById.delete(requestId);
          })() : undefined);
          clearTimer(record);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
})();
},

    resolveIf<K extends TKind>(
      kind: K,
      requestId: string | undefined,
      guard: (meta: TMetaMap[K]) => boolean,
      value: TResultMap[K],
    ): boolean {
return (!requestId) ? (() => { return false; })() : (() => {
const record = pendingById.get(requestId);
return (!record || record.kind !== kind) ? (() => { return false; })() : (!guard(record.meta as TMetaMap[K])) ? (() => { return false; })() : (() => {
pendingById.delete(requestId);
clearTimer(record);
record.resolve(value);
return true;
})();
})();
},

    settleIf<K extends TKind>(
      kind: K,
      requestId: string | undefined,
      guard: (meta: TMetaMap[K]) => boolean,
      decide: (meta: TMetaMap[K]) => { ok: true; value: TResultMap[K] } | { ok: false; error: Error },
    ): boolean {
return (!requestId) ? (() => { return false; })() : (() => {
const record = pendingById.get(requestId);
return (!record || record.kind !== kind) ? (() => { return false; })() : (() => {
const typedMeta = record.meta as TMetaMap[K];
return (!guard(typedMeta)) ? (() => { return false; })() : (() => {
pendingById.delete(requestId);
clearTimer(record);
const outcome = decide(typedMeta);
((outcome.ok) ? (() => {
        record.resolve(outcome.value);
      })() : (() => {
        record.reject(outcome.error);
      })());
return true;
})();
})();
})();
},

    rejectError(
      errorPayload: TErrorPayload,
      buildError: (payload: TErrorPayload) => Error,
    ): boolean {
const record = pendingById.get(errorPayload.requestId);
return (!record) ? (() => { return false; })() : (() => {
const spec = specMap.get(record.kind);
return (spec?.matchesError && !spec.matchesError(record.meta, errorPayload)) ? (() => {
        return false;
      })() : (() => {
pendingById.delete(errorPayload.requestId);
clearTimer(record);
spec?.onErrorMatched?.(record.meta, errorPayload);
record.reject(buildError(errorPayload));
return true;
})();
})();
},

    rejectBySession(sessionId: string, reason: string): number {
const target = sessionId.trim();
return (!target) ? (() => { return 0; })() : (() => {
const err = new Error(reason);
let count = 0;
__policyT1: for (const [requestId, record] of Array.from(pendingById.entries())) {
        for (let __policyOnce4 = (record.meta.sessionId !== target) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT1; }
        pendingById.delete(requestId);
        clearTimer(record);
        record.reject(err);
        count += 1;
      }
return count;
})();
},

    rejectAll(reason: string): number {
      const count = pendingById.size;
      for (const record of Array.from(pendingById.values())) {
        clearTimer(record);
        record.reject(new Error(reason));
      }
      pendingById.clear();
      return count;
    },

    size(): number {
      return pendingById.size;
    },

    keys(): string[] {
      return Array.from(pendingById.keys());
    },
  };
}

export interface FrameDispatchRow<
  TMsg extends { type: string },
  TCtx = undefined,
  TResult = boolean,
> {
  readonly on: TMsg['type'] | readonly TMsg['type'][];
  readonly handle: (msg: TMsg, ctx: TCtx) => TResult;
}

export function buildFrameDispatchSet<TMsg extends { type: string }, TCtx, TResult = boolean>(
  table: readonly FrameDispatchRow<TMsg, TCtx, TResult>[],
): ReadonlySet<string> {
  const types = new Set<string>();
  for (const row of table) {
    ((Array.isArray(row.on)) ? (() => {
      for (const t of row.on) types.add(t);
    })() : (() => {
      types.add(row.on as string);
    })());
  }
  return types;
}

export function evaluateFrameDispatchTable<
  TMsg extends { type: string },
  TCtx = undefined,
  TResult = boolean,
>(
  table: readonly FrameDispatchRow<TMsg, TCtx, TResult>[],
  msg: TMsg,
  ctx?: TCtx,
): TResult | false {
  const row = lookupRow(table, row => Array.isArray(row.on)
      ? (row.on as readonly string[]).includes(msg.type)
      : row.on === msg.type);
  return row ? row.handle(msg, ctx as TCtx) : false;
}
