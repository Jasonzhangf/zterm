import { resolveTerminalBufferUpdateKind, resolveTerminalCacheTrimBounds, resolveUnclampedDesiredLocalWindow } from './terminal-buffer-window-table';
import type {
  SessionBufferState,
  TerminalBufferPayload,
  TerminalCell,
  TerminalGapRange,
  TerminalIndexedLine,
  CompactIndexedLine,
  WireIndexedLine,
} from './types';

const EMPTY_ROW: TerminalCell[] = [];

const COMPACT_DEFAULT_FG = 256;
const COMPACT_DEFAULT_BG = 256;
const COMPACT_DEFAULT_FLAGS = 0;

export function isCompactLine(line: WireIndexedLine): line is CompactIndexedLine {
  return typeof (line as CompactIndexedLine).t === 'string';
}

/**
 * Read the absolute line index from either compact or legacy wire lines without
 * expanding compact lines into TerminalCell[].
 */
export function wireLineIndex(line: WireIndexedLine): number | null {
  if (!line || typeof line !== 'object') return null;
  if (isCompactLine(line)) {
    const raw = line.i;
    return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : Number.NaN;
  }
  const legacy = line as TerminalIndexedLine;
  return Number.isFinite(legacy.index) ? Math.max(0, Math.floor(legacy.index)) : null;
}

/**
 * Sorted absolute indexes for a wire line batch. Metadata owners use this instead
 * of normalizeWireLines so compact lines stay compact until buffer apply.
 */
export function normalizeWireLineIndexes(lines: readonly WireIndexedLine[]): number[] {
  const indexes: number[] = [];
  for (const line of lines) {
    const index = wireLineIndex(line);
    if (index !== null) indexes.push(index);
  }
  return indexes.sort((left, right) => left - right);
}

/**
 * Expand a CompactIndexedLine back to TerminalCell[] for client consumption.
 * Cells are allocated exactly once; wide-character continuation cells inherit
 * the primary cell style so sparse spans never split a glyph.
 */
export function expandCompactLine(
  line: CompactIndexedLine,
  cols: number,
): TerminalCell[] {
  const spanLookup = new Map<number, [number, number, number, number, number]>();
  if (line.s) {
    for (const span of line.s) {
      for (let c = span[0]; c < span[1]; c++) spanLookup.set(c, span);
    }
  }

  const chars = new Int32Array(cols).fill(32);
  const widths = new Uint8Array(cols).fill(1);
  const lineWidths = Array.isArray(line.w) ? line.w : [];
  let col = 0;
  let index = 0;
  for (const char of line.t) {
    if (col >= cols) break;
    const w = lineWidths[index] === 2 ? 2 : 1;
    chars[col] = char.codePointAt(0) || 32;
    widths[col] = w;
    if (w === 2 && col + 1 < cols) {
      chars[col + 1] = 32;
      widths[col + 1] = 0;
    }
    col += w;
    index += 1;
  }

  const cells = new Array<TerminalCell>(cols);
  for (let c = 0; c < cols; c++) {
    const style = spanLookup.get(widths[c] === 0 ? c - 1 : c);
    cells[c] = {
      char: chars[c]!,
      fg: style?.[2] ?? COMPACT_DEFAULT_FG,
      bg: style?.[3] ?? COMPACT_DEFAULT_BG,
      flags: style?.[4] ?? COMPACT_DEFAULT_FLAGS,
      width: widths[c]!,
    };
  }
  return cells;
}

export function normalizeWireLines(lines: WireIndexedLine[], cols: number): TerminalIndexedLine[] {
  const result: TerminalIndexedLine[] = [];
  for (const line of lines) if ((isCompactLine(line))) {
      const index = Math.max(0, Math.floor(line.i));
      const cells = expandCompactLine(line, cols);
      result.push({ index, cells });
    }
    else {
      const legacy = line as TerminalIndexedLine;
            if ((legacy && Number.isFinite(legacy.index))) result.push({
          index: Math.max(0, Math.floor(legacy.index)),
          cells: legacy.cells || EMPTY_ROW,
        });
    }
  return result.sort((left, right) => left.index - right.index);
}

