// @policy-table
import type {
  BridgeServerMessage,
} from '../../shared/src/connection/protocol.js';
import {
  applyBufferSyncToSessionBuffer,
  createSessionBufferState,
  sessionBuffersEqual,
} from '../../shared/src/connection/terminal-buffer.js';
import type {
  BufferHeadPayload,
  BufferSyncRequestPayload,
  SessionBufferState,
  TerminalBufferPayload,
  TerminalCell,
  TerminalCursorState,
  TerminalGapRange,
} from '../../shared/src/connection/types.js';
import {
  TERMINAL_BUFFER_SYNC_FRAME_MAX_AGE_MS,
} from '../../shared/src/connection/types.js';
import {
  assembleBufferSyncFrameChunk,
  clearPendingBufferSyncFrameAssembly,
  expireBufferSyncFrameAssembly,
  hasBufferFrameRepairDispatch,
  recordBufferFrameRepairDispatch,
  resetBufferSyncFrameAssemblyEpoch,
  type BufferFrameAssemblyError,
  type BufferFrameAssemblyRepairRange,
  type BufferFrameAssemblyResourceState,
  type BufferSyncIn03SparseApplyInput,
} from '../../shared/src/terminal/buffer-frame-assembly/session-buffer-frame-assembly.js';
import {
  hasLocalWindow,
} from '../../shared/src/terminal/buffer-head-state.js';
import {
  shouldPullFollowBuffer,
} from '../../shared/src/terminal/buffer-sync-planner.js';
import {
  resolveTailRefreshWindow,
} from '../../shared/src/terminal/buffer-sync-request-planner.js';
import {
  computeVisibleRangeRepairRanges,
} from '../../shared/src/terminal/gap-repair-planner.js';
import {
  resolveRequestedBufferWindow,
} from '../../shared/src/terminal/gap-utils.js';
import {
  resolveTerminalRequestWindowLines,
} from '../../shared/src/terminal/viewport-utils.js';
import type {
  RendererHeadMetadata,
  RendererVisibleRangeDemand,
} from './renderer-window.js';
import {
  CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS,
  CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE,
  CLI_MIRROR_FRAME_REJECTION_CHIPS,
  CLI_MIRROR_FRAME_REJECTION_TABLE,
  CLI_MIRROR_HEAD_EPOCH_CHIPS,
  CLI_MIRROR_HEAD_EPOCH_TABLE,
  CLI_MIRROR_VISIBLE_REQUEST_CHIPS,
  CLI_MIRROR_VISIBLE_REQUEST_TABLE,
} from './operators/cli-mirror-consumer-chips.js';

export type MirrorBufferHeadRequest = {
  type: 'buffer-head-request';
};

export type MirrorBufferSyncRequest = {
  type: 'buffer-sync-request';
  payload: BufferSyncRequestPayload;
};

export type MirrorRequestMessage =
  | MirrorBufferHeadRequest
  | MirrorBufferSyncRequest;

export interface MirrorMetadataEvent {
  sessionId: string;
  head: BufferHeadPayload;
  effectiveBounds: RendererHeadMetadata;
  cursor: TerminalCursorState | null;
}

export interface MirrorCommitEvent {
  sessionId: string;
  snapshot: MirrorBodySnapshot;
  metadata: {
    revision: number;
    cursorKeysApp: boolean;
    cursor: TerminalCursorState | null;
    headCursor: TerminalCursorState | null;
  };
}

export interface MirrorBodySnapshot extends RendererHeadMetadata {
  revision: number;
  startIndex: number;
  endIndex: number;
  lines: ReadonlyMap<number, readonly TerminalCell[]>;
  gapRanges: readonly TerminalGapRange[];
  cols: number;
  rows: number;
  cursorKeysApp: boolean;
  cursor: TerminalCursorState | null;
}

export interface MirrorSessionSnapshot {
  epoch: number;
  cacheLines: number;
  head: {
    revision: number;
    latestEndIndex: number;
    availableStartIndex: number;
    availableEndIndex: number;
  } | null;
  cursor: TerminalCursorState | null;
  body: MirrorBodySnapshot;
  visibleDemand: RendererVisibleRangeDemand | null;
  requestState: {
    lastRequestedAt: number;
    lastRequest: MirrorRequestMessage | null;
  };
  frameAssembly: {
    pending: {
      revision: number;
      receivedChunkCount: number;
      chunkCount: number;
      frameKey: string;
    } | null;
    error: {
      error: BufferFrameAssemblyError;
      revision: number | null;
      repair: {
        status: 'not-required' | 'unavailable' | 'pending' | 'dispatched';
        range: BufferFrameAssemblyRepairRange | null;
      };
    } | null;
    repairDispatchedRevisions: readonly number[];
  };
}

