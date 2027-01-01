import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DIRECT_IME_MAX_HOLD_MS,
  DIRECT_IME_STABILIZE_INITIAL_MS,
} from './remote-window-direct-ime';
import {
  createDirectImeStabilizerRuntime,
  type DirectImeStabilizerCommitPayload,
} from './remote-window-direct-ime-runtime';

describe('createDirectImeStabilizerRuntime max-hold cap', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('commits continuous Chinese typing within 220ms instead of starving past 1s', () => {
    const commits: DirectImeStabilizerCommitPayload[] = [];
    const runtime = createDirectImeStabilizerRuntime({
      ownerId: 'cap-test',
      onCommit: (payload) => commits.push(payload),
    });

    try {
      runtime.ingestEdit({ deleteCount: 0, insertText: '你', hasTrailingEnter: false, source: 'android-ime' });
      // Wait 50ms (< 60ms initial delay), then keep revising every 50ms.
      vi.advanceTimersByTime(50);
      runtime.ingestEdit({ deleteCount: 0, insertText: '好', hasTrailingEnter: false, source: 'android-ime' });
      expect(commits).toHaveLength(0);

      vi.advanceTimersByTime(50); // t=100ms
      runtime.ingestEdit({ deleteCount: 0, insertText: '世', hasTrailingEnter: false, source: 'android-ime' });
      expect(commits).toHaveLength(0);

      vi.advanceTimersByTime(50); // t=150ms
      runtime.ingestEdit({ deleteCount: 0, insertText: '界', hasTrailingEnter: false, source: 'android-ime' });
      expect(commits).toHaveLength(0);

      vi.advanceTimersByTime(DIRECT_IME_MAX_HOLD_MS - 150); // t=220ms
      expect(commits).toHaveLength(1);
      expect(commits[0]).toEqual({
        deleteCount: 0,
        insertText: '你好世界',
        appendEnter: false,
        source: 'android-ime',
      });
    } finally {
      runtime.dispose();
    }
  });

  it('still absorbs rapid delete+replace edits within the 60-180ms stabilize window', () => {
    const commits: DirectImeStabilizerCommitPayload[] = [];
    const runtime = createDirectImeStabilizerRuntime({
      ownerId: 'absorb-test',
      onCommit: (payload) => commits.push(payload),
    });

    try {
      runtime.ingestEdit({ deleteCount: 0, insertText: '你好', hasTrailingEnter: false, source: 'android-ime' });
      vi.advanceTimersByTime(DIRECT_IME_STABILIZE_INITIAL_MS - 20);
      runtime.ingestEdit({ deleteCount: 2, insertText: '您好', hasTrailingEnter: false, source: 'android-ime' });
      expect(commits).toHaveLength(0);

      vi.advanceTimersByTime(DIRECT_IME_MAX_HOLD_MS);
      expect(commits).toHaveLength(1);
      expect(commits[0]).toEqual({
        deleteCount: 0,
        insertText: '您好',
        appendEnter: false,
        source: 'android-ime',
      });
    } finally {
      runtime.dispose();
    }
  });
});