function cloneGapRanges(gapRanges: TerminalGapRange[]) {
  return gapRanges.map((range) => ({ ...range }));
}

function textLineToCells(line: string): TerminalCell[] {
  return Array.from(line).map((char) => ({
    char: char.codePointAt(0) || 32,
    fg: 256,
    bg: 256,
    flags: 0,
    width: 1,
  }));
}

export function cellsToLine(cells: TerminalCell[]) {
  let line = '';
  __policyT1: for (const cell of cells) {
    if ((cell.width === 0)) continue __policyT1;
    line += cell.char >= 32 ? String.fromCodePoint(cell.char) : ' ';
  }
  return line.replace(/\s+$/u, '');
}

export function normalizeBufferLines(lines: Array<TerminalCell[] | string>, cacheLines: number) {
const normalized = lines.map((line) => (Array.isArray(line)) ? (line) : (textLineToCells(typeof line === 'string' ? line : String(line ?? ''))));
return (normalized.length <= cacheLines) ? (normalized) : (normalized.slice(normalized.length - cacheLines));
}

function rowsEqual(left: TerminalCell[], right: TerminalCell[]) {
if ((left.length !== right.length)) return false;
for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if ((!a || !b)) return false;
    if ((a.char !== b.char || a.fg !== b.fg || a.bg !== b.bg || a.flags !== b.flags || a.width !== b.width)) return false;
  }
return true;
}

export function replayBufferSyncHistory(options: {
  history: Array<{ type: string; payload: TerminalBufferPayload }>;
  rows: number;
  cols: number;
  cacheLines: number;
}): SessionBufferState {
  let buffer = createSessionBufferState({
    cacheLines: options.cacheLines,
    lines: [],
    rows: options.rows,
    cols: options.cols,
  });

  __policyT2: for (const item of options.history) {
    if ((item.type !== 'buffer-sync')) continue __policyT2;
    const nextRevision = Math.max(0, Math.floor(item.payload.revision || 0));
        if ((nextRevision < Math.max(0, Math.floor(buffer.revision || 0)))) buffer = createSessionBufferState({
        cacheLines: options.cacheLines,
        lines: [],
        rows: item.payload.rows || buffer.rows || options.rows,
        cols: item.payload.cols || buffer.cols || options.cols,
        cursorKeysApp: item.payload.cursorKeysApp,
        revision: 0,
      });
    buffer = applyBufferSyncToSessionBuffer(buffer, item.payload, options.cacheLines);
  }

  return buffer;
}

function isGapIndex(gapRanges: TerminalGapRange[], absoluteIndex: number) {
  for (const range of gapRanges) if ((absoluteIndex >= range.startIndex && absoluteIndex < range.endIndex)) return true;
  return false;
}

function collectGapRanges(rows: Array<TerminalCell[] | undefined>, startIndex: number) {
  const gapRanges: TerminalGapRange[] = [];
  let gapStartOffset: number | null = null;

  __policyT3: for (let offset = 0; offset < rows.length; offset += 1) {
    if ((rows[offset] === undefined)) {
            if ((gapStartOffset === null)) gapStartOffset = offset;
      continue __policyT3;
    }

        if ((gapStartOffset !== null)) {
      gapRanges.push({
        startIndex: startIndex + gapStartOffset,
        endIndex: startIndex + offset,
      });
      gapStartOffset = null;
    }
  }

    if ((gapStartOffset !== null)) gapRanges.push({
      startIndex: startIndex + gapStartOffset,
      endIndex: startIndex + rows.length,
    });

  return gapRanges;
}

