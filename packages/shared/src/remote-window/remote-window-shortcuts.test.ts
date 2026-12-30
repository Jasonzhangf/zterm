import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAC_QUICKBAR_SHORTCUTS,
  SYSTEM_SHORTCUT_LIBRARY,
  createDefaultMacQuickBarShortcuts,
  deleteShortcutFromCatalog,
  findShortcutByKeySpec,
  groupShortcutsByCategory,
  isShortcutInQuickPanel,
  isShortcutPinnedToStrip,
  listShortcutCategories,
  mergeMacQuickBarWithLegacyAndSynced,
  moveShortcutToTarget,
  moveShortcutWithinCategory,
  normalizeSyncedRemoteWindowShortcuts,
  resolveShortcutCategory,
  setShortcutCategory,
  toggleShortcutInQuickPanel,
  toggleShortcutPinnedToStrip,
  upsertShortcutInCatalog,
  type SyncedRemoteWindowShortcutItem,
} from './remote-window-shortcuts';

describe('remote-window-shortcuts catalog operators', () => {
  it('infers categories and maps aliases cleanly between Mac and Mobile profiles', () => {
    const ctrlItem: SyncedRemoteWindowShortcutItem = { id: 'c1', label: '^K', keyInput: { key: 'k', code: 'KeyK', ctrlKey: true }, order: 0 };
    const cmdItem: SyncedRemoteWindowShortcutItem = { id: 'm1', label: '⌘P', keyInput: { key: 'p', code: 'KeyP', metaKey: true }, order: 1 };
    const navItem: SyncedRemoteWindowShortcutItem = { id: 'n1', label: 'F5', keyInput: { key: 'F5', code: 'F5' }, order: 2 };
    const phraseItem: SyncedRemoteWindowShortcutItem = { id: 'p1', label: '部署', sequence: 'deploy\r', order: 3 };
    const customCatItem: SyncedRemoteWindowShortcutItem = { id: 'x1', label: '运行测试', sequence: 'pnpm test\r', category: '工作流', order: 4 };

    expect(resolveShortcutCategory(ctrlItem, 'mac')).toBe('ctrl');
    expect(resolveShortcutCategory(ctrlItem, 'mobile')).toBe('combo');
    expect(resolveShortcutCategory(cmdItem, 'mac')).toBe('cmd');
    expect(resolveShortcutCategory(cmdItem, 'mobile')).toBe('combo');
    expect(resolveShortcutCategory(navItem, 'mac')).toBe('nav');
    expect(resolveShortcutCategory(navItem, 'mobile')).toBe('nav');
    expect(resolveShortcutCategory(phraseItem, 'mac')).toBe('phrase-custom');
    expect(resolveShortcutCategory(phraseItem, 'mobile')).toBe('custom');
    expect(resolveShortcutCategory(customCatItem, 'mac')).toBe('工作流');
    expect(resolveShortcutCategory(customCatItem, 'mobile')).toBe('工作流');
    expect(resolveShortcutCategory({ category: 'combo', keyInput: cmdItem.keyInput }, 'mac')).toBe('cmd');
    expect(resolveShortcutCategory({ category: 'phrase-custom', sequence: 'hi' }, 'mobile')).toBe('custom');
  });

  it('preserves category, inQuickPanel, and pinnedToStrip across normalize', () => {
    const normalized = normalizeSyncedRemoteWindowShortcuts([
      {
        id: 'custom-1',
        label: '保存',
        keyInput: { key: 's', code: 'KeyS', metaKey: true },
        order: 2,
        category: '常用办公',
        inQuickPanel: false,
        pinnedToStrip: true,
      },
      {
        id: 'custom-2',
        label: '构建',
        sequence: 'cargo build\r',
        order: 1,
      },
    ]);
    expect(normalized.map((item) => item.id)).toEqual(['custom-2', 'custom-1']);
    expect(normalized[1].category).toBe('常用办公');
    expect(normalized[1].inQuickPanel).toBe(false);
    expect(normalized[1].pinnedToStrip).toBe(true);
    expect(isShortcutInQuickPanel(normalized[1])).toBe(false);
    expect(isShortcutInQuickPanel(normalized[0])).toBe(true);
    expect(isShortcutPinnedToStrip(normalized[0])).toBe(true);
  });

  it('supports adding, editing, re-categorizing, reordering, drag-moving, toggling visibility, and deleting', () => {
    let items = createDefaultMacQuickBarShortcuts();
    expect(items.length).toBe(DEFAULT_MAC_QUICKBAR_SHORTCUTS.length);
    expect(SYSTEM_SHORTCUT_LIBRARY.length).toBeGreaterThan(20);

    // Add into a new custom category
    items = upsertShortcutInCatalog(items, {
      id: 'my-test',
      label: '跑单测',
      sequence: 'pnpm test\r',
      category: '开发常用',
      inQuickPanel: true,
    }, 'mac');
    expect(listShortcutCategories(items, 'mac').map((c) => c.id)).toContain('开发常用');

    // Edit in-place preserving order and updating label/category
    items = upsertShortcutInCatalog(items, {
      id: 'my-test',
      label: '全量单测',
      sequence: 'pnpm test --run\r',
      category: '开发常用',
    }, 'mac');
    expect(items.find((i) => i.id === 'my-test')?.label).toBe('全量单测');

    // Reorder inside nav category
    const navBefore = groupShortcutsByCategory(items, 'mac').find((g) => g.id === 'nav')!.items.map((i) => i.id);
    items = moveShortcutWithinCategory(items, navBefore[1]!, -1, 'mac');
    const navAfter = groupShortcutsByCategory(items, 'mac').find((g) => g.id === 'nav')!.items.map((i) => i.id);
    expect(navAfter[0]).toBe(navBefore[1]);
    expect(navAfter[1]).toBe(navBefore[0]);

    // Drag-move across categories right before the first cmd item
    const firstCmdId = groupShortcutsByCategory(items, 'mac').find((g) => g.id === 'cmd')!.items[0]!.id;
    items = moveShortcutToTarget(items, 'my-test', firstCmdId, 'cmd', 'mac');
    const cmdAfter = groupShortcutsByCategory(items, 'mac').find((g) => g.id === 'cmd')!.items.map((i) => i.id);
    expect(cmdAfter[0]).toBe('my-test');

    // Change category explicitly
    items = setShortcutCategory(items, 'my-test', 'phrase-custom', 'mac');
    expect(groupShortcutsByCategory(items, 'mac').find((g) => g.id === 'phrase-custom')!.items.some((i) => i.id === 'my-test')).toBe(true);

    // Hide from quick panel and toggle strip pin
    items = toggleShortcutInQuickPanel(items, 'my-test', false);
    expect(groupShortcutsByCategory(items, 'mac', { onlyInQuickPanel: true }).some((g) => g.items.some((i) => i.id === 'my-test'))).toBe(false);
    expect(groupShortcutsByCategory(items, 'mac', { onlyInQuickPanel: false }).some((g) => g.items.some((i) => i.id === 'my-test'))).toBe(true);

    items = toggleShortcutPinnedToStrip(items, 'my-test', false);
    expect(isShortcutPinnedToStrip(items.find((i) => i.id === 'my-test')!)).toBe(false);

    // Find by key spec
    expect(findShortcutByKeySpec(items, { key: 'c', code: 'KeyC', metaKey: true })?.id).toBe('cmd-c');

    // Delete
    items = deleteShortcutFromCatalog(items, 'my-test');
    expect(items.find((i) => i.id === 'my-test')).toBeUndefined();
    expect(items.every((item, idx) => item.order === idx)).toBe(true);
  });

  it('migrates legacy Mac custom shortcuts and merges daemon-synced items without losing built-ins', () => {
    const merged = mergeMacQuickBarWithLegacyAndSynced(
      [],
      [{ id: 'legacy-1', label: '⌃⌥T', key: 't', code: 'KeyT', ctrlKey: true, altKey: true, custom: true }],
      [{ id: 'synced-1', label: '回退', sequence: '回退上一步\r', order: 100 }],
    );
    expect(merged.some((item) => item.id === 'esc' && item.builtIn)).toBe(true);
    expect(merged.find((item) => item.id === 'legacy-1')?.category).toBe('ctrl');
    expect(merged.find((item) => item.id === 'legacy-1')?.inQuickPanel).toBe(true);
    expect(merged.find((item) => item.id === 'synced-1')?.category).toBe('phrase-custom');
    expect(merged.find((item) => item.id === 'synced-1')?.inQuickPanel).toBe(true);
  });

  it('includes Command+B (边栏⌘B) in both DEFAULT_MAC_QUICKBAR_SHORTCUTS and SYSTEM_SHORTCUT_LIBRARY', () => {
    const defaultCmdB = DEFAULT_MAC_QUICKBAR_SHORTCUTS.find(
      (item) => item.keyInput?.key === 'b' && item.keyInput?.code === 'KeyB' && item.keyInput?.metaKey === true,
    );
    const libCmdB = SYSTEM_SHORTCUT_LIBRARY.find(
      (item) => item.keyInput?.key === 'b' && item.keyInput?.code === 'KeyB' && item.keyInput?.metaKey === true,
    );
    expect(defaultCmdB).toBeTruthy();
    expect(defaultCmdB?.label).toBe('边栏⌘B');
    expect(defaultCmdB?.category).toBe('cmd');
    expect(defaultCmdB?.inQuickPanel).toBe(true);
    expect(libCmdB).toBeTruthy();
    expect(libCmdB?.label).toBe('边栏⌘B');
    expect(libCmdB?.mobileCategory).toBe('combo');
    expect(DEFAULT_MAC_QUICKBAR_SHORTCUTS.map((item) => item.order)).toEqual(
      DEFAULT_MAC_QUICKBAR_SHORTCUTS.map((_, index) => index),
    );
  });
});
