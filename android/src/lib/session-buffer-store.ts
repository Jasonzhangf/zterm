// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { useSyncExternalStore } from 'react';
import { DEFAULT_TERMINAL_CACHE_LINES } from './mobile-config';
import { createSessionBufferState, sessionBuffersEqual } from './terminal-buffer';
import type { SessionBufferState } from './types';

const evalSessionStores = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'session_stores_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

export interface SessionBufferStoreSnapshot {
  revision: number;
  buffer: SessionBufferState;
}

export interface SessionBufferStoreCommitOptions {
  skipEqualCheck?: boolean;
}

export interface SessionBufferStore {
  getSnapshot: { (sessionId: string): SessionBufferStoreSnapshot };
  subscribe: { (sessionId: string, listener: { (): void }): { (): void } };
  commitBuffer: { (sessionId: string, buffer: SessionBufferState, options?: SessionBufferStoreCommitOptions): boolean };
  setBuffer: { (sessionId: string, buffer: SessionBufferState, options?: SessionBufferStoreCommitOptions): boolean };
  deleteSession: { (sessionId: string): void };
}

const EMPTY_BUFFER = createSessionBufferState({
  lines: [],
  cols: 80,
  rows: 24,
  cacheLines: DEFAULT_TERMINAL_CACHE_LINES,
});

const EMPTY_SNAPSHOT: SessionBufferStoreSnapshot = {
  revision: 0,
  buffer: EMPTY_BUFFER,
};

function cloneGapRange(range: SessionBufferState['gapRanges'][number]) {
  return { ...range };
}

function toGapTuple(range: SessionBufferState['gapRanges'][number]): [number, number] {
  return [range.startIndex, range.endIndex];
}

function cloneGapRanges(gapRanges: SessionBufferState['gapRanges']) {
  return Array.from(gapRanges, cloneGapRange);
}

function evalPairEqual<T, U>(
  op: 'gap-ranges-equal' | 'cursors-equal',
  left: T,
  right: T,
  encode: { (value: T): U },
): boolean {
  return callBool(
    left === right,
    function sameRef() { return true; },
    function compareChip() {
      return Boolean(evalSessionStores({
        op,
        left: encode(left),
        right: encode(right),
      }).equal);
    },
  );
}

function encodeGapList(list: SessionBufferState['gapRanges']): Array<[number, number]> {
  return Array.from(list, toGapTuple);
}

function toCursorTuple(cursor: SessionBufferState['cursor']): [number, number, boolean] | null {
  return callBool<[number, number, boolean] | null>(
    Boolean(cursor),
    function some() {
      const c = cursor!;
      return [c.rowIndex, c.col, Boolean(c.visible)];
    },
    function none() { return null; },
  );
}

function gapRangesEqual(
  left: SessionBufferState['gapRanges'],
  right: SessionBufferState['gapRanges'],
): boolean {
  return evalPairEqual('gap-ranges-equal', left, right, encodeGapList);
}

function cursorEqual(
  left: SessionBufferState['cursor'],
  right: SessionBufferState['cursor'],
): boolean {
  return evalPairEqual('cursors-equal', left, right, toCursorTuple);
}

function cloneCursor(cursor: SessionBufferState['cursor']) {
  return callBool<SessionBufferState['cursor']>(
    Boolean(cursor),
    function copy() {
      const c = cursor!;
      return { rowIndex: c.rowIndex, col: c.col, visible: c.visible };
    },
    function none() { return null; },
  );
}

function cloneCell(cell: SessionBufferState['lines'][number][number]) {
  return { ...cell };
}