function trimToCache(
  startIndex: number,
  lines: TerminalCell[][],
  gapRanges: TerminalGapRange[],
  cacheLines: number,
  options?: {
    preferredStartIndex?: number;
    preferredEndIndex?: number;
  },
) {
const safeStartIndex = Math.max(0, Math.floor(startIndex));
const safeCacheLines = Math.max(1, Math.floor(cacheLines || 1));
if ((lines.length <= safeCacheLines)) return {
      startIndex: safeStartIndex,
      lines,
      gapRanges: cloneGapRanges(gapRanges),
    };
const safeEndIndex = safeStartIndex + lines.length;
const { startIndex: nextStartIndex, endIndex: nextEndIndex } = resolveTerminalCacheTrimBounds({
    safeStartIndex,
    safeEndIndex,
    safeCacheLines,
    preferredStartIndex: options?.preferredStartIndex,
    preferredEndIndex: options?.preferredEndIndex,
  });
const sliceStart = Math.max(0, nextStartIndex - safeStartIndex);
const sliceEnd = Math.max(sliceStart, Math.min(lines.length, sliceStart + safeCacheLines));
const nextGapRanges = gapRanges
    .map((range) => ({
      startIndex: Math.max(nextStartIndex, range.startIndex),
      endIndex: Math.min(nextEndIndex, range.endIndex),
    }))
    .filter((range) => range.endIndex > range.startIndex);
return {
    startIndex: nextStartIndex,
    lines: lines.slice(sliceStart, sliceEnd),
    gapRanges: nextGapRanges,
  };
}

function buildSessionBufferState(options: {
  lines: TerminalCell[][];
  gapRanges: TerminalGapRange[];
  startIndex: number;
  preferredStartIndex?: number;
  preferredEndIndex?: number;
  bufferHeadStartIndex: number;
  bufferTailEndIndex: number;
  cols: number;
  rows: number;
  cursorKeysApp: boolean;
  cursor?: import('./types').TerminalCursorState | null;
  revision: number;
  cacheLines: number;
  updateKind: SessionBufferState['updateKind'];
}): SessionBufferState {
  const trimmed = trimToCache(
    options.startIndex,
    options.lines,
    options.gapRanges,
    options.cacheLines,
    {
      preferredStartIndex: options.preferredStartIndex,
      preferredEndIndex: options.preferredEndIndex,
    },
  );
  const endIndex = trimmed.startIndex + trimmed.lines.length;

  return {
    lines: trimmed.lines,
    gapRanges: trimmed.gapRanges,
    startIndex: trimmed.startIndex,
    endIndex,
    bufferHeadStartIndex: Math.max(0, Math.min(trimmed.startIndex, Math.floor(options.bufferHeadStartIndex))),
    bufferTailEndIndex: Math.max(0, Math.floor(options.bufferTailEndIndex)),
    cols: Math.max(1, Math.floor(options.cols || 80)),
    rows: Math.max(1, Math.floor(options.rows || 24)),
    cursorKeysApp: Boolean(options.cursorKeysApp),
    cursor: options.cursor ?? null,
    updateKind: options.updateKind,
    revision: Math.max(0, Math.floor(options.revision || 0)),
  };
}

export function createSessionBufferState(options: {
  lines?: Array<TerminalCell[] | string>;
  startIndex?: number;
  endIndex?: number;
  bufferHeadStartIndex?: number;
  bufferTailEndIndex?: number;
  cols?: number;
  rows?: number;
  cursorKeysApp?: boolean;
  cursor?: import('./types').TerminalCursorState | null;
  revision?: number;
  cacheLines: number;
}): SessionBufferState {
  const startIndex = Number.isFinite(options.startIndex) ? Math.max(0, Math.floor(options.startIndex!)) : 0;
  const normalizedLines = normalizeBufferLines(options.lines || [], options.cacheLines);
  const requestedEndIndex = Number.isFinite(options.endIndex)
    ? Math.max(startIndex, Math.floor(options.endIndex!))
    : startIndex + normalizedLines.length;
  const expectedLineCount = Math.max(0, requestedEndIndex - startIndex);
  const lines = normalizedLines.slice(Math.max(0, normalizedLines.length - expectedLineCount));
  const effectiveStartIndex = Math.max(0, requestedEndIndex - lines.length);

  return buildSessionBufferState({
    lines,
    gapRanges: [],
    startIndex: effectiveStartIndex,
    bufferHeadStartIndex: Number.isFinite(options.bufferHeadStartIndex)
      ? Math.floor(options.bufferHeadStartIndex!)
      : effectiveStartIndex,
    bufferTailEndIndex: Number.isFinite(options.bufferTailEndIndex) ? Math.floor(options.bufferTailEndIndex!) : requestedEndIndex,
    cols: options.cols || 80,
    rows: options.rows || 24,
    cursorKeysApp: Boolean(options.cursorKeysApp),
    cursor: options.cursor ?? null,
    revision: options.revision ?? 0,
    cacheLines: options.cacheLines,
    updateKind: 'replace',
  });
}

