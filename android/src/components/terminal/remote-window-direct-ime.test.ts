import { describe, expect, it } from 'vitest';
import {
  DIRECT_IME_COMMIT_DEDUPE_TABLE,
  DIRECT_IME_CROSS_CHANNEL_DEDUPE_MS,
  DIRECT_IME_FLUSH_POLICY_TABLE,
  DIRECT_IME_SAME_CHANNEL_DEDUPE_MS,
  DIRECT_IME_SENTINEL,
  DIRECT_IME_STABILIZE_APPEND_BURST_MS,
  DIRECT_IME_STABILIZE_BURST_MS,
  DIRECT_IME_STABILIZE_INITIAL_MS,
  DIRECT_IME_STABILIZE_POLICY_TABLE,
  DIRECT_IME_TEXT_DISPATCH_TABLE,
  applyDirectImeStagingEdit,
  computeDirectImeDelta,
  countCodePoints,
  createEmptyDirectImeStagingState,
  decideDirectImeFlushAction,
  decideDirectImeStabilizeAction,
  decideDirectImeTextDispatch,
  discardDirectImeStagingPending,
  dropLastCodePoint,
  isSinglePrintableAscii,
  resolveDirectImeStagingFlush,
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

  it('decides flush action via WASM table and flips behavior on table swap', () => {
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
        forceImmediateBulkDelete: true,
      }),
    ).toBe('dispatch-delta');

    const swapped = DIRECT_IME_FLUSH_POLICY_TABLE.map((row) =>
      row.action === 'coalesce-bulk-delete' ? { ...row, action: 'dispatch-delta' as const } : row,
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

  it('deduplicates multi-char same-channel voice re-commits and cross-channel duplicates via WASM table without blocking repeated single chars', () => {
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
    const swapped = DIRECT_IME_COMMIT_DEDUPE_TABLE.map((row) =>
      row.sameChannel === true && row.isMultiChar === true ? { ...row, suppress: false } : row,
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

  it('routes text dispatch via WASM table and flips behavior on table swap', () => {
    expect(decideDirectImeTextDispatch({ transportReady: false, textKind: 'plain-text' })).toEqual({
      transportReady: false,
      textKind: 'plain-text',
      route: 'enqueue-fifo',
      resetBufferOnSuccess: false,
    });
    expect(decideDirectImeTextDispatch({ transportReady: true, textKind: 'text-with-trailing-enter' })).toEqual({
      transportReady: true,
      textKind: 'text-with-trailing-enter',
      route: 'send-text-then-enter',
      resetBufferOnSuccess: true,
    });

    const swapped = DIRECT_IME_TEXT_DISPATCH_TABLE.map((row) =>
      row.transportReady && row.textKind === 'plain-text' ? { ...row, resetBufferOnSuccess: true } : row,
    );
    expect(decideDirectImeTextDispatch({ transportReady: true, textKind: 'plain-text' }, swapped).resetBufferOnSuccess).toBe(true);
  });

  it('absorbs local staging edits, cancels common prefix against committed tail, and discards cleanly', () => {
    expect(countCodePoints('你好🚀')).toBe(3);
    expect(isSinglePrintableAscii('a')).toBe(true);
    expect(isSinglePrintableAscii('你')).toBe(false);
    expect(isSinglePrintableAscii('ab')).toBe(false);
    expect(isSinglePrintableAscii('\n')).toBe(false);

    // Local delete absorbs pending text without producing remote backspaces.
    let state = createEmptyDirectImeStagingState();
    state = applyDirectImeStagingEdit(state, { deleteCount: 0, insertText: '现在输入', nowMs: 100 });
    state = applyDirectImeStagingEdit(state, { deleteCount: 4, insertText: '', nowMs: 120 });
    expect(state.pendingText).toBe('');
    expect(state.pendingRemoteDeletes).toBe(0);
    expect(state.revisionCount).toBe(1);

    // Replacement inside pending text keeps zero remote deletes and only latest text.
    state = applyDirectImeStagingEdit(state, { deleteCount: 0, insertText: '现在输入会在浏览器', nowMs: 140 });
    const flushed = resolveDirectImeStagingFlush(state, 990);
    expect(flushed.deleteCount).toBe(0);
    expect(flushed.insertText).toBe('现在输入会在浏览器');
    expect(flushed.nextState.remoteCommittedTail).toBe('现在输入会在浏览器');

    // Overflow delete against remoteCommittedTail computes minimal common-prefix diff.
    let post = applyDirectImeStagingEdit(flushed.nextState, { deleteCount: 9, insertText: '', nowMs: 1100 });
    expect(post.pendingRemoteDeletes).toBe(9);
    post = applyDirectImeStagingEdit(post, { deleteCount: 0, insertText: '现在输入会在浏览器里面', nowMs: 1120 });
    const diffFlushed = resolveDirectImeStagingFlush(post, 1970);
    expect(diffFlushed.deleteCount).toBe(0);
    expect(diffFlushed.insertText).toBe('里面');
    expect(diffFlushed.nextState.remoteCommittedTail).toBe('现在输入会在浏览器里面');

    // Code-point-safe delete handles surrogate pairs cleanly.
    let emojiState = createEmptyDirectImeStagingState();
    emojiState = applyDirectImeStagingEdit(emojiState, { deleteCount: 0, insertText: '你好🚀', nowMs: 2000 });
    emojiState = applyDirectImeStagingEdit(emojiState, { deleteCount: 1, insertText: '🎉', nowMs: 2010 });
    expect(emojiState.pendingText).toBe('你好🎉');

    // Discard preserves remoteCommittedTail while dropping pending edits.
    const pendingBeforeDiscard = applyDirectImeStagingEdit(diffFlushed.nextState, { deleteCount: 2, insertText: '草稿', nowMs: 2100 });
    const discarded = discardDirectImeStagingPending(pendingBeforeDiscard);
    expect(discarded.pendingText).toBe('');
    expect(discarded.pendingRemoteDeletes).toBe(0);
    expect(discarded.remoteCommittedTail).toBe('现在输入会在浏览器里面');
  });

  it('decides stabilization via WASM table across all rows and flips behavior on table swap', () => {
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: false,
      hasTrailingEnter: false,
      deleteCount: 4,
      insertText: '',
      hadPendingBefore: true,
      revisionCount: 1,
      lastFlushAtMs: 0,
      nowMs: 1000,
    })).toMatchObject({ action: 'noop', delayMs: 0 });

    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: true,
      deleteCount: 0,
      insertText: '你好',
      hadPendingBefore: true,
      revisionCount: 2,
      lastFlushAtMs: 900,
      nowMs: 1000,
    })).toMatchObject({ action: 'flush-and-enter', delayMs: 0 });

    // Single printable ASCII when idle flushes immediately (0ms).
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 0,
      insertText: 'a',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 990,
      nowMs: 1000,
    })).toMatchObject({ action: 'flush-now', delayMs: 0 });

    // Single Backspace when idle outside burst flushes immediately (0ms).
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 1,
      insertText: '',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 1000,
      nowMs: 2500,
    })).toMatchObject({ action: 'flush-now', delayMs: 0 });

    // Single Backspace inside recent burst window (400ms) stages 180ms.
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 1,
      insertText: '',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 1000,
      nowMs: 1200,
    })).toMatchObject({ action: 'stage-burst', delayMs: DIRECT_IME_STABILIZE_BURST_MS });

    // Initial multi-char CJK voice segment stages 60ms.
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 0,
      insertText: '你好',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 0,
      nowMs: 1000,
    })).toMatchObject({ action: 'stage-initial', delayMs: DIRECT_IME_STABILIZE_INITIAL_MS });

    // Follow-up non-deleting revision stages short burst delay (24ms).
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 0,
      insertText: '你好世界',
      hadPendingBefore: true,
      revisionCount: 1,
      lastFlushAtMs: 0,
      nowMs: 1200,
    })).toMatchObject({ action: 'stage-burst', delayMs: DIRECT_IME_STABILIZE_APPEND_BURST_MS });

    // Bulk delete stages 180ms.
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 4,
      insertText: '',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 0,
      nowMs: 5000,
    })).toMatchObject({ action: 'stage-burst', delayMs: DIRECT_IME_STABILIZE_BURST_MS });

    // Table swap flips stage-burst -> flush-now.
    const swapped = DIRECT_IME_STABILIZE_POLICY_TABLE.map((row) =>
      row.action === 'stage-burst' ? { ...row, action: 'flush-now' as const, delayMs: 0 } : row,
    );
    expect(decideDirectImeStabilizeAction({
      hasPendingWork: true,
      hasTrailingEnter: false,
      deleteCount: 4,
      insertText: '',
      hadPendingBefore: false,
      revisionCount: 0,
      lastFlushAtMs: 0,
      nowMs: 5000,
    }, swapped)).toMatchObject({ action: 'flush-now', delayMs: 0 });
  });
});
