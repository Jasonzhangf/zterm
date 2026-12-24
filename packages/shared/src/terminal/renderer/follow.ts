// @policy-table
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
