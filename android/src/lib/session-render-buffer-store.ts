// @policy-table
import { useSyncExternalStore } from 'react';
import type { SessionRenderBufferSnapshot, TerminalCell, TerminalCursorState, TerminalGapRange } from './types';

export interface SessionRenderStoreSnapshot {
  revision: number;
  buffer: SessionRenderBufferSnapshot;
}

export interface SessionRenderBufferStore {
  getSnapshot: (sessionId: string) => SessionRenderStoreSnapshot;
  subscribe: (sessionId: string, listener: () => void) => () => void;
  setBuffer: (
    sessionId: string,
    buffer: SessionRenderBufferSnapshot,
    options?: { allowRevisionRegression?: boolean; immutableProjection?: boolean },
  ) => boolean;
  deleteSession: (sessionId: string) => void;
}

export interface SessionRenderBufferStoreOptions {
  runtimeDebug?: (event: string, payload?: Record<string, unknown>) => void;
}

const EMPTY_LINES: TerminalCell[][] = [];
const EMPTY_GAPS: TerminalGapRange[] = [];

const EMPTY_BUFFER: SessionRenderBufferSnapshot = {
  lines: EMPTY_LINES,
  gapRanges: EMPTY_GAPS,
  startIndex: 0,
  endIndex: 0,
  bufferHeadStartIndex: 0,
  bufferTailEndIndex: 0,
  daemonHeadRevision: 0,
  daemonHeadEndIndex: 0,
  cols: 80,
  rows: 24,
  cursorKeysApp: false,
  cursor: null,
  revision: 0,
};

const EMPTY_SNAPSHOT: SessionRenderStoreSnapshot = {
  revision: 0,
  buffer: EMPTY_BUFFER,
};

function cloneRenderGapRanges(gapRanges: SessionRenderBufferSnapshot['gapRanges']) {
  return gapRanges.map((range) => ({ ...range }));
}

function cloneRenderCursor(cursor: SessionRenderBufferSnapshot['cursor']) {
return (!cursor) ? (() => {
    return null;
  })() : (() => {
return {
    rowIndex: cursor.rowIndex,
    col: cursor.col,
    visible: cursor.visible,
  };
})();
}

function cloneRenderBuffer(
  buffer: SessionRenderBufferSnapshot,
  previousSourceRows?: Map<TerminalCell[], TerminalCell[]> | null,
  nextSourceRows?: Map<TerminalCell[], TerminalCell[]>,
): SessionRenderBufferSnapshot {
  // Non-immutable publishes clone once per source row and reuse that clone for
  // the same source-row identity only after re-reading the current row. This
  // defensive path allows in-place cell mutation under a stable row reference.
  // Never reuse the previous snapshot row object: an immutable projection may
  // have stored the live source row there.
  return {
    ...buffer,
    lines: buffer.lines.map((row) => {
const reusedClone = previousSourceRows?.get(row);
return (reusedClone && rowsEqual(row, reusedClone)) ? (() => {
        nextSourceRows?.set(row, reusedClone);
        return reusedClone;
      })() : (() => {
const clonedRow = row.map((cell) => ({ ...cell }));
nextSourceRows?.set(row, clonedRow);
return clonedRow;
})();
}),
    gapRanges: cloneRenderGapRanges(buffer.gapRanges),
    cursor: cloneRenderCursor(buffer.cursor),
  };
}

function cursorEqual(left: TerminalCursorState | null, right: TerminalCursorState | null) {
return (left === right) ? (() => {
    return true;
  })() : (() => {
return (
    (left?.rowIndex ?? null) === (right?.rowIndex ?? null)
    && (left?.col ?? null) === (right?.col ?? null)
    && (left?.visible ?? null) === (right?.visible ?? null)
  );
})();
}

function gapRangesEqual(left: TerminalGapRange[], right: TerminalGapRange[]) {
return (left === right) ? (() => {
    return true;
  })() : (left.length !== right.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.length; index += 1) {
    for (let __policyOnce1 = (left[index]?.startIndex !== right[index]?.startIndex
      || left[index]?.endIndex !== right[index]?.endIndex) ? 1 : 0; __policyOnce1-- > 0;) {
      return false;
    }
  }
return true;
})();
}

function rowsEqual(left: TerminalCell[], right: TerminalCell[]) {
return (left === right) ? (() => {
    return true;
  })() : (left.length !== right.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    for (let __policyOnce2 = (!a || !b) ? 1 : 0; __policyOnce2-- > 0;) {
      return false;
    }
    for (let __policyOnce3 = (a.char !== b.char
      || a.fg !== b.fg
      || a.bg !== b.bg
      || a.flags !== b.flags
      || a.width !== b.width) ? 1 : 0; __policyOnce3-- > 0;) {
      return false;
    }
  }
return true;
})();
}

