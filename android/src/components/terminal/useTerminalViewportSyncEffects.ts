// @policy-table
import { useEffect, useLayoutEffect } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import {
  computeFollowRealignAfterBufferShift,
  computeTerminalReadingRealignAfterBufferShift,
} from '@zterm/shared';
import {
  commitProgrammaticTerminalScrollRuntime,
  getTerminalFollowPendingRenderBottomIndex,
  hasTerminalFollowPendingDriftGuard,
  hasTerminalFollowPendingViewportRealign,
  hasTerminalFollowSettledFrame,
} from '../../lib/terminal-follow-scroll-runtime';
import type { TerminalWidthMode } from '../../lib/types';

type FollowScrollState = Parameters<typeof commitProgrammaticTerminalScrollRuntime>[0];
type FollowScrollTransition = ReturnType<typeof commitProgrammaticTerminalScrollRuntime>;

export interface UseTerminalViewportSyncEffectsParams {
  containerRef: RefObject<HTMLDivElement | null>;
  sessionId?: string | null;
  copyModeActive: boolean;
  refreshActive: boolean;
  splitVisible: boolean;
  widthMode: TerminalWidthMode;
  widthModeRef: MutableRefObject<TerminalWidthMode>;
  mirrorFixedVisualScale: number;
  mirrorFixedZoomPanRef: MutableRefObject<{
    visualScale: number;
    previousVisualScaleRef: MutableRefObject<number>;
  }>;
  renderBufferGapRanges: unknown;
  bufferLines: unknown;
  renderBufferStartIndex: number;
  renderBufferRevision: number;
  effectiveBufferEndIndex: number;
  effectiveRenderBottomIndex: number;
  followDemandAnchorEndIndex: number;
  followVisualBottomIndex: number;
  latestFollowVisualBottomIndexRef: MutableRefObject<number>;
  maxScrollTop: number;
  viewportRows: number;
  layoutRowHeightPx: number;
  viewportClientHeightPx: number;
  termGridPaddingTopPx: number;
  previousTermGridPaddingTopPxRef: MutableRefObject<number | null>;
  previousFollowViewportMetricsRef: MutableRefObject<{
    viewportRows: number;
    rowHeightPx: number;
    clientHeightPx: number;
  } | null>;
  renderGeometryRevisionKey: string;
  renderGeometryRevisionRafRef: MutableRefObject<number | null>;
  lastAppliedRenderGeometryRevisionKeyRef: MutableRefObject<string>;
  resizeRafTokenRef: MutableRefObject<number | null>;
  resizeThrottleTimerRef: MutableRefObject<number | null>;
  resizeCommitTimerRef: MutableRefObject<number | null>;
  runViewportRefreshRef: MutableRefObject<() => void>;
  isReading: () => boolean;
  readFollowScrollState: () => FollowScrollState;
  applyTransition: (transition: FollowScrollTransition) => void;
  applyScrollState: (scrollTop: number, host: HTMLDivElement) => void;
  flushPendingFollowScrollSync: () => boolean;
  resolveScrollTopForRenderBottomIndex: (index: number) => number;
  reconcileViewportAfterBufferShift: () => void;
  syncScrollHostToRenderBottom: (index: number) => void;
  syncFollowScrollToAnchor: () => void;
  emitRenderDemandSignalsForCurrentFrame: () => void;
  cancelPendingFollowScrollSync: () => void;
}

