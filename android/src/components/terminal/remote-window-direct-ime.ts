import {
  DIRECT_IME_COMMIT_DEDUPE_TABLE,
  DIRECT_IME_FLUSH_POLICY_TABLE,
  DIRECT_IME_STABILIZE_POLICY_TABLE,
  DIRECT_IME_TEXT_DISPATCH_TABLE,
} from './remote-window-direct-ime.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { HarmonyImeTextKind } from './remote-window-bottom-docks-policy';
import {
  isSinglePrintableAscii,
  type DirectImeDeltaKind,
} from './remote-window-direct-ime-diff';

export {
  DIRECT_IME_REMOTE_TAIL_LIMIT,
  DIRECT_IME_SENTINEL,
  applyDirectImeStagingEdit,
  computeDirectImeDelta,
  countCodePoints,
  createEmptyDirectImeStagingState,
  discardDirectImeStagingPending,
  dropLastCodePoint,
  isSinglePrintableAscii,
  recordDirectImeRemoteTailCommit,
  resolveDirectImeStagingFlush,
  type DirectImeDeltaInput,
  type DirectImeDeltaKind,
  type DirectImeDeltaResult,
  type DirectImeStagingEditInput,
  type DirectImeStagingFlushPayload,
  type DirectImeStagingState,
} from './remote-window-direct-ime-diff';

export const DIRECT_IME_BULK_DELETE_COALESCE_MS = 16;
export const DIRECT_IME_SAME_CHANNEL_DEDUPE_MS = 450;
export const DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS = 600;
export const DIRECT_IME_MAX_BACKSPACE_BURST = 256;
export const DIRECT_IME_STABILIZE_INITIAL_MS = 16;
export const DIRECT_IME_STABILIZE_APPEND_BURST_MS = 24;
export const DIRECT_IME_STABILIZE_BURST_MS = 120;
export const DIRECT_IME_RECENT_BURST_WINDOW_MS = 400;
export const DIRECT_IME_MAX_HOLD_MS = 140;

export type DirectImeFlushAction =
  | 'reset-only'
  | 'defer-composing'
  | 'noop'
  | 'send-backspace-and-reset'
  | 'coalesce-bulk-delete'
  | 'dispatch-delta';

export type DirectImeStabilizeAction =
  | 'noop'
  | 'flush-now'
  | 'flush-and-enter'
  | 'stage-initial'
  | 'stage-burst';

export type DirectImeCommitSource = 'proxy' | 'harmony-native' | 'android-ime';

export type DirectImeTextDispatchRoute =
  | 'enqueue-fifo'
  | 'send-enter-only'
  | 'send-text-then-enter'
  | 'send-text-only';

export interface DirectImeFlushPolicyRow {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean | undefined;
  readonly composing: boolean | undefined;
  readonly deltaKind: DirectImeDeltaKind | undefined;
  readonly isBulkDeleteOnly: boolean | undefined;
  readonly forceImmediateBulkDelete: boolean | undefined;
  readonly action: DirectImeFlushAction;
}

export interface DirectImeFlushPolicyInput {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean;
  readonly isComposingRef: boolean;
  readonly nativeIsComposing: boolean;
  readonly inputType: string;
  readonly deltaKind: DirectImeDeltaKind;
  readonly deleteCount: number;
  readonly insertTextLength: number;
  readonly forceImmediateBulkDelete?: boolean;
}

export interface DirectImeCommitRecord {
  readonly text: string;
  readonly atMs: number;
  readonly source: DirectImeCommitSource;
}

export interface DirectImeCommitDedupeRow {
  readonly hasLastCommit: boolean;
  readonly hasText: boolean | undefined;
  readonly isReplacing: boolean | undefined;
  readonly exactMatch: boolean | undefined;
  readonly sameChannel: boolean | undefined;
  readonly withinCrossWindow: boolean | undefined;
  readonly withinSameWindow: boolean | undefined;
  readonly isMultiChar: boolean | undefined;
  readonly suppress: boolean;
}

export interface DirectImeCommitDedupeInput {
  readonly text: string;
  readonly deleteCount: number;
  readonly source: DirectImeCommitSource;
  readonly nowMs: number;
  readonly lastCommit: DirectImeCommitRecord | null;
}

export interface DirectImeTextDispatchRow {
  readonly transportReady: boolean;
  readonly textKind: HarmonyImeTextKind;
  readonly route: DirectImeTextDispatchRoute;
  readonly resetBufferOnSuccess: boolean;
}

