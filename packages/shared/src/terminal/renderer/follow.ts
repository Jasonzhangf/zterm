// @policy-table
import {
  handleIgnoredProgrammaticScrollGuard,
  handlePendingFollowScrollGuard,
  handleRecentViewportLayoutScrollGuard,
  shouldQueueFollowRealignFromObservedScroll,
} from '../renderer';

interface RefLike<T> {
  current: T;
}

const scheduleTimeout = (callback: () => void) => globalThis.setTimeout(callback, 0) as unknown as number;
const cancelTimeout = (timer: number | null) => {
  ((timer !== null) ? (() => {
    globalThis.clearTimeout(timer);
  })() : undefined);
};

export function markTerminalFollowViewportRealignOnLayoutDrift(options: {
  readingMode: boolean;
  viewportLayoutChanged: boolean;
  pendingFollowViewportRealignRef: RefLike<boolean>;
  viewportClientHeightPx: number;
  recentViewportLayoutChangeRef: RefLike<boolean>;
  recentViewportLayoutChangeTimerRef: RefLike<number | null>;
}) {
return (options.readingMode || !options.viewportLayoutChanged) ? (() => {
    return;
  })() : (() => {
options.pendingFollowViewportRealignRef.current = true;
return (options.viewportClientHeightPx <= 0) ? (() => {
    return;
  })() : (() => {
options.recentViewportLayoutChangeRef.current = true;
((options.recentViewportLayoutChangeTimerRef.current !== null) ? (() => {
    cancelTimeout(options.recentViewportLayoutChangeTimerRef.current);
  })() : undefined);
options.recentViewportLayoutChangeTimerRef.current = scheduleTimeout(() => {
    options.recentViewportLayoutChangeTimerRef.current = null;
    options.recentViewportLayoutChangeRef.current = false;
  });
})();
})();
}

export function queueTerminalFollowScrollSync(options: {
  nextRenderBottomIndex: number;
  minimumRenderBottomIndex: number;
  pendingFollowRenderBottomIndexRef: RefLike<number | null>;
  lastQueuedFollowRenderBottomIndexRef: RefLike<number | null>;
  pendingFollowScrollSyncRef: RefLike<boolean>;
  followScrollSyncTimerRef: RefLike<number | null>;
  guardPendingFollowDrift?: boolean;
  flushPendingRenderBottomIndex: () => void;
}) {
const normalizedTarget = Math.max(options.minimumRenderBottomIndex, Math.floor(options.nextRenderBottomIndex));
const samePendingTarget = options.pendingFollowRenderBottomIndexRef.current === normalizedTarget;
const sameQueuedTarget = options.lastQueuedFollowRenderBottomIndexRef.current === normalizedTarget;
return (samePendingTarget
    && sameQueuedTarget
    && (options.followScrollSyncTimerRef.current !== null || options.pendingFollowScrollSyncRef.current)) ? (() => {
    ((options.guardPendingFollowDrift) ? (() => {
      options.pendingFollowScrollSyncRef.current = true;
    })() : undefined);
    return;
  })() : (() => {
options.pendingFollowRenderBottomIndexRef.current = normalizedTarget;
options.lastQueuedFollowRenderBottomIndexRef.current = normalizedTarget;
options.pendingFollowScrollSyncRef.current = options.pendingFollowScrollSyncRef.current
    || Boolean(options.guardPendingFollowDrift);
return (options.followScrollSyncTimerRef.current !== null) ? (() => {
    return;
  })() : (() => {
options.followScrollSyncTimerRef.current = scheduleTimeout(() => {
    options.followScrollSyncTimerRef.current = null;
    options.flushPendingRenderBottomIndex();
  });
})();
})();
}

