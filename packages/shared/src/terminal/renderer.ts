// @policy-table
// Shared terminal renderer helpers — pure functions, no React/page/context/plugin deps
// Extracted from TerminalView.tsx to keep renderer truth in a single shared module.

import type { TerminalCell } from '../connection/types';
import type { TerminalThemePreset } from './theme';
import {
  buildBlockBackground,
  isBlockShadeCodePoint,
  isSolidBlockBackground,
  normalizeTerminalCell,
  resolveDimmedTerminalForeground,
  resolveTerminalCellColors,
} from './cell-render';

// ─── Constants ──────────────────────────────────────────────

export const DEFAULT_ROWS = 24;

export const FLAG_BOLD = 0x01;
export const FLAG_DIM = 0x02;
export const FLAG_ITALIC = 0x04;
export const FLAG_UNDERLINE = 0x08;
export const FLAG_INVISIBLE = 0x40;
export const FLAG_STRIKETHROUGH = 0x80;

export const NORMAL_CURSOR_KEYS = {
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
} as const;

export const APP_CURSOR_KEYS = {
  ArrowUp: '\x1bOA',
  ArrowDown: '\x1bOB',
  ArrowRight: '\x1bOC',
  ArrowLeft: '\x1bOD',
} as const;

export const TERMINAL_FONT_STACK = [
  '"Sarasa Mono SC"',
  '"Sarasa Term SC"',
  '"Noto Sans Mono CJK SC"',
  '"SF Mono"',
  '"Monaco"',
  '"Roboto Mono"',
  '"Menlo"',
  '"Consolas"',
  'ui-monospace',
  'monospace',
].join(', ');

export const OVERSCAN_ROWS = 4;
export const TERMINAL_DRAWER_EDGE_SWIPE_START_PX = 64;
export const TAB_SWIPE_LOCK_THRESHOLD_PX = 18;
export const TAB_SWIPE_TRIGGER_THRESHOLD_PX = 72;

// ─── Cell style ─────────────────────────────────────────────

export function terminalCellStyle(
  inputCell: TerminalCell,
  rowHeight: string,
  cellWidthPx: number,
  theme: TerminalThemePreset,
  cursorActive = false,
) {
const cell = normalizeTerminalCell(inputCell);
const colors = resolveTerminalCellColors(cell, theme, { cursorActive });
const renderedForeground = (cell.flags & FLAG_DIM)
    ? resolveDimmedTerminalForeground(colors.fg, colors.bg, theme.background)
    : colors.fg;
const safeCellWidthPx = Math.max(1, Number.isFinite(cellWidthPx) ? cellWidthPx : 1);
const style: Record<string, string> = {
    display: 'inline-block',
    height: rowHeight,
    lineHeight: rowHeight,
    verticalAlign: 'top',
    overflow: 'hidden',
    whiteSpace: 'pre',
    width: cell.width === 2 ? `${safeCellWidthPx * 2}px` : cell.width === 0 ? '0px' : `${safeCellWidthPx}px`,
    letterSpacing: '0',
    fontKerning: 'none',
    fontVariantLigatures: 'none',
    fontFeatureSettings: '"liga" 0, "calt" 0',
    textRendering: 'optimizeSpeed',
    boxSizing: 'border-box',
  };
return (cell.width === 0) ? (() => {
    return style;
  })() : (() => {
((isBlockShadeCodePoint(cell.char)) ? (() => {
    const blockBackground = buildBlockBackground(cell.char, colors.fg, colors.bg, theme.background);
    style.background = blockBackground;
    style.backgroundColor = isSolidBlockBackground(blockBackground) ? blockBackground : colors.bg;
    style.color = 'transparent';
  })() : (() => {
    style.color = renderedForeground;
    style.background = colors.bg;
    style.backgroundColor = colors.bg;
  })());
((cell.flags & FLAG_BOLD) ? (() => { style.fontWeight = '700'; })() : undefined);
((cell.flags & FLAG_ITALIC) ? (() => { style.fontStyle = 'italic'; })() : undefined);
((cell.flags & FLAG_INVISIBLE) ? (() => { style.visibility = 'hidden'; })() : undefined);
const decorations: string[] = [];
((cell.flags & FLAG_UNDERLINE) ? (() => { decorations.push('underline'); })() : undefined);
((cell.flags & FLAG_STRIKETHROUGH) ? (() => { decorations.push('line-through'); })() : undefined);
((decorations.length > 0) ? (() => {
    style.textDecoration = decorations.join(' ');
  })() : undefined);
return style;
})();
}

// ─── Viewport measurement ───────────────────────────────────

