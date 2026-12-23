// @policy-table
import type { SessionBufferStore } from './session-buffer-store';
import {
  createSessionRenderBufferStore,
  type SessionRenderBufferStore,
} from './session-render-buffer-store';
import { runtimeDebugPrechecked, shouldCollectRuntimeDebugScope } from './runtime-debug';
import { summarizeRenderBufferForDebug, summarizeSessionBufferForDebug } from './terminal-buffer-debug';
import type { SessionBufferState, SessionRenderBufferSnapshot } from './types';
import type { SessionHeadStore } from './session-head-store';
import type { TerminalCell, TerminalCursorState, TerminalGapRange } from './types';

interface RenderGateSessionRuntime {
  flushing: boolean;
  dirty: boolean;
  scheduled: boolean;
  sourceStartIndex: number;
  sourceEndIndex: number;
  sourceRows: TerminalCell[][];
}

export interface SessionRenderGate {
  getRenderStore: () => SessionRenderBufferStore;
  scheduleCommit: (sessionId: string) => void;
  deleteSession: (sessionId: string) => void;
}

function cloneRenderRow(row: TerminalCell[]): TerminalCell[] {
  return row.map((cell) => ({ ...cell }));
}

function cloneRenderGapRanges(gapRanges: TerminalGapRange[]): TerminalGapRange[] {
  return gapRanges.map((range) => ({ ...range }));
}

function cloneRenderCursor(cursor: TerminalCursorState | null): TerminalCursorState | null {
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

function rowsEqual(left: TerminalCell[], right: TerminalCell[]) {
return (left === right) ? (() => {
    return true;
  })() : (left.length !== right.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    for (let __policyOnce1 = (!a || !b) ? 1 : 0; __policyOnce1-- > 0;) {
      return false;
    }
    for (let __policyOnce2 = (a.char !== b.char
      || a.fg !== b.fg
      || a.bg !== b.bg
      || a.flags !== b.flags
      || a.width !== b.width) ? 1 : 0; __policyOnce2-- > 0;) {
      return false;
    }
  }
return true;
})();
}

function gapRangesEqual(left: TerminalGapRange[], right: TerminalGapRange[]) {
return (left === right) ? (() => {
    return true;
  })() : (left.length !== right.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.length; index += 1) {
    for (let __policyOnce3 = (left[index]?.startIndex !== right[index]?.startIndex
      || left[index]?.endIndex !== right[index]?.endIndex) ? 1 : 0; __policyOnce3-- > 0;) {
      return false;
    }
  }
return true;
})();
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

function projectRenderBuffer(options: {
  buffer: SessionBufferState;
  daemonHeadRevision: number;
  daemonHeadEndIndex: number;
  previousProjected: SessionRenderBufferSnapshot | null;
  previousSourceStartIndex: number;
  previousSourceEndIndex: number;
  previousSourceRows: TerminalCell[][];
}) {
  const { buffer, previousProjected } = options;
  // Track which projected rows can be reused (same reference = unchanged content).
  const reusedRowMask: boolean[] = [];
  const nextLines = buffer.lines.map((row, offset) => {
return (!previousProjected) ? (() => {
      reusedRowMask.push(false);
      return cloneRenderRow(row);
    })() : (() => {
const absoluteIndex = buffer.startIndex + offset;
return (absoluteIndex < options.previousSourceStartIndex
      || absoluteIndex >= options.previousSourceEndIndex) ? (() => {
      reusedRowMask.push(false);
      return cloneRenderRow(row);
    })() : (() => {
const previousOffset = absoluteIndex - options.previousSourceStartIndex;
const previousProjectedRow = previousProjected.lines[previousOffset];
return (previousProjectedRow
      && rowsEqual(row, previousProjectedRow)) ? (() => {
      reusedRowMask.push(true);
      return previousProjectedRow;
    })() : (() => {
reusedRowMask.push(false);
return cloneRenderRow(row);
})();
})();
})();
});

  const nextGapRanges = (
    previousProjected && gapRangesEqual(buffer.gapRanges, previousProjected.gapRanges)
      ? previousProjected.gapRanges
      : cloneRenderGapRanges(buffer.gapRanges)
  );
  const nextCursor = (
    previousProjected && cursorEqual(buffer.cursor, previousProjected.cursor)
      ? previousProjected.cursor
      : cloneRenderCursor(buffer.cursor)
  );

  const canReusePrevious = Boolean(
    previousProjected
    && previousProjected.startIndex === buffer.startIndex
    && previousProjected.endIndex === buffer.endIndex
    && previousProjected.bufferHeadStartIndex === buffer.bufferHeadStartIndex
    && previousProjected.bufferTailEndIndex === buffer.bufferTailEndIndex
    && previousProjected.daemonHeadRevision === options.daemonHeadRevision
    && previousProjected.daemonHeadEndIndex === options.daemonHeadEndIndex
    && previousProjected.cols === buffer.cols
    && previousProjected.rows === buffer.rows
    && previousProjected.cursorKeysApp === buffer.cursorKeysApp
    && previousProjected.cursor === nextCursor
    && previousProjected.gapRanges === nextGapRanges
    && previousProjected.revision === buffer.revision
    && previousProjected.lines.length === nextLines.length
    && previousProjected.lines.every((line, index) => line === nextLines[index] || reusedRowMask[index])
  );

  return {
    projected: canReusePrevious
      ? previousProjected!
      : {
          lines: nextLines,
          gapRanges: nextGapRanges,
          startIndex: buffer.startIndex,
          endIndex: buffer.endIndex,
          bufferHeadStartIndex: buffer.bufferHeadStartIndex,
          bufferTailEndIndex: buffer.bufferTailEndIndex,
          daemonHeadRevision: options.daemonHeadRevision,
          daemonHeadEndIndex: options.daemonHeadEndIndex,
          cols: buffer.cols,
          rows: buffer.rows,
          cursorKeysApp: buffer.cursorKeysApp,
          cursor: nextCursor,
          revision: buffer.revision,
        },
    sourceStartIndex: buffer.startIndex,
    sourceEndIndex: buffer.endIndex,
    sourceRows: buffer.lines,
  };
}