export function cancelTerminalFollowScrollSync(options: {
  followScrollSyncTimerRef: RefLike<number | null>;
  recentViewportLayoutChangeTimerRef: RefLike<number | null>;
  pendingFollowRenderBottomIndexRef: RefLike<number | null>;
  pendingImmediateFollowScrollSyncRef: RefLike<boolean>;
  lastQueuedFollowRenderBottomIndexRef: RefLike<number | null>;
  pendingFollowScrollSyncRef: RefLike<boolean>;
  pendingFollowViewportRealignRef: RefLike<boolean>;
  recentViewportLayoutChangeRef: RefLike<boolean>;
  ignoredProgrammaticScrollTopRef: RefLike<number | null>;
}) {
  ((options.followScrollSyncTimerRef.current !== null) ? (() => {
    cancelTimeout(options.followScrollSyncTimerRef.current);
    options.followScrollSyncTimerRef.current = null;
  })() : undefined);
  ((options.recentViewportLayoutChangeTimerRef.current !== null) ? (() => {
    cancelTimeout(options.recentViewportLayoutChangeTimerRef.current);
    options.recentViewportLayoutChangeTimerRef.current = null;
  })() : undefined);
  options.pendingFollowRenderBottomIndexRef.current = null;
  options.pendingImmediateFollowScrollSyncRef.current = false;
  options.lastQueuedFollowRenderBottomIndexRef.current = null;
  options.pendingFollowScrollSyncRef.current = false;
  options.pendingFollowViewportRealignRef.current = false;
  options.recentViewportLayoutChangeRef.current = false;
  options.ignoredProgrammaticScrollTopRef.current = null;
}

export function flushTerminalFollowScrollSync(options: {
  refreshActive: boolean;
  readingMode: boolean;
  pendingFollowRenderBottomIndexRef: RefLike<number | null>;
  pendingImmediateFollowScrollSyncRef: RefLike<boolean>;
  followScrollSyncTimerRef: RefLike<number | null>;
  followVisualBottomIndex: number;
  syncScrollHostToRenderBottom: (nextRenderBottomIndex: number) => void;
}) {
return (!options.refreshActive || options.readingMode) ? (() => {
    return false;
  })() : (() => {
const pendingRenderBottomIndex = options.pendingFollowRenderBottomIndexRef.current;
const shouldSyncImmediately = options.pendingImmediateFollowScrollSyncRef.current;
return (pendingRenderBottomIndex === null && !shouldSyncImmediately) ? (() => {
    return false;
  })() : (() => {
((options.followScrollSyncTimerRef.current !== null) ? (() => {
    cancelTimeout(options.followScrollSyncTimerRef.current);
    options.followScrollSyncTimerRef.current = null;
  })() : undefined);
options.pendingFollowRenderBottomIndexRef.current = null;
options.pendingImmediateFollowScrollSyncRef.current = false;
options.syncScrollHostToRenderBottom(pendingRenderBottomIndex ?? options.followVisualBottomIndex);
return true;
})();
})();
}

export function clearTerminalRecentViewportLayoutChange(options: {
  recentViewportLayoutChangeRef: RefLike<boolean>;
  recentViewportLayoutChangeTimerRef: RefLike<number | null>;
}) {
  options.recentViewportLayoutChangeRef.current = false;
  ((options.recentViewportLayoutChangeTimerRef.current !== null) ? (() => {
    cancelTimeout(options.recentViewportLayoutChangeTimerRef.current);
    options.recentViewportLayoutChangeTimerRef.current = null;
  })() : undefined);
}