export function measureTerminalViewport(
  host: HTMLDivElement,
  fontSize: number,
  rowHeight: string,
) {
return (typeof document === 'undefined') ? (() => {
    return {
      cols: 80,
      rows: DEFAULT_ROWS,
      resolvedRowHeight: rowHeight,
      resolvedCellWidthPx: Math.max(1, fontSize * 0.62),
    };
  })() : (() => {
const rawPreviewScale = typeof host.closest === 'function'
    ? Number(host.closest('[data-preview-scale]')?.getAttribute('data-preview-scale'))
    : NaN;
const hostScale = Number.isFinite(rawPreviewScale) && rawPreviewScale > 0.05 && rawPreviewScale < 1
    ? rawPreviewScale
    : 1;
const measureProbeRect = (text: string) => {
    const probe = document.createElement('span');
    probe.textContent = text;
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.whiteSpace = 'pre';
    probe.style.fontFamily = TERMINAL_FONT_STACK;
    probe.style.fontSize = `${fontSize}px`;
    probe.style.lineHeight = rowHeight;
    host.appendChild(probe);
    const rect = probe.getBoundingClientRect();
    probe.remove();
    return {
      width: rect.width / hostScale,
      height: rect.height / hostScale,
    };
  };
const latinRect = measureProbeRect('W');
const cjkRect = measureProbeRect('你');
const hostWidthPx = Math.max(1, Math.floor(host.clientWidth || 0));
const fallbackCellWidthPx = Math.max(1, fontSize * 0.62);
const resolveMeasuredGlyphWidth = (widthPx: number, fallbackPx: number) => {
return (!Number.isFinite(widthPx) || widthPx <= 0) ? (() => {
      return fallbackPx;
    })() : (widthPx >= hostWidthPx * 0.25) ? (() => {
      return fallbackPx;
    })() : (() => {
return widthPx;
})();
};
const latinWidthPx = resolveMeasuredGlyphWidth(latinRect.width, fallbackCellWidthPx);
const cjkHalfWidthPx = Math.max(
    1,
    resolveMeasuredGlyphWidth(cjkRect.width, latinWidthPx * 2) / 2,
  );
const cellWidthPx = Math.max(latinWidthPx, cjkHalfWidthPx);
const measuredRowHeight = Math.max(1, Math.ceil(latinRect.height || parseInt(rowHeight, 10) || 17));
return {
    cols: Math.max(1, Math.floor(host.clientWidth / cellWidthPx)),
    rows: Math.max(1, Math.floor(host.clientHeight / measuredRowHeight)),
    resolvedRowHeight: `${measuredRowHeight}px`,
    resolvedCellWidthPx: cellWidthPx,
  };
})();
}

// ─── Gap detection ──────────────────────────────────────────

// ─── Scroll helpers ─────────────────────────────────────────

export function resolveDomBottomScrollTop(host: HTMLDivElement, targetScrollTop: number) {
  const safeTargetScrollTop = Math.max(0, targetScrollTop);
  const domBottomScrollTop = Math.max(0, host.scrollHeight - host.clientHeight);
  return Math.min(domBottomScrollTop, safeTargetScrollTop);
}

export function isScrollAtBottom(host: HTMLDivElement | null, scrollTop: number, localBottomScrollTop: number) {
const safeScrollTop = Math.max(0, scrollTop);
const safeLocalBottomScrollTop = Math.max(0, localBottomScrollTop);
return (!host) ? (() => { return safeScrollTop >= safeLocalBottomScrollTop - 1; })() : (() => {
const domScrollHeight = host.scrollHeight;
const domClientHeight = host.clientHeight;
const domScrollable = Number.isFinite(domScrollHeight)
    && Number.isFinite(domClientHeight)
    && domScrollHeight > domClientHeight + 1;
return (!domScrollable) ? (() => { return safeScrollTop >= safeLocalBottomScrollTop - 1; })() : (() => {
const domBottomDistance = Math.max(0, (domScrollHeight - domClientHeight) - safeScrollTop);
return domBottomDistance <= 1 || safeScrollTop >= safeLocalBottomScrollTop - 1;
})();
})();
}

export function resolveFollowScrollSyncTarget(
  host: HTMLDivElement,
  nextRenderBottomIndex: number,
  resolveScrollTopForRenderBottomIndex: (nextRenderBottomIndex: number) => number,
) {
  return resolveDomBottomScrollTop(
    host,
    Math.max(0, resolveScrollTopForRenderBottomIndex(nextRenderBottomIndex)),
  );
}

