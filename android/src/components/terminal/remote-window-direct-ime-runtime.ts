import {
  DIRECT_IME_MAX_BACKSPACE_BURST,
  DIRECT_IME_MAX_HOLD_MS,
  applyDirectImeStagingEdit,
  createEmptyDirectImeStagingState,
  decideDirectImeStabilizeAction,
  discardDirectImeStagingPending,
  resolveDirectImeStagingFlush,
  type DirectImeCommitSource,
  type DirectImeStabilizeAction,
  type DirectImeStagingState,
} from './remote-window-direct-ime';

export interface DirectImePreviewSnapshot {
  readonly text: string;
  readonly pendingDeletes: number;
  readonly ownerId: string | null;
  readonly flushNow: (() => void) | null;
  readonly clearPending: (() => void) | null;
}

const EMPTY_PREVIEW_SNAPSHOT: DirectImePreviewSnapshot = Object.freeze({
  text: '',
  pendingDeletes: 0,
  ownerId: null,
  flushNow: null,
  clearPending: null,
});

type PreviewListener = (snapshot: DirectImePreviewSnapshot) => void;

const previewListeners = new Set<PreviewListener>();
let currentPreviewSnapshot: DirectImePreviewSnapshot = EMPTY_PREVIEW_SNAPSHOT;

function notifyPreviewListeners(): void {
  previewListeners.forEach((listener) => {
    listener(currentPreviewSnapshot);
  });
}

export const remoteWindowDirectImePreviewSignalChannel = {
  getSnapshot(): DirectImePreviewSnapshot {
    return currentPreviewSnapshot;
  },
  subscribe(listener: PreviewListener): () => void {
    previewListeners.add(listener);
    listener(currentPreviewSnapshot);
    return () => {
      previewListeners.delete(listener);
    };
  },
  publish(snapshot: DirectImePreviewSnapshot): void {
    currentPreviewSnapshot = snapshot;
    notifyPreviewListeners();
  },
  clearForOwner(ownerId: string): void {
    if (currentPreviewSnapshot.ownerId !== ownerId) return;
    currentPreviewSnapshot = EMPTY_PREVIEW_SNAPSHOT;
    notifyPreviewListeners();
  },
};

export interface DirectImeStabilizerCommitPayload {
  readonly deleteCount: number;
  readonly insertText: string;
  readonly appendEnter: boolean;
  readonly source: DirectImeCommitSource;
}

export interface DirectImeStabilizerEditInput {
  readonly deleteCount: number;
  readonly insertText: string;
  readonly hasTrailingEnter: boolean;
  readonly source: DirectImeCommitSource;
}

export interface DirectImeStabilizerRuntimeOptions {
  readonly ownerId: string;
  readonly onCommit: (payload: DirectImeStabilizerCommitPayload) => void;
  readonly onDiscard?: (remoteCommittedTail: string) => void;
  readonly now?: () => number;
}

export interface DirectImeStabilizerRuntime {
  ingestEdit(edit: DirectImeStabilizerEditInput): void;
  flushNow(appendEnter?: boolean): void;
  clearPending(): void;
  resetAll(flushBeforeReset?: boolean): void;
  getState(): DirectImeStagingState;
  dispose(): void;
}

function defaultNow(): number {
  return Date.now();
}