export function handleTerminalFollowModeScrollGuards(host: HTMLDivElement, options: {
  readingMode: boolean;
  recentViewportLayoutChangeRef: RefLike<boolean>;
  recentViewportLayoutChangeTimerRef: RefLike<number | null>;
  pendingFollowScrollSyncRef: RefLike<boolean>;
  pendingFollowRenderBottomIndexRef: RefLike<number | null>;
  pendingFollowViewportRealignRef: RefLike<boolean>;
  lastSettledScrollTopRef: RefLike<number>;
  ignoredProgrammaticScrollTopRef: RefLike<number | null>;
  maxScrollTop: number;
  queueFollowVisualRealign: (options?: { guardPendingFollowDrift?: boolean; renderBottomIndex?: number }) => void;
  cancelPendingFollowScrollSync: () => void;
}) {
return (options.readingMode) ? (() => {
    return false;
  })() : (handleRecentViewportLayoutScrollGuard({
    recentViewportLayoutChangeRef: options.recentViewportLayoutChangeRef,
    clearRecentViewportLayoutChange: () => clearTerminalRecentViewportLayoutChange({
      recentViewportLayoutChangeRef: options.recentViewportLayoutChangeRef,
      recentViewportLayoutChangeTimerRef: options.recentViewportLayoutChangeTimerRef,
    }),
    queueFollowVisualRealign: options.queueFollowVisualRealign,
  })) ? (() => {
    return true;
  })() : (handlePendingFollowScrollGuard(host, {
    pendingFollowScrollSyncRef: options.pendingFollowScrollSyncRef,
    pendingFollowRenderBottomIndexRef: options.pendingFollowRenderBottomIndexRef,
    pendingFollowViewportRealignRef: options.pendingFollowViewportRealignRef,
    lastSettledScrollTopRef: options.lastSettledScrollTopRef,
    queueFollowVisualRealign: options.queueFollowVisualRealign,
    cancelPendingFollowScrollSync: options.cancelPendingFollowScrollSync,
  })) ? (() => {
    return true;
  })() : (handleIgnoredProgrammaticScrollGuard(host, {
    ignoredProgrammaticScrollTopRef: options.ignoredProgrammaticScrollTopRef,
    lastSettledScrollTopRef: options.lastSettledScrollTopRef,
  })) ? (() => {
    return true;
  })() : (shouldQueueFollowRealignFromObservedScroll(host, {
    lastSettledScrollTopRef: options.lastSettledScrollTopRef,
    maxScrollTop: options.maxScrollTop,
  })) ? (() => {
    options.queueFollowVisualRealign({
      guardPendingFollowDrift: true,
    });
    return true;
  })() : (() => {
return false;
})();
}

export function alignTerminalRenderBottomToFollow(options: {
  followVisualBottomIndex: number;
  resetReportedViewport?: boolean;
  guardPendingFollowDrift?: boolean;
  queueScrollSync?: boolean;
  immediateScrollSync?: boolean;
  resetFollowViewportReport: () => void;
  resetToFollow: (nextRenderBottomIndex: number) => void;
  scheduleFollowScrollRealign: (
    nextRenderBottomIndex: number,
    options?: {
      guardPendingFollowDrift?: boolean;
      queueScrollSync?: boolean;
      immediateScrollSync?: boolean;
    },
  ) => void;
  emitFollowViewportDemand: (nextRenderBottomIndex: number) => void;
}) {
  const nextRenderBottomIndex = options.followVisualBottomIndex;
  ((options.resetReportedViewport) ? (() => {
    options.resetFollowViewportReport();
  })() : undefined);
  options.resetToFollow(nextRenderBottomIndex);
  options.scheduleFollowScrollRealign(nextRenderBottomIndex, {
    guardPendingFollowDrift: options.guardPendingFollowDrift,
    queueScrollSync: options.queueScrollSync,
    immediateScrollSync: options.immediateScrollSync,
  });
  options.emitFollowViewportDemand(nextRenderBottomIndex);
  return nextRenderBottomIndex;
}