export function commitProgrammaticTerminalScroll(
  host: HTMLDivElement,
  nextTarget: number,
  options: {
    ignoredProgrammaticScrollTopRef: { current: number | null };
    suppressProgrammaticScrollRef: { current: boolean };
    lastSettledScrollTopRef: { current: number };
    hasSettledFollowFrameRef: { current: boolean };
  },
) {
  options.ignoredProgrammaticScrollTopRef.current = nextTarget;
  options.suppressProgrammaticScrollRef.current = true;
  ((Math.abs(host.scrollTop - nextTarget) > 1) ? (() => {
    host.scrollTop = nextTarget;
  })() : undefined);
  options.suppressProgrammaticScrollRef.current = false;
  options.lastSettledScrollTopRef.current = nextTarget;
  options.hasSettledFollowFrameRef.current = true;
}

export function shouldQueueFollowRealignFromObservedScroll(
  host: HTMLDivElement,
  options: {
    lastSettledScrollTopRef: { current: number };
    maxScrollTop: number;
  },
) {
  const observedScrollTop = Math.max(0, host.scrollTop);
  const upwardAwayFromSettledBottom = observedScrollTop < options.lastSettledScrollTopRef.current - 1;
  const stillAtBottom = isScrollAtBottom(host, observedScrollTop, options.maxScrollTop);
  return !upwardAwayFromSettledBottom && !stillAtBottom;
}

export function markUserScrollIntent(userScrollIntentDeadlineRef: { current: number }, durationMs = 250) {
  userScrollIntentDeadlineRef.current = Date.now() + Math.max(16, durationMs);
}

export function hasRecentUserScrollIntent(userScrollIntentDeadlineRef: { current: number }) {
  return userScrollIntentDeadlineRef.current > Date.now();
}

// ─── Guard helpers ──────────────────────────────────────────

export function handleRecentViewportLayoutScrollGuard(options: {
  recentViewportLayoutChangeRef: { current: boolean };
  clearRecentViewportLayoutChange: () => void;
  queueFollowVisualRealign: (options?: { guardPendingFollowDrift?: boolean; renderBottomIndex?: number }) => void;
}) {
return (!options.recentViewportLayoutChangeRef.current) ? (() => { return false; })() : (() => {
options.clearRecentViewportLayoutChange();
options.queueFollowVisualRealign({ guardPendingFollowDrift: true });
return true;
})();
}

export function handlePendingFollowScrollGuard(
  host: HTMLDivElement,
  options: {
    pendingFollowScrollSyncRef: { current: boolean };
    pendingFollowRenderBottomIndexRef: { current: number | null };
    pendingFollowViewportRealignRef: { current: boolean };
    lastSettledScrollTopRef: { current: number };
    queueFollowVisualRealign: (options?: { guardPendingFollowDrift?: boolean; renderBottomIndex?: number }) => void;
    cancelPendingFollowScrollSync: () => void;
  },
) {
return (options.pendingFollowScrollSyncRef.current && options.pendingFollowRenderBottomIndexRef.current !== null) ? (() => {
    options.queueFollowVisualRealign({
      renderBottomIndex: options.pendingFollowRenderBottomIndexRef.current,
      guardPendingFollowDrift: true,
    });
    return true;
  })() : (options.pendingFollowViewportRealignRef.current) ? (() => {
    options.queueFollowVisualRealign({ guardPendingFollowDrift: true });
    return true;
  })() : (!options.pendingFollowScrollSyncRef.current) ? (() => { return false; })() : (() => {
const scrollTopUnchanged = Math.abs(host.scrollTop - options.lastSettledScrollTopRef.current) <= 1;
return (scrollTopUnchanged) ? (() => { return true; })() : (() => {
options.cancelPendingFollowScrollSync();
return false;
})();
})();
}

export function handleIgnoredProgrammaticScrollGuard(
  host: HTMLDivElement,
  options: {
    ignoredProgrammaticScrollTopRef: { current: number | null };
    lastSettledScrollTopRef: { current: number };
  },
) {
const ignoredTarget = options.ignoredProgrammaticScrollTopRef.current;
return (ignoredTarget === null) ? (() => { return false; })() : (() => {
options.ignoredProgrammaticScrollTopRef.current = null;
return (Math.abs(host.scrollTop - ignoredTarget) <= 1) ? (() => {
    options.lastSettledScrollTopRef.current = host.scrollTop;
    return true;
  })() : (() => {
return false;
})();
})();
}

// ─── Signal helpers ─────────────────────────────────────────