export interface DirectImeTextDispatchInput {
  readonly transportReady: boolean;
  readonly textKind: HarmonyImeTextKind;
}

export interface DirectImeStabilizePolicyRow {
  readonly hasPendingWork: boolean;
  readonly hasTrailingEnter: boolean | undefined;
  readonly hasDeleteInEdit: boolean | undefined;
  readonly isSingleBackspaceOnly: boolean | undefined;
  readonly isSingleAsciiInsertOnly: boolean | undefined;
  readonly hadPendingBefore: boolean | undefined;
  readonly inRevisionBurst: boolean | undefined;
  readonly action: DirectImeStabilizeAction;
  readonly delayMs: number;
}

export interface DirectImeStabilizePolicyInput {
  readonly hasPendingWork: boolean;
  readonly hasTrailingEnter: boolean;
  readonly deleteCount: number;
  readonly insertText: string;
  readonly hadPendingBefore: boolean;
  readonly revisionCount: number;
  readonly lastFlushAtMs: number;
  readonly nowMs: number;
}

export function decideDirectImeFlushAction(
  input: DirectImeFlushPolicyInput,
  table: readonly DirectImeFlushPolicyRow[] = DIRECT_IME_FLUSH_POLICY_TABLE,
): DirectImeFlushAction {
  return decideWorkspaceExact(table, {
    inputBlocked: input.inputBlocked,
    inputDockExpanded: input.inputDockExpanded,
    composing: input.isComposingRef || input.nativeIsComposing || input.inputType === 'insertCompositionText',
    deltaKind: input.deltaKind,
    isBulkDeleteOnly: input.deleteCount > 1 && input.insertTextLength === 0,
    forceImmediateBulkDelete: Boolean(input.forceImmediateBulkDelete),
  }).action;
}

export function shouldSuppressDirectImeDuplicateCommit(
  input: DirectImeCommitDedupeInput,
  table: readonly DirectImeCommitDedupeRow[] = DIRECT_IME_COMMIT_DEDUPE_TABLE,
): boolean {
  const hasLastCommit = input.lastCommit !== null;
  const elapsedMs = input.nowMs - (input.lastCommit?.atMs ?? -1);
  return decideWorkspaceExact(table, {
    hasLastCommit,
    hasText: input.text.length > 0,
    isReplacing: input.deleteCount > 0,
    exactMatch: input.text === (input.lastCommit?.text ?? ''),
    sameChannel: input.source === input.lastCommit?.source,
    withinCrossWindow: elapsedMs < DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS,
    withinSameWindow: elapsedMs < DIRECT_IME_SAME_CHANNEL_DEDUPE_MS,
    isMultiChar: input.text.length >= 2,
  }).suppress;
}

export function decideDirectImeTextDispatch(
  input: DirectImeTextDispatchInput,
  table: readonly DirectImeTextDispatchRow[] = DIRECT_IME_TEXT_DISPATCH_TABLE,
): DirectImeTextDispatchRow {
  return decideWorkspaceExact(table, {
    transportReady: input.transportReady,
    textKind: input.textKind,
  });
}

export function decideDirectImeStabilizeAction(
  input: DirectImeStabilizePolicyInput,
  table: readonly DirectImeStabilizePolicyRow[] = DIRECT_IME_STABILIZE_POLICY_TABLE,
): DirectImeStabilizePolicyRow {
  const hasDeleteInEdit = input.deleteCount > 0;
  const inRevisionBurst = input.revisionCount > 0
    || (input.lastFlushAtMs > 0 && input.nowMs - input.lastFlushAtMs < DIRECT_IME_RECENT_BURST_WINDOW_MS);
  return decideWorkspaceExact(table, {
    hasPendingWork: input.hasPendingWork,
    hasTrailingEnter: input.hasTrailingEnter,
    hasDeleteInEdit,
    isSingleBackspaceOnly: input.deleteCount === 1 && input.insertText.length === 0,
    isSingleAsciiInsertOnly: !hasDeleteInEdit && isSinglePrintableAscii(input.insertText),
    hadPendingBefore: input.hadPendingBefore,
    inRevisionBurst,
  });
}

export {
  DIRECT_IME_FLUSH_POLICY_TABLE,
  DIRECT_IME_COMMIT_DEDUPE_TABLE,
  DIRECT_IME_TEXT_DISPATCH_TABLE,
  DIRECT_IME_STABILIZE_POLICY_TABLE,
};
