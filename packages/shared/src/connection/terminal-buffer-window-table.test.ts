import { describe, expect, it } from 'vitest';
import {
  TERMINAL_BUFFER_UPDATE_KIND_TABLE,
  TERMINAL_BUFFER_WINDOW_DECISION_SPEC,
  TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE,
  resolveTerminalBufferUpdateKind,
  resolveTerminalCacheTrimBounds,
  resolveUnclampedDesiredLocalWindow,
} from './terminal-buffer-window-table';

describe('terminal-buffer-window-table', () => {
  it('trims cache bounds by preferredStart, preferredEnd, or tail default', () => {
    expect(TERMINAL_BUFFER_WINDOW_DECISION_SPEC.map(row => row.op)).toEqual(['preferredStart', 'preferredEnd', 'tail']);
    expect(resolveTerminalCacheTrimBounds({ safeStartIndex: 0, safeEndIndex: 100, safeCacheLines: 30 })).toEqual({
      startIndex: 70,
      endIndex: 100,
    });
    expect(
      resolveTerminalCacheTrimBounds({ safeStartIndex: 0, safeEndIndex: 100, safeCacheLines: 30, preferredStartIndex: 10 }),
    ).toEqual({ startIndex: 10, endIndex: 40 });
    expect(
      resolveTerminalCacheTrimBounds({ safeStartIndex: 0, safeEndIndex: 100, safeCacheLines: 30, preferredEndIndex: 50 }),
    ).toEqual({ startIndex: 20, endIndex: 50 });
  });

  it('aligns desired local window and deduplicates tail/end advancement', () => {
    expect(TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE.map((r) => r.id)).toEqual([
      'noCurrentWindow',
      'preserveCurrentWindow',
      'advanceToSparseEnd',
      'rewindToSparseStart',
      'keepAligned',
    ]);
    expect(
      resolveUnclampedDesiredLocalWindow({
        current: { startIndex: 10, endIndex: 40 },
        sparseWindow: { startIndex: 35, endIndex: 55 },
        safeHead: 0,
        safeTail: 55,
        safeCacheLines: 30,
        preserveCurrentWindow: false,
      }),
    ).toEqual({ startIndex: 25, endIndex: 55 });
  });

  it('classifies buffer update kind via TERMINAL_BUFFER_UPDATE_KIND_TABLE', () => {
    expect(TERMINAL_BUFFER_UPDATE_KIND_TABLE.map(row => row.kind)).toEqual(['replace', 'append', 'prepend', 'patch']);
    expect(resolveTerminalBufferUpdateKind(undefined, { startIndex: 0, endIndex: 10 })).toBe('replace');
    expect(resolveTerminalBufferUpdateKind({ startIndex: 0, endIndex: 10 }, { startIndex: 10, endIndex: 15 })).toBe('append');
    expect(resolveTerminalBufferUpdateKind({ startIndex: 10, endIndex: 20 }, { startIndex: 0, endIndex: 10 })).toBe('prepend');
    expect(resolveTerminalBufferUpdateKind({ startIndex: 0, endIndex: 20 }, { startIndex: 5, endIndex: 15 })).toBe('patch');
  });
});
