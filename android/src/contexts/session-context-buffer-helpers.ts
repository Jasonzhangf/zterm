import {
  isCompactLine,
  normalizeWireLineIndexes,
  wireLineIndex,
} from '../lib/terminal-buffer';
import type {
  SessionBufferState,
  TerminalBufferPayload,
  TerminalCell,
  TerminalVisibleRange,
} from '../lib/types';
import {
  buildDefaultSessionVisibleRange,
  type SessionDaemonHeadView,
} from './session-visible-range-helpers';
import type { SessionBufferHeadState } from './session-buffer-planner-helpers';
import type { SessionPullPurpose } from '../lib/session-pull-state-helpers';
import {
  canFulfillVisibleNonGapRepair,
  isVisibleNonGapRepairInFlight,
  type SessionTailRefreshStore,
} from '../lib/session-tail-refresh-store';
import {
  expireBufferSyncFrameAssembly,
  hasBufferFrameRepairDispatch,
  recordBufferFrameRepairDispatch,
  type BufferFrameAssemblyError,
  type BufferFrameAssemblyResult,
  type BufferFrameAssemblyResourceState,
} from '../lib/buffer-frame-assembly/session-buffer-frame-assembly';
import {
  BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS,
  BUFFER_FRAME_REJECTION_DISPOSITION_TABLE,
  BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS,
  BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE,
  BUFFER_FULL_TAIL_AUTHORITY_CHIPS,
  BUFFER_FULL_TAIL_AUTHORITY_TABLE,
  BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS,
  BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE,
} from './session-buffer-helpers-chips';

interface MutableRefObject<T> {
  current: T;
}

export interface BufferRuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