export function createSessionRenderGate(options: {
  liveBufferStore: SessionBufferStore;
  liveHeadStore: SessionHeadStore;
  recordSessionRenderCommit: (sessionId: string) => void;
  runtimeDebug?: (event: string, payload?: Record<string, unknown>) => void;
}): SessionRenderGate {
  const renderStore = createSessionRenderBufferStore({ runtimeDebug: options.runtimeDebug });
  const runtimes = new Map<string, RenderGateSessionRuntime>();

  const ensureRuntime = (sessionId: string) => {
const current = runtimes.get(sessionId);
return (current) ? (() => {
      return current;
    })() : (() => {
const next: RenderGateSessionRuntime = {
      flushing: false,
      dirty: false,
      scheduled: false,
      sourceStartIndex: 0,
      sourceEndIndex: 0,
      sourceRows: [],
    };
runtimes.set(sessionId, next);
return next;
})();
};

  const flush = (sessionId: string) => {
const runtime = ensureRuntime(sessionId);
return (runtime.flushing) ? (() => {
      runtime.dirty = true;
      return;
    })() : (() => {
runtime.flushing = true;
try {
      do {
        runtime.dirty = false;
        const liveBuffer = options.liveBufferStore.getSnapshot(sessionId).buffer;
        const liveHead = options.liveHeadStore.getSnapshot(sessionId);
        const previousProjected = renderStore.getSnapshot(sessionId).buffer;
        const {
          projected,
          sourceStartIndex,
          sourceEndIndex,
          sourceRows,
        } = projectRenderBuffer({
          buffer: liveBuffer,
          daemonHeadRevision: liveHead.daemonHeadRevision,
          daemonHeadEndIndex: liveHead.daemonHeadEndIndex,
          previousProjected: previousProjected.revision > 0 ? previousProjected : null,
          previousSourceStartIndex: runtime.sourceStartIndex,
          previousSourceEndIndex: runtime.sourceEndIndex,
          previousSourceRows: runtime.sourceRows,
        });
        const allowRevisionRegression = Boolean(
          previousProjected.revision > 0
          && projected.revision > 0
          && projected.revision < previousProjected.revision
          && projected.daemonHeadRevision < previousProjected.daemonHeadRevision
        );
        ((options.runtimeDebug && shouldCollectRuntimeDebugScope('session.render-gate.flush.inspect')) ? (() => {
          runtimeDebugPrechecked('session.render-gate.flush.inspect', {
            sessionId,
            liveBuffer: summarizeSessionBufferForDebug(liveBuffer),
            liveHead: {
              revision: liveHead.revision,
              daemonHeadRevision: liveHead.daemonHeadRevision,
              daemonHeadEndIndex: liveHead.daemonHeadEndIndex,
            },
            projected: summarizeRenderBufferForDebug(projected),
          });
        })() : undefined);
        runtime.sourceStartIndex = sourceStartIndex;
        runtime.sourceEndIndex = sourceEndIndex;
        runtime.sourceRows = sourceRows;
        ((allowRevisionRegression) ? (() => {
          options.runtimeDebug?.('session.render-gate.revision-reset.publish', {
            sessionId,
            previousRevision: previousProjected.revision,
            nextRevision: projected.revision,
            previousDaemonHeadRevision: previousProjected.daemonHeadRevision,
            nextDaemonHeadRevision: projected.daemonHeadRevision,
            previousStartIndex: previousProjected.startIndex,
            previousEndIndex: previousProjected.endIndex,
            nextStartIndex: projected.startIndex,
            nextEndIndex: projected.endIndex,
          });
        })() : undefined);
        const changed = projected === previousProjected
          ? false
          : renderStore.setBuffer(sessionId, projected, {
              allowRevisionRegression,
              immutableProjection: true,
            });
        ((changed) ? (() => {
          runtimeDebugPrechecked('terminal.performance.trace', {
            sessionId,
            traceId: `${sessionId}:${Math.max(0, Math.floor(projected.revision || 0))}`,
            mirrorRevision: Math.max(0, Math.floor(projected.revision || 0)),
            subscriberId: sessionId,
            stage: 'render-commit',
            at: Date.now(),
            lineCount: projected.lines.length,
          });
          options.recordSessionRenderCommit(sessionId);
        })() : undefined);
      } while (runtime.dirty);
    } finally {
      runtime.flushing = false;
    }
})();
};

  // Renderer commit is a pure projection gate: coalesce to one browser frame,
  // then read the current live buffer exactly once. Do not add a second debounce
  // here or a stale scheduled frame can publish old buffer before the latest one.
  let rafTickScheduled = false;
  let rafFallbackTimer: number | null = null;
  const pendingRafSessions = new Set<string>();

  const runRafFrame = () => {
    rafTickScheduled = false;
    ((rafFallbackTimer !== null) ? (() => {
      clearTimeout(rafFallbackTimer);
      rafFallbackTimer = null;
    })() : undefined);
    const toFlush = Array.from(pendingRafSessions);
    pendingRafSessions.clear();
    __policyT1: for (const sessionId of toFlush) {
      const runtime = runtimes.get(sessionId);
      for (let __policyOnce8 = (!runtime) ? 1 : 0; __policyOnce8-- > 0;) {
        continue __policyT1;
      }
      const liveBuffer = options.liveBufferStore.getSnapshot(sessionId).buffer;
      runtimeDebugPrechecked('terminal.performance.trace', {
        sessionId,
        traceId: `${sessionId}:${Math.max(0, Math.floor(liveBuffer.revision || 0))}`,
        mirrorRevision: Math.max(0, Math.floor(liveBuffer.revision || 0)),
        subscriberId: sessionId,
        stage: 'render-raf',
        at: Date.now(),
        lineCount: liveBuffer.lines.length,
      });
      flush(sessionId);
      ((runtime!.dirty && !runtime!.scheduled) ? (() => {
        scheduleFlush(sessionId);
      })() : undefined);
    }
  };

  const scheduleRafFrame = () => {
return (rafTickScheduled) ? (() => {
      return;
    })() : (() => {
rafTickScheduled = true;
const raf =
      typeof globalThis !== 'undefined' && typeof (globalThis as any).requestAnimationFrame === 'function'
        ? (cb: FrameRequestCallback) => (globalThis as any).requestAnimationFrame(cb)
        : null;
((raf) ? (() => {
      raf(runRafFrame);
    })() : (() => {
      rafFallbackTimer = setTimeout(runRafFrame, 16) as unknown as number;
    })());
})();
};

  const enrollSessionIntoRafBatch = (sessionId: string) => {
    const runtime = ensureRuntime(sessionId);
    runtime.scheduled = false;
    pendingRafSessions.add(sessionId);
    scheduleRafFrame();
  };

  const scheduleFlush = (sessionId: string) => {
const runtime = ensureRuntime(sessionId);
return (runtime.scheduled) ? (() => {
      return;
    })() : (() => {
runtime.scheduled = true;
enrollSessionIntoRafBatch(sessionId);
})();
};

  const scheduleCommit = (sessionId: string) => {
const runtime = ensureRuntime(sessionId);
runtime.dirty = true;
return (runtime.flushing) ? (() => {
      return;
    })() : (() => {
scheduleFlush(sessionId);
})();
};

  const deleteSession = (sessionId: string) => {
    const runtime = runtimes.get(sessionId);
    ((runtime) ? (() => {
      runtimes.delete(sessionId);
    })() : undefined);
    renderStore.deleteSession(sessionId);
  };

  return {
    getRenderStore: () => renderStore,
    scheduleCommit,
    deleteSession,
  };
}