export function consumeFollowResetSignal(options: {
  refreshActive: boolean;
  wasActiveRef: { current: boolean };
  previousInputResetEpochRef: { current: number };
  previousFollowResetEpochRef: { current: number };
  inputResetEpoch: number;
  followResetEpoch: number;
}) {
const becameActive = options.refreshActive && !options.wasActiveRef.current;
options.wasActiveRef.current = options.refreshActive;
const inputResetChanged = options.previousInputResetEpochRef.current !== options.inputResetEpoch;
const followResetChanged = options.previousFollowResetEpochRef.current !== options.followResetEpoch;
options.previousInputResetEpochRef.current = options.inputResetEpoch;
options.previousFollowResetEpochRef.current = options.followResetEpoch;
return (!options.refreshActive) ? (() => { return false; })() : (() => {
return becameActive || inputResetChanged || followResetChanged;
})();
}

export function consumeViewportRefreshSignal(options: {
  refreshActive: boolean;
  previousRefreshActiveRef: { current: boolean };
  previousRefreshSessionIdRef: { current: string | null };
  sessionId: string | null;
}) {
const becameActive = options.refreshActive && !options.previousRefreshActiveRef.current;
const sessionChanged = options.previousRefreshSessionIdRef.current !== options.sessionId;
options.previousRefreshActiveRef.current = options.refreshActive;
options.previousRefreshSessionIdRef.current = options.sessionId;
return (!options.refreshActive) ? (() => { return false; })() : (() => {
return becameActive || sessionChanged;
})();
}

export function applySessionSwitchRenderReset(options: {
  sessionId: string | null;
  previousSessionIdRef: { current: string | null };
  followVisualBottomIndex: number;
  setReadingMode: (next: boolean) => void;
  setRenderBottom: (next: number) => void;
  pendingImmediateFollowScrollSyncRef: { current: boolean };
  lastReportedViewportRef: { current: string };
  previousRefreshSessionIdRef: { current: string | null };
  previousInputResetEpochRef: { current: number };
  previousFollowResetEpochRef: { current: number };
  inputResetEpoch: number;
  followResetEpoch: number;
}) {
return (options.previousSessionIdRef.current === options.sessionId) ? (() => { return false; })() : (() => {
options.previousSessionIdRef.current = options.sessionId;
options.setReadingMode(false);
options.setRenderBottom(options.followVisualBottomIndex);
options.pendingImmediateFollowScrollSyncRef.current = true;
options.lastReportedViewportRef.current = '';
options.previousRefreshSessionIdRef.current = options.sessionId;
options.previousInputResetEpochRef.current = options.inputResetEpoch;
options.previousFollowResetEpochRef.current = options.followResetEpoch;
return true;
})();
}

// ─── Keyboard input ─────────────────────────────────────────

export function resolveTerminalCtrlChord(event: KeyboardEvent) {
return (event.altKey || event.metaKey) ? (() => { return null; })() : (!event.ctrlKey || event.key.length !== 1) ? (() => { return null; })() : (event.key === ' ') ? (() => { return '\x00'; })() : (() => {
const code = event.key.toUpperCase().charCodeAt(0);
return (code < 64 || code > 95) ? (() => { return null; })() : (() => {
return String.fromCharCode(code - 64);
})();
})();
}

function resolveModifiedPrintableKeyboardInput(event: KeyboardEvent) {
return (event.ctrlKey && event.altKey && event.key.length === 1) ? (() => {
    return `\x1b${event.key}`;
  })() : (event.altKey && !event.ctrlKey && !event.metaKey && event.key.length === 1) ? (() => {
    return `\x1b${event.key}`;
  })() : (() => {
return null;
})();
}

export const TERMINAL_SPECIAL_KEY_SEQUENCE_TABLE: Readonly<Record<string, string>> = {
  Enter: '\r',
  Backspace: '\x7f',
  Tab: '\t',
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
  Delete: '\x1b[3~',
  Insert: '\x1b[2~',
  Escape: '\x1b',
};

const COMPOSITION_FLUSH_INPUT_TYPES = new Set([
  'insertReplacementText',
  'insertFromComposition',
  'insertCompositionText',
]);

export function resolveTerminalKeyboardInput(
  event: KeyboardEvent,
  cursorKeysApp: boolean,
) {
const modifiedPrintable = resolveModifiedPrintableKeyboardInput(event);
return (modifiedPrintable) ? (() => {
    return modifiedPrintable;
  })() : (() => {
const arrows = cursorKeysApp ? APP_CURSOR_KEYS : NORMAL_CURSOR_KEYS;
return (Object.prototype.hasOwnProperty.call(arrows, event.key)) ? (() => {
    return arrows[event.key as keyof typeof arrows];
  })() : (event.key === 'Enter' && event.shiftKey) ? (() => {
    return '\n';
  })() : (() => {
return Object.prototype.hasOwnProperty.call(TERMINAL_SPECIAL_KEY_SEQUENCE_TABLE, event.key)
    ? TERMINAL_SPECIAL_KEY_SEQUENCE_TABLE[event.key]!
    : null;
})();
})();
}

