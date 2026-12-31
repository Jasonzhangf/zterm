import { describe, expect, it } from 'vitest';
import {
  DIRECT_IME_COMMIT_DEDUPE_RULES,
  DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS,
  DIRECT_IME_FLUSH_POLICY_RULES,
  DIRECT_IME_SAME_CHANNEL_DEDUPE_MS,
  DIRECT_IME_SENTINEL,
  computeDirectImeDelta,
  decideDirectImeFlushAction,
  dropLastCodePoint,
  shouldSuppressDirectImeDuplicateCommit,
} from './remote-window-direct-ime';

describe('remote-window-direct-ime operators', () => {
  it('computes minimal surrogate-pair-safe diffs and tracks sentinel presence', () => {
    expect(
      computeDirectImeDelta({ prevCommitted: '', rawValue: `${DIRECT_IME_SENTINEL}你好` }),
    ).toEqual({
      kind: 'delta',
      deleteCount: 0,
      insertText: '你好',
      nextCommitted: '你好',
      needsSentinelRestore: false,
    });

    expect(
      computeDirectImeDelta({ prevCommitted: '现在输入', rawValue: `${DIRECT_IME_SENTINEL}现在输入会在浏览器` }),
    ).toEqual({
      kind: 'delta',
      deleteCount: 0,
      insertText: '会在浏览器',
      nextCommitted: '现在输入会在浏览器',
      needsSentinelRestore: false,
    });

    expect(
      computeDirectImeDelta({ prevCommitted: '你好😀', rawValue: `${DIRECT_IME_SENTINEL}你好🚀` }),
    ).toEqual({
      kind: 'delta',
      deleteCount: 1,
      insertText: '🚀',
      nextCommitted: '你好🚀',
      needsSentinelRestore: false,
    });

    expect(
      computeDirectImeDelta({ prevCommitted: 'abc', rawValue: 'abc' }),
    ).toEqual({
      kind: 'noop',
      deleteCount: 0,
      insertText: '',
      nextCommitted: 'abc',
      needsSentinelRestore: true,
    });

    expect(
      computeDirectImeDelta({ prevCommitted: '', rawValue: '' }),
    ).toEqual({
      kind: 'backspace-empty',
      deleteCount: 1,
      insertText: '',
      nextCommitted: '',
      needsSentinelRestore: true,
    });

    expect(dropLastCodePoint('你好🚀')).toBe('你好');
    expect(dropLastCodePoint('')).toBe('');
  });

  it('decides flush action via table and flips behavior on table swap', () => {
    expect(
      decideDirectImeFlushAction({
        inputBlocked: false,
        inputDockExpanded: false,
        isComposingRef: false,
        nativeIsComposing: true,
        inputType: 'insertText',
        deltaKind: 'delta',
        deleteCount: 0,
        insertTextLength: 4,
      }),
    ).toBe('defer-composing');

    expect(
      decideDirectImeFlushAction({
        inputBlocked: false,
        inputDockExpanded: false,
        isComposingRef: false,
        nativeIsComposing: false,
        inputType: 'insertCompositionText',
        deltaKind: 'delta',
        deleteCount: 0,
        insertTextLength: 2,
      }),
    ).toBe('defer-composing');

    expect(
      decideDirectImeFlushAction({
        inputBlocked: false,
        inputDockExpanded: false,
        isComposingRef: false,
        nativeIsComposing: false,
        inputType: 'deleteContentBackward',
        deltaKind: 'delta',
        deleteCount: 4,
        insertTextLength: 0,
      }),
    ).toBe('coalesce-bulk-delete');

    const swapped = DIRECT_IME_FLUSH_POLICY_RULES.map((rule) =>
      rule.id === 'coalesce-bulk-delete' ? { ...rule, action: 'dispatch-delta' as const } : rule,
    );
    expect(
      decideDirectImeFlushAction(
        {
          inputBlocked: false,
          inputDockExpanded: false,
          isComposingRef: false,
          nativeIsComposing: false,
          inputType: 'deleteContentBackward',
          deltaKind: 'delta',
          deleteCount: 4,
          insertTextLength: 0,
        },
        swapped,
      ),
    ).toBe('dispatch-delta');
  });

  it('deduplicates multi-char same-channel voice re-commits and cross-channel duplicates without blocking repeated single chars', () => {
    const proxyCommit = { text: '现在输入会在浏览器', atMs: 1000, source: 'proxy' as const };
    expect(
      shouldSuppressDirectImeDuplicateCommit({
        text: '现在输入会在浏览器',
        deleteCount: 0,
        source: 'proxy',
        nowMs: 1000 + DIRECT_IME_SAME_CHANNEL_DEDUPE_MS - 1,
        lastCommit: proxyCommit,
      }),
    ).toBe(true);
    expect(
      shouldSuppressDirectImeDuplicateCommit({
        text: '现在输入会在浏览器',
        deleteCount: 0,
        source: 'proxy',
        nowMs: 1000 + DIRECT_IME_SAME_CHANNEL_DEDUPE_MS,
        lastCommit: proxyCommit,
      }),
    ).toBe(false);

    // Cross-channel duplicate suppresses even single-char text within 600ms.
    const singleCharNative = { text: '好', atMs: 2000, source: 'harmony-native' as const };
    expect(
      shouldSuppressDirectImeDuplicateCommit({
        text: '好',
        deleteCount: 0,
        source: 'proxy',
        nowMs: 2000 + DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS - 1,
        lastCommit: singleCharNative,
      }),
    ).toBe(true);

    // Repeated single-char keystrokes on same channel are NEVER suppressed.
    const singleCharProxy = { text: 'a', atMs: 3000, source: 'proxy' as const };
    expect(
      shouldSuppressDirectImeDuplicateCommit({
        text: 'a',
        deleteCount: 0,
        source: 'proxy',
        nowMs: 3020,
        lastCommit: singleCharProxy,
      }),
    ).toBe(false);

    // Replacing edits (deleteCount > 0) are NEVER suppressed.
    expect(
      shouldSuppressDirectImeDuplicateCommit({
        text: '现在输入会在浏览器',
        deleteCount: 2,
        source: 'proxy',
        nowMs: 1050,
        lastCommit: proxyCommit,
      }),
    ).toBe(false);

    // Table swap flips dedupe decision.
    const swapped = DIRECT_IME_COMMIT_DEDUPE_RULES.map((rule) =>
      rule.id === 'same-channel-multi-char-voice-recommit' ? { ...rule, suppress: false } : rule,
    );
    expect(
      shouldSuppressDirectImeDuplicateCommit(
        {
          text: '现在输入会在浏览器',
          deleteCount: 0,
          source: 'proxy',
          nowMs: 1100,
          lastCommit: proxyCommit,
        },
        swapped,
      ),
    ).toBe(false);
  });
});
