// @policy-table
import type { TerminalWidthMode } from '../../connection/bridge-settings';

export interface TerminalMeasuredViewport {
  cols: number;
  rows: number;
  resolvedRowHeight: string;
  resolvedCellWidthPx: number;
}

export interface TerminalMeasuredViewportState {
  viewportClientHeightPx: number;
  resolvedRowHeight: string;
  resolvedCellWidthPx: number;
  viewportRows: number;
}

export interface TerminalWidthModeSignalState {
  mode: TerminalWidthMode;
  cols: number | null;
}

export function buildTerminalMeasuredViewportState(
  nextViewport: TerminalMeasuredViewport,
  nextClientHeight: number,
): TerminalMeasuredViewportState {
  return {
    viewportClientHeightPx: nextClientHeight,
    resolvedRowHeight: nextViewport.resolvedRowHeight,
    resolvedCellWidthPx: nextViewport.resolvedCellWidthPx,
    viewportRows: nextViewport.rows,
  };
}

export function hasTerminalViewportLayoutChanged(options: {
  nextViewport: TerminalMeasuredViewport;
  nextClientHeight: number;
  viewportRows: number;
  viewportClientHeightPx: number;
}) {
  return options.nextViewport.rows !== options.viewportRows
    || options.nextClientHeight !== options.viewportClientHeightPx;
}

export const MIN_ADAPTIVE_PHONE_COLS = 40;

export function resolveTerminalWidthModeSignal(options: {
  refreshActive: boolean;
  sessionId: string | null;
  hasWidthModeHandler: boolean;
  widthMode: TerminalWidthMode;
  nextViewport: TerminalMeasuredViewport;
  previousWidthSignal: TerminalWidthModeSignalState | null;
}) {
return (!options.refreshActive || !options.sessionId || !options.hasWidthModeHandler) ? (() => {
    return null;
  })() : (() => {
let cols: number | null = null;
for (let __policyOnce1 = (options.widthMode === 'adaptive-phone') ? 1 : 0; __policyOnce1-- > 0;) {
    const measuredCols = options.nextViewport.cols;
    for (let __policyOnce1 = (!Number.isFinite(measuredCols) || measuredCols < 20) ? 1 : 0; __policyOnce1-- > 0;) {
      return null;
    }
    cols = Math.max(MIN_ADAPTIVE_PHONE_COLS, Math.floor(measuredCols));
  }
return (options.previousWidthSignal
    && options.previousWidthSignal.mode === options.widthMode
    && options.previousWidthSignal.cols === cols) ? (() => {
    return null;
  })() : (() => {
return {
    mode: options.widthMode,
    cols,
  } satisfies TerminalWidthModeSignalState;
})();
})();
}

export function resolveTerminalResizeCommitPlan(options: {
  sessionId: string | null;
  widthMode: TerminalWidthMode;
  previousViewport: { cols: number; rows: number } | null;
  nextViewport: TerminalMeasuredViewport;
}) {
return (!options.sessionId) ? (() => {
    return { action: 'skip' as const };
  })() : (() => {
const nextViewportSize = {
    cols: options.nextViewport.cols,
    rows: options.nextViewport.rows,
  };
return (options.previousViewport
    && options.previousViewport.cols === nextViewportSize.cols
    && options.previousViewport.rows === nextViewportSize.rows) ? (() => {
    return { action: 'skip' as const };
  })() : (options.widthMode === 'mirror-fixed') ? (() => {
    return {
      action: 'store-only' as const,
      viewport: nextViewportSize,
    };
  })() : (options.previousViewport
    && options.previousViewport.cols === nextViewportSize.cols
    && options.previousViewport.rows !== nextViewportSize.rows) ? (() => {
    return {
      action: 'store-only' as const,
      viewport: nextViewportSize,
    };
  })() : (() => {
return {
    action: 'emit-resize' as const,
    viewport: nextViewportSize,
  };
})();
})();
}
