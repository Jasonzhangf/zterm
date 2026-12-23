// @policy-table
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useSessionRenderBufferSnapshot,
  type SessionRenderBufferStore,
} from "../lib/session-render-buffer-store";
import {
  getTerminalThemePreset,
  // renderer pure functions
  DEFAULT_ROWS,
  OVERSCAN_ROWS,
  TERMINAL_FONT_STACK,
  measureTerminalViewport,
  buildTerminalDynamicGeometry,
  buildTerminalRenderGeometryRevision,
  buildTerminalViewportDemandWithRepair,
  buildTerminalViewportDemandKey,
  alignTerminalRenderBottomToFollow,
  resolveTerminalDynamicViewportRows,
  resolveTerminalVisualRowHeightPx,
  resolveTerminalFollowAnchorEndIndex,
  reconcileTerminalViewportAfterBufferShift,
  buildTerminalMeasuredViewportState,
  hasTerminalViewportLayoutChanged,
  resolveTerminalWidthModeSignal,
  resolveTerminalResizeCommitPlan,
  hasDiscontinuousNeighbor,
  resolveCursorOverlay,
  resolveScrollTopForRenderBottomIndex as resolveScrollTopForRenderBottomIndexShared,
  resolveTerminalRenderDemandFromScroll,
  isScrollAtBottom,
  resolveFollowScrollSyncTarget,
  consumeFollowResetSignal,
  consumeViewportRefreshSignal,
  TERMINAL_DRAWER_EDGE_SWIPE_START_PX,
} from "@zterm/shared";
import {
  cancelTerminalFollowScrollRuntime,
  clearTerminalViewportLayoutDriftRuntime,
  commitProgrammaticTerminalScrollRuntime,
  flushTerminalFollowScrollRuntime,
  getTerminalFollowLastSettledScrollTop,
  getTerminalFollowPendingRenderBottomIndex,
  hasTerminalFollowPendingDriftGuard,
  hasTerminalFollowPendingViewportRealign,
  hasTerminalFollowRecentViewportLayoutChange,
  hasTerminalFollowSettledFrame,
  markTerminalFollowImmediateSyncRuntime,
  markTerminalUserScrollIntent,
  markTerminalViewportLayoutDriftRuntime,
  queueTerminalFollowScrollRuntime,
  resetTerminalFollowScrollRuntime,
  resolveTerminalScrollObservationRuntime,
} from "../lib/terminal-follow-scroll-runtime";
import { useTerminalRendererWindow } from "../lib/use-terminal-renderer-window";
import { encodeTerminalSgrMouseWheel } from "../lib/terminal-mouse-wheel-sgr";
import {
  EMPTY_RENDER_BUFFER,
  isRowInCopySelection,
  terminalRowRenderSignature,
  terminalRowToText,
} from "./terminal/terminal-view-helpers";
export { terminalRowRenderSignature } from "./terminal/terminal-view-helpers";
import { useTerminalCopyLongPress } from "./terminal/useTerminalCopyLongPress";
import { useTerminalDomInputBridge } from "./terminal/useTerminalDomInputBridge";
import { useTerminalViewportSyncEffects } from "./terminal/useTerminalViewportSyncEffects";
import type {
  SessionRenderBufferSnapshot,
  TerminalResizeHandler,
  TerminalViewportChangeHandler,
  TerminalWidthModeHandler,
  TerminalWidthMode,
} from "../lib/types";

import { VisibleRow } from "./terminal/VisibleRow";
import {
  useMirrorFixedZoomPan,
  type MirrorFixedWheelStep,
} from "./useMirrorFixedZoomPan";
import {
  decideTerminalFollowScrollGuard,
  decideTerminalMirrorFixedScaleBounds,
  decideTerminalSurfaceClickDisposition,
  decideTerminalSurfaceLayerStyle,
  TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS,
  TERMINAL_FOLLOW_SCROLL_TARGET_TABLE,
} from "./terminal-view-policy";

interface TerminalViewProps {
  sessionId: string | null;
  sessionBufferStore?: SessionRenderBufferStore | null;
  renderBufferSnapshot?: SessionRenderBufferSnapshot | null;
  active?: boolean;
  live?: boolean;
  inputResetEpoch?: number;
  followResetEpoch?: number;
  allowDomFocus?: boolean;
  domInputOffscreen?: boolean;
  onInput?: (sessionId: string, data: string) => void;
  onActivateInput?: (sessionId: string) => void;
  onResize?: TerminalResizeHandler;
  onWidthModeChange?: TerminalWidthModeHandler;
  onViewportChange?: TerminalViewportChangeHandler;
  focusNonce?: number;
  fontSize?: number;
  rowHeight?: string;
  themeId?: string;
  widthMode?: TerminalWidthMode;
  showAbsoluteLineNumbers?: boolean;
  copyModeActive?: boolean;
  copyStartRowIndex?: number | null;
  copyEndRowIndex?: number | null;
  copyPreviewRowIndex?: number | null;
  onLongPressRow?: (
    sessionId: string,
    rowIndex: number,
    clientX: number,
    clientY: number,
  ) => void;
  onCopySelectionDismiss?: () => void;
  splitVisible?: boolean;
  reserveRightEdgeSwipe?: boolean;
  projectionMode?: "terminal" | "preview-primary";
}