export function readStrictBufferInteger(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

export const REPAIRABLE_BUFFER_FRAME_ERRORS = new Set<BufferFrameAssemblyError>([
  'invalid-frame-metadata',
  'invalid-chunk-lines',
  'conflicting-duplicate-chunk',
  'interleaved-same-revision-frame',
  'inconsistent-frame-metadata',
  'non-contiguous-frame',
  'frame-assembly-expired',
]);

export type RequestSessionBufferSyncFn = (
  sessionId: string,
  requestOptions?: {
    reason?: string;
    purpose?: SessionPullPurpose;
    headOverride?: SessionDaemonHeadView | null;
    liveHead?: SessionBufferHeadState | null;
    invalidLocalWindow?: boolean;
    requestWindowOverride?: { requestStartIndex: number; requestEndIndex: number } | null;
    requestMissingRangesOverride?: Array<{ startIndex: number; endIndex: number }> | null;
  },
) => boolean;

export function dispatchPendingBufferFrameRepair(options: {
  sessionId: string;
  frameAssemblyStore: Map<string, BufferFrameAssemblyResourceState>;
  tailRefreshStore: SessionTailRefreshStore;
  liveHead: SessionBufferHeadState | null;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
  runtimeDebug: BufferRuntimeDebugFn;
}) {
const resource = options.frameAssemblyStore.get(options.sessionId) || null;
const errorTruth = resource?.error || null;
const preflight = BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS.run(
    BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE,
    {
      hasResource: Boolean(resource),
      hasErrorTruth: Boolean(errorTruth),
      repairStatus: errorTruth?.repair.status ?? null,
      hasRepairRange: Boolean(errorTruth?.repair.range),
      errorRevision: errorTruth?.revision ?? null,
      liveHeadRevision: options.liveHead?.revision ?? null,
      dispatchedRevisions: resource?.repairDispatchedRevisions ?? [],
    },
  );
if ((preflight.action === 'noop-no-pending-repair' || !resource || !errorTruth || !errorTruth.repair.range)) return false;
if ((preflight.action === 'await-head-revision' || preflight.repairRevision === null)) {
options.runtimeDebug('session.buffer.frame.repair-awaiting-head', {
  sessionId: options.sessionId,
  error: errorTruth.error,
  repairRange: errorTruth.repair.range,
});
return false;
}
const repairRevision = preflight.repairRevision;
if ((preflight.action === 'mark-already-dispatched')) {
options.frameAssemblyStore.set(options.sessionId, {
  ...resource,
  error: {
    ...errorTruth,
    revision: repairRevision,
    repair: {
      status: 'dispatched',
      range: errorTruth.repair.range,
    },
  },
});
options.runtimeDebug('session.buffer.frame.repair-already-dispatched', {
  sessionId: options.sessionId,
  revision: repairRevision,
  error: errorTruth.error,
  repairRange: errorTruth.repair.range,
});
return false;
}
const { startIndex, endIndex } = errorTruth.repair.range;
if ((errorTruth.revision === null)) options.frameAssemblyStore.set(options.sessionId, {
    ...resource,
    error: { ...errorTruth, revision: repairRevision },
  });
options.tailRefreshStore.clearSyncRequest(options.sessionId, 'tail-refresh');
const dispatched = options.requestSessionBufferSync(options.sessionId, {
    reason: `buffer-sync-frame-${errorTruth.error}`,
    purpose: 'tail-refresh',
    headOverride: {
      daemonHeadRevision: repairRevision,
      daemonHeadEndIndex: endIndex,
    },
    liveHead: options.liveHead,
    requestWindowOverride: {
      requestStartIndex: startIndex,
      requestEndIndex: endIndex,
    },
  });
if ((!dispatched)) {
options.runtimeDebug('session.buffer.frame.repair-pending', {
  sessionId: options.sessionId,
  revision: repairRevision,
  error: errorTruth.error,
  repairRange: errorTruth.repair.range,
});
return false;
}
options.frameAssemblyStore.set(options.sessionId, {
    ...(options.frameAssemblyStore.get(options.sessionId) || resource),
    error: {
      ...errorTruth,
      revision: repairRevision,
      repair: {
        status: 'dispatched',
        range: errorTruth.repair.range,
      },
    },
    repairDispatchedRevisions: recordBufferFrameRepairDispatch(
      resource.repairDispatchedRevisions,
      repairRevision,
    ),
  });
options.runtimeDebug('session.buffer.frame.repair-dispatched', {
    sessionId: options.sessionId,
    revision: repairRevision,
    error: errorTruth.error,
    repairRange: errorTruth.repair.range,
  });
return true;
}

export type RejectedBufferFrameAssemblyResult = Extract<BufferFrameAssemblyResult, { kind: 'rejected' }>;

export function projectRejectedBufferFrameRuntime(options: {
  sessionId: string;
  rejection: RejectedBufferFrameAssemblyResult;
  currentResource: BufferFrameAssemblyResourceState | null;
  frameAssemblyStore: Map<string, BufferFrameAssemblyResourceState>;
  tailRefreshStore: SessionTailRefreshStore;
  liveHead: SessionBufferHeadState | null;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
  runtimeDebug: BufferRuntimeDebugFn;
  incomingSummary?: Record<string, unknown>;
  preservePending?: boolean;
}) {
const incomingRevision = options.rejection.repairRevision;
const repairAlreadyDispatched = incomingRevision !== null
    && hasBufferFrameRepairDispatch(
      options.currentResource?.repairDispatchedRevisions ?? [],
      incomingRevision,
    );
const disposition = BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS.run(
    BUFFER_FRAME_REJECTION_DISPOSITION_TABLE,
    {
      incomingRevision,
      preservePending: Boolean(options.preservePending),
      pendingRevision: options.currentResource?.pending?.revision ?? null,
      errorRevision: options.currentResource?.error?.revision ?? null,
      repairAlreadyDispatched,
      rejectionError: options.rejection.error,
      repairEligible: REPAIRABLE_BUFFER_FRAME_ERRORS.has(options.rejection.error),
      hasRepairRange: Boolean(options.rejection.repairRange),
    },
  );
if ((disposition.status === 'ignore-stale-rejection')) {
options.runtimeDebug('session.buffer.frame.stale-rejection-observed', {
  sessionId: options.sessionId,
  error: options.rejection.error,
  incomingRevision,
  retainedRevision: disposition.retainedRevision,
  retainedPendingRevision: options.currentResource?.pending?.revision ?? null,
  retainedErrorRevision: options.currentResource?.error?.revision ?? null,
  incoming: options.incomingSummary ?? null,
});
return;
}
const repair =
    disposition.status === 'not-required'
      ? { status: 'not-required' as const, range: null }
      : {
          status: disposition.status,
          range: options.rejection.repairRange,
        };
const errorTruth = {
    error: options.rejection.error,
    revision: incomingRevision,
    repair,
  };
options.frameAssemblyStore.set(options.sessionId, {
    pending: options.preservePending
      ? options.currentResource?.pending ?? null
      : options.rejection.state,
    error: errorTruth,
    repairDispatchedRevisions: options.currentResource?.repairDispatchedRevisions ?? [],
  });
options.runtimeDebug('session.buffer.frame.rejected', {
    sessionId: options.sessionId,
    error: options.rejection.error,
    errorTruth,
    incoming: options.incomingSummary ?? null,
  });
if ((repair.status === 'pending')) dispatchPendingBufferFrameRepair({
    sessionId: options.sessionId,
    frameAssemblyStore: options.frameAssemblyStore,
    tailRefreshStore: options.tailRefreshStore,
    liveHead: options.liveHead,
    requestSessionBufferSync: options.requestSessionBufferSync,
    runtimeDebug: options.runtimeDebug,
  });
return undefined;
}

export function expirePendingBodyFirstFrameRuntime(options: {
  sessionId: string;
  frameAssemblyStore: Map<string, BufferFrameAssemblyResourceState>;
  tailRefreshStore: SessionTailRefreshStore;
  liveHead: SessionBufferHeadState | null;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
  runtimeDebug: BufferRuntimeDebugFn;
  receivedAt: number;
}) {
const currentResource = options.frameAssemblyStore.get(options.sessionId) || null;
const pendingBodyFirstFrame = currentResource?.pendingBodyFirstFrame || null;
const expiredFrame = expireBufferSyncFrameAssembly(
    pendingBodyFirstFrame,
    options.receivedAt,
  );
if ((!currentResource || expiredFrame?.kind !== 'rejected')) return false;
const { pendingBodyFirstFrame: _stagedBodyFirstFrame, ...retainedResource } = currentResource;
options.frameAssemblyStore.set(options.sessionId, retainedResource);
projectRejectedBufferFrameRuntime({
    sessionId: options.sessionId,
    rejection: expiredFrame,
    currentResource: retainedResource,
    frameAssemblyStore: options.frameAssemblyStore,
    tailRefreshStore: options.tailRefreshStore,
    liveHead: options.liveHead,
    requestSessionBufferSync: options.requestSessionBufferSync,
    runtimeDebug: options.runtimeDebug,
    preservePending: true,
  });
return true;
}

export function settleBufferFrameResourceAfterResolvedPayload(options: {
  sessionId: string;
  currentResource: BufferFrameAssemblyResourceState | null;
  frameAssemblyStore: Map<string, BufferFrameAssemblyResourceState>;
}) {
const settledResource = options.currentResource ?? options.frameAssemblyStore.get(options.sessionId);
const repairDispatchedRevisions = settledResource?.repairDispatchedRevisions ?? [];
if ((repairDispatchedRevisions.length > 0)) {
options.frameAssemblyStore.set(options.sessionId, {
  pending: null,
  error: null,
  repairDispatchedRevisions,
});
return;
}
options.frameAssemblyStore.delete(options.sessionId);
return undefined;
}

export function getWireLineIndex(line: TerminalBufferPayload['lines'][number]) {
return wireLineIndex(line);
}

export function isSparsePayloadWindow(payload: TerminalBufferPayload) {
const startIndex = Math.max(0, Math.floor(payload.startIndex || 0));
const endIndex = Math.max(startIndex, Math.floor(payload.endIndex || startIndex));
const windowSize = Math.max(0, endIndex - startIndex);
if ((windowSize === 0)) return false;
const uniqueLineIndexes = new Set<number>();
__policyT1: for (const line of payload.lines || []) {
    const index = getWireLineIndex(line);
    if ((index === null || index < startIndex || index >= endIndex)) continue __policyT1;
    uniqueLineIndexes.add(index!);
  }
return uniqueLineIndexes.size < windowSize;
}

export function terminalRowsEqual(left: TerminalCell[], right: TerminalCell[]) {
if ((left.length !== right.length)) return false;
for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if ((!a || !b)) return false;
    if ((a.char !== b.char || a.fg !== b.fg || a.bg !== b.bg || a.flags !== b.flags || a.width !== b.width)) return false;
  }
return true;
}

