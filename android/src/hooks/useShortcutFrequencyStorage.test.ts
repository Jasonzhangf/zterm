// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { STORAGE_KEYS } from '../lib/types';
import {
  buildStartupShortcutFrequencyMap,
  SHORTCUT_SMART_SORT_MIN_ITEM_USES,
  SHORTCUT_SMART_SORT_MIN_TOTAL_USES,
  useShortcutFrequencyStorage,
} from './useShortcutFrequencyStorage';

describe('useShortcutFrequencyStorage (startup-only slow sort)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('does not sort before sufficient usage has accumulated', () => {
    const map = buildStartupShortcutFrequencyMap({
      historical: { a: 5, b: 2 },
      recentWindowStart: Date.now(),
      recent: { a: 5 },
      lastDecayAt: Date.now(),
    });
    expect(map).toEqual({});
  });

  it('freezes startup sort map during live session and only applies accumulated stats on next launch', () => {
    const { result, unmount } = renderHook(() => useShortcutFrequencyStorage());
    expect(result.current.getFrequencyMap()).toEqual({});

    // Simulate clicking shortcuts many times in the current session
    act(() => {
      for (let i = 0; i < SHORTCUT_SMART_SORT_MIN_TOTAL_USES + 5; i += 1) {
        result.current.recordShortcutUse(i % 2 === 0 ? 'cmd-v' : 'cmd-c');
      }
      result.current.recordShortcutUse('rare-key');
    });

    // CRITICAL: during the active session, the frequency map MUST stay frozen (never re-sort while tapping)
    expect(result.current.getFrequencyMap()).toEqual({});
    unmount();

    // Next app launch: now accumulated stats (>= 20 total, >= 3 per item) take effect once at startup
    const nextLaunch = renderHook(() => useShortcutFrequencyStorage());
    const startupMap = nextLaunch.result.current.getFrequencyMap();
    expect(startupMap['cmd-v']).toBeGreaterThan(0);
    expect(startupMap['cmd-c']).toBeGreaterThan(0);
    expect(startupMap['rare-key']).toBeUndefined();
    expect(SHORTCUT_SMART_SORT_MIN_ITEM_USES).toBeGreaterThanOrEqual(3);
    expect(localStorage.getItem(STORAGE_KEYS.SHORTCUT_FREQUENCY)).toBeTruthy();
  });
});