export function reconcileTerminalViewportAfterBufferShift(options: {
  refreshActive: boolean;
  readingMode: boolean;
  hasSettledFollowFrame: boolean;
  effectiveRenderBottomIndex: number;
  followVisualBottomIndex: number;
  minimumRenderBottomIndex: number;
  maximumRenderBottomIndex: number;
  maxScrollTop: number;
  alignRenderBottomToFollow: (options?: {
    resetReportedViewport?: boolean;
    guardPendingFollowDrift?: boolean;
    queueScrollSync?: boolean;
    immediateScrollSync?: boolean;
  }) => number;
  setRenderBottom: (nextRenderBottomIndex: number) => void;
  emitReadingRenderDemand: (nextRenderBottomIndex?: number) => void;
}) {
return (!options.refreshActive) ? (() => {
    return;
  })() : (!options.readingMode) ? (() => {
    options.alignRenderBottomToFollow({
      guardPendingFollowDrift: options.hasSettledFollowFrame,
    });
    return;
  })() : (options.effectiveRenderBottomIndex >= options.followVisualBottomIndex) ? (() => {
    options.alignRenderBottomToFollow();
    return;
  })() : (() => {
const nextRenderBottomIndex = Math.max(
    options.minimumRenderBottomIndex,
    Math.min(options.maximumRenderBottomIndex, Math.floor(options.effectiveRenderBottomIndex)),
  );
return (options.maxScrollTop <= 1) ? (() => {
    options.alignRenderBottomToFollow();
    return;
  })() : (() => {
((nextRenderBottomIndex !== options.effectiveRenderBottomIndex) ? (() => {
    options.setRenderBottom(nextRenderBottomIndex);
  })() : undefined);
options.emitReadingRenderDemand(nextRenderBottomIndex);
})();
})();
}

export function computeFollowRealignAfterBufferShift(options: {
  refreshActive: boolean;
  readingMode: boolean;
  previousPaddingTopPx: number | null;
  nextPaddingTopPx: number;
  viewportClientHeightPx: number;
  maxScrollTop: number;
}) {
  const previousPaddingTopPx = typeof options.previousPaddingTopPx === 'number'
    && Number.isFinite(options.previousPaddingTopPx)
    ? Math.max(0, options.previousPaddingTopPx)
    : null;
  const nextPaddingTopPx = Number.isFinite(options.nextPaddingTopPx)
    ? Math.max(0, options.nextPaddingTopPx)
    : 0;
  const viewportClientHeightPx = Number.isFinite(options.viewportClientHeightPx)
    ? Math.max(0, options.viewportClientHeightPx)
    : 0;
  const targetScrollTop = Number.isFinite(options.maxScrollTop)
    ? Math.max(0, options.maxScrollTop)
    : 0;
  const paddingDeltaPx = previousPaddingTopPx === null
    ? 0
    : Math.abs(nextPaddingTopPx - previousPaddingTopPx);
  const needsImmediateRealign = Boolean(
    options.refreshActive
    && !options.readingMode
    && previousPaddingTopPx !== null
    && viewportClientHeightPx > 0
    && paddingDeltaPx > viewportClientHeightPx
  );

  return {
    needsImmediateRealign,
    targetScrollTop,
    paddingDeltaPx,
  };
}

export function computeTerminalReadingRealignAfterBufferShift(options: {
  refreshActive: boolean;
  readingMode: boolean;
  previousPaddingTopPx: number | null;
  nextPaddingTopPx: number;
  viewportClientHeightPx: number;
}) {
  const previousPaddingTopPx = typeof options.previousPaddingTopPx === 'number'
    && Number.isFinite(options.previousPaddingTopPx)
    ? Math.max(0, options.previousPaddingTopPx)
    : null;
  const nextPaddingTopPx = Number.isFinite(options.nextPaddingTopPx)
    ? Math.max(0, options.nextPaddingTopPx)
    : 0;
  const viewportClientHeightPx = Number.isFinite(options.viewportClientHeightPx)
    ? Math.max(0, options.viewportClientHeightPx)
    : 0;
  const paddingDeltaPx = previousPaddingTopPx === null
    ? 0
    : Math.abs(nextPaddingTopPx - previousPaddingTopPx);
  const needsReadingRealign = Boolean(
    options.refreshActive
    && options.readingMode
    && previousPaddingTopPx !== null
    && viewportClientHeightPx > 0
    && paddingDeltaPx > viewportClientHeightPx
  );

  return {
    needsReadingRealign,
    paddingDeltaPx,
  };
}