function TerminalViewComponent({
  sessionId,
  sessionBufferStore = null,
  renderBufferSnapshot = null,
  active = false,
  live,
  inputResetEpoch = 0,
  followResetEpoch = 0,
  allowDomFocus = true,
  domInputOffscreen = false,
  onInput,
  onActivateInput,
  onResize,
  onWidthModeChange,
  onViewportChange,
  focusNonce = 0,
  fontSize = 14,
  rowHeight = "17px",
  themeId,
  widthMode = "adaptive-phone",
  showAbsoluteLineNumbers = false,
  copyModeActive = false,
  copyStartRowIndex = null,
  copyEndRowIndex = null,
  copyPreviewRowIndex = null,
  onCopySelectionDismiss,
  onLongPressRow,
  splitVisible = false,
  reserveRightEdgeSwipe = false,
  projectionMode = "terminal",
}: TerminalViewProps) {
  const theme = getTerminalThemePreset(themeId);
  const previewProjection = projectionMode !== "terminal";
  const refreshActive = live ?? active;
  const sessionBufferSnapshot = useSessionRenderBufferSnapshot(
    sessionBufferStore,
    sessionBufferStore ? sessionId : null,
  );
  const renderBuffer =
    renderBufferSnapshot ||
    (sessionBufferStore && sessionId
      ? sessionBufferSnapshot.buffer
      : EMPTY_RENDER_BUFFER);
  const bufferLines = renderBuffer.lines || [];
  const effectiveBufferEndIndex = Math.max(
    renderBuffer.startIndex,
    Math.floor(
      renderBuffer.endIndex || renderBuffer.startIndex + bufferLines.length,
    ),
  );
  const bufferTailAnchorEndIndex = Math.max(
    renderBuffer.startIndex,
    Math.floor(renderBuffer.bufferTailEndIndex || effectiveBufferEndIndex),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastViewportRef = useRef<{ cols: number; rows: number } | null>(null);
  const lastWidthModeSignalRef = useRef<{
    mode: TerminalWidthMode;
    cols: number | null;
  } | null>(null);
  const resizeCommitTimerRef = useRef<number | null>(null);
  const lastReportedViewportRef = useRef<string>("");
  const emitRenderDemandRef = useRef<
    (nextMode: "follow" | "reading", nextRenderBottomIndex: number) => void
  >(() => {});
  const resizeThrottleTimerRef = useRef<number | null>(null);
  const resizeRafTokenRef = useRef<number | null>(null);
  const syncScrollHostToRenderBottomRef = useRef<
    (nextRenderBottomIndex: number) => void
  >(() => {});
  const flushPendingFollowScrollSyncRef = useRef<() => boolean>(() => false);
  const runViewportRefreshRef = useRef<() => void>(() => {});
  const queueFollowVisualRealignRef = useRef<
    (options?: {
      guardPendingFollowDrift?: boolean;
      renderBottomIndex?: number;
    }) => void
  >(() => {});
  const wasActiveRef = useRef(refreshActive);
  const previousRefreshActiveRef = useRef(refreshActive);
  const previousRefreshSessionIdRef = useRef<string | null>(sessionId);
  const previousSessionIdRef = useRef<string | null>(sessionId);
  const previousInputResetEpochRef = useRef(inputResetEpoch);
  const previousFollowResetEpochRef = useRef(followResetEpoch);
  const previousFollowViewportMetricsRef = useRef<{
    viewportRows: number;
    rowHeightPx: number;
    clientHeightPx: number;
  } | null>(null);
  const previousTermGridPaddingTopPxRef = useRef<number | null>(null);
  const sessionIdRef = useRef(sessionId);
  const onInputRef = useRef(onInput);
  const widthModeRef = useRef(widthMode);
  const mirrorFixedZoomPanRef = useRef<typeof mirrorFixedZoomPan>({
    scaleLayerRef: () => {},
    visualScale: 1,
    horizontalOffsetPx: 0,
    previousVisualScaleRef: { current: 1 },
    onTouchStart: () => {},
    onTouchMove: () => {},
    onTouchEnd: () => {},
  });
  const [measuredViewportRows, setMeasuredViewportRows] = useState(DEFAULT_ROWS);
  const [resolvedRowHeight, setResolvedRowHeight] = useState(rowHeight);
  const [resolvedCellWidthPx, setResolvedCellWidthPx] = useState(
    Math.max(1, fontSize * 0.62),
  );
  const [viewportClientHeightPx, setViewportClientHeightPx] = useState(0);
  const [viewportClientWidthPx, setViewportClientWidthPx] = useState(0);
  const rendererWindow = useTerminalRendererWindow({
    initialRenderBottomIndex: effectiveBufferEndIndex,
    containerRef,
    emitViewportDemandRef: emitRenderDemandRef,
    flushPendingFollowScrollSyncRef,
  });
  const {
    renderBottom: renderBottomIndex,
    reading: readingMode,
    setRenderBottom,
    resetToFollow,
    applyTransition,
    readFollowScrollState,
    isReading,
    consumeIgnoredProgrammaticScroll,
  } = rendererWindow;

  const rowHeightPx = Math.max(
    1,
    parseInt(resolvedRowHeight, 10) || parseInt(rowHeight, 10) || 17,
  );
  const layoutRowHeightPxRef = useRef(rowHeightPx);
  const mirrorFixedLogicalWidthPx = Math.max(
    0,
    Math.round((renderBuffer.cols || 0) * resolvedCellWidthPx),
  );
  const mirrorFixedScaleBounds = decideTerminalMirrorFixedScaleBounds({
    widthMode,
    viewportClientWidthPx,
    logicalWidthPx: mirrorFixedLogicalWidthPx,
  });
  const mirrorFixedAutoFitScale = mirrorFixedScaleBounds.autoFitScale;
  const mirrorFixedMinScale = mirrorFixedScaleBounds.minScale;
  const maxMirrorFixedHorizontalOffsetPx = mirrorFixedScaleBounds.maxHorizontalOffsetPx;
  sessionIdRef.current = sessionId;
  onInputRef.current = onInput;

  const onWheelStep = useCallback((step: MirrorFixedWheelStep) => {
const host = containerRef.current;
return (!host || !sessionIdRef.current) ? (() => {
      return;
    })() : (() => {
const rect = host.getBoundingClientRect();
const col = Math.max(
      1,
      Math.floor((step.clientX - rect.left) / Math.max(1, resolvedCellWidthPx * mirrorFixedAutoFitScale * mirrorFixedZoomPanRef.current.visualScale)) + 1,
    );
const row = Math.max(
      1,
      Math.floor((step.clientY - rect.top) / Math.max(1, layoutRowHeightPxRef.current)) + 1,
    );
const sequence = encodeTerminalSgrMouseWheel(step.direction, col, row);
onInputRef.current?.(sessionIdRef.current, sequence);
})();
}, [mirrorFixedAutoFitScale, resolvedCellWidthPx]);

  const mirrorFixedZoomPan = useMirrorFixedZoomPan({
    widthMode,
    copyModeActive,
    hostRef: containerRef,
    previewProjection,
    reserveRightEdgeSwipe,
    rightEdgeReservePx: 0,
    drawerEdgeSwipeStartPx: TERMINAL_DRAWER_EDGE_SWIPE_START_PX,
    sessionId,
    minScale: mirrorFixedMinScale,
    maxHorizontalOffsetPx: maxMirrorFixedHorizontalOffsetPx,
    onVerticalScrollIntent: () => {
      markUserScrollIntentRuntime(300);
    },
    onWheelStep,
  });
  widthModeRef.current = widthMode;
  mirrorFixedZoomPanRef.current = mirrorFixedZoomPan;
  const mirrorFixedVisualScale = widthMode === "mirror-fixed"
    ? mirrorFixedAutoFitScale * mirrorFixedZoomPan.visualScale
    : 1;

  // mirror-fixed pinch 只缩放 canvas：viewportRows 必须按视觉行高同步扩大，
  // 但 DOM 行高与 grid padding 保持物理值，避免 canvas 被二次缩放后滚到底黑屏。
  const visualScale = widthMode === "mirror-fixed" ? mirrorFixedVisualScale : 1;
  const clientHeightPx = Math.max(
    0,
    viewportClientHeightPx || containerRef.current?.clientHeight || 0,
  );
  const viewportRows = resolveTerminalDynamicViewportRows({
    physicalRowHeightPx: rowHeightPx,
    visualScale,
    clientHeightPx,
    measuredViewportRows,
    minViewportRows: DEFAULT_ROWS,
  });
  const layoutRowHeightPx = resolveTerminalVisualRowHeightPx(
    rowHeightPx,
    visualScale,
  );
  layoutRowHeightPxRef.current = layoutRowHeightPx;

  const followDemandAnchorEndIndex = resolveTerminalFollowAnchorEndIndex({
    bufferStartIndex: renderBuffer.startIndex,
    bufferLines,
    effectiveBufferEndIndex,
    bufferTailEndIndex: bufferTailAnchorEndIndex,
    cursorRowIndex: renderBuffer.cursor?.rowIndex,
    cursorVisible: renderBuffer.cursor?.visible,
    viewportRows,
  });
  const dynamicGeometry = useMemo(
    () =>
      buildTerminalDynamicGeometry({
        bufferStartIndex: renderBuffer.startIndex,
        effectiveBufferEndIndex,
        bufferLines,
        gapRanges: renderBuffer.gapRanges,
        physicalRowHeightPx: rowHeightPx,
        visualScale,
        renderRowHeightPx:
          widthMode === "mirror-fixed" && mirrorFixedVisualScale > 1
            ? layoutRowHeightPx
            : rowHeightPx,
        clientHeightPx,
        measuredViewportRows,
        minViewportRows: DEFAULT_ROWS,
        renderBottomIndex,
        followDemandAnchorEndIndex,
        readingMode,
        overscanRows: OVERSCAN_ROWS,
      }),
    [
      bufferLines,
      bufferLines.length,
      clientHeightPx,
      effectiveBufferEndIndex,
      followDemandAnchorEndIndex,
      measuredViewportRows,
      readingMode,
      renderBuffer.gapRanges,
      renderBuffer.revision,
      renderBuffer.startIndex,
      renderBottomIndex,
      rowHeightPx,
      visualScale,
    ],
  );
  const {
    frame: renderFrame,
    renderRows,
    scrollRowHeightPx,
    termGridPaddingTopPx,
    termGridPaddingBottomPx,
  } = dynamicGeometry;
  const {
    dataRowCount,
    minimumRenderBottomIndex,
    followVisualBottomIndex,
    maximumRenderBottomIndex,
    totalRows,
    maxScrollTop,
    effectiveRenderBottomIndex,
  } = renderFrame;
  const latestFollowVisualBottomIndexRef = useRef(followVisualBottomIndex);
  latestFollowVisualBottomIndexRef.current = followVisualBottomIndex;
  const renderRowsWithSignatures = useMemo(
    () => renderRows.map((renderRow) => ({
      ...renderRow,
      renderSignature: terminalRowRenderSignature(renderRow.row),
    })),
    [renderRows],
  );
  const {
    cancelCopyLongPress,
    startCopyLongPress,
    handleCopyLongPressMove,
    startCopyLongPressTouch,
    handleCopyLongPressTouchMove,
    handleCopyRowPointerUp,
    suppressNativeCopyMenu,
  } = useTerminalCopyLongPress({
    sessionId,
    copyModeActive,
    copyStartRowIndex,
    copyEndRowIndex,
    copyPreviewRowIndex,
    onLongPressRow,
    onCopySelectionDismiss,
  });
  const renderGeometryRevision = useMemo(
    () =>
      buildTerminalRenderGeometryRevision({
        revision: renderBuffer.revision,
        startIndex: renderBuffer.startIndex,
        effectiveBufferEndIndex,
        followVisualBottomIndex,
        viewportRows,
        rowHeightPx,
        scrollRowHeightPx,
        clientHeightPx,
        renderRowsLength: renderRows.length,
        termGridPaddingTopPx,
        termGridPaddingBottomPx,
      }),
    [
      effectiveBufferEndIndex,
      followVisualBottomIndex,
      renderBuffer.revision,
      renderBuffer.startIndex,
      renderRows.length,
      rowHeightPx,
      scrollRowHeightPx,
      clientHeightPx,
      termGridPaddingBottomPx,
      termGridPaddingTopPx,
      viewportRows,
    ],
  );
  const renderGeometryRevisionKey = useMemo(
    () => `${sessionId || ""}:${renderGeometryRevision}`,
    [renderGeometryRevision, sessionId],
  );
  const lastAppliedRenderGeometryRevisionKeyRef = useRef<string>("");
  const renderGeometryRevisionRafRef = useRef<number | null>(null);

  const focusTerminal = useCallback(() => {
return (!allowDomFocus) ? (() => {
      return;
    })() : (() => {
const input = inputRef.current;
return (!input) ? (() => {
      return;
    })() : (() => {
input.disabled = false;
input.readOnly = false;
input.focus({ preventScroll: true });
const end = input.value.length;
input.setSelectionRange(end, end);
})();
})();
}, [allowDomFocus]);
  const focusTerminalRef = useRef(focusTerminal);
  const cursorKeysAppRef = useRef(renderBuffer.cursorKeysApp);
  focusTerminalRef.current = focusTerminal;
  cursorKeysAppRef.current = renderBuffer.cursorKeysApp;

  const resolveScrollTopForRenderBottomIndex = useCallback(
    (nextRenderBottomIndex: number) => {
      return resolveScrollTopForRenderBottomIndexShared({
        nextRenderBottomIndex,
        totalRows,
        viewportRows,
        bufferStartIndex: renderBuffer.startIndex,
        rowHeightPx: scrollRowHeightPx,
        maxScrollTop,
      });
    },
    [
      maxScrollTop,
      renderBuffer.startIndex,
      scrollRowHeightPx,
      totalRows,
      viewportRows,
    ],
  );

  const resolveRenderDemandFromScroll = useCallback(
    (nextScrollTop: number, host?: HTMLDivElement | null) => {
      const scrollHost = host ?? containerRef.current;
      const clampedScrollTop = Math.max(
        0,
        Math.min(maxScrollTop, nextScrollTop),
      );
      const observedScrollTop = scrollHost
        ? scrollHost.scrollTop
        : clampedScrollTop;
      return resolveTerminalRenderDemandFromScroll({
        nextScrollTop,
        maxScrollTop,
        rowHeightPx: scrollRowHeightPx,
        dataRowCount,
        viewportRows,
        effectiveBufferEndIndex,
        minimumRenderBottomIndex,
        bufferTailAnchorEndIndex,
        bufferStartIndex: renderBuffer.startIndex,
        followVisualBottomIndex,
        observedScrollTop,
        isAtBottom: isScrollAtBottom(
          scrollHost,
          observedScrollTop,
          maxScrollTop,
        ),
        resolveScrollTopForRenderBottomIndex,
      });
    },
    [
      renderBuffer.startIndex,
      dataRowCount,
      effectiveBufferEndIndex,
      followVisualBottomIndex,
      maxScrollTop,
      minimumRenderBottomIndex,
      resolveScrollTopForRenderBottomIndex,
      scrollRowHeightPx,
      viewportRows,
    ],
  );

  const markFollowViewportRealignOnLayoutDrift = useCallback(
    (viewportLayoutChanged: boolean) => {
      applyTransition(
        markTerminalViewportLayoutDriftRuntime(readFollowScrollState(), {
          readingMode: isReading(),
          viewportLayoutChanged,
          viewportClientHeightPx,
        }),
      );
    },
    [applyTransition, isReading, readFollowScrollState, viewportClientHeightPx],
  );

  const commitMeasuredViewportState = useCallback(
    (
      nextViewport: ReturnType<typeof measureTerminalViewport>,
      nextClientHeight: number,
    ) => {
      const nextState = buildTerminalMeasuredViewportState(
        nextViewport,
        nextClientHeight,
      );
      const nextClientWidth = Math.max(
        0,
        Math.round(containerRef.current?.clientWidth || 0),
      );
      setViewportClientWidthPx((current) =>
        current === nextClientWidth ? current : nextClientWidth,
      );
      setViewportClientHeightPx((current) =>
        current === nextState.viewportClientHeightPx
          ? current
          : nextState.viewportClientHeightPx,
      );
      setResolvedRowHeight((current) =>
        current === nextState.resolvedRowHeight
          ? current
          : nextState.resolvedRowHeight,
      );
      setResolvedCellWidthPx((current) =>
        current === nextState.resolvedCellWidthPx
          ? current
          : nextState.resolvedCellWidthPx,
      );
      setMeasuredViewportRows((current) =>
        current === nextState.viewportRows ? current : nextState.viewportRows,
      );
    },
    [],
  );

  const emitWidthModeSignalIfNeeded = useCallback(
    (nextViewport: ReturnType<typeof measureTerminalViewport>) => {
const nextSignal = resolveTerminalWidthModeSignal({
        refreshActive,
        sessionId,
        hasWidthModeHandler: Boolean(onWidthModeChange),
        widthMode,
        nextViewport,
        previousWidthSignal: lastWidthModeSignalRef.current,
      });
return (!nextSignal) ? (() => {
        return;
      })() : (() => {
lastWidthModeSignalRef.current = nextSignal;
onWidthModeChange?.(sessionId!, nextSignal.mode, nextSignal.cols);
})();
},
    [onWidthModeChange, refreshActive, sessionId, widthMode],
  );

  const scheduleViewportResizeCommit = useCallback(
    (
      nextViewport: ReturnType<typeof measureTerminalViewport>,
      previousViewport: { cols: number; rows: number } | null,
    ) => {
const plan = resolveTerminalResizeCommitPlan({
        sessionId,
        widthMode,
        previousViewport,
        nextViewport,
      });
return (plan.action === "skip") ? (() => {
        return;
      })() : (() => {
((resizeCommitTimerRef.current) ? (() => {
        window.clearTimeout(resizeCommitTimerRef.current);
      })() : undefined);
return (plan.action === "store-only") ? (() => {
        lastViewportRef.current = plan.viewport;
        return;
      })() : (() => {
resizeCommitTimerRef.current = window.setTimeout(() => {
        lastViewportRef.current = plan.viewport;
        onResize?.(sessionId!, plan.viewport.cols, plan.viewport.rows);
        resizeCommitTimerRef.current = null;
      }, 60);
})();
})();
},
    [onResize, sessionId, widthMode],
  );

  // CSS zoom 改变行的布局高度；缩放变化后必须在 paint 前同步 renderer 可见行数。
  // 只改 viewportRows，不改 tmux/daemon geometry——这是 renderer projection，
  // 不是 terminal resize。
  useLayoutEffect(() => {
return (widthMode !== "mirror-fixed" || !refreshActive || !sessionId) ? (() => {
      return;
    })() : (() => {
const host = containerRef.current;
return (!host || host.clientHeight <= 0) ? (() => {
      return;
    })() : (() => {
const resolvedRowHeightPx = Math.max(
      1,
      parseInt(resolvedRowHeight, 10) || parseInt(rowHeight, 10) || 17,
    );
const nextRows = Math.max(
      DEFAULT_ROWS,
      Math.ceil(host.clientHeight / resolvedRowHeightPx),
    );
setMeasuredViewportRows((current) =>
      current === nextRows ? current : nextRows,
    );
})();
})();
}, [
    rowHeight,
    resolvedRowHeight,
    refreshActive,
    layoutRowHeightPx,
    sessionId,
    widthMode,
  ]);

  const syncViewport = useCallback(() => {
const host = containerRef.current;
return (!host || !refreshActive || !sessionId) ? (() => {
      return;
    })() : (() => {
const nextViewport = measureTerminalViewport(host, fontSize, rowHeight);
const nextClientHeight = Math.max(0, Math.round(host.clientHeight || 0));
markFollowViewportRealignOnLayoutDrift(
      hasTerminalViewportLayoutChanged({
        nextViewport,
        nextClientHeight,
        viewportRows,
        viewportClientHeightPx,
      }),
    );
commitMeasuredViewportState(nextViewport, nextClientHeight);
const previousViewport = lastViewportRef.current;
(((host.clientWidth || 0) >= 180) ? (() => {
      emitWidthModeSignalIfNeeded(nextViewport);
    })() : undefined);
scheduleViewportResizeCommit(nextViewport, previousViewport);
})();
}, [
    commitMeasuredViewportState,
    emitWidthModeSignalIfNeeded,
    fontSize,
    layoutRowHeightPx,
    markFollowViewportRealignOnLayoutDrift,
    refreshActive,
    rowHeight,
    scheduleViewportResizeCommit,
    sessionId,
    viewportClientHeightPx,
    viewportRows,
  ]);

  const emitRenderDemand = useCallback(
    (
      nextMode: "follow" | "reading",
      nextRenderBottomIndex: number,
      options?: {
        viewportEndIndex?: number;
      },
    ) => {
return (!refreshActive || !sessionId || !onViewportChange) ? (() => {
        return;
      })() : (() => {
const demand = buildTerminalViewportDemandWithRepair({
        nextMode,
        nextRenderBottomIndex,
        viewportRows,
        bufferStartIndex: renderBuffer.startIndex,
        bufferEndIndex: renderBuffer.endIndex,
        gapRanges: renderBuffer.gapRanges,
        followDemandAnchorEndIndex,
        viewportEndIndexOverride: options?.viewportEndIndex,
      });
const missingRanges = (demand as { missingRanges?: unknown }).missingRanges;
const repairFreshnessKey = Array.isArray(missingRanges) && missingRanges.length > 0
        ? `:fresh:${renderBuffer.revision}:${renderBuffer.daemonHeadRevision}:${renderBuffer.startIndex}:${renderBuffer.endIndex}`
        : "";
const key = `${buildTerminalViewportDemandKey(demand)}${repairFreshnessKey}`;
return (lastReportedViewportRef.current === key) ? (() => {
        return;
      })() : (() => {
lastReportedViewportRef.current = key;
onViewportChange(sessionId, demand);
})();
})();
},
    [
      followDemandAnchorEndIndex,
      onViewportChange,
      refreshActive,
      renderBuffer.endIndex,
      renderBuffer.gapRanges,
      renderBuffer.daemonHeadRevision,
      renderBuffer.revision,
      renderBuffer.startIndex,
      sessionId,
      viewportRows,
    ],
  );
  emitRenderDemandRef.current = emitRenderDemand;

  const applyScrollState = useCallback(
    (nextScrollTop: number, host?: HTMLDivElement | null) => {
      const { nextMode, nextRenderBottomIndex } = resolveRenderDemandFromScroll(
        nextScrollTop,
        host,
      );
      const scrollHost = host ?? containerRef.current;
      const observedScrollTop = scrollHost
        ? Math.max(0, scrollHost.scrollTop)
        : Math.max(0, nextScrollTop);
      const upwardAwayFromSettledBottom =
        observedScrollTop < getTerminalFollowLastSettledScrollTop(
          readFollowScrollState(),
        ) - 1;
      applyTransition(
        resolveTerminalScrollObservationRuntime(readFollowScrollState(), {
          nextMode,
          nextRenderBottomIndex,
          observedScrollTop,
          now: Date.now(),
          upwardAwayFromSettledBottom,
        }),
      );
    },
    [applyTransition, readFollowScrollState, resolveRenderDemandFromScroll],
  );

  const resolveFollowScrollTarget = useCallback(
    (host: HTMLDivElement, nextRenderBottomIndex: number) =>
      TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS.run(TERMINAL_FOLLOW_SCROLL_TARGET_TABLE, {
        hasHost: true,
        widthMode: widthModeRef.current,
        mirrorFixedVisualScale,
        domScrollHeight: host.scrollHeight,
        domClientHeight: host.clientHeight,
        logicalScrollTop: resolveFollowScrollSyncTarget(host, nextRenderBottomIndex, resolveScrollTopForRenderBottomIndex),
      }).resolvedScrollTop,
    [mirrorFixedVisualScale, resolveScrollTopForRenderBottomIndex],
  );

  const syncScrollHostToRenderBottom = useCallback(
    (nextRenderBottomIndex: number) => {
      const host = containerRef.current;
      const plan = TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS.run(TERMINAL_FOLLOW_SCROLL_TARGET_TABLE, {
        hasHost: Boolean(host),
        widthMode: widthModeRef.current,
        mirrorFixedVisualScale,
        domScrollHeight: host?.scrollHeight ?? 0,
        domClientHeight: host?.clientHeight ?? 0,
        logicalScrollTop: host ? resolveFollowScrollSyncTarget(host, nextRenderBottomIndex, resolveScrollTopForRenderBottomIndex) : 0,
      });
      applyTransition(
        plan.targetMode === "cancel-no-host"
          ? cancelTerminalFollowScrollRuntime(readFollowScrollState())
          : commitProgrammaticTerminalScrollRuntime(readFollowScrollState(), plan.resolvedScrollTop),
      );
    },
    [applyTransition, mirrorFixedVisualScale, readFollowScrollState, resolveScrollTopForRenderBottomIndex],
  );
  syncScrollHostToRenderBottomRef.current = syncScrollHostToRenderBottom;

  const queueFollowScrollSync = useCallback(
    (
      nextRenderBottomIndex: number,
      options?: {
        guardPendingFollowDrift?: boolean;
      },
    ) => {
      applyTransition(
        queueTerminalFollowScrollRuntime(readFollowScrollState(), {
          renderBottomIndex: nextRenderBottomIndex,
          minimumRenderBottomIndex,
          guardPendingFollowDrift: options?.guardPendingFollowDrift,
        }),
      );
    },
    [applyTransition, minimumRenderBottomIndex, readFollowScrollState],
  );

  const cancelPendingFollowScrollSync = useCallback(() => {
    applyTransition(
      cancelTerminalFollowScrollRuntime(readFollowScrollState()),
    );
  }, [applyTransition, readFollowScrollState]);

  const queueFollowVisualRealign = useCallback(
    (options?: {
      guardPendingFollowDrift?: boolean;
      renderBottomIndex?: number;
    }) => {
      queueFollowScrollSync(
        options?.renderBottomIndex ?? followVisualBottomIndex,
        {
          guardPendingFollowDrift: options?.guardPendingFollowDrift,
        },
      );
    },
    [followVisualBottomIndex, queueFollowScrollSync],
  );
  queueFollowVisualRealignRef.current = queueFollowVisualRealign;

  const flushPendingFollowScrollSync = useCallback(() => {
    const transition = flushTerminalFollowScrollRuntime(
      readFollowScrollState(),
      {
        refreshActive,
        readingMode: isReading(),
        followVisualBottomIndex,
        resolveScrollTop: (nextRenderBottomIndex) => {
const host = containerRef.current;
return (!host) ? (() => {
            return resolveScrollTopForRenderBottomIndex(nextRenderBottomIndex);
          })() : (() => {
return resolveFollowScrollTarget(host, nextRenderBottomIndex);
})();
},
      },
    );
    applyTransition(transition);
    return transition.effects.some((effect) => effect.type === "set-scroll-top");
  }, [
    applyTransition,
    followVisualBottomIndex,
    refreshActive,
    isReading,
    readFollowScrollState,
    resolveFollowScrollTarget,
  ]);
  flushPendingFollowScrollSyncRef.current = flushPendingFollowScrollSync;

  const markUserScrollIntentRuntime = useCallback(
    (durationMs: number) => {
      applyTransition(markTerminalUserScrollIntent(
        readFollowScrollState(),
        Date.now(),
        durationMs,
      ));
    },
    [applyTransition, readFollowScrollState],
  );

  const syncFollowScrollToAnchor = useCallback(() => {
return (!refreshActive || isReading()) ? (() => {
      return false;
    })() : (() => {
syncScrollHostToRenderBottom(followVisualBottomIndex);
return true;
})();
}, [followVisualBottomIndex, isReading, refreshActive, syncScrollHostToRenderBottom]);

  const handleFollowModeScrollGuards = useCallback(
    (host: HTMLDivElement) => {
const state = readFollowScrollState();
const reading = isReading();
return (reading) ? (() => {
        return decideTerminalFollowScrollGuard({
          isReadingMode: true,
          hasRecentLayoutChange: false,
          hasPendingDriftGuard: false,
          pendingBottomTarget: null,
          hasPendingViewportRealign: false,
          hostScrollTop: host.scrollTop,
          lastSettledScrollTop: 0,
          consumeIgnoredProgrammaticScroll: () => false,
          isStillAtBottom: true,
        }).handled;
      })() : (() => {
const observedScrollTop = Math.max(0, host.scrollTop);
const guardDecision = decideTerminalFollowScrollGuard({
        isReadingMode: false,
        hasRecentLayoutChange: hasTerminalFollowRecentViewportLayoutChange(state),
        hasPendingDriftGuard: hasTerminalFollowPendingDriftGuard(state),
        pendingBottomTarget: getTerminalFollowPendingRenderBottomIndex(state),
        hasPendingViewportRealign: hasTerminalFollowPendingViewportRealign(state),
        hostScrollTop: host.scrollTop,
        lastSettledScrollTop: getTerminalFollowLastSettledScrollTop(state),
        consumeIgnoredProgrammaticScroll: () => consumeIgnoredProgrammaticScroll(host.scrollTop),
        isStillAtBottom: isScrollAtBottom(host, observedScrollTop, maxScrollTop),
      });
__policyT1: __policySw1: {
const __policyDisc1 = (guardDecision.action);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ("clear-layout-drift-and-realign");
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
applyTransition(clearTerminalViewportLayoutDriftRuntime(state));
queueFollowVisualRealign({ guardPendingFollowDrift: true });
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ("realign-pending-drift-target");
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
queueFollowVisualRealign({
            renderBottomIndex: guardDecision.pendingBottomTarget ?? undefined,
            guardPendingFollowDrift: true,
          });
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ("realign-pending-viewport-drift");
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ("realign-non-upward-off-bottom");
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
queueFollowVisualRealign({ guardPendingFollowDrift: true });
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ("cancel-broken-drift-guard");
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
cancelPendingFollowScrollSync();
break __policyT1;
}
__policyActive1 = __policyActive1 || true;
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
break __policyT1;
}
}
return guardDecision.handled;
})();
},
    [
      applyTransition,
      cancelPendingFollowScrollSync,
      consumeIgnoredProgrammaticScroll,
      isReading,
      maxScrollTop,
      queueFollowVisualRealign,
      readFollowScrollState,
    ],
  );

  const resetFollowViewportReport = useCallback(() => {
    lastReportedViewportRef.current = "";
  }, []);

  const scheduleFollowScrollRealign = useCallback(
    (
      nextRenderBottomIndex: number,
      options?: {
        guardPendingFollowDrift?: boolean;
        queueScrollSync?: boolean;
        immediateScrollSync?: boolean;
      },
    ) => {
((options?.immediateScrollSync) ? (() => {
        applyTransition(
          markTerminalFollowImmediateSyncRuntime(readFollowScrollState()),
        );
      })() : undefined);
return (options?.queueScrollSync === false) ? (() => {
        return;
      })() : (() => {
queueFollowVisualRealign({
        renderBottomIndex: nextRenderBottomIndex,
        guardPendingFollowDrift: options?.guardPendingFollowDrift,
      });
})();
},
    [applyTransition, queueFollowVisualRealign, readFollowScrollState],
  );

  const emitFollowViewportDemand = useCallback(
    (nextRenderBottomIndex: number) => {
      emitRenderDemand("follow", nextRenderBottomIndex);
    },
    [emitRenderDemand],
  );

  const alignRenderBottomToFollow = useCallback(
    (options?: {
      resetReportedViewport?: boolean;
      guardPendingFollowDrift?: boolean;
      queueScrollSync?: boolean;
      immediateScrollSync?: boolean;
    }) => {
      return alignTerminalRenderBottomToFollow({
        followVisualBottomIndex,
        resetReportedViewport: options?.resetReportedViewport,
        guardPendingFollowDrift: options?.guardPendingFollowDrift,
        queueScrollSync: options?.queueScrollSync,
        immediateScrollSync: options?.immediateScrollSync,
        resetFollowViewportReport,
        resetToFollow,
        scheduleFollowScrollRealign,
        emitFollowViewportDemand,
      });
    },
    [
      emitFollowViewportDemand,
      followVisualBottomIndex,
      resetFollowViewportReport,
      scheduleFollowScrollRealign,
      resetToFollow,
    ],
  );

  const emitCurrentRenderDemand = useCallback(() => {
    const nextMode: "follow" | "reading" = isReading()
      ? "reading"
      : "follow";
    emitRenderDemand(
      nextMode,
      nextMode === "follow"
        ? followVisualBottomIndex
        : effectiveRenderBottomIndex,
    );
  }, [effectiveRenderBottomIndex, emitRenderDemand, followVisualBottomIndex, isReading]);

  const emitReadingRenderDemand = useCallback(
    (nextRenderBottomIndex?: number) => {
      emitRenderDemand(
        "reading",
        nextRenderBottomIndex ?? effectiveRenderBottomIndex,
      );
    },
    [effectiveRenderBottomIndex, emitRenderDemand],
  );

  const reconcileViewportAfterBufferShift = useCallback(() => {
    reconcileTerminalViewportAfterBufferShift({
      refreshActive,
      readingMode: isReading(),
      hasSettledFollowFrame: hasTerminalFollowSettledFrame(readFollowScrollState()),
      effectiveRenderBottomIndex,
      followVisualBottomIndex,
      minimumRenderBottomIndex,
      maximumRenderBottomIndex,
      maxScrollTop,
      alignRenderBottomToFollow,
      setRenderBottom,
      emitReadingRenderDemand,
    });
  }, [
    alignRenderBottomToFollow,
    effectiveRenderBottomIndex,
    emitReadingRenderDemand,
    followVisualBottomIndex,
    maxScrollTop,
    maximumRenderBottomIndex,
    minimumRenderBottomIndex,
    isReading,
    readFollowScrollState,
    refreshActive,
    setRenderBottom,
  ]);

  const emitRenderDemandSignalsForCurrentFrame = useCallback(() => {
    emitCurrentRenderDemand();
  }, [emitCurrentRenderDemand]);

  const runViewportRefresh = useCallback(() => {
    syncViewport();
  }, [syncViewport]);
  runViewportRefreshRef.current = runViewportRefresh;

  const consumeFollowResetTrigger = useCallback(
    () =>
      consumeFollowResetSignal({
        refreshActive,
        wasActiveRef,
        previousInputResetEpochRef,
        previousFollowResetEpochRef,
        inputResetEpoch,
        followResetEpoch,
      }),
    [followResetEpoch, inputResetEpoch, refreshActive],
  );

  const consumeViewportRefreshTrigger = useCallback(
    () =>
      consumeViewportRefreshSignal({
        refreshActive,
        previousRefreshActiveRef,
        previousRefreshSessionIdRef,
        sessionId,
      }),
    [refreshActive, sessionId],
  );

  useLayoutEffect(() => {
return (previousSessionIdRef.current === sessionId) ? (() => {
      return;
    })() : (() => {
previousSessionIdRef.current = sessionId;
applyTransition(resetTerminalFollowScrollRuntime(
      readFollowScrollState(),
      {
        followVisualBottomIndex,
        minimumRenderBottomIndex,
        immediate: true,
      },
    ));
lastReportedViewportRef.current = "";
lastWidthModeSignalRef.current = null;
previousRefreshSessionIdRef.current = sessionId;
previousInputResetEpochRef.current = inputResetEpoch;
previousFollowResetEpochRef.current = followResetEpoch;
previousTermGridPaddingTopPxRef.current = null;
})();
}, [
    applyTransition,
    followResetEpoch,
    followVisualBottomIndex,
    inputResetEpoch,
    minimumRenderBottomIndex,
    readFollowScrollState,
    sessionId,
  ]);

  useLayoutEffect(() => {
return (!consumeFollowResetTrigger()) ? (() => {
      return;
    })() : (() => {
lastWidthModeSignalRef.current = null;
runViewportRefreshRef.current();
alignRenderBottomToFollow({
      resetReportedViewport: true,
      immediateScrollSync: true,
    });
const rafId = window.requestAnimationFrame(() => {
      runViewportRefreshRef.current();
      alignRenderBottomToFollow({
        resetReportedViewport: false,
        immediateScrollSync: true,
      });
    });
return () => window.cancelAnimationFrame(rafId);
})();
}, [alignRenderBottomToFollow, consumeFollowResetTrigger]);

  useEffect(() => {
return (!active || !onWidthModeChange || !sessionId) ? (() => {
      lastWidthModeSignalRef.current = null;
      return;
    })() : (() => {
runViewportRefreshRef.current();
})();
}, [active, onWidthModeChange, sessionId, widthMode]);

  useEffect(() => {
return (!consumeViewportRefreshTrigger()) ? (() => {
      return;
    })() : (() => {
runViewportRefresh();
})();
}, [consumeViewportRefreshTrigger, runViewportRefresh]);

  useTerminalViewportSyncEffects({
    containerRef,
    sessionId,
    copyModeActive,
    refreshActive,
    splitVisible,
    widthMode,
    widthModeRef,
    mirrorFixedVisualScale: mirrorFixedZoomPan.visualScale,
    mirrorFixedZoomPanRef,
    renderBufferGapRanges: renderBuffer.gapRanges,
    bufferLines,
    renderBufferStartIndex: renderBuffer.startIndex,
    renderBufferRevision: renderBuffer.revision,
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
  });

  useTerminalDomInputBridge({
    inputRef,
    active,
    allowDomFocus,
    domInputOffscreen,
    focusNonce,
    sessionIdRef,
    onInputRef,
    focusTerminal,
    focusTerminalRef,
    cursorKeysAppRef,
  });

  const surfaceLayerStyle = decideTerminalSurfaceLayerStyle({
    widthMode,
    copyModeActive,
    visualScaleValue: mirrorFixedVisualScale,
    horizontalShiftPx: mirrorFixedZoomPan.horizontalOffsetPx,
  });

  return (
    <div
      ref={containerRef}
      className="wterm"
      data-terminal-session-id={sessionId || undefined}
      data-testid={sessionId ? `terminal-view-${sessionId}` : undefined}
      data-active={active ? "true" : "false"}
      data-has-oninput={onInput ? "true" : "false"}
      data-has-onresize={onResize ? "true" : "false"}
      data-width-mode={widthMode}
      data-projection-mode={projectionMode}
      data-copy-mode={copyModeActive ? "true" : undefined}
      onClick={() => {
const clickAction = decideTerminalSurfaceClickDisposition({
          sessionId,
          previewProjection,
          allowDomFocus,
        });
return (clickAction === "ignore-missing-session" || clickAction === "ignore-preview-projection" || !sessionId) ? (() => {
          return;
        })() : (() => {
alignRenderBottomToFollow({
          resetReportedViewport: true,
          immediateScrollSync: true,
        });
return (clickAction === "align-follow-and-focus-dom") ? (() => {
          focusTerminal();
          return;
        })() : (() => {
onActivateInput?.(sessionId);
})();
})();
}}
      onContextMenu={suppressNativeCopyMenu}
      onScroll={(event) => {
const host = event.currentTarget as HTMLDivElement;
return (handleFollowModeScrollGuards(host)) ? (() => {
          return;
        })() : (() => {
applyScrollState(host.scrollTop, host);
})();
}}
      onTouchMove={mirrorFixedZoomPan.onTouchMove}
      onTouchStart={mirrorFixedZoomPan.onTouchStart}
      onTouchEnd={mirrorFixedZoomPan.onTouchEnd}
      onTouchCancel={mirrorFixedZoomPan.onTouchEnd}
      onWheel={() => {
        markUserScrollIntentRuntime(250);
      }}
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        height: "100%",
        position: "relative",
        backgroundColor: theme.background,
        overflowY: "auto",
        overflowX: "hidden",
        scrollbarWidth: "none",
        overscrollBehavior: "contain",
        touchAction: surfaceLayerStyle.touchAction,
        userSelect: copyModeActive ? "none" : undefined,
        WebkitUserSelect: copyModeActive ? "none" : undefined,
        padding: "0",
        borderRadius: "0",
        boxShadow: "none",
        ["--term-font-family" as string]: TERMINAL_FONT_STACK,
        ["--term-font-size" as string]: `${fontSize}px`,
        ["--term-row-height" as string]: resolvedRowHeight || rowHeight,
        fontFamily: TERMINAL_FONT_STACK,
        fontSize: `${fontSize}px`,
        WebkitTextSizeAdjust: previewProjection ? "none" : undefined,
        textSizeAdjust: previewProjection ? "none" : undefined,
      }}
    >
      <div
        className="term-render-scale-layer"
        ref={mirrorFixedZoomPan.scaleLayerRef}
        style={{
          zoom: surfaceLayerStyle.zoomCssValue,
          willChange: surfaceLayerStyle.zoomWillChange,
        }}
      >
        <div
          className="term-grid"
          data-cursor-source="cursor-metadata"
          data-horizontal-offset-px={
            widthMode === "mirror-fixed"
              ? String(mirrorFixedZoomPan.horizontalOffsetPx)
              : undefined
          }
          onContextMenu={suppressNativeCopyMenu}
          style={{
            // CSS zoom scales the whole grid, while the scroll host keeps its
            // native scrollTop. Virtual blank rows live inside the zoom layer,
            // so padding stays physical and gets scaled by zoom together with
            // the rows; dividing it back here made history land in blank px.
            paddingTop: `${termGridPaddingTopPx}px`,
            paddingBottom: `${termGridPaddingBottomPx}px`,
            minWidth:
              widthMode === "mirror-fixed"
                ? `${Math.max(
                    1,
                    Math.round((renderBuffer.cols || 0) * resolvedCellWidthPx),
                  )}px`
                : undefined,
            transform: surfaceLayerStyle.gridTransform,
            willChange: surfaceLayerStyle.gridWillChange,
          }}
      >
        {renderRowsWithSignatures.map(({ absoluteIndex, row, isGap, renderSignature }, rowIndex) =>
            (() => {
            const cursorOverlay = resolveCursorOverlay({
              row,
              cursor: renderBuffer.cursor,
              absoluteIndex,
            });
            return (
              <VisibleRow
                key={`row-${absoluteIndex}`}
                absoluteIndex={absoluteIndex}
                renderSignature={renderSignature}
                row={row}
                rowIndex={rowIndex}
                rowHeight={resolvedRowHeight || rowHeight}
                cellWidthPx={resolvedCellWidthPx}
                isGap={isGap}
                theme={theme}
                cursorColumn={cursorOverlay.cursorColumn}
                showAbsoluteLineNumbers={showAbsoluteLineNumbers}
                discontinuousLineNumber={
                  isGap || hasDiscontinuousNeighbor(renderRows, rowIndex)
                }
                rowHighlightStyle={
                  absoluteIndex === copyPreviewRowIndex ||
                  isRowInCopySelection(
                    absoluteIndex,
                    copyStartRowIndex,
                    copyEndRowIndex,
                  )
                    ? {
                        backgroundColor: "rgba(83, 139, 255, 0.18)",
                        outline: "1px solid rgba(83, 139, 255, 0.34)",
                        outlineOffset: "-1px",
                      }
                    : undefined
                }
                copyModeActive={copyModeActive}
                plainText={terminalRowToText(row)}
                onPointerDown={
                  copyModeActive
                    ? (event) => startCopyLongPress(event, absoluteIndex)
                    : undefined
                }
                onTouchStart={
                  copyModeActive
                    ? (event) => startCopyLongPressTouch(event, absoluteIndex)
                    : undefined
                }
                onPointerMove={
                  copyModeActive ? handleCopyLongPressMove : undefined
                }
                onTouchMove={
                  copyModeActive ? handleCopyLongPressTouchMove : undefined
                }
                onPointerUp={copyModeActive ? handleCopyRowPointerUp : undefined}
                onTouchEnd={copyModeActive ? handleCopyRowPointerUp : undefined}
                onPointerCancel={
                  copyModeActive ? cancelCopyLongPress : undefined
                }
                onTouchCancel={copyModeActive ? cancelCopyLongPress : undefined}
              />
            );
          })(),
          )}
      </div>
      {!previewProjection ? (
        <textarea
          ref={inputRef}
          data-wterm-input="true"
          data-terminal-input-session-id={sessionId || undefined}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          enterKeyHint="done"
          inputMode="text"
          spellCheck={false}
          aria-hidden={domInputOffscreen ? "true" : undefined}
          style={{
            position: "absolute",
            left: "-9999px",
            top: 0,
            opacity: 0,
            width: "1px",
            height: "1px",
            border: "0",
            padding: 0,
            resize: "none",
            background: "transparent",
            color: "transparent",
            caretColor: "transparent",
          }}
        />
      ) : null}
      </div>
      <style>{`@keyframes zterm-history-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}.wterm::-webkit-scrollbar{display:none;width:0;height:0}.wterm[data-copy-mode="true"],.wterm[data-copy-mode="true"] [data-terminal-row="true"]{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;}`}</style>
    </div>
  );
}
export const TerminalView = memo(TerminalViewComponent);
TerminalView.displayName = "TerminalView";