export interface MirrorConsumerOptions {
  cacheLines?: number;
  visibleRows?: number;
  visibleCols?: number;
  headRequestDebounceMs?: number;
  sendRequest: (message: MirrorRequestMessage) => boolean;
  onCommit?: (event: MirrorCommitEvent) => void;
  onMetadata?: (event: MirrorMetadataEvent) => RendererVisibleRangeDemand | void;
}

interface SessionRuntime {
  sessionId: string;
  epoch: number;
  cacheLines: number;
  head: {
    revision: number;
    latestEndIndex: number;
    availableStartIndex: number;
    availableEndIndex: number;
  } | null;
  cursor: TerminalCursorState | null;
  body: SessionBufferState;
  bodyEpoch: number | null;
  publishingBody: boolean;
  visibleDemand: RendererVisibleRangeDemand | null;
  frameAssembly: BufferFrameAssemblyResourceState;
  rejectedEpochRevisionCeiling: number | null;
  epochResetPending: boolean;
  lastHeadRequestAt: number;
  lastRequestAt: number;
  lastRequest: MirrorRequestMessage | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_CACHE_LINES = 1000;
const DEFAULT_VISIBLE_ROWS = 24;
const DEFAULT_VISIBLE_COLS = 80;
const HEAD_REQUEST_DEBOUNCE_MS = 33;

function safeInteger(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function toPositiveInteger(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.floor(value))
    : fallback;
}

function nonNegativeInteger(value: unknown) {
  const integer = safeInteger(value);
  return integer === null ? 0 : Math.max(0, integer);
}

function readTerminalCursor(cursor: TerminalBufferPayload['cursor']): TerminalCursorState | null {
return (!cursor) ? (() => {
    return null;
  })() : (() => {
const rowIndex = safeInteger(cursor.rowIndex);
const col = safeInteger(cursor.col);
return (rowIndex === null || col === null) ? (() => {
    return null;
  })() : (() => {
return {
    rowIndex: Math.max(0, rowIndex),
    col: Math.max(0, col),
    visible: Boolean(cursor.visible),
  };
})();
})();
}

function cloneCursor(cursor: TerminalCursorState | null): TerminalCursorState | null {
  return cursor ? { ...cursor } : null;
}

function immutableCells(cells: readonly TerminalCell[]): readonly TerminalCell[] {
  return Object.freeze(cells.map((cell) => Object.freeze({ ...cell })));
}

function cloneGapRanges(gapRanges: readonly TerminalGapRange[]): readonly TerminalGapRange[] {
  return Object.freeze(gapRanges.map((range) => Object.freeze({ ...range })));
}

function isGapIndex(gapRanges: readonly TerminalGapRange[], absoluteIndex: number) {
  for (const range of gapRanges) {
    for (let __policyOnce1 = (absoluteIndex >= range.startIndex && absoluteIndex < range.endIndex) ? 1 : 0; __policyOnce1-- > 0;) {
      return true;
    }
  }
  return false;
}

function bufferToBodySnapshot(buffer: SessionBufferState, bounds: RendererHeadMetadata | null): MirrorBodySnapshot {
  const lines = new Map<number, readonly TerminalCell[]>();
  for (let absoluteIndex = buffer.startIndex; absoluteIndex < buffer.endIndex; absoluteIndex += 1) {
    const offset = absoluteIndex - buffer.startIndex;
    ((!isGapIndex(buffer.gapRanges, absoluteIndex)) ? (() => {
      lines.set(absoluteIndex, immutableCells(buffer.lines[offset] || []));
    })() : undefined);
  }
  return {
    revision: buffer.revision,
    latestEndIndex: bounds?.latestEndIndex ?? 0,
    availableStartIndex: bounds?.availableStartIndex ?? 0,
    availableEndIndex: bounds?.availableEndIndex ?? 0,
    startIndex: buffer.startIndex,
    endIndex: buffer.endIndex,
    lines,
    gapRanges: cloneGapRanges(buffer.gapRanges),
    cols: buffer.cols,
    rows: buffer.rows,
    cursorKeysApp: buffer.cursorKeysApp,
    cursor: cloneCursor(buffer.cursor),
  };
}

function resolveEffectiveMirrorBounds(session: SessionRuntime) {
const source = CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS.run(
    CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE,
    {
      hasHead: session.head !== null,
      headRevision: session.head?.revision ?? 0,
      bodyMatchesSessionEpoch: session.bodyEpoch === session.epoch,
      bodyRevision: session.body.revision,
    },
  );
return (source === 'use-head-bounds' && session.head) ? (() => {
    return session.head;
  })() : (source === 'no-bounds-available') ? (() => {
    return null;
  })() : (() => {
return {
    revision: session.body.revision,
    latestEndIndex: session.body.bufferTailEndIndex,
    availableStartIndex: session.body.bufferHeadStartIndex,
    availableEndIndex: session.body.bufferTailEndIndex,
  };
})();
}

function headBounds(session: SessionRuntime) {
  const bounds = resolveEffectiveMirrorBounds(session);
  return {
    daemonHeadRevision: bounds?.revision ?? 0,
    daemonHeadEndIndex: bounds?.latestEndIndex ?? 0,
    availableStartIndex: bounds?.availableStartIndex ?? 0,
    availableEndIndex: bounds?.availableEndIndex ?? 0,
  };
}

function createFrameAssemblyResource(): BufferFrameAssemblyResourceState {
  return {
    pending: null,
    error: null,
    repairDispatchedRevisions: [],
  };
}

function visibleGapRanges(session: SessionRuntime): TerminalGapRange[] {
const visibleDemand = session.visibleDemand;
return (!visibleDemand || visibleDemand.endIndex <= visibleDemand.startIndex) ? (() => {
    return [];
  })() : (() => {
return computeVisibleRangeRepairRanges({
    visibleStartIndex: visibleDemand.startIndex,
    visibleEndIndex: visibleDemand.endIndex,
    localStartIndex: session.body.startIndex,
    localEndIndex: session.body.endIndex,
    localGapRanges: session.body.gapRanges,
  });
})();
}

function resolveRequestEndIndex(session: SessionRuntime, demand: RendererVisibleRangeDemand) {
const availableEndIndex = resolveEffectiveMirrorBounds(session)?.availableEndIndex;
return (typeof availableEndIndex === 'number' && Number.isFinite(availableEndIndex)) ? (() => {
    return Math.min(demand.endIndex, Math.max(0, Math.floor(availableEndIndex)));
  })() : (() => {
return demand.endIndex;
})();
}

function buildTailRefreshRequest(session: SessionRuntime): MirrorBufferSyncRequest | null {
const visibleDemand = session.visibleDemand;
return (!visibleDemand) ? (() => {
    return null;
  })() : (() => {
const head = headBounds(session);
const viewportEndIndex = resolveRequestEndIndex(session, visibleDemand);
const requestWindowLines = resolveTerminalRequestWindowLines(visibleDemand.visibleRows);
const localHasWindow = session.bodyEpoch === session.epoch
    && hasLocalWindow(session.body.startIndex, session.body.endIndex, session.body.revision);
const distanceToHead = Math.max(0, viewportEndIndex - session.body.endIndex);
const sameEndRevisionAdvanced = (
    localHasWindow
    && distanceToHead === 0
    && head.daemonHeadRevision > session.body.revision
  );
const window = resolveTailRefreshWindow({
    authoritativeHeadStartIndex: head.availableStartIndex,
    viewportEndIndex,
    viewportRows: visibleDemand.visibleRows,
    cacheLines: requestWindowLines,
    localHasWindow,
    distanceToHead,
    sameEndRevisionAdvanced,
    sameEndWindowHasLocalGaps: visibleGapRanges(session).length > 0,
    invalidLocalWindow: false,
    requestWindowOverride: null,
  });
return {
    type: 'buffer-sync-request',
    payload: {
      knownRevision: session.body.revision,
      localStartIndex: session.body.startIndex,
      localEndIndex: session.body.endIndex,
      requestStartIndex: window.requestStartIndex,
      requestEndIndex: window.requestEndIndex,
      targetHeadRevision: head.daemonHeadRevision,
    },
  };
})();
}

function buildReadingRepairRequest(session: SessionRuntime): MirrorBufferSyncRequest | null {
const visibleDemand = session.visibleDemand;
return (!visibleDemand) ? (() => {
    return null;
  })() : (() => {
const missingRanges = visibleGapRanges(session);
return (missingRanges.length === 0) ? (() => {
    return null;
  })() : (() => {
const head = headBounds(session);
const viewportEndIndex = resolveRequestEndIndex(session, visibleDemand);
const window = resolveRequestedBufferWindow(
    viewportEndIndex,
    visibleDemand.visibleRows,
    resolveTerminalRequestWindowLines(visibleDemand.visibleRows),
    head.availableStartIndex,
  );
return {
    type: 'buffer-sync-request',
    payload: {
      knownRevision: session.body.revision,
      localStartIndex: session.body.startIndex,
      localEndIndex: session.body.endIndex,
      requestStartIndex: window.requestStartIndex,
      requestEndIndex: window.requestEndIndex,
      targetHeadRevision: head.daemonHeadRevision,
      missingRanges: missingRanges.map((range) => ({ ...range })),
    },
  };
})();
})();
}

function shouldRequestTail(session: SessionRuntime) {
const visibleDemand = session.visibleDemand;
return (!visibleDemand) ? (() => {
    return false;
  })() : (() => {
const head = headBounds(session);
const viewportEndIndex = resolveRequestEndIndex(session, visibleDemand);
return shouldPullFollowBuffer({
    localHasWindow: hasLocalWindow(session.body.startIndex, session.body.endIndex, session.body.revision),
    distanceToHead: Math.max(0, viewportEndIndex - session.body.endIndex),
    cacheLines: resolveTerminalRequestWindowLines(visibleDemand.visibleRows),
    localEndIndex: session.body.endIndex,
    desiredEndIndex: viewportEndIndex,
    daemonRevision: head.daemonHeadRevision,
    localRevision: session.body.revision,
  });
})();
}

function recordAcceptedRequest(
  session: SessionRuntime,
  request: MirrorRequestMessage,
  now: number,
) {
  session.lastRequestAt = now;
  session.lastRequest = request;
}

function dispatchRequest(
  session: SessionRuntime,
  request: MirrorBufferSyncRequest | null,
  options: {
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
return (!request) ? (() => {
    return false;
  })() : (!options.sendRequest(request)) ? (() => {
    return false;
  })() : (() => {
recordAcceptedRequest(session, request, options.now);
return true;
})();
}

function requestHead(
  session: SessionRuntime,
  options: {
    headRequestDebounceMs: number;
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
return (options.now - session.lastHeadRequestAt < options.headRequestDebounceMs) ? (() => {
    return false;
  })() : (() => {
const request: MirrorBufferHeadRequest = { type: 'buffer-head-request' };
return (!options.sendRequest(request)) ? (() => {
    return false;
  })() : (() => {
session.lastHeadRequestAt = options.now;
recordAcceptedRequest(session, request, options.now);
return true;
})();
})();
}

function requestVisibleBuffer(
  session: SessionRuntime,
  options: {
    headRequestDebounceMs: number;
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
const hasVisibleDemand = session.visibleDemand !== null;
const hasHead = session.head !== null;
const bodyMatchesSessionEpoch = session.bodyEpoch === session.epoch;
const shouldPullFollowTail =
    hasVisibleDemand && hasHead && bodyMatchesSessionEpoch
      ? shouldRequestTail(session)
      : false;
const route = CLI_MIRROR_VISIBLE_REQUEST_CHIPS.run(
    CLI_MIRROR_VISIBLE_REQUEST_TABLE,
    {
      hasVisibleDemand,
      hasHead,
      bodyMatchesSessionEpoch,
      shouldPullFollowTail,
    },
  );
return (route === 'noop-no-demand') ? (() => {
    return false;
  })() : (route === 'request-debounced-head') ? (() => {
    return requestHead(session, options);
  })() : (route === 'request-tail-refresh') ? (() => {
    return dispatchRequest(session, buildTailRefreshRequest(session), options);
  })() : (() => {
return dispatchRequest(session, buildReadingRepairRequest(session), options);
})();
}

function createEmptyBody(options: {
  cacheLines: number;
  cols: number;
  rows: number;
}) {
  return createSessionBufferState({
    lines: [],
    startIndex: 0,
    endIndex: 0,
    bufferHeadStartIndex: 0,
    bufferTailEndIndex: 0,
    cols: options.cols,
    rows: options.rows,
    cursorKeysApp: false,
    cursor: null,
    revision: 0,
    cacheLines: options.cacheLines,
  });
}

function copyRequest(request: MirrorRequestMessage | null): MirrorRequestMessage | null {
return (!request) ? (() => {
    return null;
  })() : (request.type === 'buffer-head-request') ? (() => {
    return { type: 'buffer-head-request' };
  })() : (() => {
return {
    type: 'buffer-sync-request',
    payload: {
      ...request.payload,
      ...(request.payload.missingRanges
        ? { missingRanges: request.payload.missingRanges.map((range) => ({ ...range })) }
        : {}),
    },
  };
})();
}

function copyRepairRange(range: BufferFrameAssemblyRepairRange | null) {
  return range ? { ...range } : null;
}

function coveredWithoutGaps(
  body: SessionBufferState,
  range: BufferFrameAssemblyRepairRange,
) {
return (body.startIndex > range.startIndex || body.endIndex < range.endIndex) ? (() => {
    return false;
  })() : (() => {
for (let index = range.startIndex; index < range.endIndex; index += 1) {
    for (let __policyOnce3 = (isGapIndex(body.gapRanges, index)) ? 1 : 0; __policyOnce3-- > 0;) {
      return false;
    }
  }
return true;
})();
}

function reconcileFrameRepair(
  session: SessionRuntime,
  body: SessionBufferState,
) {
const error = session.frameAssembly.error;
const repair = error?.repair;
return (!error || !repair?.range) ? (() => {
    return;
  })() : (() => {
const targetRevision = error.revision;
return (targetRevision !== null && body.revision < targetRevision) ? (() => {
    return;
  })() : (!coveredWithoutGaps(body, repair.range)) ? (() => {
    return;
  })() : (() => {
session.frameAssembly = {
    ...session.frameAssembly,
    error: null,
  };
})();
})();
}

function buildRepairRequest(
  session: SessionRuntime,
  range: BufferFrameAssemblyRepairRange,
  targetRevision: number,
): MirrorBufferSyncRequest {
  return {
    type: 'buffer-sync-request',
    payload: {
      knownRevision: session.body.revision,
      localStartIndex: session.body.startIndex,
      localEndIndex: session.body.endIndex,
      requestStartIndex: range.startIndex,
      requestEndIndex: range.endIndex,
      targetHeadRevision: targetRevision,
      missingRanges: [{ ...range }],
    },
  };
}

function dispatchPendingFrameRepair(
  session: SessionRuntime,
  options: {
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
const error = session.frameAssembly.error;
return (!error || error.repair.status !== 'pending' || !error.repair.range) ? (() => {
    return false;
  })() : (() => {
const targetRevision = error.revision;
return (targetRevision === null) ? (() => {
    session.frameAssembly = {
      ...session.frameAssembly,
      error: {
        ...error,
        repair: {
          status: 'unavailable',
          range: copyRepairRange(error.repair.range),
        },
      },
    };
    return false;
  })() : (hasBufferFrameRepairDispatch(
    session.frameAssembly.repairDispatchedRevisions,
    targetRevision,
  )) ? (() => {
    session.frameAssembly = {
      ...session.frameAssembly,
      error: {
        ...error,
        repair: {
          status: 'dispatched',
          range: copyRepairRange(error.repair.range),
        },
      },
    };
    return false;
  })() : (() => {
const request = buildRepairRequest(session, error.repair.range, targetRevision);
return (!options.sendRequest(request)) ? (() => {
    return false;
  })() : (() => {
session.frameAssembly = {
    ...session.frameAssembly,
    error: {
      ...error,
      repair: {
        status: 'dispatched',
        range: copyRepairRange(error.repair.range),
      },
    },
    repairDispatchedRevisions: recordBufferFrameRepairDispatch(
      session.frameAssembly.repairDispatchedRevisions,
      targetRevision,
    ),
  };
recordAcceptedRequest(session, request, options.now);
return true;
})();
})();
})();
}

function projectFrameRejection(
  session: SessionRuntime,
  rejection: {
    error: BufferFrameAssemblyError;
    state: BufferFrameAssemblyResourceState['pending'];
    repairRange: BufferFrameAssemblyRepairRange | null;
    repairRevision: number | null;
  },
  options: {
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
const current = session.frameAssembly;
const repairRange = copyRepairRange(rejection.repairRange);
const rejectionPlan = CLI_MIRROR_FRAME_REJECTION_CHIPS.run(
    CLI_MIRROR_FRAME_REJECTION_TABLE,
    {
      rejectionError: rejection.error,
      currentErrorRevision: current.error?.revision ?? null,
      rejectionRepairRevision: rejection.repairRevision,
      headRevision: session.head?.revision ?? null,
      hasRepairRange: repairRange !== null,
      dispatchedRevisions: current.repairDispatchedRevisions,
    },
  );
return (rejectionPlan.disposition === 'keep-pending-only' || !rejectionPlan.repairStatus) ? (() => {
    session.frameAssembly = {
      ...current,
      pending: rejection.state,
    };
    return;
  })() : (() => {
session.frameAssembly = {
    pending: rejection.state,
    error: {
      error: rejection.error,
      revision: rejectionPlan.targetRevision,
      repair:
        rejectionPlan.repairStatus === 'unavailable' || !repairRange
          ? { status: 'unavailable', range: null }
          : { status: rejectionPlan.repairStatus, range: repairRange },
    },
    repairDispatchedRevisions: current.repairDispatchedRevisions,
  };
dispatchPendingFrameRepair(session, options);
})();
}

function expirePendingFrames(
  session: SessionRuntime,
  options: {
    sendRequest: (message: MirrorRequestMessage) => boolean;
    now: number;
  },
) {
  const pending = session.frameAssembly.pending;
  const expired = expireBufferSyncFrameAssembly(pending, options.now);
  ((expired?.kind === 'rejected') ? (() => {
    projectFrameRejection(session, expired, options);
  })() : undefined);
}

function normalizeHead(payload: BufferHeadPayload) {
  const revision = nonNegativeInteger(payload.revision);
  const latestEndIndex = nonNegativeInteger(payload.latestEndIndex);
  const availableStartIndex = nonNegativeInteger(payload.availableStartIndex);
  const rawAvailableEndIndex = payload.availableEndIndex === undefined
    ? Math.max(availableStartIndex, latestEndIndex)
    : nonNegativeInteger(payload.availableEndIndex);
  return {
    revision,
    latestEndIndex,
    availableStartIndex,
    availableEndIndex: Math.max(availableStartIndex, rawAvailableEndIndex),
  };
}

function installDemand(session: SessionRuntime, demand: RendererVisibleRangeDemand) {
const next = normalizeVisibleDemand(demand);
return (visibleDemandEqual(session.visibleDemand, next)) ? (() => { return false; })() : (() => {
session.visibleDemand = next;
return true;
})();
}

function cacheCoversDemand(session: SessionRuntime) {
  const bounds = resolveEffectiveMirrorBounds(session);
  const demand = session.visibleDemand;
  return Boolean(bounds && demand && session.bodyEpoch === session.epoch
    && session.body.revision >= bounds.revision
    && demand.startIndex >= bounds.availableStartIndex
    && demand.endIndex <= bounds.availableEndIndex
    && demand.startIndex >= session.body.startIndex
    && demand.endIndex <= session.body.endIndex
    && visibleGapRanges(session).length === 0);
}

function publishBody(session: SessionRuntime, onCommit: MirrorConsumerOptions['onCommit']) {
  session.publishingBody = true;
  try {
    onCommit?.({
      sessionId: session.sessionId,
      snapshot: bufferToBodySnapshot(session.body, resolveEffectiveMirrorBounds(session)),
      metadata: {
        revision: session.body.revision,
        cursorKeysApp: session.body.cursorKeysApp,
        cursor: cloneCursor(session.body.cursor),
        headCursor: cloneCursor(session.cursor),
      },
    });
  } finally {
    session.publishingBody = false;
  }
}

function handleHead(
  session: SessionRuntime,
  payload: BufferHeadPayload,
  options: {
    headRequestDebounceMs: number;
    sendRequest: (message: MirrorRequestMessage) => boolean;
    onMetadata?: MirrorConsumerOptions['onMetadata'];
    onCommit?: MirrorConsumerOptions['onCommit'];
    now: number;
  },
) {
const previousHead = session.head;
const nextHead = normalizeHead(payload);
const resetBoundary = previousHead?.revision ?? session.body.revision;
const pendingRevision = session.frameAssembly.pending?.revision ?? 0;
const errorRevision = session.frameAssembly.error?.revision ?? 0;
const maxKnownRevision = Math.max(
    session.body.revision,
    previousHead?.revision ?? 0,
    pendingRevision,
    errorRevision,
  );
const epochPlan = CLI_MIRROR_HEAD_EPOCH_CHIPS.run(
    CLI_MIRROR_HEAD_EPOCH_TABLE,
    {
      nextHeadRevision: nextHead.revision,
      resetBoundaryRevision: resetBoundary,
      maxKnownRevision,
      rejectedEpochRevisionCeiling: session.rejectedEpochRevisionCeiling,
    },
  );
((epochPlan.startsNewEpoch) ? (() => {
    session.epoch += 1;
    session.frameAssembly = resetBufferSyncFrameAssemblyEpoch(session.frameAssembly)
      ?? createFrameAssemblyResource();
    session.rejectedEpochRevisionCeiling = epochPlan.nextRejectedCeiling;
    session.epochResetPending = true;
    session.cursor = payload.cursor === undefined
      ? null
      : readTerminalCursor(payload.cursor);
  })() : (() => {
    expirePendingFrames(session, {
      sendRequest: options.sendRequest,
      now: options.now,
    });
    ((payload.cursor !== undefined) ? (() => {
      session.cursor = readTerminalCursor(payload.cursor);
    })() : undefined);
    ((epochPlan.action === 'advance-head-and-clear-ceiling') ? (() => {
      session.rejectedEpochRevisionCeiling = null;
      session.epochResetPending = false;
    })() : undefined);
  })());
session.head = nextHead;
const metadataHead: BufferHeadPayload = {
    sessionId: payload.sessionId,
    ...nextHead,
    ...(payload.cursorKeysApp === undefined
      ? {}
      : { cursorKeysApp: payload.cursorKeysApp }),
    cursor: cloneCursor(session.cursor),
  };
const demand = options.onMetadata?.({
    sessionId: session.sessionId,
    head: metadataHead,
    effectiveBounds: resolveEffectiveMirrorBounds(session)!,
    cursor: cloneCursor(session.cursor),
  });
const demandChanged = demand ? installDemand(session, demand) : false;
dispatchPendingFrameRepair(session, {
    sendRequest: options.sendRequest,
    now: options.now,
  });
return (demandChanged && cacheCoversDemand(session)) ? (() => {
    publishBody(session, options.onCommit);
    return;
  })() : (() => {
requestVisibleBuffer(session, {
    headRequestDebounceMs: options.headRequestDebounceMs,
    sendRequest: options.sendRequest,
    now: options.now,
  });
})();
}

function isRejectedEpochPayload(session: SessionRuntime, revision: number) {
const ceiling = session.rejectedEpochRevisionCeiling;
return (ceiling === null || !session.head) ? (() => {
    return false;
  })() : (() => {
return revision > session.head.revision && revision <= ceiling;
})();
}

function handleBufferSync(
  session: SessionRuntime,
  payload: TerminalBufferPayload,
  options: {
    sendRequest: (message: MirrorRequestMessage) => boolean;
    onCommit?: (event: MirrorCommitEvent) => void;
    onVisibleDemandChange: () => void;
    now: number;
  },
) {
const revision = nonNegativeInteger(payload.revision);
return (isRejectedEpochPayload(session, revision)) ? (() => {
    return;
  })() : (() => {
((session.rejectedEpochRevisionCeiling !== null
    && revision > session.rejectedEpochRevisionCeiling) ? (() => {
    session.rejectedEpochRevisionCeiling = null;
    session.epochResetPending = false;
  })() : undefined);
const result = assembleBufferSyncFrameChunk(
    session.frameAssembly.pending,
    payload,
    options.now,
  );
return (result.kind === 'pending') ? (() => {
    session.frameAssembly = {
      ...session.frameAssembly,
      pending: result.state,
    };
    return;
  })() : (result.kind === 'rejected') ? (() => {
    projectFrameRejection(session, result, {
      sendRequest: options.sendRequest,
      now: options.now,
    });
    return;
  })() : (() => {
session.frameAssembly = clearPendingBufferSyncFrameAssembly(session.frameAssembly)
    ?? createFrameAssemblyResource();
const resolvedPayload: BufferSyncIn03SparseApplyInput = result.payload;
const payloadRevision = nonNegativeInteger(resolvedPayload.revision);
const applyInputBody = session.bodyEpoch === session.epoch
    ? session.body
    : createEmptyBody({
      cacheLines: session.cacheLines,
      cols: session.body.cols,
      rows: session.body.rows,
    });
const nextBody = applyBufferSyncToSessionBuffer(
    applyInputBody,
    resolvedPayload,
    session.cacheLines,
  );
return (nextBody === applyInputBody) ? (() => { return; })() : (() => {
((session.epochResetPending && session.head && payloadRevision > 0 && payloadRevision <= session.head.revision) ? (() => {
    session.epochResetPending = false;
    session.rejectedEpochRevisionCeiling = null;
  })() : undefined);
const provenanceChanged = session.bodyEpoch !== session.epoch;
session.bodyEpoch = session.epoch;
const bodyChanged = !sessionBuffersEqual(session.body, nextBody);
session.body = nextBody;
reconcileFrameRepair(session, nextBody);
return (!bodyChanged && !provenanceChanged) ? (() => {
    return;
  })() : (() => {
publishBody(session, options.onCommit);
options.onVisibleDemandChange();
})();
})();
})();
})();
}

function normalizeVisibleDemand(
  demand: RendererVisibleRangeDemand,
): RendererVisibleRangeDemand {
  const endIndex = Math.max(0, Math.floor(demand.endIndex));
  return {
    startIndex: Math.max(0, Math.min(endIndex, Math.floor(demand.startIndex))),
    endIndex,
    visibleRows: Math.max(1, Math.floor(demand.visibleRows)),
    mode: demand.mode,
  };
}

function visibleDemandEqual(
  left: RendererVisibleRangeDemand | null,
  right: RendererVisibleRangeDemand,
) {
  return Boolean(
    left
    && left.startIndex === right.startIndex
    && left.endIndex === right.endIndex
    && left.visibleRows === right.visibleRows
    && left.mode === right.mode
  );
}

export interface MirrorConsumer {
  registerSession(
    sessionId: string,
    options?: {
      cacheLines?: number;
      cols?: number;
      rows?: number;
    },
  ): void;
  handleMessage(sessionId: string, message: BridgeServerMessage): void;
  setVisibleDemand(sessionId: string, demand: RendererVisibleRangeDemand): void;
  snapshot(sessionId: string): MirrorSessionSnapshot | null;
  close(sessionId: string): void;
  dispose(): void;
}

export function createMirrorConsumer(options: MirrorConsumerOptions): MirrorConsumer {
  const sessions = new Map<string, SessionRuntime>();
  const defaultCacheLines = toPositiveInteger(options.cacheLines, DEFAULT_CACHE_LINES);
  const defaultVisibleRows = toPositiveInteger(options.visibleRows, DEFAULT_VISIBLE_ROWS);
  const defaultVisibleCols = toPositiveInteger(options.visibleCols, DEFAULT_VISIBLE_COLS);
  const headRequestDebounceMs = toPositiveInteger(
    options.headRequestDebounceMs,
    HEAD_REQUEST_DEBOUNCE_MS,
  );
  const sendRequest = options.sendRequest;
  const onCommit = options.onCommit;
  const onMetadata = options.onMetadata;

  function scheduleExpiry(session: SessionRuntime) {
const pending = session.frameAssembly.pending;
return (!pending) ? (() => {
      ((session.timer) ? (() => {
        clearTimeout(session.timer);
        session.timer = null;
      })() : undefined);
      return;
    })() : (session.timer) ? (() => {
      return;
    })() : (() => {
const dueAt = pending.firstReceivedAt + TERMINAL_BUFFER_SYNC_FRAME_MAX_AGE_MS + 1;
session.timer = setTimeout(() => {
      session.timer = null;
      expirePendingFrames(session, {
        sendRequest,
        now: Date.now(),
      });
      scheduleExpiry(session);
    }, Math.max(0, dueAt - Date.now()));
})();
}

  function createSession(
    sessionId: string,
    sessionOptions: {
      cacheLines?: number;
      cols?: number;
      rows?: number;
    } = {},
  ): SessionRuntime {
    const cacheLines = toPositiveInteger(sessionOptions.cacheLines, defaultCacheLines);
    const cols = toPositiveInteger(sessionOptions.cols, defaultVisibleCols);
    const rows = toPositiveInteger(sessionOptions.rows, defaultVisibleRows);
    return {
      sessionId,
      epoch: 0,
      cacheLines,
      head: null,
      cursor: null,
      body: createEmptyBody({ cacheLines, cols, rows }),
      bodyEpoch: null,
      publishingBody: false,
      visibleDemand: null,
      frameAssembly: createFrameAssemblyResource(),
      rejectedEpochRevisionCeiling: null,
      epochResetPending: false,
      lastHeadRequestAt: 0,
      lastRequestAt: 0,
      lastRequest: null,
      timer: null,
    };
  }

  function requestVisibleForSession(session: SessionRuntime) {
    requestVisibleBuffer(session, {
      headRequestDebounceMs,
      sendRequest,
      now: Date.now(),
    });
  }

  return {
    registerSession(sessionId, sessionOptions = {}) {
const existing = sessions.get(sessionId);
return (existing) ? (() => {
        existing.cacheLines = toPositiveInteger(sessionOptions.cacheLines, existing.cacheLines);
        return;
      })() : (() => {
sessions.set(sessionId, createSession(sessionId, sessionOptions));
})();
},
    handleMessage(sessionId, message) {
const session = sessions.get(sessionId);
return (!session) ? (() => {
        return;
      })() : (() => {
const now = Date.now();
return (message.type === 'buffer-head') ? (() => {
        handleHead(session, message.payload, {
          headRequestDebounceMs,
          sendRequest,
          onMetadata,
          onCommit,
          now,
        });
        scheduleExpiry(session);
        return;
      })() : (() => {
((message.type === 'buffer-sync') ? (() => {
        handleBufferSync(session, message.payload, {
          sendRequest,
          onCommit,
          onVisibleDemandChange: () => requestVisibleForSession(session),
          now,
        });
        scheduleExpiry(session);
      })() : undefined);
})();
})();
},
    setVisibleDemand(sessionId, demand) {
const session = sessions.get(sessionId);
return (!session) ? (() => {
        return;
      })() : (!installDemand(session, demand) || session.publishingBody) ? (() => { return; })() : (cacheCoversDemand(session)) ? (() => {
        publishBody(session, onCommit);
        return;
      })() : (() => {
requestVisibleForSession(session);
})();
},
    snapshot(sessionId) {
const session = sessions.get(sessionId);
return (!session) ? (() => {
        return null;
      })() : (() => {
const pending = session.frameAssembly.pending;
return {
        epoch: session.epoch,
        cacheLines: session.cacheLines,
        head: session.head ? { ...session.head } : null,
        cursor: cloneCursor(session.cursor),
        body: bufferToBodySnapshot(session.body, resolveEffectiveMirrorBounds(session)),
        visibleDemand: session.visibleDemand ? { ...session.visibleDemand } : null,
        requestState: {
          lastRequestedAt: session.lastRequestAt,
          lastRequest: copyRequest(session.lastRequest),
        },
        frameAssembly: {
          pending: pending
            ? {
                revision: pending.revision,
                receivedChunkCount: pending.chunks.size,
                chunkCount: pending.frameChunkCount,
                frameKey: pending.frameKey,
              }
            : null,
          error: session.frameAssembly.error
            ? {
                error: session.frameAssembly.error.error,
                revision: session.frameAssembly.error.revision,
                repair: {
                  status: session.frameAssembly.error.repair.status,
                  range: copyRepairRange(session.frameAssembly.error.repair.range),
                },
              }
            : null,
          repairDispatchedRevisions: [...session.frameAssembly.repairDispatchedRevisions],
        },
      };
})();
},
    close(sessionId) {
const session = sessions.get(sessionId);
return (!session) ? (() => {
        return;
      })() : (() => {
((session.timer) ? (() => {
        clearTimeout(session.timer);
      })() : undefined);
sessions.delete(sessionId);
})();
},
    dispose() {
      for (const session of sessions.values()) {
        ((session.timer) ? (() => {
          clearTimeout(session.timer);
        })() : undefined);
      }
      sessions.clear();
    },
  };
}
