import type {
  BufferHeadPayload,
  TerminalBufferPayload,
  TerminalCell,
  TerminalCursorState,
  WireIndexedLine,
} from '../types';
import { isCompactLine, wireLineIndex } from '../terminal-buffer';

function normalizeOptionalFrameInteger(value: unknown): number | undefined {
return (value === undefined) ? (undefined) : (typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : Number.NaN);
}

function normalizeTerminalCellRow(input: unknown): TerminalCell[] {
return (typeof input === 'string') ? (Array.from(input).map((char) => ({
      char: char.codePointAt(0) || 32,
      fg: 256,
      bg: 256,
      flags: 0,
      width: 1,
    }))) : (!Array.isArray(input)) ? ([]) : (input
    .filter((cell): cell is TerminalCell => Boolean(cell && typeof cell === 'object'))
    .map((cell) => ({
      char: typeof cell.char === 'number' ? cell.char : 32,
      fg: typeof cell.fg === 'number' ? cell.fg : 256,
      bg: typeof cell.bg === 'number' ? cell.bg : 256,
      flags: typeof cell.flags === 'number' ? cell.flags : 0,
      width: typeof cell.width === 'number' ? cell.width : 1,
    })));
}

export function normalizeTerminalCursorState(
  input: TerminalBufferPayload['cursor'] | BufferHeadPayload['cursor'],
): TerminalCursorState | null {
  return input && typeof input === 'object'
    ? {
        rowIndex: typeof input.rowIndex === 'number' && Number.isFinite(input.rowIndex)
          ? Math.max(0, Math.floor(input.rowIndex))
          : 0,
        col: typeof input.col === 'number' && Number.isFinite(input.col)
          ? Math.max(0, Math.floor(input.col))
          : 0,
        visible: Boolean(input.visible),
      }
    : null;
}

export function normalizeIncomingBufferPayload(input: TerminalBufferPayload): TerminalBufferPayload {
  const startIndex =
    typeof input.startIndex === 'number' && Number.isFinite(input.startIndex)
      ? Math.max(0, Math.floor(input.startIndex))
      : 0;
  const endIndex =
    typeof input.endIndex === 'number' && Number.isFinite(input.endIndex)
      ? Math.max(startIndex, Math.floor(input.endIndex))
      : startIndex;
  const rows =
    typeof input.rows === 'number' && Number.isFinite(input.rows)
      ? Math.max(1, Math.floor(input.rows))
      : 24;
  const cols =
    typeof input.cols === 'number' && Number.isFinite(input.cols)
      ? Math.max(1, Math.floor(input.cols))
      : 80;

  return {
    revision:
      typeof input.revision === 'number' && Number.isFinite(input.revision)
        ? input.revision
        : 0,
    startIndex,
    endIndex,
    frameStartIndex: normalizeOptionalFrameInteger(input.frameStartIndex),
    frameEndIndex: normalizeOptionalFrameInteger(input.frameEndIndex),
    frameChunkIndex: normalizeOptionalFrameInteger(input.frameChunkIndex),
    frameChunkCount: normalizeOptionalFrameInteger(input.frameChunkCount),
    generatedAt:
      typeof input.generatedAt === 'number' && Number.isFinite(input.generatedAt)
        ? Math.max(0, Math.floor(input.generatedAt))
        : undefined,
    requestSentAt:
      typeof input.requestSentAt === 'number' && Number.isFinite(input.requestSentAt)
        ? Math.max(0, Math.floor(input.requestSentAt))
        : undefined,
    availableStartIndex:
      typeof input.availableStartIndex === 'number' && Number.isFinite(input.availableStartIndex)
        ? Math.max(0, Math.floor(input.availableStartIndex))
        : undefined,
    availableEndIndex:
      typeof input.availableEndIndex === 'number' && Number.isFinite(input.availableEndIndex)
        ? Math.max(startIndex, Math.floor(input.availableEndIndex))
        : undefined,
    cols,
    rows,
    cursorKeysApp: Boolean(input.cursorKeysApp),
    cursor: normalizeTerminalCursorState(input.cursor),
    lines: normalizeIncomingWireLines(input.lines),
  };
}

function normalizeIncomingWireLines(input: unknown): WireIndexedLine[] {
  if (!Array.isArray(input)) return [];
  // Modern daemon frames are all compact and already ordered: preserve the wire
  // array and line objects so frame assembly never receives expanded cell copies.
  let allCompactOrdered = input.length > 0;
  let previousIndex = Number.NEGATIVE_INFINITY;
  for (const candidate of input) {
    const line = candidate as WireIndexedLine;
    if (!line || typeof line !== 'object' || !isCompactLine(line)) {
      allCompactOrdered = false;
      break;
    }
    const index = wireLineIndex(line);
    if (index === null || Number.isNaN(index) || index < previousIndex) {
      allCompactOrdered = false;
      break;
    }
    previousIndex = index;
  }
  if (allCompactOrdered) return input as WireIndexedLine[];

  const normalized: Array<{ index: number; line: WireIndexedLine }> = [];
  for (const candidate of input) {
    const line = candidate as WireIndexedLine;
    if (!line || typeof line !== 'object') continue;
    if (isCompactLine(line)) {
      const index = wireLineIndex(line);
      if (index === null) continue;
      normalized.push({ index, line });
      continue;
    }
    const rawIndex = (line as { index?: unknown }).index;
    if (typeof rawIndex !== 'number' || !Number.isFinite(rawIndex)) continue;
    normalized.push({
      index: Math.max(0, Math.floor(rawIndex)),
      line: {
        index: Math.max(0, Math.floor(rawIndex)),
        cells: normalizeTerminalCellRow((line as { cells?: unknown }).cells),
      },
    });
  }
  normalized.sort((left, right) => left.index - right.index);
  return normalized.map((entry) => entry.line);
}
