/**
 * buffer-sync-request-planner.ts — Thin WASM bridge to `zterm-terminal` request window chips.
 *
 * These functions resolve the request window (requestStartIndex, requestEndIndex)
 * for tail-refresh and reading-repair buffer sync payloads.
 * All inputs are plain numbers, booleans, and TerminalGapRange[].
 * No dependency on Android Session/SessionBufferState types.
 */

import type { TerminalGapRange } from '../connection/types';
import { evalTerminalWasm } from './zterm-terminal-wasm';

export interface ResolveTailRefreshWindowParams {
  /** Start index of the authoritative available range from daemon head. */
  authoritativeHeadStartIndex: number;
  /** Target end index (clamped by authoritative available end or tail target). */
  viewportEndIndex: number;
  /** Number of visible viewport rows. */
  viewportRows: number;
  /** Request-size threshold for body pulls; Android keeps this scoped to visible rows. */
  cacheLines: number;
  /** Whether the local buffer has any cached content. */
  localHasWindow: boolean;
  /** Distance from local end index to viewport end index. */
  distanceToHead: number;
  /** Whether local and remote share the same end index but remote revision is newer. */
  sameEndRevisionAdvanced: boolean;
  /** Whether same-end revision window has local gaps. */
  sameEndWindowHasLocalGaps: boolean;
  /** Whether the local window is considered invalid. */
  invalidLocalWindow: boolean;
  /** Whether caller explicitly requires a full same-end refresh after resume/re-entry. */
  forceSameEndRefresh?: boolean;
  /** Explicit same-end refresh scope override. */
  sameEndRefreshMode?: 'auto' | 'visible-window' | 'full-cache';
  /** Optional override for the request window range. */
  requestWindowOverride?: { requestStartIndex: number; requestEndIndex: number } | null;
}

export interface ResolvedWindow {
  requestStartIndex: number;
  requestEndIndex: number;
}

/**
 * Resolve the request window for a tail-refresh buffer sync.
 *
 * Branch priority is owned by the `TailRefreshBranchRule` table in
 * `rust/crates/zterm-terminal/src/terminal_planner.rs`:
 * 1. requestWindowOverride → use it (clamped to authoritative head start)
 * 2. !localHasWindow || invalidLocalWindow || distanceToHead > cacheLines → full window
 * 3. distanceToHead > 0 → incremental from local end
 * 4. sameEndRevisionAdvanced → visible window (forced, explicit mode, gaps, or refresh)
 * 5. (default) → incremental from local end
 */
export function resolveTailRefreshWindow(
  params: ResolveTailRefreshWindowParams,
): ResolvedWindow {
  return evalTerminalWasm<ResolveTailRefreshWindowParams, ResolvedWindow>(
    'terminal_request_tail_window',
    params,
  );
}

/**
 * Resolve the missing ranges for a reading-repair buffer sync request.
 *
 * Computes visibleStartIndex/endIndex from the viewport and local buffer,
 * then returns the gap ranges that need repair.
 */
export function resolveReadingRepairMissingRanges(params: {
  visibleStartIndex: number;
  visibleEndIndex: number;
  localStartIndex: number;
  localEndIndex: number;
  localGapRanges: TerminalGapRange[];
}): TerminalGapRange[] {
  return evalTerminalWasm<
    {
      visibleStartIndex: number;
      visibleEndIndex: number;
      localStartIndex: number;
      localEndIndex: number;
      localGapRanges: TerminalGapRange[];
    },
    TerminalGapRange[]
  >('terminal_request_reading_missing', params);
}