export function localIndexIsGap(buffer: SessionBufferState, absoluteIndex: number) {
  for (const range of buffer.gapRanges || []) if ((absoluteIndex >= range.startIndex && absoluteIndex < range.endIndex)) return true;
  return false;
}

function compactCellMatches(
  cell: TerminalCell | undefined,
  char: number,
  width: number,
  spans: readonly [number, number, number, number, number][] | undefined,
  styleCol: number,
) {
  if (!cell) return false;
  let fg = 256;
  let bg = 256;
  let flags = 0;
  if (spans) {
    for (let index = spans.length - 1; index >= 0; index -= 1) {
      const span = spans[index]!;
      if (span[0] <= styleCol && styleCol < span[1]) {
        fg = span[2] ?? 256;
        bg = span[3] ?? 256;
        flags = span[4] ?? 0;
        break;
      }
    }
  }
  return cell.char === char
    && cell.fg === fg
    && cell.bg === bg
    && cell.flags === flags
    && cell.width === width;
}

function compactLineRowEquals(
  line: Extract<TerminalBufferPayload['lines'][number], { t: string }>,
  cols: number,
  localRow: TerminalCell[],
) {
  if (localRow.length !== cols) return false;
  const widths = Array.isArray(line.w) ? line.w : [];
  let textOffset = 0;
  let codePointIndex = 0;
  let col = 0;
  while (textOffset < line.t.length && col < cols) {
    const codePoint = line.t.codePointAt(textOffset) || 32;
    const width = widths[codePointIndex] === 2 ? 2 : 1;
    if (!compactCellMatches(localRow[col], codePoint, width, line.s, col)) return false;
    if (width === 2 && col + 1 < cols) {
      if (!compactCellMatches(localRow[col + 1], 32, 0, line.s, col)) return false;
    }
    col += width;
    codePointIndex += 1;
    textOffset += codePoint > 0xffff ? 2 : 1;
  }
  for (; col < cols; col += 1) {
    if (!compactCellMatches(localRow[col], 32, 1, line.s, col)) return false;
  }
  return true;
}