export function createDirectImeStabilizerRuntime(
  options: DirectImeStabilizerRuntimeOptions,
): DirectImeStabilizerRuntime {
  const nowFn = options.now ?? defaultNow;
  let state: DirectImeStagingState = createEmptyDirectImeStagingState();
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let pendingSinceMs = 0;
  let lastSource: DirectImeCommitSource = 'proxy';
  let disposed = false;

  const clearTimer = (): void => {
    if (timerId === null) return;
    clearTimeout(timerId);
    timerId = null;
  };

  const publishPreview = (): void => {
    const hasPending = state.pendingText.length > 0 || state.pendingRemoteDeletes > 0;
    if (!hasPending) {
      remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
      return;
    }
    remoteWindowDirectImePreviewSignalChannel.publish({
      text: state.pendingText,
      pendingDeletes: state.pendingRemoteDeletes,
      ownerId: options.ownerId,
      flushNow: () => runtime.flushNow(false),
      clearPending: () => runtime.clearPending(),
    });
  };

  const commitFlushed = (appendEnter: boolean): void => {
    pendingSinceMs = 0;
    const nowMs = nowFn();
    const flushed = resolveDirectImeStagingFlush(state, nowMs);
    state = appendEnter
      ? { ...flushed.nextState, remoteCommittedTail: '' }
      : flushed.nextState;
    remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
    const hasWork = flushed.deleteCount > 0 || flushed.insertText.length > 0 || appendEnter;
    if (!hasWork) return;
    options.onCommit({
      deleteCount: flushed.deleteCount,
      insertText: flushed.insertText,
      appendEnter,
      source: lastSource,
    });
  };

  const scheduleFlush = (delayMs: number): void => {
    clearTimer();
    timerId = setTimeout(() => {
      timerId = null;
      if (disposed) return;
      commitFlushed(false);
    }, delayMs);
  };

  const runtime: DirectImeStabilizerRuntime = {
    ingestEdit(edit: DirectImeStabilizerEditInput): void {
      if (disposed) return;
      clearTimer();
      const nowMs = nowFn();
      const prevState = state;
      const hadPendingBefore = prevState.pendingRemoteDeletes > 0 || prevState.pendingText.length > 0;
      const sanitizedInsert = edit.hasTrailingEnter
        ? edit.insertText.replace(/[\r\n]+$/, '')
        : edit.insertText;
      lastSource = edit.source;
      state = applyDirectImeStagingEdit(prevState, {
        deleteCount: edit.deleteCount,
        insertText: sanitizedInsert,
        nowMs,
        maxBackspaceBurst: DIRECT_IME_MAX_BACKSPACE_BURST,
      });
      const hasPendingWork = state.pendingRemoteDeletes > 0
        || state.pendingText.length > 0
        || edit.hasTrailingEnter;
      const decision = decideDirectImeStabilizeAction({
        hasPendingWork,
        hasTrailingEnter: edit.hasTrailingEnter,
        deleteCount: edit.deleteCount,
        insertText: sanitizedInsert,
        hadPendingBefore,
        revisionCount: prevState.revisionCount,
        lastFlushAtMs: prevState.lastFlushAtMs,
        nowMs,
      });
      const stageWithCap = (): void => {
        if (!hadPendingBefore || pendingSinceMs === 0) {
          pendingSinceMs = nowMs;
        }
        const remainingHoldMs = Math.max(0, DIRECT_IME_MAX_HOLD_MS - (nowMs - pendingSinceMs));
        const cappedDelayMs = Math.min(decision.delayMs, remainingHoldMs);
        if (cappedDelayMs <= 0) {
          commitFlushed(false);
          return;
        }
        publishPreview();
        scheduleFlush(cappedDelayMs);
      };
      const handlers: Record<DirectImeStabilizeAction, () => void> = {
        noop: () => {
          pendingSinceMs = 0;
          remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
        },
        'flush-now': () => {
          commitFlushed(false);
        },
        'flush-and-enter': () => {
          commitFlushed(true);
        },
        'stage-initial': stageWithCap,
        'stage-burst': stageWithCap,
      };
      handlers[decision.action]();
    },

    flushNow(appendEnter = false): void {
      if (disposed) return;
      clearTimer();
      const hasWork = state.pendingRemoteDeletes > 0 || state.pendingText.length > 0 || appendEnter;
      if (!hasWork) {
        remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
        return;
      }
      commitFlushed(appendEnter);
    },

    clearPending(): void {
      clearTimer();
      pendingSinceMs = 0;
      state = discardDirectImeStagingPending(state);
      remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
      options.onDiscard?.(state.remoteCommittedTail);
    },

    resetAll(flushBeforeReset = false): void {
      if (flushBeforeReset && !disposed) {
        runtime.flushNow(false);
      }
      clearTimer();
      pendingSinceMs = 0;
      state = createEmptyDirectImeStagingState();
      remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
    },

    getState(): DirectImeStagingState {
      return state;
    },

    dispose(): void {
      disposed = true;
      clearTimer();
      pendingSinceMs = 0;
      remoteWindowDirectImePreviewSignalChannel.clearForOwner(options.ownerId);
    },
  };

  return runtime;
}
