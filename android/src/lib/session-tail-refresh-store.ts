// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { SessionPullPurpose } from './session-pull-state-helpers';
import {
  VISIBLE_NON_GAP_REPAIR_DECISION_TABLE,
  VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC,
} from './session-tail-refresh-store.tables.generated';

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

export interface PendingInputTailRefreshState {
  requestedAt: number;
  localRevision: number;
}

export interface SessionSyncRequestDebounceState {
  sentAt: number;
  requestStartIndex: number;
  requestEndIndex: number;
  knownRevision: number;
  localStartIndex: number;
  localEndIndex: number;
  targetHeadRevision: number;
  repairSignature: string;
}

export interface VisibleNonGapRepairRequestState {
  requestedAt: number;
  requestStartIndex: number;
  requestEndIndex: number;
  tailEndIndex: number;
  targetRevision: number;
}

export type VisibleNonGapRepairStatus = 'pending' | 'dispatched' | 'fulfilled' | 'superseded';

export interface VisibleNonGapRepairLedgerState extends VisibleNonGapRepairRequestState {
  status: VisibleNonGapRepairStatus;
  lastDispatchAt: number;
}

export interface VisibleNonGapRepairLedgerKey {
  requestStartIndex: number;
  requestEndIndex: number;
  tailEndIndex: number;
  targetRevision: number;
}

type LedgerOp = typeof VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC[number]['op'];

const LEDGER_OP_TO_WIRE: Readonly<Record<LedgerOp, string>> = Object.freeze({
  recordDispatch: 'record-dispatch',
  markPending: 'mark-pending',
  markFulfilled: 'mark-fulfilled',
  supersede: 'supersede',
});

const BASE_TRANSITION_LEN = VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC.length;

function transition(status: VisibleNonGapRepairStatus, op: LedgerOp): VisibleNonGapRepairStatus {
  return callBool(
    VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC.length === BASE_TRANSITION_LEN,
    function useChip() {
      return evalSessionStores({
        op: 'repair-step',
        status,
        repairOp: LEDGER_OP_TO_WIRE[op],
      }).status as VisibleNonGapRepairStatus;
    },
    function useSwappedTable() {
      return decideWorkspaceExact(VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC, {
        from: status,
        op,
      }).to;
    },
  );
}

export function isVisibleNonGapRepairInFlight(
  entry: VisibleNonGapRepairLedgerState | null | undefined,
  nowMs: number,
  staleMs: number,
): boolean {
  return Boolean(evalSessionStores({
    op: 'repair-in-flight',
    hasEntry: Boolean(entry),
    status: entry?.status ?? 'pending',
    lastDispatchAtMs: Math.trunc(entry?.lastDispatchAt ?? 0),
    nowMs: Math.trunc(nowMs),
    staleMs: Math.trunc(staleMs),
  }).inFlight);
}

export function canFulfillVisibleNonGapRepair(entry: VisibleNonGapRepairLedgerState): boolean {
  return Boolean(evalSessionStores({
    op: 'repair-can-fulfill',
    status: entry.status,
  }).canFulfill);
}

