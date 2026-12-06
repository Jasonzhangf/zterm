import { DEFAULT_ROWS } from '@zterm/shared';
import type { SessionRenderBufferSnapshot } from '../../lib/types';

export function terminalCellToText(
  cell: { char?: number; width?: number } | null | undefined,
) {
  if (!cell || cell.width === 0) {
    return '';
  }
  const codePoint =
    typeof cell.char === 'number' && Number.isFinite(cell.char)
      ? cell.char
      : 32;
  return String.fromCodePoint(codePoint);
}

export function terminalRowToText(
  row: Array<{ char?: number; width?: number }> | null | undefined,
) {
  if (!Array.isArray(row)) {
    return '';
  }
  return row.map(terminalCellToText).join('').replace(/\s+$/u, '');
}

export function terminalRowRenderSignature(
  row: Array<{
    char?: number;
    fg?: number;
    bg?: number;
    flags?: number;
    width?: number;
  }> | null | undefined,
) {
  if (!Array.isArray(row)) {
    return '';
  }
  // 注意：禁止按「行引用」缓存签名。既有回归契约（bottom-stale）要求
  // 行引用不变但 cell 内容（如 bg）原地变化时也必须反映到签名并重绘；
  // 行引用不可变假设在 mirror 原地 mutate 路径上不成立。签名必须每帧
  // 从真实内容重算（成本远低于 P0 已消除的深拷贝 + 双重全量比较）。
  return row
    .map((cell) =>
      cell
        ? `${cell.char ?? 32}:${cell.fg ?? 256}:${cell.bg ?? 256}:${cell.flags ?? 0}:${cell.width ?? 1}`
        : '32:256:256:0:1',
    )
    .join(';');
}

export function isRowInCopySelection(
  rowIndex: number,
  start: number | null | undefined,
  end: number | null | undefined,
) {
  if (start === null || start === undefined) {
    return false;
  }
  const resolvedEnd = end === null || end === undefined ? start : end;
  const from = Math.min(start, resolvedEnd);
  const to = Math.max(start, resolvedEnd);
  return rowIndex >= from && rowIndex <= to;
}

export const EMPTY_RENDER_BUFFER: SessionRenderBufferSnapshot = {
  lines: [],
  gapRanges: [],
  startIndex: 0,
  endIndex: 0,
  bufferHeadStartIndex: 0,
  bufferTailEndIndex: 0,
  daemonHeadRevision: 0,
  daemonHeadEndIndex: 0,
  cols: 80,
  rows: DEFAULT_ROWS,
  cursorKeysApp: false,
  cursor: null,
  revision: 0,
};