function payloadToSparseWindow(payload: TerminalBufferPayload) {
  const normalizedLines = normalizeWireLines(payload.lines || [], payload.cols || 80);
  const expectedStartIndex = Math.max(0, Math.floor(payload.startIndex || 0));
  const expectedEndIndex = Math.max(expectedStartIndex, Math.floor(payload.endIndex || expectedStartIndex));

  const rowsByIndex = new Map<number, TerminalCell[]>();
  for (const line of normalizedLines) {
    if ((line.index < expectedStartIndex || line.index >= expectedEndIndex)) return {
        ok: false as const,
        reason: `buffer-sync lines exceed payload window: window ${expectedStartIndex}-${expectedEndIndex}, got ${line.index}`,
      };
    rowsByIndex.set(line.index, line.cells);
  }

  return {
    ok: true as const,
    startIndex: expectedStartIndex,
    endIndex: expectedEndIndex,
    coversWholeWindow: rowsByIndex.size === Math.max(0, expectedEndIndex - expectedStartIndex),
    rowsByIndex,
  };
}

function resolveAuthoritativeHeadStartIndex(
  current: SessionBufferState | undefined,
  sparseWindow: { startIndex: number },
  payload: TerminalBufferPayload,
) {
return (Number.isFinite(payload.availableStartIndex)) ? (Math.max(0, Math.floor(payload.availableStartIndex!))) : (!current || current.endIndex <= current.startIndex) ? (Math.max(0, sparseWindow.startIndex)) : (Math.max(0, Math.min(current.bufferHeadStartIndex ?? sparseWindow.startIndex, sparseWindow.startIndex)));
}

function resolveAuthoritativeTailEndIndex(
  current: SessionBufferState | undefined,
  sparseWindow: { endIndex: number },
  payload: TerminalBufferPayload,
) {
return (Number.isFinite(payload.availableEndIndex)) ? (Math.max(0, Math.floor(payload.availableEndIndex!))) : (Math.max(
    current?.bufferTailEndIndex ?? 0,
    sparseWindow.endIndex,
  ));
}

function clampWindowToBounds(options: {
  desiredStartIndex: number;
  desiredEndIndex: number;
  authoritativeHeadStartIndex: number;
  authoritativeTailEndIndex: number;
  cacheLines: number;
}) {
  const safeHead = Math.max(0, Math.floor(options.authoritativeHeadStartIndex));
  const safeTail = Math.max(safeHead, Math.floor(options.authoritativeTailEndIndex));
  const safeCacheLines = Math.max(1, Math.floor(options.cacheLines || 1));
  let startIndex = Math.max(safeHead, Math.floor(options.desiredStartIndex));
  let endIndex = Math.max(startIndex, Math.floor(options.desiredEndIndex));

  startIndex = Math.min(startIndex, safeTail);
  endIndex = Math.min(endIndex, safeTail);

    if ((endIndex - startIndex > safeCacheLines)) {
    endIndex = Math.min(safeTail, Math.max(startIndex, startIndex + safeCacheLines));
    startIndex = Math.max(safeHead, endIndex - safeCacheLines);
  }

    if ((endIndex < startIndex)) endIndex = startIndex;

  return {
    startIndex,
    endIndex,
  };
}

