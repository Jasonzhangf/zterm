import { resolveDefaultBrowserStorage } from '../fsm/storage-schema-table';
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import { REMOTE_WINDOW_SHORTCUT_SYNC_DECISION_TABLE } from './remote-window-shortcuts.tables.generated';

export type RemoteWindowShortcutSyncAction = 'apply-remote' | 'push-local' | 'noop';

export interface RemoteWindowShortcutSyncDecisionRow {
  readonly remoteNewer: boolean;
  readonly remoteEmptyAndLocalHasData: boolean | undefined;
  readonly action: RemoteWindowShortcutSyncAction;
}

export function decideRemoteWindowShortcutSyncAction(
  input: { readonly remoteUpdatedAt: number; readonly localUpdatedAt: number },
  table: readonly RemoteWindowShortcutSyncDecisionRow[] = REMOTE_WINDOW_SHORTCUT_SYNC_DECISION_TABLE,
): RemoteWindowShortcutSyncAction {
  return decideWorkspaceExact(table, {
    remoteNewer: input.remoteUpdatedAt > input.localUpdatedAt,
    remoteEmptyAndLocalHasData: input.remoteUpdatedAt === 0 && input.localUpdatedAt > 0,
  }).action;
}

export { REMOTE_WINDOW_SHORTCUT_SYNC_DECISION_TABLE };