export function detectSameRevisionNonGapOverwrite(options: {
  localBuffer: SessionBufferState;
  payload: TerminalBufferPayload;
}) {
const startIndex = Math.max(0, Math.floor(options.payload.startIndex || 0));
const endIndex = Math.max(startIndex, Math.floor(options.payload.endIndex || startIndex));
const cols = options.payload.cols || options.localBuffer.cols || 80;
let conflictCount = 0;
let firstConflictIndex: number | null = null;
let lastConflictIndex: number | null = null;
__policyT2: for (const line of options.payload.lines || []) {
    const lineIndex = getWireLineIndex(line);
    if (lineIndex === null || !Number.isFinite(lineIndex)) continue __policyT2;
    if ((lineIndex < options.localBuffer.startIndex || lineIndex >= options.localBuffer.endIndex)) continue __policyT2;
    if ((localIndexIsGap(options.localBuffer, lineIndex))) continue __policyT2;
    const localRow = options.localBuffer.lines[lineIndex - options.localBuffer.startIndex];
    if (!localRow) continue __policyT2;
    const matches = isCompactLine(line)
      ? compactLineRowEquals(line, cols, localRow)
      : terminalRowsEqual(localRow, line.cells || []);
        if (!matches) {
      conflictCount += 1;
      firstConflictIndex = firstConflictIndex === null
        ? lineIndex
        : Math.min(firstConflictIndex, lineIndex);
      lastConflictIndex = lastConflictIndex === null
        ? lineIndex
        : Math.max(lastConflictIndex, lineIndex);
    }
  }
return (conflictCount === 0) ? (null) : ({
    conflictCount,
    firstConflictIndex,
    lastConflictIndex,
    incomingStartIndex: startIndex,
    incomingEndIndex: endIndex,
  });
}