function resolveDesiredLocalWindow(options: {
  current: SessionBufferState | undefined;
  sparseWindow: { startIndex: number; endIndex: number };
  authoritativeHeadStartIndex: number;
  authoritativeTailEndIndex: number;
  cacheLines: number;
  preserveCurrentWindow?: boolean;
}) {
  const safeHead = Math.max(0, Math.floor(options.authoritativeHeadStartIndex));
  const safeTail = Math.max(safeHead, Math.floor(options.authoritativeTailEndIndex));
  const safeCacheLines = Math.max(1, Math.floor(options.cacheLines || 1));

  const currentHasWindow = Boolean(options.current && options.current.endIndex > options.current.startIndex);
  const desired = resolveUnclampedDesiredLocalWindow({
    current: currentHasWindow ? { startIndex: options.current!.startIndex, endIndex: options.current!.endIndex } : null,
    sparseWindow: options.sparseWindow,
    safeHead,
    safeTail,
    safeCacheLines,
    preserveCurrentWindow: Boolean(options.preserveCurrentWindow),
  });
  return clampWindowToBounds({
    desiredStartIndex: desired.startIndex,
    desiredEndIndex: desired.endIndex,
    authoritativeHeadStartIndex: safeHead,
    authoritativeTailEndIndex: safeTail,
    cacheLines: safeCacheLines,
  });
}

function buildPatchedWindowFromCurrent(
  current: SessionBufferState | undefined,
  sparseWindow: {
    startIndex: number;
    endIndex: number;
    rowsByIndex: Map<number, TerminalCell[]>;
  },
  desiredWindow: {
    startIndex: number;
    endIndex: number;
  },
) {
  const nextStartIndex = Math.max(0, Math.floor(desiredWindow.startIndex));
  const nextEndIndex = Math.max(nextStartIndex, Math.floor(desiredWindow.endIndex));
  const nextLength = Math.max(0, nextEndIndex - nextStartIndex);
  const nextRows: Array<TerminalCell[] | undefined> = Array.from({ length: nextLength }, () => undefined);

  if ((current && current.lines.length > 0)) {
    const liveCurrent = current!;
    __policyT4: for (let absoluteIndex = liveCurrent.startIndex; absoluteIndex < liveCurrent.endIndex; absoluteIndex += 1) {
      if ((absoluteIndex < nextStartIndex || absoluteIndex >= nextEndIndex)) continue __policyT4;
      if ((isGapIndex(liveCurrent.gapRanges, absoluteIndex))) continue __policyT4;
      const currentOffset = absoluteIndex - liveCurrent.startIndex;
      const nextOffset = absoluteIndex - nextStartIndex;
      nextRows[nextOffset] = liveCurrent.lines[currentOffset] || EMPTY_ROW;
    }
  }

  __policyT5: for (const [absoluteIndex, row] of sparseWindow.rowsByIndex.entries()) {
    const nextOffset = absoluteIndex - nextStartIndex;
    if ((nextOffset < 0 || nextOffset >= nextRows.length)) continue __policyT5;
    nextRows[nextOffset] = row;
  }

  const gapRanges = collectGapRanges(nextRows, nextStartIndex);
  const lines = nextRows.map((row) => (row ? row : EMPTY_ROW));

  return {
    startIndex: nextStartIndex,
    lines,
    gapRanges,
  };
}

const detectUpdateKind = resolveTerminalBufferUpdateKind;

