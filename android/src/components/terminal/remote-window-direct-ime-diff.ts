// Pure continuous Unicode code-point delta calculation for direct-IME proxy.
// Zero policy decisions live here; policy evaluation lives in remote-window-direct-ime.ts.

export const DIRECT_IME_SENTINEL = '\u200b';

export type DirectImeDeltaKind = 'noop' | 'backspace-empty' | 'delta';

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
