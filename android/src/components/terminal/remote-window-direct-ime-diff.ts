// Pure continuous Unicode code-point delta calculation for direct-IME proxy.
// Zero policy decisions live here; policy evaluation lives in remote-window-direct-ime.ts.

export const DIRECT_IME_SENTINEL = '\u200b';
export const DIRECT_IME_REMOTE_TAIL_LIMIT = 256;

export type DirectImeDeltaKind = 'noop' | 'backspace-empty' | 'delta';

export interface DirectImeStagingState {
  readonly pendingRemoteDeletes: number;
  readonly pendingText: string;
  readonly remoteCommittedTail: string;
  readonly revisionCount: number;
  readonly lastMutationAtMs: number;
  readonly lastFlushAtMs: number;
}

export interface DirectImeStagingEditInput {
  readonly deleteCount: number;
  readonly insertText: string;
  readonly nowMs: number;
  readonly maxBackspaceBurst?: number;
}

export interface DirectImeStagingFlushPayload {
  readonly deleteCount: number;
  readonly insertText: string;
  readonly nextState: DirectImeStagingState;
}

export interface DirectImeDeltaInput {
  readonly prevCommitted: string;
  readonly rawValue: string;
  readonly sentinel?: string;
}

export interface DirectImeDeltaResult {
  readonly kind: DirectImeDeltaKind;
  readonly deleteCount: number;
  readonly insertText: string;
  readonly nextCommitted: string;
  readonly needsSentinelRestore: boolean;
}

export function computeDirectImeDelta(input: DirectImeDeltaInput): DirectImeDeltaResult {
  const sentinel = input.sentinel ?? DIRECT_IME_SENTINEL;
  const { prevCommitted, rawValue } = input;
  const nextText = sentinel ? rawValue.split(sentinel).join('') : rawValue;
  if (rawValue === '' && prevCommitted === '') {
    return {
      kind: 'backspace-empty',
      deleteCount: 1,
      insertText: '',
      nextCommitted: '',
      needsSentinelRestore: true,
    };
  }
  const prevCodePoints = Array.from(prevCommitted);
  const nextCodePoints = Array.from(nextText);
  const minLen = Math.min(prevCodePoints.length, nextCodePoints.length);
  let commonPrefixCount = 0;
  while (commonPrefixCount < minLen && prevCodePoints[commonPrefixCount] === nextCodePoints[commonPrefixCount]) {
    commonPrefixCount += 1;
  }
  const deleteCount = prevCodePoints.length - commonPrefixCount;
  const insertText = nextCodePoints.slice(commonPrefixCount).join('');
  const needsSentinelRestore = Boolean(sentinel) && !rawValue.startsWith(sentinel);
  if (deleteCount === 0 && insertText.length === 0) {
    return {
      kind: 'noop',
      deleteCount: 0,
      insertText: '',
      nextCommitted: prevCommitted,
      needsSentinelRestore,
    };
  }
  return {
    kind: 'delta',
    deleteCount,
    insertText,
    nextCommitted: nextText,
    needsSentinelRestore,
  };
}

export function dropLastCodePoint(text: string): string {
  const codePoints = Array.from(text);
  return codePoints.length > 0 ? codePoints.slice(0, codePoints.length - 1).join('') : '';
}

export function createEmptyDirectImeStagingState(): DirectImeStagingState {
  return {
    pendingRemoteDeletes: 0,
    pendingText: '',
    remoteCommittedTail: '',
    revisionCount: 0,
    lastMutationAtMs: 0,
    lastFlushAtMs: 0,
  };
}

export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

export function isSinglePrintableAscii(text: string): boolean {
  if (text.length !== 1) return false;
  const code = text.charCodeAt(0);
  return code >= 0x20 && code <= 0x7e;
}