export function isMobileImeEnterBeforeInput(inputType: string, data: string | null): boolean {
return (inputType === 'insertLineBreak' || inputType === 'insertParagraph') ? (() => { return true; })() : (() => {
return inputType === 'insertText' && data !== null && /^[\r\n]+$/.test(data);
})();
}

export function createTerminalDomInputController({
  input,
  sessionIdRef,
  onInputRef,
  focusTerminalRef,
  cursorKeysAppRef,
  normalizeCommittedText,
}: {
  input: HTMLTextAreaElement;
  sessionIdRef: { current: string | null };
  onInputRef: { current: ((sessionId: string, data: string) => void) | undefined };
  focusTerminalRef: { current: () => void };
  cursorKeysAppRef: { current: boolean };
  normalizeCommittedText: (text: string) => string;
}) {
  let composing = false;
  let compositionStartSessionId: string | null = null;
  let flushTimer: number | null = null;
  let flushRetryTimer: number | null = null;

  const sendTerminalInput = (value: string) => {
const currentSessionId = sessionIdRef.current;
return (!currentSessionId) ? (() => { return; })() : (() => {
onInputRef.current?.(currentSessionId, value);
})();
};

  const clearScheduledFlush = () => {
    ((flushTimer !== null) ? (() => { window.clearTimeout(flushTimer); flushTimer = null; })() : undefined);
    ((flushRetryTimer !== null) ? (() => { window.clearTimeout(flushRetryTimer); flushRetryTimer = null; })() : undefined);
  };

  const commitTextToSession = (targetSessionId: string | null) => {
return (!targetSessionId || !input.value) ? (() => { return; })() : (() => {
const normalized = normalizeCommittedText(input.value).replace(/\n/g, '\r');
onInputRef.current?.(targetSessionId, normalized);
input.value = '';
focusTerminalRef.current();
})();
};

  const flushDomInputValue = () => {
    ((!composing) ? (() => { commitTextToSession(compositionStartSessionId ?? sessionIdRef.current); })() : undefined);
  };

  const scheduleFlushDomInputValue = () => {
    clearScheduledFlush();
    flushTimer = window.setTimeout(() => { flushTimer = null; flushDomInputValue(); }, 0);
  };

  const sendImmediateTerminalInput = (value: string) => {
    sendTerminalInput(value);
    input.value = '';
    clearScheduledFlush();
  };

  const handleCompositionStart = () => {
    composing = true;
    compositionStartSessionId = sessionIdRef.current;
    input.value = '';
  };

  const handleCompositionEnd = (event: CompositionEvent) => {
    composing = false;
    const targetSessionId = compositionStartSessionId ?? sessionIdRef.current;
    compositionStartSessionId = null;
    ((event.data && !input.value) ? (() => { input.value = event.data; })() : undefined);
    commitTextToSession(targetSessionId);
  };

  const handleBeforeInput = (event: InputEvent) => {
return (isMobileImeEnterBeforeInput(event.inputType, event.data)) ? (() => {
      event.preventDefault();
      sendImmediateTerminalInput('\r');
      return;
    })() : (() => {
((COMPOSITION_FLUSH_INPUT_TYPES.has(event.inputType)) ? (() => {
      scheduleFlushDomInputValue();
    })() : undefined);
})();
};

  const handleInput = () => {
    ((!composing) ? (() => { flushDomInputValue(); })() : undefined);
  };
  // FIX: flush synchronously
  const handleChange = () => { flushDomInputValue(); };



  const handleKeyDown = (event: KeyboardEvent) => {
return (event.metaKey) ? (() => { return; })() : (() => {
const ctrlChord = resolveTerminalCtrlChord(event);
return (ctrlChord) ? (() => { event.preventDefault(); sendTerminalInput(ctrlChord); return; })() : (() => {
const keyboardInput = resolveTerminalKeyboardInput(event, cursorKeysAppRef.current);
return (!keyboardInput) ? (() => { return; })() : (() => {
event.preventDefault();
sendImmediateTerminalInput(keyboardInput);
})();
})();
})();
};

  return {
    clearScheduledFlush,
    handleCompositionStart,
    handleCompositionEnd,
    handleBeforeInput,
    handleInput,
    handleChange,
    handleKeyDown,
  };
}