export interface SessionTailRefreshStore {
  markPendingInputTailRefresh: { (sessionId: string, localRevision: number, requestedAt?: number): boolean };
  readPendingInputTailRefresh: { (sessionId: string): PendingInputTailRefreshState | null };
  hasPendingInputTailRefresh: { (sessionId: string): boolean };
  clearPendingInputTailRefresh: { (sessionId: string): void };
  markPendingConnectTailRefresh: { (sessionId: string): void };
  hasPendingConnectTailRefresh: { (sessionId: string): boolean };
  clearPendingConnectTailRefresh: { (sessionId: string): void };
  markPendingResumeTailRefresh: { (sessionId: string): void };
  hasPendingResumeTailRefresh: { (sessionId: string): boolean };
  clearPendingResumeTailRefresh: { (sessionId: string): void };
  clearPendingTailRefreshMarks: { (sessionId: string): void };
  recordSyncRequest: {
    (
      sessionId: string,
      purpose: SessionPullPurpose,
      state: SessionSyncRequestDebounceState,
    ): void;
  };
  readSyncRequest: { (sessionId: string, purpose: SessionPullPurpose): SessionSyncRequestDebounceState | null };
  hasSyncRequest: { (sessionId: string, purpose: SessionPullPurpose): boolean };
  clearSyncRequest: { (sessionId: string, purpose: SessionPullPurpose): void };
  recordVisibleNonGapRepairRequest: { (sessionId: string, state: VisibleNonGapRepairRequestState): void };
  readVisibleNonGapRepair: {
    (
      sessionId: string,
      key: VisibleNonGapRepairLedgerKey,
    ): VisibleNonGapRepairLedgerState | null;
  };
  listVisibleNonGapRepairs: { (sessionId: string): VisibleNonGapRepairLedgerState[] };
  markVisibleNonGapRepairPending: { (sessionId: string, key: VisibleNonGapRepairLedgerKey): void };
  markVisibleNonGapRepairFulfilled: {
    (
      sessionId: string,
      key: VisibleNonGapRepairLedgerKey,
      fulfilledAt?: number,
    ): void;
  };
  readVisibleNonGapRepairRequest: { (sessionId: string): VisibleNonGapRepairLedgerState | null };
  clearVisibleNonGapRepairRequest: { (sessionId: string): void };
  deleteSession: { (sessionId: string): void };
}

function syncRequestKey(sessionId: string, purpose: SessionPullPurpose): string {
  return `${sessionId}:${purpose}`;
}

function normalizeWindow(key: VisibleNonGapRepairLedgerKey): VisibleNonGapRepairLedgerKey {
  return evalSessionStores({
    op: 'repair-normalize-window',
    requestStartIndex: Math.trunc(key.requestStartIndex || 0),
    requestEndIndex: Math.trunc(key.requestEndIndex || 0),
    tailEndIndex: Math.trunc(key.tailEndIndex || 0),
    targetRevision: Math.trunc(key.targetRevision || 0),
  }) as unknown as VisibleNonGapRepairLedgerKey;
}

function compareByRequestedAt(
  left: VisibleNonGapRepairLedgerState,
  right: VisibleNonGapRepairLedgerState,
): number {
  return left.requestedAt - right.requestedAt;
}

function eachEntry<T>(items: readonly T[], visit: { (item: T, index: number): void }): void {
  function step(index: number): void {
    callBool(
      index >= items.length,
      function done() {},
      function next() {
        visit(items[index]!, index);
        step(index + 1);
      },
    );
  }
  step(0);
}

