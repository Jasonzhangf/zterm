// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_COMMON_PRESETS,
  buildRemoteWindowShortcutFromTokens,
  createDefaultRemoteWindowShortcutActions,
  moveRemoteWindowShortcutAction,
  normalizeRemoteWindowShortcutActions,
  togglePcShortcutCardInCatalog,
} from './remote-window-shortcut-actions';
import {
  readStoredRemoteWindowShortcutActions,
  writeStoredRemoteWindowShortcutActions,
} from '../hooks/useRemoteWindowShortcutStorage';

describe('remote-window-shortcut-actions', () => {
  it('provides independent streaming defaults including Cmd+C/V, nav keys, and text phrases', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const labels = defaults.map((item) => item.label);
    expect(labels).toContain('远端⌘C');
    expect(labels).toContain('远端⌘V');
    expect(labels).toContain('Esc');
    expect(labels).toContain('Bksp');
    expect(labels).toContain('Space');
    expect(labels).toContain('继续执行');
    expect(labels).toContain('批准');
    expect(labels).not.toContain('同意');
    expect(labels).not.toContain('用中文解释');
  });

  it('retires replaced built-in phrases while preserving custom phrases on normalize', () => {
    const normalized = normalizeRemoteWindowShortcutActions([
      { id: 'rw-preset-continue', label: '继续', sequence: '继续执行\r', order: 0, builtIn: true },
      { id: 'rw-preset-agree', label: '同意', sequence: '同意\r', order: 1, builtIn: true },
      { id: 'rw-preset-explain-zh', label: '用中文解释', sequence: '用中文解释你的做法\r', order: 2, builtIn: true },
      { id: 'custom-note', label: '发版', sequence: '发布版本\r', order: 3 },
    ]);
    const ids = normalized.map((item) => item.id);
    expect(ids).toContain('rw-preset-continue');
    expect(ids).toContain('rw-preset-approve');
    expect(ids).toContain('custom-note');
    expect(ids).not.toContain('rw-preset-agree');
    expect(ids).not.toContain('rw-preset-explain-zh');
    expect(normalized.find((item) => item.id === 'rw-preset-continue')?.label).toBe('继续执行');
  });

  it('encodes GUI modifier combinations that TUI VT composer cannot represent', () => {
    const cmdA = buildRemoteWindowShortcutFromTokens([
      { label: 'Command', kind: 'modifier', modifier: 'metaKey' },
      { label: 'a', kind: 'text', sequence: 'a' },
    ]);
    expect(cmdA.error).toBe('');
    expect(cmdA.keyInput).toEqual({ key: 'a', code: 'KeyA', metaKey: true });

    const optLeft = buildRemoteWindowShortcutFromTokens([
      { label: 'Option', kind: 'modifier', modifier: 'altKey' },
      { label: '←', kind: 'key', key: 'ArrowLeft', code: 'ArrowLeft' },
    ]);
    expect(optLeft.error).toBe('');
    expect(optLeft.keyInput).toEqual({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });

    const modOnly = buildRemoteWindowShortcutFromTokens([
      { label: 'Command', kind: 'modifier', modifier: 'metaKey' },
    ]);
    expect(modOnly.error).toBe('请再选择一个主按键或输入单个字符');
  });

  it('normalizes and reorders streaming shortcuts cleanly', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const moved = moveRemoteWindowShortcutAction(defaults, 0, 2);
    expect(moved[2].id).toBe(defaults[0].id);
    expect(normalizeRemoteWindowShortcutActions(null).length).toBe(defaults.length);
  });

  it('pins and toggles PC keyboard system shortcut cards inside the active quick panel catalog', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const added = togglePcShortcutCardInCatalog(defaults, {
      top: '⌘+S',
      bottom: '保存',
      key: 's',
      code: 'KeyS',
      mods: { meta: true },
    });
    const saveItem = added.find((item) => item.label === '保存');
    expect(saveItem).toBeTruthy();
    expect(saveItem?.category).toBe('combo');
    expect(saveItem?.inQuickPanel).toBe(true);
    expect(saveItem?.pinnedToStrip).toBe(true);

    const toggledOff = togglePcShortcutCardInCatalog(added, {
      top: '⌘+S',
      bottom: '保存',
      key: 's',
      code: 'KeyS',
      mods: { meta: true },
    });
    expect(toggledOff.find((item) => item.id === saveItem!.id)?.inQuickPanel).toBe(false);
  });

  it('keeps Command+B (边栏⌘B) in defaults and common presets', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const defaultCmdB = defaults.find(
      (item) => item.keyInput?.key === 'b' && item.keyInput?.code === 'KeyB' && item.keyInput?.metaKey === true,
    );
    expect(defaultCmdB?.label).toBe('边栏⌘B');
    expect(defaultCmdB?.category).toBe('combo');

    const presetCmdB = REMOTE_WINDOW_COMMON_PRESETS.find(
      (item) => item.keyInput?.key === 'b' && item.keyInput?.code === 'KeyB' && item.keyInput?.metaKey === true,
    );
    expect(presetCmdB?.label).toBe('边栏⌘B');
  });

  it('pins Enter by default and migrates persisted catalogs once without overriding later unpins', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    expect(defaults.find((item) => item.id === 'rw-preset-enter')?.pinnedToStrip).toBe(true);

    window.localStorage.clear();
    const legacy = defaults.map((item) =>
      item.id === 'rw-preset-enter' ? { ...item, pinnedToStrip: false } : item,
    );
    window.localStorage.setItem('zterm:remote-window-shortcuts:v1', JSON.stringify({ items: legacy, updatedAt: 100 }));

    const migrated = readStoredRemoteWindowShortcutActions();
    expect(migrated.find((item) => item.id === 'rw-preset-enter')?.pinnedToStrip).toBe(true);

    const manuallyUnpinned = migrated.map((item) =>
      item.id === 'rw-preset-enter' ? { ...item, pinnedToStrip: false } : item,
    );
    writeStoredRemoteWindowShortcutActions(manuallyUnpinned);
    const reread = readStoredRemoteWindowShortcutActions();
    expect(reread.find((item) => item.id === 'rw-preset-enter')?.pinnedToStrip).toBe(false);
  });
});