export function useTerminalViewportSyncEffects(
  params: UseTerminalViewportSyncEffectsParams,
): void {
  const {
    containerRef,
    sessionId,
    copyModeActive,
    refreshActive,
    splitVisible,
    widthMode,
    widthModeRef,
    mirrorFixedVisualScale,
    mirrorFixedZoomPanRef,
    renderBufferGapRanges,
    bufferLines,
    renderBufferStartIndex,
    renderBufferRevision,
    effectiveBufferEndIndex,
    effectiveRenderBottomIndex,
    followDemandAnchorEndIndex,
    followVisualBottomIndex,
    latestFollowVisualBottomIndexRef,
    maxScrollTop,
    viewportRows,
    layoutRowHeightPx,
    viewportClientHeightPx,
    termGridPaddingTopPx,
    previousTermGridPaddingTopPxRef,
    previousFollowViewportMetricsRef,
    renderGeometryRevisionKey,
    renderGeometryRevisionRafRef,
    lastAppliedRenderGeometryRevisionKeyRef,
    resizeRafTokenRef,
    resizeThrottleTimerRef,
    resizeCommitTimerRef,
    runViewportRefreshRef,
    isReading,
    readFollowScrollState,
    applyTransition,
    applyScrollState,
    flushPendingFollowScrollSync,
    resolveScrollTopForRenderBottomIndex,
    reconcileViewportAfterBufferShift,
    syncScrollHostToRenderBottom,
    syncFollowScrollToAnchor,
    emitRenderDemandSignalsForCurrentFrame,
    cancelPendingFollowScrollSync,
  } = params;

  useEffect(() => {
const host = containerRef.current;
return (!host || !copyModeActive) ? (() => {
      return;
    })() : (() => {
const suppressNativeMenu = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
const options: AddEventListenerOptions = { capture: true, passive: false };
host.addEventListener('contextmenu', suppressNativeMenu, options);
host.addEventListener('selectstart', suppressNativeMenu, options);
return () => {
      host.removeEventListener('contextmenu', suppressNativeMenu, options);
      host.removeEventListener('selectstart', suppressNativeMenu, options);
    };
})();
}, [containerRef, copyModeActive]);

  useEffect(() => {
    reconcileViewportAfterBufferShift();
  }, [
    refreshActive,
    renderBufferGapRanges,
    bufferLines,
    renderBufferStartIndex,
    effectiveBufferEndIndex,
    followDemandAnchorEndIndex,
    maxScrollTop,
    reconcileViewportAfterBufferShift,
    viewportRows,
    sessionId,
  ]);

  useLayoutEffect(() => {
const didFlush = flushPendingFollowScrollSync();
const host = containerRef.current;
const readingRealignAfterBufferShift = computeTerminalReadingRealignAfterBufferShift({
      refreshActive,
      readingMode: isReading(),
      previousPaddingTopPx: previousTermGridPaddingTopPxRef.current,
      nextPaddingTopPx: termGridPaddingTopPx,
      viewportClientHeightPx: viewportClientHeightPx || host?.clientHeight || 0,
    });
const followRealignAfterBufferShift = computeFollowRealignAfterBufferShift({
      refreshActive,
      readingMode: isReading(),
      previousPaddingTopPx: previousTermGridPaddingTopPxRef.current,
      nextPaddingTopPx: termGridPaddingTopPx,
      viewportClientHeightPx: viewportClientHeightPx || host?.clientHeight || 0,
      maxScrollTop,
    });
previousTermGridPaddingTopPxRef.current = termGridPaddingTopPx;
return (readingRealignAfterBufferShift.needsReadingRealign
      && host
      && !(widthModeRef.current === 'mirror-fixed' && mirrorFixedZoomPanRef.current.visualScale < 1)) ? (() => {
      host.scrollTop = resolveScrollTopForRenderBottomIndex(effectiveRenderBottomIndex);
      applyScrollState(host.scrollTop, host);
      return;
    })() : (followRealignAfterBufferShift.needsImmediateRealign
      && !(widthModeRef.current === 'mirror-fixed' && mirrorFixedZoomPanRef.current.visualScale < 1)) ? (() => {
      applyTransition(
        commitProgrammaticTerminalScrollRuntime(
          readFollowScrollState(),
          followRealignAfterBufferShift.targetScrollTop,
        ),
      );
      return;
    })() : (() => {
((!didFlush
      && refreshActive
      && !isReading()
      && !(widthModeRef.current === 'mirror-fixed' && mirrorFixedZoomPanRef.current.visualScale < 1)
      && !hasTerminalFollowSettledFrame(readFollowScrollState())) ? (() => {
      window.queueMicrotask(() => {
return (!refreshActive
          || isReading()
          || latestFollowVisualBottomIndexRef.current !== followVisualBottomIndex
          || getTerminalFollowPendingRenderBottomIndex(readFollowScrollState()) !== null
          || hasTerminalFollowPendingViewportRealign(readFollowScrollState())
          || hasTerminalFollowPendingDriftGuard(readFollowScrollState())) ? (() => {
          return;
        })() : (() => {
applyTransition(
          commitProgrammaticTerminalScrollRuntime(
            readFollowScrollState(),
            maxScrollTop,
          ),
        );
})();
});
    })() : undefined);
})();
}, [
    applyScrollState,
    applyTransition,
    containerRef,
    effectiveBufferEndIndex,
    effectiveRenderBottomIndex,
    flushPendingFollowScrollSync,
    followVisualBottomIndex,
    isReading,
    latestFollowVisualBottomIndexRef,
    layoutRowHeightPx,
    maxScrollTop,
    mirrorFixedZoomPanRef,
    previousTermGridPaddingTopPxRef,
    readFollowScrollState,
    refreshActive,
    renderBufferRevision,
    renderBufferStartIndex,
    resolveScrollTopForRenderBottomIndex,
    termGridPaddingTopPx,
    viewportClientHeightPx,
    viewportRows,
    widthModeRef,
  ]);

  useLayoutEffect(() => {
return (!refreshActive
      || isReading()
      || (widthModeRef.current === 'mirror-fixed' && mirrorFixedZoomPanRef.current.visualScale < 1)) ? (() => {
      return;
    })() : (() => {
const host = containerRef.current;
return (!host) ? (() => {
      return;
    })() : (() => {
const observedScrollTop = Math.max(0, host.scrollTop);
const domBottomScrollTop = Math.max(
      0,
      host.scrollHeight - host.clientHeight,
    );
const overscrolledBlankFrame = observedScrollTop > domBottomScrollTop + 1;
const pendingViewportRealign = hasTerminalFollowPendingViewportRealign(
      readFollowScrollState(),
    );
return (!overscrolledBlankFrame && !pendingViewportRealign) ? (() => {
      return;
    })() : (() => {
syncScrollHostToRenderBottom(followVisualBottomIndex);
})();
})();
})();
});

  useEffect(() => {
const previousScale = mirrorFixedZoomPanRef.current.previousVisualScaleRef.current;
const nextScale = mirrorFixedVisualScale;
return (widthMode === 'mirror-fixed' && previousScale < 1 && nextScale >= 1) ? (() => {
      mirrorFixedZoomPanRef.current.previousVisualScaleRef.current = nextScale;
      return;
    })() : (() => {
mirrorFixedZoomPanRef.current.previousVisualScaleRef.current = nextScale;
const previousMetrics = previousFollowViewportMetricsRef.current;
previousFollowViewportMetricsRef.current = {
      viewportRows,
      rowHeightPx: layoutRowHeightPx,
      clientHeightPx: viewportClientHeightPx,
    };
return (!refreshActive
      || isReading()
      || (widthModeRef.current === 'mirror-fixed' && mirrorFixedZoomPanRef.current.visualScale < 1)) ? (() => {
      return;
    })() : (!previousMetrics
      || (previousMetrics.viewportRows === viewportRows
        && previousMetrics.rowHeightPx === layoutRowHeightPx
        && previousMetrics.clientHeightPx === viewportClientHeightPx)) ? (() => {
      return;
    })() : (() => {
syncFollowScrollToAnchor();
})();
})();
}, [
    layoutRowHeightPx,
    mirrorFixedVisualScale,
    mirrorFixedZoomPanRef,
    previousFollowViewportMetricsRef,
    syncFollowScrollToAnchor,
    viewportClientHeightPx,
    viewportRows,
    widthMode,
    widthModeRef,
  ]);

  useEffect(() => {
const host = containerRef.current;
return (!host) ? (() => {
      return;
    })() : (() => {
((widthMode !== 'mirror-fixed'
      || mirrorFixedZoomPanRef.current.visualScale >= 1) ? (() => {
      runViewportRefreshRef.current();
    })() : undefined);
const scheduleResizeRefresh = () => {
return (resizeRafTokenRef.current !== null || resizeThrottleTimerRef.current !== null) ? (() => {
        return;
      })() : (() => {
const scheduleFrame = () => {
        resizeRafTokenRef.current = window.requestAnimationFrame(() => {
          resizeRafTokenRef.current = null;
          runViewportRefreshRef.current();
        });
      };
return (splitVisible) ? (() => {
        resizeThrottleTimerRef.current = window.setTimeout(() => {
          resizeThrottleTimerRef.current = null;
          scheduleFrame();
        }, 32);
        return;
      })() : (() => {
scheduleFrame();
})();
})();
};
const observer = new ResizeObserver(() => {
      scheduleResizeRefresh();
    });
observer.observe(host);
return () => {
      observer.disconnect();
      ((resizeThrottleTimerRef.current !== null) ? (() => {
        window.clearTimeout(resizeThrottleTimerRef.current);
        resizeThrottleTimerRef.current = null;
      })() : undefined);
      ((resizeRafTokenRef.current !== null) ? (() => {
        window.cancelAnimationFrame(resizeRafTokenRef.current);
        resizeRafTokenRef.current = null;
      })() : undefined);
    };
})();
}, [
    containerRef,
    mirrorFixedZoomPanRef,
    resizeRafTokenRef,
    resizeThrottleTimerRef,
    runViewportRefreshRef,
    splitVisible,
    widthMode,
  ]);

  useEffect(() => {
return (!refreshActive) ? (() => {
      return;
    })() : (renderGeometryRevisionRafRef.current !== null) ? (() => {
      return;
    })() : (() => {
renderGeometryRevisionRafRef.current = window.requestAnimationFrame(() => {
renderGeometryRevisionRafRef.current = null;
return (lastAppliedRenderGeometryRevisionKeyRef.current === renderGeometryRevisionKey) ? (() => {
        return;
      })() : (() => {
lastAppliedRenderGeometryRevisionKeyRef.current = renderGeometryRevisionKey;
return (!refreshActive || isReading()) ? (() => {
        return;
      })() : (() => {
syncScrollHostToRenderBottom(followVisualBottomIndex);
emitRenderDemandSignalsForCurrentFrame();
})();
})();
});
return () => {
      ((renderGeometryRevisionRafRef.current !== null) ? (() => {
        window.cancelAnimationFrame(renderGeometryRevisionRafRef.current);
        renderGeometryRevisionRafRef.current = null;
      })() : undefined);
    };
})();
}, [
    emitRenderDemandSignalsForCurrentFrame,
    followVisualBottomIndex,
    isReading,
    lastAppliedRenderGeometryRevisionKeyRef,
    refreshActive,
    renderGeometryRevisionKey,
    renderGeometryRevisionRafRef,
    syncScrollHostToRenderBottom,
  ]);

  useEffect(
    () => () => {
      cancelPendingFollowScrollSync();
      ((resizeCommitTimerRef.current) ? (() => {
        window.clearTimeout(resizeCommitTimerRef.current);
        resizeCommitTimerRef.current = null;
      })() : undefined);
    },
    [cancelPendingFollowScrollSync, resizeCommitTimerRef],
  );
}
