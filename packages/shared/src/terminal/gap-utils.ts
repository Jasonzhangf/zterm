/**
 * gap-utils.ts — Thin WASM bridge to `zterm-terminal` gap policy chips.
 *
 * These functions operate solely on TerminalGapRange and numbers.
 * No dependency on Android Session/SessionBufferState types.
 * Safe to use in any platform context.
 */

import type { TerminalGapRange } from '../connection/types';
import { evalTerminalWasm } from './zterm-terminal-wasm';

/**
 * Merge overlapping or adjacent gap ranges into minimal disjoint intervals.
 */
export function mergeGapRanges(ranges: TerminalGapRange[]): TerminalGapRange[] {
  return evalTerminalWasm<{ ranges: TerminalGapRange[] }, TerminalGapRange[]>(
    'terminal_gap_merge',
    { ranges },
  );
}

/**
 * Extract the portions of gapRanges that intersect with [startIndex, endIndex).
 */
export function collectIntersectingGapRanges(
  gapRanges: TerminalGapRange[],
  startIndex: number,
  endIndex: number,
): TerminalGapRange[] {
  return evalTerminalWasm<
    { gapRanges: TerminalGapRange[]; startIndex: number; endIndex: number },
    TerminalGapRange[]
  >('terminal_gap_intersect', { gapRanges, startIndex, endIndex });
}

/**
 * Compute the request window for a buffer sync given the desired end position
 * and viewport size, clamping to minStartIndex.
 */
export function resolveRequestedBufferWindow(
  endIndex: number,
  viewportRows: number,
  cacheLines: number,
  minStartIndex = 0,
): { requestStartIndex: number; requestEndIndex: number } {
  return evalTerminalWasm<
    {
      endIndex: number;
      viewportRows: number;
      cacheLines: number;
      minStartIndex: number;
    },
    { requestStartIndex: number; requestEndIndex: number }
  >('terminal_gap_requested_window', { endIndex, viewportRows, cacheLines, minStartIndex });
}