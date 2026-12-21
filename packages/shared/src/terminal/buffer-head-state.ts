/**
 * buffer-head-state.ts — Thin WASM bridge to `zterm-terminal` buffer head policy chips.
 *
 * SessionBufferHeadState captures the most recent head information from the server.
 * These functions operate on the head state and buffer state to answer common queries.
 */

import type { SessionBufferState } from '../connection/types';
import { evalTerminalWasm } from './zterm-terminal-wasm';

export interface SessionBufferHeadState {
  revision: number;
  latestEndIndex: number;
  availableStartIndex?: number;
  availableEndIndex?: number;
  seenAt: number;
}

interface HeadInspectWasmOutcome {
  availableStartIndex: number | null;
  availableEndIndex: number | null;
  impossible: boolean;
}

function inspectHead(
  head: SessionBufferHeadState | null | undefined,
  buffer: SessionBufferState,
): HeadInspectWasmOutcome {
  return evalTerminalWasm<
    { head: SessionBufferHeadState | null; buffer: SessionBufferState },
    HeadInspectWasmOutcome
  >('terminal_head_inspect', { head: head ?? null, buffer });
}

/**
 * Resolve the available bounds from the head state, falling back to the buffer's known bounds.
 * Returns { availableStartIndex, availableEndIndex } where each may be null.
 */
export function resolveHeadAvailableBounds(
  head: SessionBufferHeadState | null | undefined,
  buffer: SessionBufferState,
): { availableStartIndex: number | null; availableEndIndex: number | null } {
  const outcome = inspectHead(head, buffer);
  return {
    availableStartIndex: outcome.availableStartIndex,
    availableEndIndex: outcome.availableEndIndex,
  };
}

/**
 * Check whether the local window is impossible given the head state.
 * A window is impossible when the local start index is greater than the head's latest end index,
 * or when the head's available end index is smaller than the buffer's start index.
 */
export function hasImpossibleLocalWindow(
  head: SessionBufferHeadState | null | undefined,
  buffer: SessionBufferState,
): boolean {
  return inspectHead(head, buffer).impossible;
}

/**
 * Resolve the authoritative available end index from head and buffer.
 * This is a pure decision function used to determine how far the server has data.
 */
export function resolveAuthoritativeAvailableEndIndex(
  headAvailableEndIndex: number | null | undefined,
  headLatestEndIndex: number,
  daemonHeadRevision: number,
  daemonHeadEndIndex: number,
  bufferTailEndIndex: number,
  bufferEndIndex: number,
): number | null {
  return evalTerminalWasm<
    {
      headAvailableEndIndex: number | null;
      headLatestEndIndex: number | null;
      daemonHeadRevision: number | null;
      daemonHeadEndIndex: number | null;
      bufferTailEndIndex: number | null;
      bufferEndIndex: number | null;
    },
    number | null
  >('terminal_head_authoritative_end', {
    headAvailableEndIndex: headAvailableEndIndex ?? null,
    headLatestEndIndex: headLatestEndIndex ?? null,
    daemonHeadRevision: daemonHeadRevision ?? null,
    daemonHeadEndIndex: daemonHeadEndIndex ?? null,
    bufferTailEndIndex: bufferTailEndIndex ?? null,
    bufferEndIndex: bufferEndIndex ?? null,
  });
}

/**
 * Check if a buffer has a local window (non-empty range with valid revision).
 * Pure function: accepts primitive values, no session dependency.
 */
export function hasLocalWindow(
  startIndex: number,
  endIndex: number,
  revision: number,
): boolean {
  return evalTerminalWasm<
    { startIndex: number; endIndex: number; revision: number },
    boolean
  >('terminal_head_has_local_window', { startIndex, endIndex, revision });
}