export function resolvePendingSameRevisionRefreshPurpose(options: {
  sessionId: string;
  payload: TerminalBufferPayload;
  localBuffer: SessionBufferState;
  conflictRange?: { startIndex: number; endIndex: number } | null;
  refs: {
    tailRefreshStoreRef?: MutableRefObject<SessionTailRefreshStore>;
  };
}): SessionPullPurpose | null {
const tailRefreshStore = options.refs.tailRefreshStoreRef?.current;
if ((!tailRefreshStore)) return null;
const incomingRevision = Math.max(0, Math.floor(options.payload.revision || 0));
const incomingStartIndex = Math.max(0, Math.floor(options.payload.startIndex || 0));
const incomingEndIndex = Math.max(incomingStartIndex, Math.floor(options.payload.endIndex || incomingStartIndex));
const effectiveStartIndex = options.conflictRange
    ? Math.max(0, Math.floor(options.conflictRange.startIndex || 0))
    : incomingStartIndex;
const effectiveEndIndex = options.conflictRange
    ? Math.max(effectiveStartIndex, Math.floor(options.conflictRange.endIndex || effectiveStartIndex))
    : incomingEndIndex;
const localRevision = Math.max(0, Math.floor(options.localBuffer.revision || 0));
__policyT3: for (const purpose of ['tail-refresh', 'reading-repair'] as const) {
    const pending = tailRefreshStore.readSyncRequest(options.sessionId, purpose);
    if ((!pending)) continue __policyT3;
    const livePending = pending!;
    const pendingStart = Math.max(0, Math.floor(livePending.requestStartIndex || 0));
    const pendingEnd = Math.max(pendingStart, Math.floor(livePending.requestEndIndex || pendingStart));
    const isWithinPendingWindow = effectiveStartIndex >= pendingStart && effectiveEndIndex <= pendingEnd;
    if ((isWithinPendingWindow
      && Math.max(0, Math.floor(livePending.targetHeadRevision || 0)) === incomingRevision
      && Math.max(0, Math.floor(livePending.knownRevision || 0)) === localRevision)) return purpose;
  }
return null;
}

export function resolvePostApplyVisibleRange(options: {
  head: SessionDaemonHeadView;
  previousBuffer: SessionBufferState;
  nextBuffer: SessionBufferState;
  visibleRange: TerminalVisibleRange | null;
}) {
const visibleRange = options.visibleRange;
const action = BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS.run(
    BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE,
    {
      hasCurrentVisibleRange: Boolean(visibleRange),
      previousStartIndex: options.previousBuffer.startIndex || 0,
      previousEndIndex: options.previousBuffer.endIndex || 0,
      previousTailEndIndex:
        options.previousBuffer.bufferTailEndIndex || options.previousBuffer.endIndex || 0,
      nextTailEndIndex:
        options.nextBuffer.bufferTailEndIndex || options.nextBuffer.endIndex || 0,
      visibleEndIndex: visibleRange?.endIndex || 0,
    },
  );
return (action === 'build-default-without-current' || !visibleRange) ? (buildDefaultSessionVisibleRange(options.head, undefined, options.nextBuffer)) : (action === 'preserve-current-visible-range') ? (visibleRange) : (buildDefaultSessionVisibleRange(options.head, visibleRange, options.nextBuffer));
}

