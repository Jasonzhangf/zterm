// Pure table-driven direct-IME delta, flush policy, and commit deduplication helpers.

export const DIRECT_IME_SENTINEL = '\u200b';
export const DIRECT_IME_BULK_DELETE_COALESCE_MS = 16;
export const DIRECT_IME_SAME_CHANNEL_DEDUPE_MS = 450;
export const DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS = 600;
export const DIRECT_IME_MAX_BACKSPACE_BURST = 256;

export type DirectImeDeltaKind = 'noop' | 'backspace-empty' | 'delta';
export type DirectImeFlushAction =
  | 'reset-only'
  | 'defer-composing'
  | 'noop'
  | 'send-backspace-and-reset'
  | 'coalesce-bulk-delete'
  | 'dispatch-delta';
export type DirectImeCommitSource = 'proxy' | 'harmony-native';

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

export interface DirectImeFlushPolicyInput {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean;
  readonly isComposingRef: boolean;
  readonly nativeIsComposing: boolean;
  readonly inputType: string;
  readonly deltaKind: DirectImeDeltaKind;
  readonly deleteCount: number;
  readonly insertTextLength: number;
}

export interface DirectImeFlushPolicyRule {
  readonly id: string;
  readonly matches: (input: DirectImeFlushPolicyInput) => boolean;
  readonly action: DirectImeFlushAction;
}

export const DIRECT_IME_FLUSH_POLICY_RULES: readonly DirectImeFlushPolicyRule[] = Object.freeze([
  {
    id: 'blocked-or-composer-open',
    matches: (i) => i.inputBlocked || i.inputDockExpanded,
    action: 'reset-only',
  },
  {
    id: 'active-composition',
    matches: (i) =>
      i.isComposingRef
      || i.nativeIsComposing
      || i.inputType === 'insertCompositionText',
    action: 'defer-composing',
  },
  {
    id: 'noop',
    matches: (i) => i.deltaKind === 'noop',
    action: 'noop',
  },
  {
    id: 'backspace-empty-sentinel',
    matches: (i) => i.deltaKind === 'backspace-empty',
    action: 'send-backspace-and-reset',
  },
  {
    id: 'coalesce-bulk-delete',
    matches: (i) => i.deleteCount > 1 && i.insertTextLength === 0,
    action: 'coalesce-bulk-delete',
  },
  {
    id: 'dispatch-delta',
    matches: () => true,
    action: 'dispatch-delta',
  },
]);

export interface DirectImeCommitRecord {
  readonly text: string;
  readonly atMs: number;
  readonly source: DirectImeCommitSource;
}

export interface DirectImeCommitDedupeInput {
  readonly text: string;
  readonly deleteCount: number;
  readonly source: DirectImeCommitSource;
  readonly nowMs: number;
  readonly lastCommit: DirectImeCommitRecord | null;
}

export interface DirectImeCommitDedupeRule {
  readonly id: string;
  readonly matches: (input: DirectImeCommitDedupeInput) => boolean;
  readonly suppress: boolean;
}

export const DIRECT_IME_COMMIT_DEDUPE_RULES: readonly DirectImeCommitDedupeRule[] = Object.freeze([
  {
    id: 'no-previous-or-empty-or-replacing',
    matches: (i) => !i.lastCommit || !i.text || i.deleteCount > 0,
    suppress: false,
  },
  {
    id: 'cross-channel-duplicate',
    matches: (i) =>
      Boolean(i.lastCommit)
      && i.source !== i.lastCommit!.source
      && i.text === i.lastCommit!.text
      && i.nowMs - i.lastCommit!.atMs < DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS,
    suppress: true,
  },
  {
    id: 'same-channel-multi-char-voice-recommit',
    matches: (i) =>
      Boolean(i.lastCommit)
      && i.source === i.lastCommit!.source
      && i.text.length >= 2
      && i.text === i.lastCommit!.text
      && i.nowMs - i.lastCommit!.atMs < DIRECT_IME_SAME_CHANNEL_DEDUPE_MS,
    suppress: true,
  },
  {
    id: 'allow-default',
    matches: () => true,
    suppress: false,
  },
]);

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

export function decideDirectImeFlushAction(
  input: DirectImeFlushPolicyInput,
  table: readonly DirectImeFlushPolicyRule[] = DIRECT_IME_FLUSH_POLICY_RULES,
): DirectImeFlushAction {
  const matched = table.find((rule) => rule.matches(input));
  return matched ? matched.action : 'dispatch-delta';
}

export function shouldSuppressDirectImeDuplicateCommit(
  input: DirectImeCommitDedupeInput,
  table: readonly DirectImeCommitDedupeRule[] = DIRECT_IME_COMMIT_DEDUPE_RULES,
): boolean {
  const matched = table.find((rule) => rule.matches(input));
  return matched ? matched.suppress : false;
}

export function dropLastCodePoint(text: string): string {
  const codePoints = Array.from(text);
  return codePoints.length > 0 ? codePoints.slice(0, codePoints.length - 1).join('') : '';
}
