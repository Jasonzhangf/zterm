/**
 * gap-repair-planner.ts – Thin WASM bridge to `zterm-terminal` visible gap repair chips.
 */

import type { TerminalGapRange } from '../connection/types';
import { evalTerminalWasm } from './zterm-terminal-wasm';

export interface ResolvedBufferWindow {
  requestStartIndex: number;
  requestEndIndex: number;
}

export interface VisibleRangeRepairParams {
  visibleStartIndex: number;
  visibleEndIndex: number;
  localStartIndex: number;
  localEndIndex: number;
  localGapRanges: TerminalGapRange[];
}

/**
 * Compute the missing gap ranges for a given visible window and buffer content.
 * Returns a merged list of ranges that are not yet present in the local buffer.
 */
export function computeVisibleRangeRepairRanges(
  params: VisibleRangeRepairParams,
): TerminalGapRange[] {
  return evalTerminalWasm<VisibleRangeRepairParams, TerminalGapRange[]>(
    'terminal_repair_visible_ranges',
    params,
  );
}