export function isAuthoritativeFullTailPayload(options: {
  payload: TerminalBufferPayload;
  localBuffer: SessionBufferState;
}) {
  const payload = options.payload;
  const startIndex = readStrictBufferInteger(payload.startIndex);
  const endIndex = readStrictBufferInteger(payload.endIndex);
  const shouldNormalize =
    startIndex !== null
    && startIndex >= 0
    && endIndex !== null
    && endIndex > startIndex
    && payload.lines.length > 0;
  const lineIndexes = shouldNormalize
    ? normalizeWireLineIndexes(payload.lines)
    : [];
  const normalizedLinesContiguous =
    shouldNormalize
    && lineIndexes.every((lineIndex, offset) => lineIndex === startIndex! + offset);
  return BUFFER_FULL_TAIL_AUTHORITY_CHIPS.run(
    BUFFER_FULL_TAIL_AUTHORITY_TABLE,
    {
      incomingRevision: readStrictBufferInteger(payload.revision),
      localRevision: readStrictBufferInteger(options.localBuffer.revision),
      rawLineCount: payload.lines.length,
      startIndex,
      endIndex,
      hasFrameMetadata:
        payload.frameChunkCount !== undefined
        || payload.frameStartIndex !== undefined
        || payload.frameEndIndex !== undefined
        || payload.frameChunkIndex !== undefined,
      hasFrameWindowMetadata:
        payload.frameStartIndex !== undefined
        || payload.frameEndIndex !== undefined
        || payload.frameChunkIndex !== undefined,
      frameChunkCount: readStrictBufferInteger(payload.frameChunkCount),
      frameStartIndex: readStrictBufferInteger(payload.frameStartIndex),
      frameEndIndex: readStrictBufferInteger(payload.frameEndIndex),
      frameChunkIndex: readStrictBufferInteger(payload.frameChunkIndex),
      generatedAt: readStrictBufferInteger(payload.generatedAt),
      availableStartIndex: readStrictBufferInteger(payload.availableStartIndex),
      availableEndIndex: readStrictBufferInteger(payload.availableEndIndex),
      normalizedLineCount: lineIndexes.length,
      normalizedLinesContiguous,
    },
  );
}

export function resolveVisibleNonGapRepairRequestAfterSparseAdvance(options: {
  payload: TerminalBufferPayload;
  previousBuffer: SessionBufferState;
  nextBuffer: SessionBufferState;
  visibleRange: TerminalVisibleRange | null;
}) {
const visibleRange = options.visibleRange;
if ((!visibleRange)) return null;
const previousRevision = Math.max(0, Math.floor(options.previousBuffer.revision || 0));
const nextRevision = Math.max(0, Math.floor(options.nextBuffer.revision || 0));
const incomingRevision = Math.max(0, Math.floor(options.payload.revision || 0));
if ((incomingRevision <= previousRevision || nextRevision <= previousRevision)) return null;
const previousTailEndIndex = Math.max(
    0,
    Math.floor(options.previousBuffer.bufferTailEndIndex || options.previousBuffer.endIndex || 0),
  );
const nextTailEndIndex = Math.max(
    0,
    Math.floor(options.nextBuffer.bufferTailEndIndex || options.nextBuffer.endIndex || 0),
  );
if ((nextTailEndIndex !== previousTailEndIndex)) return null;
const visibleEndIndex = Math.max(0, Math.floor(visibleRange.endIndex || 0));
const viewportRows = Math.max(1, Math.floor(visibleRange.viewportRows || options.nextBuffer.rows || 1));
const visibleStartIndex = Math.max(
    0,
    Math.min(
      Math.floor(visibleRange.startIndex || 0),
      Math.max(0, visibleEndIndex - viewportRows),
    ),
  );
if ((visibleEndIndex <= visibleStartIndex || visibleEndIndex < nextTailEndIndex - 1)) return null;
const availableStartIndex = Number.isFinite(options.payload.availableStartIndex)
    ? Math.max(0, Math.floor(options.payload.availableStartIndex || 0))
    : Math.max(0, Math.floor(options.nextBuffer.bufferHeadStartIndex || options.nextBuffer.startIndex || 0));
const availableEndIndex = Number.isFinite(options.payload.availableEndIndex)
    ? Math.max(availableStartIndex, Math.floor(options.payload.availableEndIndex || availableStartIndex))
    : Math.max(availableStartIndex, Math.floor(options.nextBuffer.bufferTailEndIndex || options.nextBuffer.endIndex || availableStartIndex));
const requestStartIndex = Math.max(availableStartIndex, visibleStartIndex);
const requestEndIndex = Math.min(availableEndIndex, visibleEndIndex);
if ((requestEndIndex <= requestStartIndex)) return null;
const coveredLineIndexes = new Set<number>();
for (const line of options.payload.lines || []) {
    const index = getWireLineIndex(line);
        if ((index !== null && index >= requestStartIndex && index < requestEndIndex)) coveredLineIndexes.add(index);
  }
for (let index = requestStartIndex; index < requestEndIndex; index += 1) if ((!coveredLineIndexes.has(index))) return {
        requestStartIndex,
        requestEndIndex,
      };
return null;
}