function cloneSessionBuffer(
  buffer: SessionBufferState,
  previous?: SessionBufferStoreSnapshot | null,
): SessionBufferState {
  let rowIndex = 0;
  function cloneRow(row: SessionBufferState['lines'][number]) {
    const previousRow = previous?.buffer.lines[rowIndex] || null;
    rowIndex += 1;
    return callBool(
      Boolean(previousRow && row === previousRow),
      function reuse() { return previousRow!; },
      function copyRow() { return Array.from(row, cloneCell); },
    );
  }
  const gapRanges = callBool(
    Boolean(previous && gapRangesEqual(buffer.gapRanges, previous.buffer.gapRanges)),
    function reuseGaps() { return previous!.buffer.gapRanges; },
    function copyGaps() { return cloneGapRanges(buffer.gapRanges); },
  );
  const cursor = callBool(
    Boolean(previous && cursorEqual(buffer.cursor, previous.buffer.cursor)),
    function reuseCursor() { return previous!.buffer.cursor; },
    function copyCursor() { return cloneCursor(buffer.cursor); },
  );
  return {
    ...buffer,
    lines: Array.from(buffer.lines, cloneRow),
    gapRanges,
    cursor,
  };
}

function invokeListener(listener: { (): void }): void {
  listener();
}

export function createSessionBufferStore(): SessionBufferStore {
  const snapshots = new Map<string, SessionBufferStoreSnapshot>();
  const listeners = new Map<string, Set<{ (): void }>>();

  function getSnapshot(sessionId: string): SessionBufferStoreSnapshot {
    return snapshots.get(sessionId) || EMPTY_SNAPSHOT;
  }

  function subscribe(sessionId: string, listener: { (): void }) {
    const set = listeners.get(sessionId) || new Set<{ (): void }>();
    set.add(listener);
    listeners.set(sessionId, set);
    return function unsubscribe() {
      const current = listeners.get(sessionId);
      current?.delete(listener);
      void (current && current.size === 0 && listeners.delete(sessionId));
    };
  }

  function notify(sessionId: string) {
    listeners.get(sessionId)?.forEach(invokeListener);
  }

  function commitBuffer(sessionId: string, buffer: SessionBufferState, options?: SessionBufferStoreCommitOptions): boolean {
    const previous = snapshots.get(sessionId);
    const skipEqualCheck = Boolean(options?.skipEqualCheck);
    const buffersEqual = callBool(
      !skipEqualCheck && Boolean(previous),
      function cmp() { return sessionBuffersEqual(previous!.buffer, buffer); },
      function skip() { return false; },
    );
    const decision = evalSessionStores({
      op: 'buffer-commit-decision',
      skipEqualCheck,
      hasPrevious: Boolean(previous),
      buffersEqual,
      previousRevision: previous?.revision ?? 0,
    }) as { shouldCommit: boolean; nextRevision: number };
    return callBool(
      decision.shouldCommit,
      function commit() {
        snapshots.set(sessionId, {
          revision: decision.nextRevision,
          buffer: cloneSessionBuffer(buffer, previous),
        });
        notify(sessionId);
        return true;
      },
      function noop() { return false; },
    );
  }

  function deleteSession(sessionId: string) {
    snapshots.delete(sessionId);
    notify(sessionId);
    listeners.delete(sessionId);
  }

  return {
    getSnapshot,
    subscribe,
    commitBuffer,
    setBuffer: commitBuffer,
    deleteSession,
  };
}

function noopUnsubscribe(): void {}
function readEmptySnapshot(): SessionBufferStoreSnapshot { return EMPTY_SNAPSHOT; }

export function useSessionBufferSnapshot(store: SessionBufferStore, sessionId: string | null | undefined) {
  function subscribeActive(listener: { (): void }) {
    return callBool(
      Boolean(sessionId),
      function sub() { return store.subscribe(sessionId!, listener); },
      function noop() { return noopUnsubscribe; },
    );
  }
  function getActiveSnapshot() {
    return callBool(
      Boolean(sessionId),
      function read() { return store.getSnapshot(sessionId!); },
      readEmptySnapshot,
    );
  }
  return useSyncExternalStore(subscribeActive, getActiveSnapshot, readEmptySnapshot);
}