export function createSessionTailRefreshStore(): SessionTailRefreshStore {
  const pendingInputTailRefresh = new Map<string, PendingInputTailRefreshState>();
  const pendingConnectTailRefresh = new Set<string>();
  const pendingResumeTailRefresh = new Set<string>();
  const syncRequests = new Map<string, SessionSyncRequestDebounceState>();
  const visibleNonGapRepairRequests = new Map<string, VisibleNonGapRepairLedgerState>();

  function visibleNonGapRepairKey(sessionId: string, key: VisibleNonGapRepairLedgerKey): string {
    const w = normalizeWindow(key);
    return `${sessionId}:${w.requestStartIndex}:${w.requestEndIndex}:${w.tailEndIndex}:${w.targetRevision}`;
  }

  function listEntriesForSession(sessionId: string): Array<[string, VisibleNonGapRepairLedgerState]> {
    const prefix = `${sessionId}:`;
    const all = Array.from(visibleNonGapRepairRequests.entries());
    const out: Array<[string, VisibleNonGapRepairLedgerState]> = [];
    function collect(pair: [string, VisibleNonGapRepairLedgerState]): void {
      callBool(
        pair[0].startsWith(prefix),
        function keep() { out.push(pair); },
        function skip() {},
      );
    }
    eachEntry(all, collect);
    return out;
  }

  function evictVisibleNonGapRepairLedger(sessionId: string): void {
    const entries = listEntriesForSession(sessionId);
    const isTerminal: boolean[] = [];
    const requestedAtMs: number[] = [];
    function encode(pair: [string, VisibleNonGapRepairLedgerState]): void {
      const entry = pair[1];
      isTerminal.push(entry.status === 'fulfilled' || entry.status === 'superseded');
      requestedAtMs.push(Math.max(0, Math.trunc(entry.requestedAt)));
    }
    eachEntry(entries, encode);
    const evictIndices = evalSessionStores({
      op: 'repair-eviction-plan',
      isTerminal,
      requestedAtMs,
      maxEntries: 64,
    }).evictIndices as number[];
    function dropByIndex(idx: number): void {
      visibleNonGapRepairRequests.delete(entries[idx]![0]);
    }
    eachEntry(evictIndices, dropByIndex);
  }

  function updateRepair(
    sessionId: string,
    key: VisibleNonGapRepairLedgerKey,
    op: Exclude<LedgerOp, 'supersede'>,
    at: number,
  ): void {
    const w = normalizeWindow(key);
    const entryKey = `${sessionId}:${w.requestStartIndex}:${w.requestEndIndex}:${w.tailEndIndex}:${w.targetRevision}`;
    const previous = visibleNonGapRepairRequests.get(entryKey);
    const status = transition(previous?.status ?? 'pending', op);
    const now = Math.max(0, Math.floor(at || 0));
    const changes = new Map<string, VisibleNonGapRepairLedgerState>();
    changes.set(entryKey, {
      requestedAt: pickBool(op === 'recordDispatch', now, previous?.requestedAt ?? now),
      requestStartIndex: w.requestStartIndex,
      requestEndIndex: w.requestEndIndex,
      tailEndIndex: w.tailEndIndex,
      targetRevision: w.targetRevision,
      status,
      lastDispatchAt: pickBool(op === 'recordDispatch', now, previous?.lastDispatchAt ?? 0),
    });
    const supersedeAllowed = op !== 'markFulfilled';
    const prefix = `${sessionId}:`;
    const snapshot = Array.from(visibleNonGapRepairRequests.entries());
    function stageSibling(pair: [string, VisibleNonGapRepairLedgerState]): void {
      const otherKey = pair[0];
      const entry = pair[1];
      const sibling = supersedeAllowed && otherKey !== entryKey && otherKey.startsWith(prefix);
      callBool(
        sibling,
        function supersedeOne() {
          const next = transition(entry.status, 'supersede');
          callBool(
            next !== entry.status,
            function record() { changes.set(otherKey, { ...entry, status: next }); },
            function skip() {},
          );
        },
        function skip() {},
      );
    }
    eachEntry(snapshot, stageSibling);
    function applyChange(pair: [string, VisibleNonGapRepairLedgerState]): void {
      visibleNonGapRepairRequests.set(pair[0], pair[1]);
    }
    eachEntry(Array.from(changes.entries()), applyChange);
    evictVisibleNonGapRepairLedger(sessionId);
  }

  function listVisibleNonGapRepairsForSession(sessionId: string): VisibleNonGapRepairLedgerState[] {
    const entries = listEntriesForSession(sessionId);
    const out: VisibleNonGapRepairLedgerState[] = [];
    function pushEntry(pair: [string, VisibleNonGapRepairLedgerState]): void {
      out.push(pair[1]);
    }
    eachEntry(entries, pushEntry);
    return out;
  }

  function clearPendingTailRefreshMarks(sessionId: string): void {
    pendingInputTailRefresh.delete(sessionId);
    pendingConnectTailRefresh.delete(sessionId);
    pendingResumeTailRefresh.delete(sessionId);
  }

  function clearRepairsForSession(sessionId: string): void {
    const entries = listEntriesForSession(sessionId);
    function del(pair: [string, VisibleNonGapRepairLedgerState]): void {
      visibleNonGapRepairRequests.delete(pair[0]);
    }
    eachEntry(entries, del);
  }

  return {
    markPendingInputTailRefresh: function markInput(sessionId, localRevision, requestedAt) {
      const wasPending = pendingInputTailRefresh.has(sessionId);
      pendingInputTailRefresh.set(sessionId, {
        requestedAt: requestedAt ?? Date.now(),
        localRevision: Math.max(0, Math.floor(localRevision || 0)),
      });
      return !wasPending;
    },
    readPendingInputTailRefresh: function readInput(sessionId) { return pendingInputTailRefresh.get(sessionId) || null; },
    hasPendingInputTailRefresh: function hasInput(sessionId) { return pendingInputTailRefresh.has(sessionId); },
    clearPendingInputTailRefresh: function clearInput(sessionId) { pendingInputTailRefresh.delete(sessionId); },
    markPendingConnectTailRefresh: function markConnect(sessionId) { pendingConnectTailRefresh.add(sessionId); },
    hasPendingConnectTailRefresh: function hasConnect(sessionId) { return pendingConnectTailRefresh.has(sessionId); },
    clearPendingConnectTailRefresh: function clearConnect(sessionId) { pendingConnectTailRefresh.delete(sessionId); },
    markPendingResumeTailRefresh: function markResume(sessionId) { pendingResumeTailRefresh.add(sessionId); },
    hasPendingResumeTailRefresh: function hasResume(sessionId) { return pendingResumeTailRefresh.has(sessionId); },
    clearPendingResumeTailRefresh: function clearResume(sessionId) { pendingResumeTailRefresh.delete(sessionId); },
    clearPendingTailRefreshMarks,
    recordSyncRequest: function recordSync(sessionId, purpose, state) {
      syncRequests.set(syncRequestKey(sessionId, purpose), state);
    },
    readSyncRequest: function readSync(sessionId, purpose) { return syncRequests.get(syncRequestKey(sessionId, purpose)) || null; },
    hasSyncRequest: function hasSync(sessionId, purpose) { return syncRequests.has(syncRequestKey(sessionId, purpose)); },
    clearSyncRequest: function clearSync(sessionId, purpose) { syncRequests.delete(syncRequestKey(sessionId, purpose)); },
    recordVisibleNonGapRepairRequest: function recordRepair(sessionId, state) {
      updateRepair(sessionId, state, 'recordDispatch', state.requestedAt);
    },
    readVisibleNonGapRepair: function readRepair(sessionId, key) {
      return visibleNonGapRepairRequests.get(visibleNonGapRepairKey(sessionId, key)) || null;
    },
    listVisibleNonGapRepairs: listVisibleNonGapRepairsForSession,
    markVisibleNonGapRepairPending: function markPending(sessionId, key) {
      updateRepair(sessionId, key, 'markPending', Date.now());
    },
    markVisibleNonGapRepairFulfilled: function markFulfilled(sessionId, key, fulfilledAt) {
      updateRepair(sessionId, key, 'markFulfilled', fulfilledAt ?? Date.now());
    },
    readVisibleNonGapRepairRequest: function readLatest(sessionId) {
      const matching = listVisibleNonGapRepairsForSession(sessionId).sort(compareByRequestedAt);
      return matching[matching.length - 1] || null;
    },
    clearVisibleNonGapRepairRequest: clearRepairsForSession,
    deleteSession: function deleteSession(sessionId) {
      clearPendingTailRefreshMarks(sessionId);
      clearRepairsForSession(sessionId);
    },
  };
}

export { VISIBLE_NON_GAP_REPAIR_DECISION_TABLE, VISIBLE_NON_GAP_REPAIR_TRANSITION_SPEC };