export const VISIBLE_NON_GAP_REPAIR_STALE_MS = 2000;

export function shouldSuppressRecentVisibleNonGapRepair(options: {
  sessionId: string;
  requestStartIndex: number;
  requestEndIndex: number;
  tailEndIndex: number;
  tailRefreshStore: SessionTailRefreshStore;
  now?: number;
}) {
  const previous = options.tailRefreshStore
    .listVisibleNonGapRepairs(options.sessionId)
    .filter((entry) => (
      Math.max(0, Math.floor(entry.requestStartIndex || 0)) === Math.max(0, Math.floor(options.requestStartIndex || 0))
      && Math.max(0, Math.floor(entry.requestEndIndex || entry.requestStartIndex || 0)) === Math.max(0, Math.floor(options.requestEndIndex || options.requestStartIndex || 0))
      && Math.max(0, Math.floor(entry.tailEndIndex || 0)) === Math.max(0, Math.floor(options.tailEndIndex || 0))
    ))
    .sort((left, right) => right.requestedAt - left.requestedAt)[0] || null;
  return isVisibleNonGapRepairInFlight(
    previous,
    options.now ?? Date.now(),
    VISIBLE_NON_GAP_REPAIR_STALE_MS,
  );
}

export function fulfillVisibleNonGapRepairLedgerIfAuthoritative(options: {
  sessionId: string;
  payload: TerminalBufferPayload;
  nextBuffer: SessionBufferState;
  tailRefreshStore: SessionTailRefreshStore;
  visibleRange: TerminalVisibleRange | null;
}) {
const payloadRevision = Math.max(0, Math.floor(options.payload.revision || 0));
const coveredLineIndexes = new Set<number>();
for (const line of options.payload.lines || []) {
    const index = getWireLineIndex(line);
        if ((index !== null)) coveredLineIndexes.add(index);
  }
__policyT4: for (const entry of options.tailRefreshStore.listVisibleNonGapRepairs(options.sessionId)) {
    if ((!canFulfillVisibleNonGapRepair(entry))) continue __policyT4;
    if ((payloadRevision < Math.max(0, Math.floor(entry.targetRevision || 0)))) continue __policyT4;
    if ((Math.max(0, Math.floor(entry.tailEndIndex || 0)) !== Math.max(0, Math.floor(options.nextBuffer.bufferTailEndIndex || 0)))) continue __policyT4;
    let fullyCovered = true;
    __policyT5: for (let index = entry.requestStartIndex; index < entry.requestEndIndex; index += 1) if ((!coveredLineIndexes.has(index))) {
        fullyCovered = false;
        break __policyT5;
      }
    if ((!fullyCovered)) { continue __policyT4; }
    options.tailRefreshStore.markVisibleNonGapRepairFulfilled(options.sessionId, {
      requestStartIndex: entry.requestStartIndex,
      requestEndIndex: entry.requestEndIndex,
      tailEndIndex: entry.tailEndIndex,
      targetRevision: entry.targetRevision,
    });
  }
if ((!options.visibleRange)) return undefined;
const visibleStartIndex = Math.max(0, Math.floor(options.visibleRange.startIndex || 0));
const visibleEndIndex = Math.max(visibleStartIndex, Math.floor(options.visibleRange.endIndex || visibleStartIndex));
if ((visibleEndIndex > visibleStartIndex)) {
    let visibleWindowCovered = true;
    __policyT6: for (let index = visibleStartIndex; index < visibleEndIndex; index += 1) if ((!coveredLineIndexes.has(index))) {
        visibleWindowCovered = false;
        break __policyT6;
      }
        if ((visibleWindowCovered)) options.tailRefreshStore.markVisibleNonGapRepairFulfilled(options.sessionId, {
        requestStartIndex: visibleStartIndex,
        requestEndIndex: visibleEndIndex,
        tailEndIndex: Math.max(
          0,
          Math.floor(options.nextBuffer.bufferTailEndIndex || options.nextBuffer.endIndex || 0),
        ),
        targetRevision: payloadRevision,
      });
  }
return undefined;
}