export interface SyncedRemoteWindowShortcutKeySpec {
  key: string;
  code: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface SyncedRemoteWindowShortcutItem {
  id: string;
  label: string;
  keyInput?: SyncedRemoteWindowShortcutKeySpec;
  sequence?: string;
  order: number;
  builtIn?: boolean;
  category?: string;
  inQuickPanel?: boolean;
  pinnedToStrip?: boolean;
}

export type RemoteWindowShortcutPlatformProfile = 'mac' | 'mobile';

export interface RemoteWindowShortcutCategoryDef {
  readonly id: string;
  readonly label: string;
  readonly builtIn: boolean;
}

export interface RemoteWindowShortcutCategoryGroup<T extends SyncedRemoteWindowShortcutItem> {
  readonly id: string;
  readonly label: string;
  readonly builtIn: boolean;
  readonly items: T[];
}

export interface RemoteWindowShortcutDraft<T extends SyncedRemoteWindowShortcutItem = SyncedRemoteWindowShortcutItem> {
  id?: string;
  label: string;
  keyInput?: SyncedRemoteWindowShortcutKeySpec;
  sequence?: string;
  category?: string;
  inQuickPanel?: boolean;
  pinnedToStrip?: boolean;
  builtIn?: boolean;
  extra?: Omit<Partial<T>, keyof SyncedRemoteWindowShortcutItem>;
}

export interface SystemShortcutLibraryEntry {
  readonly id: string;
  readonly label: string;
  readonly keyInput?: SyncedRemoteWindowShortcutKeySpec;
  readonly sequence?: string;
  readonly macCategory: string;
  readonly mobileCategory: string;
  readonly hint: string;
}

export const MAC_BUILT_IN_SHORTCUT_CATEGORIES: readonly RemoteWindowShortcutCategoryDef[] = Object.freeze([
  { id: 'nav', label: '导航与控制', builtIn: true },
  { id: 'ctrl', label: '终端 Ctrl', builtIn: true },
  { id: 'cmd', label: '系统 ⌘', builtIn: true },
  { id: 'phrase-custom', label: '短语与自定义', builtIn: true },
]);

export const MOBILE_BUILT_IN_SHORTCUT_CATEGORIES: readonly RemoteWindowShortcutCategoryDef[] = Object.freeze([
  { id: 'nav', label: '导航与控制', builtIn: true },
  { id: 'combo', label: '组合键与系统', builtIn: true },
  { id: 'custom', label: '短语与自定义', builtIn: true },
]);

const BUILT_IN_CATEGORIES_BY_PROFILE: Readonly<Record<RemoteWindowShortcutPlatformProfile, readonly RemoteWindowShortcutCategoryDef[]>> = Object.freeze({
  mac: MAC_BUILT_IN_SHORTCUT_CATEGORIES,
  mobile: MOBILE_BUILT_IN_SHORTCUT_CATEGORIES,
});

const CATEGORY_ALIAS_MAP: Readonly<Record<RemoteWindowShortcutPlatformProfile, Readonly<Record<string, string>>>> = Object.freeze({
  mac: {
    combo: 'cmd',
    custom: 'phrase-custom',
  },
  mobile: {
    ctrl: 'combo',
    cmd: 'combo',
    'phrase-custom': 'custom',
  },
});

/**
 * Single source of truth for default phrase shortcuts shared across Mac and Android.
 */
export const DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS: readonly SyncedRemoteWindowShortcutItem[] = [
  { id: 'rw-preset-continue', label: '继续执行', sequence: '继续执行\r', order: 12, builtIn: true, category: 'custom', inQuickPanel: true, pinnedToStrip: true },
  { id: 'rw-preset-approve', label: '批准', sequence: '批准\r', order: 13, builtIn: true, category: 'custom', inQuickPanel: true, pinnedToStrip: true },
];

export const DEFAULT_MAC_QUICKBAR_SHORTCUTS: readonly SyncedRemoteWindowShortcutItem[] = Object.freeze([
  // Nav & Control
  { id: 'esc', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 0, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'tab', label: 'Tab', keyInput: { key: 'Tab', code: 'Tab' }, order: 1, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'shift-tab', label: '⇧Tab', keyInput: { key: 'Tab', code: 'Tab', shiftKey: true }, order: 2, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'enter', label: 'Enter', keyInput: { key: 'Enter', code: 'Enter' }, order: 3, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: true },
  { id: 'space', label: 'Space', keyInput: { key: ' ', code: 'Space' }, order: 4, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'arrow-up', label: '↑', keyInput: { key: 'ArrowUp', code: 'ArrowUp' }, order: 5, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'arrow-down', label: '↓', keyInput: { key: 'ArrowDown', code: 'ArrowDown' }, order: 6, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'arrow-left', label: '←', keyInput: { key: 'ArrowLeft', code: 'ArrowLeft' }, order: 7, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'arrow-right', label: '→', keyInput: { key: 'ArrowRight', code: 'ArrowRight' }, order: 8, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'home', label: 'Home', keyInput: { key: 'Home', code: 'Home' }, order: 9, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'end', label: 'End', keyInput: { key: 'End', code: 'End' }, order: 10, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'page-up', label: 'PgUp', keyInput: { key: 'PageUp', code: 'PageUp' }, order: 11, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'page-down', label: 'PgDn', keyInput: { key: 'PageDown', code: 'PageDown' }, order: 12, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'bksp', label: 'Bksp', keyInput: { key: 'Backspace', code: 'Backspace' }, order: 13, builtIn: true, category: 'nav', inQuickPanel: true },
  { id: 'del', label: 'Del', keyInput: { key: 'Delete', code: 'Delete' }, order: 14, builtIn: true, category: 'nav', inQuickPanel: true },
  // Terminal Ctrl
  { id: 'ctrl-c', label: '^C', keyInput: { key: 'c', code: 'KeyC', ctrlKey: true }, order: 15, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-d', label: '^D', keyInput: { key: 'd', code: 'KeyD', ctrlKey: true }, order: 16, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-z', label: '^Z', keyInput: { key: 'z', code: 'KeyZ', ctrlKey: true }, order: 17, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-l', label: '^L', keyInput: { key: 'l', code: 'KeyL', ctrlKey: true }, order: 18, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-a', label: '^A', keyInput: { key: 'a', code: 'KeyA', ctrlKey: true }, order: 19, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-e', label: '^E', keyInput: { key: 'e', code: 'KeyE', ctrlKey: true }, order: 20, builtIn: true, category: 'ctrl', inQuickPanel: true },
  { id: 'ctrl-r', label: '^R', keyInput: { key: 'r', code: 'KeyR', ctrlKey: true }, order: 21, builtIn: true, category: 'ctrl', inQuickPanel: true },
  // System Cmd
  { id: 'cmd-b', label: '边栏⌘B', keyInput: { key: 'b', code: 'KeyB', metaKey: true }, order: 22, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-c', label: '⌘C', keyInput: { key: 'c', code: 'KeyC', metaKey: true }, order: 23, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-v', label: '⌘V', keyInput: { key: 'v', code: 'KeyV', metaKey: true }, order: 24, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-x', label: '⌘X', keyInput: { key: 'x', code: 'KeyX', metaKey: true }, order: 25, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-a', label: '⌘A', keyInput: { key: 'a', code: 'KeyA', metaKey: true }, order: 26, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-z', label: '⌘Z', keyInput: { key: 'z', code: 'KeyZ', metaKey: true }, order: 27, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'shift-cmd-z', label: '⇧⌘Z', keyInput: { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }, order: 28, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-s', label: '⌘S', keyInput: { key: 's', code: 'KeyS', metaKey: true }, order: 29, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-f', label: '⌘F', keyInput: { key: 'f', code: 'KeyF', metaKey: true }, order: 30, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-w', label: '⌘W', keyInput: { key: 'w', code: 'KeyW', metaKey: true }, order: 31, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-t', label: '⌘T', keyInput: { key: 't', code: 'KeyT', metaKey: true }, order: 32, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-r', label: '⌘R', keyInput: { key: 'r', code: 'KeyR', metaKey: true }, order: 33, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-tab', label: '⌘Tab', keyInput: { key: 'Tab', code: 'Tab', metaKey: true }, order: 34, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'cmd-space', label: '⌘Space', keyInput: { key: ' ', code: 'Space', metaKey: true }, order: 35, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'ctrl-cmd-a', label: '⌃⌘A 截屏', keyInput: { key: 'a', code: 'KeyA', ctrlKey: true, metaKey: true }, order: 36, builtIn: true, category: 'cmd', inQuickPanel: true },
  { id: 'shift-cmd-4', label: '⇧⌘4 截屏', keyInput: { key: '4', code: 'Digit4', metaKey: true, shiftKey: true }, order: 37, builtIn: true, category: 'cmd', inQuickPanel: true },
  // Phrases
  { id: 'rw-preset-continue', label: '继续执行', sequence: '继续执行\r', order: 38, builtIn: true, category: 'phrase-custom', inQuickPanel: true, pinnedToStrip: true },
  { id: 'rw-preset-approve', label: '批准', sequence: '批准\r', order: 39, builtIn: true, category: 'phrase-custom', inQuickPanel: true, pinnedToStrip: true },
]);

export const SYSTEM_SHORTCUT_LIBRARY: readonly SystemShortcutLibraryEntry[] = Object.freeze([
  { id: 'sys-cmd-c', label: '⌘C', keyInput: { key: 'c', code: 'KeyC', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '复制' },
  { id: 'sys-cmd-v', label: '⌘V', keyInput: { key: 'v', code: 'KeyV', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '粘贴' },
  { id: 'sys-cmd-b', label: '边栏⌘B', keyInput: { key: 'b', code: 'KeyB', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '切换边栏' },
  { id: 'sys-cmd-x', label: '⌘X', keyInput: { key: 'x', code: 'KeyX', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '剪切' },
  { id: 'sys-cmd-a', label: '⌘A', keyInput: { key: 'a', code: 'KeyA', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '全选' },
  { id: 'sys-cmd-z', label: '⌘Z', keyInput: { key: 'z', code: 'KeyZ', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '撤销' },
  { id: 'sys-shift-cmd-z', label: '⇧⌘Z', keyInput: { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '重做' },
  { id: 'sys-cmd-s', label: '⌘S', keyInput: { key: 's', code: 'KeyS', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '保存' },
  { id: 'sys-cmd-f', label: '⌘F', keyInput: { key: 'f', code: 'KeyF', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '查找' },
  { id: 'sys-cmd-w', label: '⌘W', keyInput: { key: 'w', code: 'KeyW', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '关闭窗口' },
  { id: 'sys-cmd-t', label: '⌘T', keyInput: { key: 't', code: 'KeyT', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '新建标签' },
  { id: 'sys-cmd-r', label: '⌘R', keyInput: { key: 'r', code: 'KeyR', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '刷新' },
  { id: 'sys-cmd-tab', label: '⌘Tab', keyInput: { key: 'Tab', code: 'Tab', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '切应用' },
  { id: 'sys-cmd-space', label: '⌘Space', keyInput: { key: ' ', code: 'Space', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '聚焦搜索' },
  { id: 'sys-cmd-h', label: '⌘H', keyInput: { key: 'h', code: 'KeyH', metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '隐藏窗口' },
  { id: 'sys-shift-cmd-4', label: '⇧⌘4 截屏', keyInput: { key: '4', code: 'Digit4', metaKey: true, shiftKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '区域截屏' },
  { id: 'sys-ctrl-cmd-a', label: '⌃⌘A 截屏', keyInput: { key: 'a', code: 'KeyA', ctrlKey: true, metaKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: '快捷截屏' },
  { id: 'sys-alt-tab', label: 'Alt+Tab', keyInput: { key: 'Tab', code: 'Tab', altKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: 'Win 切应用' },
  { id: 'sys-alt-f4', label: 'Alt+F4', keyInput: { key: 'F4', code: 'F4', altKey: true }, macCategory: 'cmd', mobileCategory: 'combo', hint: 'Win 关窗口' },
  { id: 'sys-ctrl-c', label: '^C', keyInput: { key: 'c', code: 'KeyC', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '终端中断' },
  { id: 'sys-ctrl-d', label: '^D', keyInput: { key: 'd', code: 'KeyD', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: 'EOF' },
  { id: 'sys-ctrl-z', label: '^Z', keyInput: { key: 'z', code: 'KeyZ', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '挂起' },
  { id: 'sys-ctrl-l', label: '^L', keyInput: { key: 'l', code: 'KeyL', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '清屏' },
  { id: 'sys-ctrl-a', label: '^A', keyInput: { key: 'a', code: 'KeyA', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '行首' },
  { id: 'sys-ctrl-e', label: '^E', keyInput: { key: 'e', code: 'KeyE', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '行尾' },
  { id: 'sys-ctrl-r', label: '^R', keyInput: { key: 'r', code: 'KeyR', ctrlKey: true }, macCategory: 'ctrl', mobileCategory: 'combo', hint: '历史搜索' },
  { id: 'sys-shift-tab', label: '⇧Tab', keyInput: { key: 'Tab', code: 'Tab', shiftKey: true }, macCategory: 'nav', mobileCategory: 'combo', hint: '反向缩进' },
  { id: 'sys-shift-enter', label: '⇧Enter', keyInput: { key: 'Enter', code: 'Enter', shiftKey: true }, macCategory: 'nav', mobileCategory: 'combo', hint: '换行' },
  { id: 'sys-home', label: 'Home', keyInput: { key: 'Home', code: 'Home' }, macCategory: 'nav', mobileCategory: 'nav', hint: '行首' },
  { id: 'sys-end', label: 'End', keyInput: { key: 'End', code: 'End' }, macCategory: 'nav', mobileCategory: 'nav', hint: '行尾' },
  { id: 'sys-pgup', label: 'PgUp', keyInput: { key: 'PageUp', code: 'PageUp' }, macCategory: 'nav', mobileCategory: 'nav', hint: '上翻页' },
  { id: 'sys-pgdn', label: 'PgDn', keyInput: { key: 'PageDown', code: 'PageDown' }, macCategory: 'nav', mobileCategory: 'nav', hint: '下翻页' },
  { id: 'sys-del', label: 'Del', keyInput: { key: 'Delete', code: 'Delete' }, macCategory: 'nav', mobileCategory: 'nav', hint: '删除' },
  { id: 'sys-phrase-continue', label: '继续执行', sequence: '继续执行\r', macCategory: 'phrase-custom', mobileCategory: 'custom', hint: '短语指令' },
  { id: 'sys-phrase-approve', label: '批准', sequence: '批准\r', macCategory: 'phrase-custom', mobileCategory: 'custom', hint: '短语指令' },
]);

export const REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS = 450;
export const REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS = 180;
export const REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS = 1200;

function hasAnyModifier(spec?: SyncedRemoteWindowShortcutKeySpec): boolean {
  return Boolean(spec && (spec.metaKey || spec.ctrlKey || spec.altKey || spec.shiftKey));
}

function cloneShortcutItem<T extends SyncedRemoteWindowShortcutItem>(item: T): T {
  return {
    ...item,
    ...(item.keyInput ? { keyInput: { ...item.keyInput } } : {}),
  };
}

function renumberShortcuts<T extends SyncedRemoteWindowShortcutItem>(items: readonly T[]): T[] {
  return items.map((item, index) => ({
    ...cloneShortcutItem(item),
    order: index,
  }));
}

export function createDefaultMacQuickBarShortcuts(): SyncedRemoteWindowShortcutItem[] {
  return DEFAULT_MAC_QUICKBAR_SHORTCUTS.map((item) => cloneShortcutItem(item));
}

export function normalizeSyncedRemoteWindowShortcuts(
  input: unknown,
): SyncedRemoteWindowShortcutItem[] {
  if (!Array.isArray(input)) return [];
  const out: SyncedRemoteWindowShortcutItem[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<SyncedRemoteWindowShortcutItem>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    const hasKey = Boolean(
      item.keyInput
      && typeof item.keyInput === 'object'
      && typeof item.keyInput.key === 'string'
      && item.keyInput.key.length > 0,
    );
    const hasSeq = typeof item.sequence === 'string' && item.sequence.length > 0;
    if (!hasKey && !hasSeq) continue;
    const category = typeof item.category === 'string' && item.category.trim() ? item.category.trim() : undefined;
    seen.add(id);
    out.push({
      id,
      label,
      ...(hasKey && item.keyInput ? { keyInput: { ...item.keyInput } } : {}),
      ...(hasSeq ? { sequence: item.sequence } : {}),
      order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : out.length,
      ...(item.builtIn ? { builtIn: true } : {}),
      ...(category ? { category } : {}),
      ...(typeof item.inQuickPanel === 'boolean' ? { inQuickPanel: item.inQuickPanel } : {}),
      ...(typeof item.pinnedToStrip === 'boolean' ? { pinnedToStrip: item.pinnedToStrip } : {}),
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

export function resolveShortcutCategory(
  item: Pick<SyncedRemoteWindowShortcutItem, 'category' | 'sequence' | 'keyInput'>,
  profile: RemoteWindowShortcutPlatformProfile,
): string {
  const rawCategory = typeof item.category === 'string' ? item.category.trim() : '';
  if (rawCategory) {
    const alias = CATEGORY_ALIAS_MAP[profile][rawCategory];
    return alias ?? rawCategory;
  }
  if (item.sequence && !item.keyInput) {
    return profile === 'mac' ? 'phrase-custom' : 'custom';
  }
  if (item.keyInput && item.keyInput.ctrlKey && !item.keyInput.metaKey) {
    return profile === 'mac' ? 'ctrl' : 'combo';
  }
  if (hasAnyModifier(item.keyInput)) {
    return profile === 'mac' ? 'cmd' : 'combo';
  }
  return 'nav';
}

export function isShortcutInQuickPanel(item: Pick<SyncedRemoteWindowShortcutItem, 'inQuickPanel'>): boolean {
  return item.inQuickPanel !== false;
}

export function isShortcutPinnedToStrip(
  item: Pick<SyncedRemoteWindowShortcutItem, 'pinnedToStrip' | 'sequence' | 'keyInput' | 'builtIn'>,
): boolean {
  if (typeof item.pinnedToStrip === 'boolean') return item.pinnedToStrip;
  return (Boolean(item.sequence) && !item.keyInput) || (!item.builtIn && Boolean(item.keyInput));
}

export function listShortcutCategories(
  items: readonly SyncedRemoteWindowShortcutItem[],
  profile: RemoteWindowShortcutPlatformProfile,
): RemoteWindowShortcutCategoryDef[] {
  const builtIns = BUILT_IN_CATEGORIES_BY_PROFILE[profile];
  const seen = new Set(builtIns.map((cat) => cat.id));
  const out: RemoteWindowShortcutCategoryDef[] = [...builtIns];
  for (const item of items) {
    const resolved = resolveShortcutCategory(item, profile);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push({ id: resolved, label: resolved, builtIn: false });
    }
  }
  return out;
}

export function groupShortcutsByCategory<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  profile: RemoteWindowShortcutPlatformProfile,
  options?: { onlyInQuickPanel?: boolean; includeEmptyBuiltIns?: boolean },
): RemoteWindowShortcutCategoryGroup<T>[] {
  const onlyInQuickPanel = options?.onlyInQuickPanel ?? false;
  const includeEmptyBuiltIns = options?.includeEmptyBuiltIns ?? false;
  const sorted = items
    .slice()
    .sort((a, b) => a.order - b.order);
  const filtered = onlyInQuickPanel
    ? sorted.filter((item) => isShortcutInQuickPanel(item))
    : sorted;
  const categories = listShortcutCategories(filtered, profile);
  const buckets = new Map<string, T[]>();
  for (const cat of categories) buckets.set(cat.id, []);
  for (const item of filtered) {
    const catId = resolveShortcutCategory(item, profile);
    const list = buckets.get(catId) ?? [];
    list.push(item);
    buckets.set(catId, list);
  }
  return categories
    .map((cat) => ({
      id: cat.id,
      label: cat.label,
      builtIn: cat.builtIn,
      items: buckets.get(cat.id) ?? [],
    }))
    .filter((group) => group.items.length > 0 || (includeEmptyBuiltIns && group.builtIn));
}

export function upsertShortcutInCatalog<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  draft: RemoteWindowShortcutDraft<T>,
  profile: RemoteWindowShortcutPlatformProfile,
): T[] {
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  const existingIndex = draft.id ? sorted.findIndex((item) => item.id === draft.id) : -1;
  const resolvedLabel = draft.label.trim();
  const hasKey = Boolean(draft.keyInput && draft.keyInput.key);
  const hasSeq = typeof draft.sequence === 'string' && draft.sequence.length > 0;
  if (!resolvedLabel || (!hasKey && !hasSeq)) return renumberShortcuts(sorted);

  const normalizedCategory = draft.category?.trim()
    ? resolveShortcutCategory({ category: draft.category, keyInput: draft.keyInput, sequence: draft.sequence }, profile)
    : resolveShortcutCategory({ keyInput: draft.keyInput, sequence: draft.sequence }, profile);

  if (existingIndex >= 0) {
    const prev = sorted[existingIndex]!;
    const updated: T = {
      ...prev,
      ...(draft.extra ?? {}),
      id: prev.id,
      label: resolvedLabel,
      order: prev.order,
      category: normalizedCategory,
      inQuickPanel: draft.inQuickPanel ?? prev.inQuickPanel ?? true,
      ...(typeof draft.pinnedToStrip === 'boolean'
        ? { pinnedToStrip: draft.pinnedToStrip }
        : (typeof prev.pinnedToStrip === 'boolean' ? { pinnedToStrip: prev.pinnedToStrip } : {})),
      ...(hasKey && draft.keyInput ? { keyInput: { ...draft.keyInput }, sequence: undefined } : { keyInput: undefined, sequence: draft.sequence }),
    };
    const next = sorted.slice();
    next[existingIndex] = updated;
    return renumberShortcuts(next);
  }

  const newId = draft.id?.trim() || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const created = {
    ...(draft.extra ?? {}),
    id: newId,
    label: resolvedLabel,
    order: sorted.length,
    category: normalizedCategory,
    inQuickPanel: draft.inQuickPanel ?? true,
    pinnedToStrip: draft.pinnedToStrip ?? true,
    ...(draft.builtIn ? { builtIn: true } : {}),
    ...(hasKey && draft.keyInput ? { keyInput: { ...draft.keyInput } } : { sequence: draft.sequence }),
  } as T;
  return renumberShortcuts([...sorted, created]);
}

export function moveShortcutWithinCategory<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
  delta: -1 | 1,
  profile: RemoteWindowShortcutPlatformProfile,
): T[] {
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  const currentIndex = sorted.findIndex((item) => item.id === id);
  if (currentIndex < 0) return renumberShortcuts(sorted);
  const currentCategory = resolveShortcutCategory(sorted[currentIndex]!, profile);
  const siblingIndices: number[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (resolveShortcutCategory(sorted[i]!, profile) === currentCategory) {
      siblingIndices.push(i);
    }
  }
  const posInCategory = siblingIndices.indexOf(currentIndex);
  const swapPosInCategory = posInCategory + delta;
  if (posInCategory < 0 || swapPosInCategory < 0 || swapPosInCategory >= siblingIndices.length) {
    return renumberShortcuts(sorted);
  }
  const swapIndex = siblingIndices[swapPosInCategory]!;
  const next = sorted.slice();
  const current = next[currentIndex]!;
  next[currentIndex] = next[swapIndex]!;
  next[swapIndex] = current;
  return renumberShortcuts(next);
}

export function moveShortcutToTarget<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  sourceId: string,
  targetId: string | null,
  targetCategory: string,
  profile: RemoteWindowShortcutPlatformProfile,
): T[] {
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  const sourceIndex = sorted.findIndex((item) => item.id === sourceId);
  if (sourceIndex < 0) return renumberShortcuts(sorted);
  if (targetId && targetId === sourceId) {
    return setShortcutCategory(sorted, sourceId, targetCategory, profile);
  }
  const resolvedCategory = resolveShortcutCategory(
    { category: targetCategory, keyInput: sorted[sourceIndex]!.keyInput, sequence: sorted[sourceIndex]!.sequence },
    profile,
  );
  const movingItem: T = {
    ...cloneShortcutItem(sorted[sourceIndex]!),
    category: resolvedCategory,
  };
  const withoutSource = sorted.filter((item) => item.id !== sourceId);
  if (targetId) {
    const targetIndex = withoutSource.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) {
      const next = withoutSource.slice();
      next.splice(targetIndex, 0, movingItem);
      return renumberShortcuts(next);
    }
  }
  return renumberShortcuts([...withoutSource, movingItem]);
}

export function setShortcutCategory<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
  nextCategory: string,
  profile: RemoteWindowShortcutPlatformProfile,
): T[] {
  const trimmed = nextCategory.trim();
  if (!trimmed) return renumberShortcuts(items.slice().sort((a, b) => a.order - b.order));
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  const next = sorted.map((item) => (
    item.id === id
      ? {
          ...cloneShortcutItem(item),
          category: resolveShortcutCategory({ category: trimmed, keyInput: item.keyInput, sequence: item.sequence }, profile),
        }
      : item
  ));
  return renumberShortcuts(next);
}

function toggleShortcutFlag<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
  field: 'inQuickPanel' | 'pinnedToStrip',
  readCurrent: (item: T) => boolean,
  nextValue?: boolean,
): T[] {
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  return renumberShortcuts(
    sorted.map((item) => (
      item.id === id
        ? { ...cloneShortcutItem(item), [field]: typeof nextValue === 'boolean' ? nextValue : !readCurrent(item) }
        : item
    )),
  );
}

export function toggleShortcutInQuickPanel<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
  nextValue?: boolean,
): T[] {
  return toggleShortcutFlag(items, id, 'inQuickPanel', isShortcutInQuickPanel, nextValue);
}

export function toggleShortcutPinnedToStrip<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
  nextValue?: boolean,
): T[] {
  return toggleShortcutFlag(items, id, 'pinnedToStrip', isShortcutPinnedToStrip, nextValue);
}

export function deleteShortcutFromCatalog<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  id: string,
): T[] {
  const sorted = items.slice().sort((a, b) => a.order - b.order);
  return renumberShortcuts(sorted.filter((item) => item.id !== id));
}

export function shortcutKeySpecsEqual(
  a?: SyncedRemoteWindowShortcutKeySpec,
  b?: SyncedRemoteWindowShortcutKeySpec,
): boolean {
  if (!a || !b) return false;
  return a.key.toLowerCase() === b.key.toLowerCase()
    && (a.code === b.code || !a.code || !b.code)
    && Boolean(a.ctrlKey) === Boolean(b.ctrlKey)
    && Boolean(a.altKey) === Boolean(b.altKey)
    && Boolean(a.shiftKey) === Boolean(b.shiftKey)
    && Boolean(a.metaKey) === Boolean(b.metaKey);
}

export function findShortcutByKeySpec<T extends SyncedRemoteWindowShortcutItem>(
  items: readonly T[],
  spec: SyncedRemoteWindowShortcutKeySpec,
): T | undefined {
  return items.find((item) => shortcutKeySpecsEqual(item.keyInput, spec));
}

interface LegacyMacShortcutLike {
  id: string;
  label: string;
  key?: string;
  code?: string;
  sequence?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  custom?: boolean;
}

export function mergeMacQuickBarWithLegacyAndSynced(
  catalog: readonly SyncedRemoteWindowShortcutItem[],
  legacyCustom: readonly LegacyMacShortcutLike[],
  syncedItems?: readonly SyncedRemoteWindowShortcutItem[],
): SyncedRemoteWindowShortcutItem[] {
  const base = catalog.length > 0
    ? catalog.map((item) => cloneShortcutItem(item))
    : createDefaultMacQuickBarShortcuts();
  const byId = new Map<string, SyncedRemoteWindowShortcutItem>();
  const ordered: SyncedRemoteWindowShortcutItem[] = [];
  for (const item of base) {
    byId.set(item.id, item);
    ordered.push(item);
  }

  for (const legacy of legacyCustom) {
    if (!legacy || !legacy.id || !legacy.label || byId.has(legacy.id)) continue;
    const hasKey = typeof legacy.key === 'string' && legacy.key.length > 0;
    const hasSeq = typeof legacy.sequence === 'string' && legacy.sequence.length > 0;
    if (!hasKey && !hasSeq) continue;
    const migrated: SyncedRemoteWindowShortcutItem = {
      id: legacy.id,
      label: legacy.label,
      ...(hasKey
        ? {
            keyInput: {
              key: legacy.key!,
              code: legacy.code || '',
              ...(legacy.ctrlKey ? { ctrlKey: true } : {}),
              ...(legacy.metaKey ? { metaKey: true } : {}),
              ...(legacy.altKey ? { altKey: true } : {}),
              ...(legacy.shiftKey ? { shiftKey: true } : {}),
            },
          }
        : {}),
      ...(hasSeq ? { sequence: legacy.sequence } : {}),
      order: ordered.length,
      inQuickPanel: true,
    };
    migrated.category = resolveShortcutCategory(migrated, 'mac');
    byId.set(migrated.id, migrated);
    ordered.push(migrated);
  }

  if (syncedItems && syncedItems.length > 0) {
    const normalizedSynced = normalizeSyncedRemoteWindowShortcuts(syncedItems);
    const hasFullBuiltInSet = normalizedSynced.some((item) => item.builtIn);
    if (hasFullBuiltInSet && normalizedSynced.length >= 10) {
      return renumberShortcuts(
        normalizedSynced.map((item) => ({
          ...item,
          category: resolveShortcutCategory(item, 'mac'),
          inQuickPanel: item.inQuickPanel ?? true,
        })),
      );
    }
    for (const incoming of normalizedSynced) {
      const existing = byId.get(incoming.id);
      if (existing) {
        if (!existing.builtIn) {
          const idx = ordered.findIndex((item) => item.id === incoming.id);
          const merged: SyncedRemoteWindowShortcutItem = {
            ...existing,
            ...incoming,
            category: incoming.category ? resolveShortcutCategory(incoming, 'mac') : existing.category,
            inQuickPanel: incoming.inQuickPanel ?? existing.inQuickPanel ?? true,
          };
          ordered[idx] = merged;
          byId.set(incoming.id, merged);
        }
      } else if (!incoming.builtIn) {
        const added: SyncedRemoteWindowShortcutItem = {
          ...incoming,
          order: ordered.length,
          category: resolveShortcutCategory(incoming, 'mac'),
          inQuickPanel: incoming.inQuickPanel ?? true,
        };
        byId.set(added.id, added);
        ordered.push(added);
      }
    }
  }

  return renumberShortcuts(ordered);
}

// ---------------------------------------------------------------------------
// Phrase Auto-Enter Parsing / Building (SSOT)
// ---------------------------------------------------------------------------

export interface ParsedRemoteWindowQuickPhrase {
  readonly text: string;
  readonly hasTrailingEnter: boolean;
}

export function parseRemoteWindowQuickPhraseSequence(sequence: string): ParsedRemoteWindowQuickPhrase {
  return {
    hasTrailingEnter: /[\r\n]$/.test(sequence),
    text: sequence.replace(/[\r\n]+$/, ''),
  };
}

export function buildRemoteWindowPhraseSequence(text: string, autoEnter: boolean): string {
  const body = text.replace(/[\r\n]+$/, '');
  return autoEnter && body.length > 0 ? `${body}\r` : body;
}

// ---------------------------------------------------------------------------
// Account-Wide LWW Reconciliation & Relay HTTP Sync Helpers
// ---------------------------------------------------------------------------

export const REMOTE_WINDOW_SHORTCUTS_API_PATH = 'api/remote-window-shortcuts';
export const REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY = 'zterm:remote-window-shortcuts:v1';

const LEGACY_SHORTCUT_CACHE_KEYS = [
  'zterm:mac-rw-shortcut-catalog:v1',
  'zterm:mac-rw-custom-shortcuts:v1',
  'zterm:remote-window-shortcut-actions',
] as const;

export function readCanonicalRemoteWindowShortcutsCache(
  storage?: Pick<Storage, 'getItem'> | null,
): SyncedRemoteWindowShortcutCatalogSnapshot | null {
  try {
    const resolvedStorage = storage === undefined ? resolveDefaultBrowserStorage('local') : storage;
    const raw = resolvedStorage?.getItem(REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY) ?? null;
    if (raw) {
      const parsed = JSON.parse(raw) as { items?: unknown; updatedAt?: unknown };
      return {
        items: normalizeSyncedRemoteWindowShortcuts(parsed?.items),
        updatedAt: normalizeRemoteWindowShortcutUpdatedAt(parsed?.updatedAt),
      };
    }
    for (const key of LEGACY_SHORTCUT_CACHE_KEYS) {
      const legacyRaw = resolvedStorage?.getItem(key) ?? null;
      if (!legacyRaw) continue;
      const parsed = JSON.parse(legacyRaw) as unknown;
      const items = Array.isArray(parsed)
        ? normalizeSyncedRemoteWindowShortcuts(parsed)
        : normalizeSyncedRemoteWindowShortcuts((parsed as { items?: unknown })?.items);
      if (items.length > 0) {
        return {
          items,
          updatedAt: normalizeRemoteWindowShortcutUpdatedAt((parsed as { updatedAt?: unknown })?.updatedAt),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function writeCanonicalRemoteWindowShortcutsCache(
  snapshot: SyncedRemoteWindowShortcutCatalogSnapshot,
  storage?: Pick<Storage, 'setItem'> | null,
): SyncedRemoteWindowShortcutCatalogSnapshot {
  const normalized: SyncedRemoteWindowShortcutCatalogSnapshot = {
    items: normalizeSyncedRemoteWindowShortcuts(snapshot.items),
    updatedAt: normalizeRemoteWindowShortcutUpdatedAt(snapshot.updatedAt),
  };
  try {
    const resolvedStorage = storage === undefined ? resolveDefaultBrowserStorage('local') : storage;
    resolvedStorage?.setItem(REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  return normalized;
}

export interface SyncedRemoteWindowShortcutCatalogSnapshot {
  readonly items: SyncedRemoteWindowShortcutItem[];
  readonly updatedAt: number;
  readonly updatedByDeviceId?: string;
}

export interface RemoteWindowShortcutReconcileResult {
  readonly changed: boolean;
  readonly snapshot: SyncedRemoteWindowShortcutCatalogSnapshot;
}

export function normalizeRemoteWindowShortcutUpdatedAt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function normalizeOptionalDeviceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 128) : undefined;
}

function buildRelayShortcutsUrl(relayBaseUrl: string): string {
  const trimmed = (relayBaseUrl || '').trim();
  const base = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  return new URL(REMOTE_WINDOW_SHORTCUTS_API_PATH, base).toString();
}

export function reconcileRemoteWindowShortcutCatalog(
  local: SyncedRemoteWindowShortcutCatalogSnapshot,
  remote: SyncedRemoteWindowShortcutCatalogSnapshot,
  profile: RemoteWindowShortcutPlatformProfile,
): RemoteWindowShortcutReconcileResult {
  const localUpdatedAt = normalizeRemoteWindowShortcutUpdatedAt(local.updatedAt);
  const remoteUpdatedAt = normalizeRemoteWindowShortcutUpdatedAt(remote.updatedAt);
  const normalizedRemote = normalizeSyncedRemoteWindowShortcuts(remote.items);

  if (remoteUpdatedAt > localUpdatedAt) {
    const adopted = renumberShortcuts(
      normalizedRemote.map((item) => ({
        ...item,
        category: resolveShortcutCategory(item, profile),
        inQuickPanel: item.inQuickPanel ?? true,
      })),
    );
    const updatedByDeviceId = normalizeOptionalDeviceId(remote.updatedByDeviceId);
    return {
      changed: true,
      snapshot: {
        items: adopted,
        updatedAt: remoteUpdatedAt,
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      },
    };
  }

  if (remoteUpdatedAt === 0 && localUpdatedAt === 0 && normalizedRemote.length > 0) {
    const merged = profile === 'mac'
      ? mergeMacQuickBarWithLegacyAndSynced(local.items, [], normalizedRemote)
      : (() => {
          const base = local.items.map((item) => cloneShortcutItem(item));
          const byId = new Map(base.map((item) => [item.id, item]));
          for (const incoming of normalizedRemote) {
            const existing = byId.get(incoming.id);
            if (existing) {
              const idx = base.findIndex((item) => item.id === incoming.id);
              const nextItem: SyncedRemoteWindowShortcutItem = {
                ...existing,
                ...incoming,
                category: resolveShortcutCategory(incoming, 'mobile'),
                inQuickPanel: incoming.inQuickPanel ?? existing.inQuickPanel ?? true,
                ...(typeof incoming.pinnedToStrip === 'boolean'
                  ? { pinnedToStrip: incoming.pinnedToStrip }
                  : (typeof existing.pinnedToStrip === 'boolean' ? { pinnedToStrip: existing.pinnedToStrip } : {})),
              };
              base[idx] = nextItem;
              byId.set(incoming.id, nextItem);
            } else {
              const added: SyncedRemoteWindowShortcutItem = {
                ...incoming,
                order: base.length,
                category: resolveShortcutCategory(incoming, 'mobile'),
                inQuickPanel: incoming.inQuickPanel ?? true,
              };
              base.push(added);
              byId.set(added.id, added);
            }
          }
          return renumberShortcuts(base);
        })();
    const changed = JSON.stringify(merged) !== JSON.stringify(local.items);
    return {
      changed,
      snapshot: {
        items: merged,
        updatedAt: 0,
        ...(local.updatedByDeviceId ? { updatedByDeviceId: local.updatedByDeviceId } : {}),
      },
    };
  }

  return {
    changed: false,
    snapshot: {
      items: local.items.map((item) => cloneShortcutItem(item)),
      updatedAt: localUpdatedAt,
      ...(local.updatedByDeviceId ? { updatedByDeviceId: local.updatedByDeviceId } : {}),
    },
  };
}

export interface RemoteWindowShortcutsFetchOptions {
  relayBaseUrl: string;
  accessToken: string;
  fetchFn?: typeof fetch;
}

export async function fetchAccountRemoteWindowShortcuts(
  options: RemoteWindowShortcutsFetchOptions,
): Promise<SyncedRemoteWindowShortcutCatalogSnapshot | null> {
  const token = (options.accessToken || '').trim();
  const baseUrl = (options.relayBaseUrl || '').trim();
  if (!token || !baseUrl) return null;
  const doFetch = options.fetchFn ?? fetch;
  const response = await doFetch(buildRelayShortcutsUrl(baseUrl), {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`fetchAccountRemoteWindowShortcuts failed (${response.status})`);
  const payload = (await response.json()) as {
    items?: unknown;
    updatedAt?: unknown;
    updatedByDeviceId?: unknown;
  };
  const updatedByDeviceId = normalizeOptionalDeviceId(payload?.updatedByDeviceId);
  return {
    items: normalizeSyncedRemoteWindowShortcuts(payload?.items),
    updatedAt: normalizeRemoteWindowShortcutUpdatedAt(payload?.updatedAt),
    ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
  };
}

export interface RemoteWindowShortcutsPushOptions extends RemoteWindowShortcutsFetchOptions {
  items: readonly SyncedRemoteWindowShortcutItem[];
  updatedAt: number;
  updatedByDeviceId?: string;
}

export interface RemoteWindowShortcutsPushResult extends SyncedRemoteWindowShortcutCatalogSnapshot {
  readonly applied: boolean;
}

export async function pushAccountRemoteWindowShortcuts(
  options: RemoteWindowShortcutsPushOptions,
): Promise<RemoteWindowShortcutsPushResult | null> {
  const token = (options.accessToken || '').trim();
  const baseUrl = (options.relayBaseUrl || '').trim();
  if (!token || !baseUrl) return null;
  const doFetch = options.fetchFn ?? fetch;
  const updatedByDeviceId = normalizeOptionalDeviceId(options.updatedByDeviceId);
  const response = await doFetch(buildRelayShortcutsUrl(baseUrl), {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      items: normalizeSyncedRemoteWindowShortcuts(options.items),
      updatedAt: Math.max(1, Math.floor(options.updatedAt || Date.now())),
      ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
    }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`pushAccountRemoteWindowShortcuts failed (${response.status})`);
  const payload = (await response.json()) as {
    applied?: unknown;
    items?: unknown;
    updatedAt?: unknown;
    updatedByDeviceId?: unknown;
  };
  const responseDeviceId = normalizeOptionalDeviceId(payload?.updatedByDeviceId);
  return {
    applied: payload?.applied !== false,
    items: normalizeSyncedRemoteWindowShortcuts(payload?.items),
    updatedAt: normalizeRemoteWindowShortcutUpdatedAt(payload?.updatedAt),
    ...(responseDeviceId ? { updatedByDeviceId: responseDeviceId } : {}),
  };
}
