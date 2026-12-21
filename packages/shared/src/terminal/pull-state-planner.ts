/**
 * pull-state-planner.ts — Thin WASM bridge to `zterm-terminal` pull-state policy chips.
 *
 * These functions evaluate whether a buffer sync request/response satisfies
 * the conditions for settling pull states. All logic is pure: inputs are
 * primitives, no session dependency.
 */

import { evalTerminalWasm } from './zterm-terminal-wasm';

export type PullPurpose = 'tail-refresh' | 'reading-repair';

export interface PullStateSnapshot {
  purpose: PullPurpose;
  startedAt: number;
  targetHeadRevision: number;
  targetStartIndex: number;
  targetEndIndex: number;
  requestKnownRevision: number;
  requestLocalStartIndex: number;
  requestLocalEndIndex: number;
  repairSignature?: string;
}

export interface BufferSyncPayloadSnapshot {
  revision: number;
  startIndex: number;
  endIndex: number;
  lineCount: number;
}

export interface BufferSyncRequestSnapshot {
  knownRevision: number;
  localStartIndex: number;
  localEndIndex: number;
  requestStartIndex: number;
  requestEndIndex: number;
  targetHeadRevision?: number;
  repairSignature?: string;
}

export function buildBufferSyncRepairSignature(
  missingRanges?: Array<{ startIndex?: number | null; endIndex?: number | null }> | null,
): string {
  return evalTerminalWasm<
    { missingRanges: Array<{ startIndex?: number | null; endIndex?: number | null }> | null },
    string
  >('terminal_pull_repair_signature', { missingRanges: missingRanges ?? null });
}

/**
 * Check if a buffer sync payload satisfies a given pull state.
 */
export function doesBufferSyncSatisfyPullState(
  pullState: PullStateSnapshot,
  payload: BufferSyncPayloadSnapshot,
): boolean {
  return evalTerminalWasm<
    { pullState: PullStateSnapshot; payload: BufferSyncPayloadSnapshot },
    boolean
  >('terminal_pull_satisfies', { pullState, payload });
}

/**
 * Check if a pull state covers the given buffer sync request range.
 */
export function doesPullStateCoverRequest(
  pullState: PullStateSnapshot,
  request: BufferSyncRequestSnapshot,
): boolean {
  return evalTerminalWasm<
    { pullState: PullStateSnapshot; request: BufferSyncRequestSnapshot },
    boolean
  >('terminal_pull_covers_request', { pullState, request });
}

/**
 * Check if a pull state matches the exact local snapshot (including head revision).
 */
export function doesPullStateMatchExactSnapshot(
  pullState: PullStateSnapshot,
  request: BufferSyncRequestSnapshot,
  targetHeadRevision?: number | null,
): boolean {
  return evalTerminalWasm<
    {
      pullState: PullStateSnapshot;
      request: BufferSyncRequestSnapshot;
      targetHeadRevision: number | null;
    },
    boolean
  >('terminal_pull_matches_exact', {
    pullState,
    request,
    targetHeadRevision: targetHeadRevision ?? null,
  });
}