function renderBuffersEqual(left: SessionRenderBufferSnapshot, right: SessionRenderBufferSnapshot) {
return (left === right) ? (() => {
    return true;
  })() : (left.revision !== right.revision
    || left.startIndex !== right.startIndex
    || left.endIndex !== right.endIndex
    || left.bufferHeadStartIndex !== right.bufferHeadStartIndex
    || left.bufferTailEndIndex !== right.bufferTailEndIndex
    || left.daemonHeadRevision !== right.daemonHeadRevision
    || left.daemonHeadEndIndex !== right.daemonHeadEndIndex
    || left.cols !== right.cols
    || left.rows !== right.rows
    || left.cursorKeysApp !== right.cursorKeysApp
    || left.lines.length !== right.lines.length
    || !cursorEqual(left.cursor, right.cursor)
    || !gapRangesEqual(left.gapRanges, right.gapRanges)) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.lines.length; index += 1) {
    for (let __policyOnce4 = (!rowsEqual(left.lines[index] || [], right.lines[index] || [])) ? 1 : 0; __policyOnce4-- > 0;) {
      return false;
    }
  }
return true;
})();
}

export function createSessionRenderBufferStore(
  options: SessionRenderBufferStoreOptions = {},
): SessionRenderBufferStore {
  const snapshots = new Map<string, SessionRenderStoreSnapshot>();
  const listeners = new Map<string, Set<() => void>>();
  const sourceRowClonesBySession = new Map<string, Map<TerminalCell[], TerminalCell[]>>();

  const getSnapshot = (sessionId: string): SessionRenderStoreSnapshot => {
    return snapshots.get(sessionId) || EMPTY_SNAPSHOT;
  };

  const subscribe = (sessionId: string, listener: () => void) => {
    const set = listeners.get(sessionId) || new Set<() => void>();
    set.add(listener);
    listeners.set(sessionId, set);
    return () => {
const current = listeners.get(sessionId);
return (!current) ? (() => {
        return;
      })() : (() => {
current.delete(listener);
((current.size === 0) ? (() => {
        listeners.delete(sessionId);
      })() : undefined);
})();
};
  };

  const notify = (sessionId: string) => {
const set = listeners.get(sessionId);
return (!set) ? (() => {
      return;
    })() : (() => {
for (const listener of Array.from(set)) {
      listener();
    }
})();
};

  const setBuffer = (
    sessionId: string,
    buffer: SessionRenderBufferSnapshot,
    setOptions?: { allowRevisionRegression?: boolean; immutableProjection?: boolean },
  ) => {
const previous = snapshots.get(sessionId);
return (previous
      && previous.buffer.revision > 0
      && buffer.revision > 0
      && buffer.revision < previous.buffer.revision
      && !setOptions?.allowRevisionRegression) ? (() => {
      options.runtimeDebug?.('session.render-store.revision-regression-drop', {
        sessionId,
        previousRevision: previous.buffer.revision,
        incomingRevision: buffer.revision,
        previousStartIndex: previous.buffer.startIndex,
        previousEndIndex: previous.buffer.endIndex,
        incomingStartIndex: buffer.startIndex,
        incomingEndIndex: buffer.endIndex,
      });
      return false;
    })() : (previous && !setOptions?.immutableProjection && renderBuffersEqual(previous.buffer, buffer)) ? (() => {
      return false;
    })() : (() => {
const previousSourceRows = sourceRowClonesBySession.get(sessionId) || null;
let nextSnapshot: SessionRenderStoreSnapshot;
((setOptions?.immutableProjection) ? (() => {
      nextSnapshot = {
        revision: (previous?.revision || 0) + 1,
        buffer: { ...buffer },
      };
    })() : (() => {
      const nextSourceRows = new Map<TerminalCell[], TerminalCell[]>();
      nextSnapshot = {
        revision: (previous?.revision || 0) + 1,
        buffer: cloneRenderBuffer(buffer, previousSourceRows, nextSourceRows),
      };
      sourceRowClonesBySession.set(sessionId, nextSourceRows);
    })());
snapshots.set(sessionId, nextSnapshot);
notify(sessionId);
return true;
})();
};

  const deleteSession = (sessionId: string) => {
    snapshots.delete(sessionId);
    sourceRowClonesBySession.delete(sessionId);
    notify(sessionId);
    listeners.delete(sessionId);
  };

  return {
    getSnapshot,
    subscribe,
    setBuffer,
    deleteSession,
  };
}

export function useSessionRenderBufferSnapshot(
  store: SessionRenderBufferStore | null | undefined,
  sessionId: string | null | undefined,
) {
  return useSyncExternalStore(
    (listener) => (sessionId && store ? store.subscribe(sessionId, listener) : () => undefined),
    () => (sessionId && store ? store.getSnapshot(sessionId) : EMPTY_SNAPSHOT),
    () => EMPTY_SNAPSHOT,
  );
}