function clampTailCodePoints(codePoints: readonly string[]): string {
  if (codePoints.length <= DIRECT_IME_REMOTE_TAIL_LIMIT) {
    return codePoints.join('');
  }
  return codePoints.slice(codePoints.length - DIRECT_IME_REMOTE_TAIL_LIMIT).join('');
}

export function applyDirectImeStagingEdit(
  state: DirectImeStagingState,
  edit: DirectImeStagingEditInput,
): DirectImeStagingState {
  const maxBurst = edit.maxBackspaceBurst ?? 256;
  const safeDeleteCount = Math.max(0, Math.min(maxBurst, Math.trunc(edit.deleteCount) || 0));
  const pendingCodePoints = Array.from(state.pendingText);
  const localDeleted = Math.min(safeDeleteCount, pendingCodePoints.length);
  const overflowDeletes = safeDeleteCount - localDeleted;
  const remainingPending = pendingCodePoints.slice(0, pendingCodePoints.length - localDeleted).join('');
  const pendingRemoteDeletes = Math.min(maxBurst, state.pendingRemoteDeletes + overflowDeletes);
  const pendingText = `${remainingPending}${edit.insertText}`;
  const hadPending = state.pendingRemoteDeletes > 0 || state.pendingText.length > 0;
  const revisionCount = (hadPending || safeDeleteCount > 0) ? state.revisionCount + 1 : 0;
  return {
    pendingRemoteDeletes,
    pendingText,
    remoteCommittedTail: state.remoteCommittedTail,
    revisionCount,
    lastMutationAtMs: edit.nowMs,
    lastFlushAtMs: state.lastFlushAtMs,
  };
}

export function resolveDirectImeStagingFlush(
  state: DirectImeStagingState,
  nowMs: number,
): DirectImeStagingFlushPayload {
  const tailCps = Array.from(state.remoteCommittedTail);
  const pendingCps = Array.from(state.pendingText);
  let deleteCount = state.pendingRemoteDeletes;
  let insertText = state.pendingText;

  if (state.pendingRemoteDeletes > 0 && state.pendingRemoteDeletes <= tailCps.length) {
    const deletedTail = tailCps.slice(tailCps.length - state.pendingRemoteDeletes);
    const minLen = Math.min(deletedTail.length, pendingCps.length);
    let commonPrefixCount = 0;
    while (commonPrefixCount < minLen && deletedTail[commonPrefixCount] === pendingCps[commonPrefixCount]) {
      commonPrefixCount += 1;
    }
    deleteCount = state.pendingRemoteDeletes - commonPrefixCount;
    insertText = pendingCps.slice(commonPrefixCount).join('');
  }

  const keptTailCount = Math.max(0, tailCps.length - state.pendingRemoteDeletes);
  const remoteCommittedTail = clampTailCodePoints([...tailCps.slice(0, keptTailCount), ...pendingCps]);

  return {
    deleteCount,
    insertText,
    nextState: {
      pendingRemoteDeletes: 0,
      pendingText: '',
      remoteCommittedTail,
      revisionCount: 0,
      lastMutationAtMs: nowMs,
      lastFlushAtMs: nowMs,
    },
  };
}

export function discardDirectImeStagingPending(
  state: DirectImeStagingState,
): DirectImeStagingState {
  return {
    ...state,
    pendingRemoteDeletes: 0,
    pendingText: '',
    revisionCount: 0,
  };
}

export function recordDirectImeRemoteTailCommit(
  state: DirectImeStagingState,
  deleteCount: number,
  insertText: string,
  nowMs: number,
): DirectImeStagingState {
  const safeDeleteCount = Math.max(0, Math.trunc(deleteCount) || 0);
  const tailCps = Array.from(state.remoteCommittedTail);
  const keptTailCount = Math.max(0, tailCps.length - safeDeleteCount);
  const remoteCommittedTail = clampTailCodePoints([...tailCps.slice(0, keptTailCount), ...Array.from(insertText)]);
  return {
    ...state,
    remoteCommittedTail,
    lastFlushAtMs: nowMs,
  };
}