export function dispatchVisibleNonGapRepairIfNeeded(options: {
  sessionId: string;
  activeSessionId: string | null;
  payload: TerminalBufferPayload;
  previousBuffer: SessionBufferState;
  nextBuffer: SessionBufferState;
  nextHead: NonNullable<Parameters<RequestSessionBufferSyncFn>[1]>['headOverride'];
  liveHead: SessionBufferHeadState | null;
  visibleRange: TerminalVisibleRange | null;
  tailRefreshStore: SessionTailRefreshStore;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
  summarizeBufferPayload: (payload: TerminalBufferPayload) => Record<string, unknown>;
}): boolean {
const visibleNonGapRepairRequest = resolveVisibleNonGapRepairRequestAfterSparseAdvance({
    payload: options.payload,
    previousBuffer: options.previousBuffer,
    nextBuffer: options.nextBuffer,
    visibleRange: options.visibleRange,
  });
if ((!visibleNonGapRepairRequest)) return false;
const repairRange = {
    startIndex: visibleNonGapRepairRequest.requestStartIndex,
    endIndex: visibleNonGapRepairRequest.requestEndIndex,
  };
if ((shouldSuppressRecentVisibleNonGapRepair({
    sessionId: options.sessionId,
    requestStartIndex: repairRange.startIndex,
    requestEndIndex: repairRange.endIndex,
    tailEndIndex: options.nextBuffer.bufferTailEndIndex,
    tailRefreshStore: options.tailRefreshStore,
  }))) {
options.runtimeDebug('session.buffer.sync.visible-stale-non-gap-repair-suppressed', {
  sessionId: options.sessionId,
  activeSessionId: options.activeSessionId,
  previousRevision: options.previousBuffer.revision,
  nextRevision: options.nextBuffer.revision,
  requestStartIndex: repairRange.startIndex,
  requestEndIndex: repairRange.endIndex,
  tailEndIndex: options.nextBuffer.bufferTailEndIndex,
  staleMs: VISIBLE_NON_GAP_REPAIR_STALE_MS,
});
return true;
}
options.runtimeDebug('session.buffer.sync.visible-stale-non-gap-repair-request', {
    sessionId: options.sessionId,
    activeSessionId: options.activeSessionId,
    previousRevision: options.previousBuffer.revision,
    nextRevision: options.nextBuffer.revision,
    tailEndIndex: options.nextBuffer.bufferTailEndIndex,
    incoming: options.summarizeBufferPayload(options.payload),
    requestStartIndex: repairRange.startIndex,
    requestEndIndex: repairRange.endIndex,
  });
const requested = options.requestSessionBufferSync(options.sessionId, {
    reason: 'buffer-sync-visible-stale-non-gap-repair',
    purpose: 'reading-repair',
    headOverride: options.nextHead,
    liveHead: options.liveHead,
    requestWindowOverride: {
      requestStartIndex: repairRange.startIndex,
      requestEndIndex: repairRange.endIndex,
    },
    requestMissingRangesOverride: [repairRange],
  });
const ledgerKey = {
    requestStartIndex: repairRange.startIndex,
    requestEndIndex: repairRange.endIndex,
    tailEndIndex: options.nextBuffer.bufferTailEndIndex,
    targetRevision: options.nextBuffer.revision,
  };
if ((requested)) options.tailRefreshStore.recordVisibleNonGapRepairRequest(options.sessionId, {
    requestedAt: Date.now(),
    ...ledgerKey,
  });
else if ((!options.tailRefreshStore.readVisibleNonGapRepair(options.sessionId, ledgerKey))) options.tailRefreshStore.markVisibleNonGapRepairPending(options.sessionId, ledgerKey);
return true;
}