export function applyBufferSyncToSessionBuffer(
  current: SessionBufferState | undefined,
  payload: TerminalBufferPayload,
  cacheLines: number,
) {
const revision = Number.isFinite(payload.revision) ? Math.max(0, Math.floor(payload.revision)) : 0;
if ((current && revision < current.revision)) return current;
const sparseWindow = payloadToSparseWindow(payload);
if ((!sparseWindow.ok)) {
console.error(`[terminal-buffer] rejected malformed buffer-sync: ${sparseWindow.reason}`);
return current || createSessionBufferState({
  lines: [],
  startIndex: 0,
  endIndex: 0,
  bufferHeadStartIndex: 0,
  bufferTailEndIndex: 0,
  cols: payload.cols,
  rows: payload.rows,
  cursorKeysApp: payload.cursorKeysApp,
  cursor: payload.cursor ?? null,
  revision,
  cacheLines,
});
}
const authoritativeHeadStartIndex = resolveAuthoritativeHeadStartIndex(current, sparseWindow, payload);
const authoritativeTailEndIndex = resolveAuthoritativeTailEndIndex(current, sparseWindow, payload);
const currentAnchoredAtTail = Boolean(
    current
    && current.endIndex >= authoritativeTailEndIndex
  );
const incomingOverlapsCurrentWindow = Boolean(
    current
    && sparseWindow.endIndex > current.startIndex
    && sparseWindow.startIndex < current.endIndex
  );
const incomingDoesNotReachTail = sparseWindow.endIndex < authoritativeTailEndIndex;
const incomingWindowExceedsCache = (sparseWindow.endIndex - sparseWindow.startIndex) > Math.max(1, Math.floor(cacheLines || 1));
const preserveCurrentWindow = Boolean(
    (
      current
      && revision === current.revision
      && currentAnchoredAtTail
      && sparseWindow.startIndex < current.startIndex
      && sparseWindow.endIndex <= current.endIndex
    )
    || (
      current
      && revision > current.revision
      && currentAnchoredAtTail
      && incomingOverlapsCurrentWindow
      && incomingDoesNotReachTail
      && sparseWindow.startIndex < current.startIndex
      && incomingWindowExceedsCache
    )
  );
const desiredWindow = resolveDesiredLocalWindow({
    current,
    sparseWindow,
    authoritativeHeadStartIndex,
    authoritativeTailEndIndex,
    cacheLines,
    preserveCurrentWindow,
  });
const patched = buildPatchedWindowFromCurrent(current, sparseWindow, desiredWindow);
return buildSessionBufferState({
    lines: patched.lines,
    gapRanges: patched.gapRanges,
    startIndex: patched.startIndex,
    bufferHeadStartIndex: authoritativeHeadStartIndex,
    bufferTailEndIndex: authoritativeTailEndIndex,
    cols: payload.cols,
    rows: payload.rows,
    cursorKeysApp: payload.cursorKeysApp,
    cursor: payload.cursor ?? null,
    revision,
    cacheLines,
    updateKind: detectUpdateKind(current, sparseWindow),
  });
}

export function sessionBufferToHistory(buffer: SessionBufferState, cacheLines: number) {
const materializedLines = buffer.lines.map((cells, offset) => (
    isGapIndex(buffer.gapRanges, buffer.startIndex + offset) ? '' : cellsToLine(cells)
  ));
return (materializedLines.length <= cacheLines) ? (materializedLines.join('\n')) : (materializedLines.slice(-cacheLines).join('\n'));
}

export function sessionBuffersEqual(left: SessionBufferState, right: SessionBufferState) {
if ((left.revision !== right.revision
    || left.updateKind !== right.updateKind
    || left.startIndex !== right.startIndex
    || left.endIndex !== right.endIndex
    || left.bufferHeadStartIndex !== right.bufferHeadStartIndex
    || left.bufferTailEndIndex !== right.bufferTailEndIndex
    || left.cols !== right.cols
    || left.rows !== right.rows
    || left.cursorKeysApp !== right.cursorKeysApp
    || left.cursor?.rowIndex !== right.cursor?.rowIndex
    || left.cursor?.col !== right.cursor?.col
    || left.cursor?.visible !== right.cursor?.visible
    || left.lines.length !== right.lines.length
    || left.gapRanges.length !== right.gapRanges.length)) return false;
for (let index = 0; index < left.gapRanges.length; index += 1) if ((left.gapRanges[index]?.startIndex !== right.gapRanges[index]?.startIndex
      || left.gapRanges[index]?.endIndex !== right.gapRanges[index]?.endIndex)) return false;
for (let index = 0; index < left.lines.length; index += 1) if ((!rowsEqual(left.lines[index], right.lines[index]))) return false;
return true;
}

export function summarizeIndexedLinesForDebug(lines: TerminalIndexedLine[]) {
const materialized = lines.map((line) => ({
    index: line.index,
    text: cellsToLine(line.cells),
  }));
return (materialized.length <= 6) ? (materialized) : ([
    ...materialized.slice(0, 3),
    { index: -1, text: `… ${materialized.length - 6} omitted …` },
    ...materialized.slice(-3),
  ]);
}
