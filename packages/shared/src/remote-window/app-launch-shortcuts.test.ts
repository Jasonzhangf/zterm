import { describe, expect, it } from 'vitest';
import {
  createDefaultRemoteAppLaunchShortcuts,
  normalizeRemoteAppLaunchShortcuts,
  projectTopRemoteAppLaunchShortcuts,
  recordRemoteAppLaunchUse,
  removeRemoteAppLaunchShortcut,
  upsertRemoteAppLaunchShortcut,
} from './app-launch-shortcuts';

describe('remote app launch shortcuts operator', () => {
  it('ranks shortcuts by frequency and projects top 3 + rest', () => {
    let items = createDefaultRemoteAppLaunchShortcuts();
    items = recordRemoteAppLaunchUse(items, 'Finder', 100);
    items = recordRemoteAppLaunchUse(items, 'Finder', 200);
    items = recordRemoteAppLaunchUse(items, 'Finder', 300);
    items = recordRemoteAppLaunchUse(items, 'Finder', 400);

    const { top, rest } = projectTopRemoteAppLaunchShortcuts(items, 3);
    expect(top).toHaveLength(3);
    expect(top[0]?.appName).toBe('Finder');
    expect(top[0]?.launchCount).toBe(4);
    expect(rest.map((item) => item.appName)).toContain('Terminal');
  });

  it('creates custom shortcuts with optional hotkey and removes them cleanly', () => {
    let items = createDefaultRemoteAppLaunchShortcuts();
    items = upsertRemoteAppLaunchShortcut(
      items,
      { appName: 'Antigravity', label: 'Antigravity', shortcutKey: '⌘1' },
      500,
    );
    const created = items.find((item) => item.appName === 'Antigravity');
    expect(created).toBeTruthy();
    expect(created?.shortcutKey).toBe('⌘1');

    items = removeRemoteAppLaunchShortcut(items, created!.id);
    expect(items.some((item) => item.appName === 'Antigravity')).toBe(false);
  });

  it('falls back to defaults when persisted storage is malformed', () => {
    expect(normalizeRemoteAppLaunchShortcuts(null)).toHaveLength(4);
    expect(normalizeRemoteAppLaunchShortcuts([{ bad: true }])).toHaveLength(4);
  });
});
