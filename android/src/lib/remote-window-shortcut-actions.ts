/**
 * 远程窗口串流（RemoteWindow）专属快捷键目录与 GUI 组合键编码（client.input_runtime）。
 * 与 TUI 终端的 VT sequence 快捷键（terminal-shortcut-actions.ts）完全独立。
 */
import {
  findShortcutByKeySpec,
  resolveShortcutCategory,
  toggleShortcutInQuickPanel,
  upsertShortcutInCatalog,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';

export interface RemoteWindowShortcutKeySpec {
  key: string;
  code: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface RemoteWindowShortcutAction extends SyncedRemoteWindowShortcutItem {
  id: string;
  label: string;
  keyInput?: RemoteWindowShortcutKeySpec;
  sequence?: string;
  order: number;
  builtIn?: boolean;
  category?: string;
  inQuickPanel?: boolean;
  pinnedToStrip?: boolean;
}

export interface RemoteWindowShortcutToken {
  label: string;
  kind: 'modifier' | 'key' | 'text';
  modifier?: 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey';
  key?: string;
  code?: string;
  sequence?: string;
}

const BUILT_IN_REMOTE_WINDOW_SHORTCUTS: RemoteWindowShortcutAction[] = [
  // Combo & System (default order: 边栏⌘B, 远端⌘C, 远端⌘V)
  { id: 'rw-preset-sidebar-toggle', label: '边栏⌘B', keyInput: { key: 'b', code: 'KeyB', metaKey: true }, order: 0, builtIn: true, category: 'combo', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-cmd-c', label: '远端⌘C', keyInput: { key: 'c', code: 'KeyC', metaKey: true }, order: 1, builtIn: true, category: 'combo', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-cmd-v', label: '远端⌘V', keyInput: { key: 'v', code: 'KeyV', metaKey: true }, order: 2, builtIn: true, category: 'combo', inQuickPanel: true, pinnedToStrip: false },
  // Nav & Control (default order: Esc, Tab, Enter, Space, ↑, ↓, ←, →, Bksp)
  { id: 'rw-preset-esc', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 3, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-tab', label: 'Tab', keyInput: { key: 'Tab', code: 'Tab' }, order: 4, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-enter', label: 'Enter', keyInput: { key: 'Enter', code: 'Enter' }, order: 5, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-space', label: 'Space', keyInput: { key: ' ', code: 'Space' }, order: 6, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-arrow-up', label: '↑', keyInput: { key: 'ArrowUp', code: 'ArrowUp' }, order: 7, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-arrow-down', label: '↓', keyInput: { key: 'ArrowDown', code: 'ArrowDown' }, order: 8, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-arrow-left', label: '←', keyInput: { key: 'ArrowLeft', code: 'ArrowLeft' }, order: 9, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-arrow-right', label: '→', keyInput: { key: 'ArrowRight', code: 'ArrowRight' }, order: 10, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  { id: 'rw-preset-bksp', label: 'Bksp', keyInput: { key: 'Backspace', code: 'Backspace' }, order: 11, builtIn: true, category: 'nav', inQuickPanel: true, pinnedToStrip: false },
  // Phrases
  { id: 'rw-preset-continue', label: '继续执行', sequence: '继续执行\r', order: 12, builtIn: true, category: 'custom', inQuickPanel: true, pinnedToStrip: true },
  { id: 'rw-preset-approve', label: '批准', sequence: '批准\r', order: 13, builtIn: true, category: 'custom', inQuickPanel: true, pinnedToStrip: true },
];

const RETIRED_BUILT_IN_REMOTE_WINDOW_PHRASE_IDS = new Set([
  'rw-preset-agree',
  'rw-preset-explain-zh',
]);

const BUILT_IN_REMOTE_WINDOW_SHORTCUT_IDS = new Set(
  BUILT_IN_REMOTE_WINDOW_SHORTCUTS.map((action) => action.id),
);

export const REMOTE_WINDOW_KEYBOARD_TOKENS: RemoteWindowShortcutToken[] = [
  { label: 'Command', kind: 'modifier', modifier: 'metaKey' },
  { label: 'Option', kind: 'modifier', modifier: 'altKey' },
  { label: 'Ctrl', kind: 'modifier', modifier: 'ctrlKey' },
  { label: 'Shift', kind: 'modifier', modifier: 'shiftKey' },
  { label: 'Esc', kind: 'key', key: 'Escape', code: 'Escape' },
  { label: 'Tab', kind: 'key', key: 'Tab', code: 'Tab' },
  { label: 'Return', kind: 'key', key: 'Enter', code: 'Enter' },
  { label: 'Space', kind: 'key', key: ' ', code: 'Space' },
  { label: 'Bksp', kind: 'key', key: 'Backspace', code: 'Backspace' },
  { label: 'Del', kind: 'key', key: 'Delete', code: 'Delete' },
  { label: '↑', kind: 'key', key: 'ArrowUp', code: 'ArrowUp' },
  { label: '↓', kind: 'key', key: 'ArrowDown', code: 'ArrowDown' },
  { label: '←', kind: 'key', key: 'ArrowLeft', code: 'ArrowLeft' },
  { label: '→', kind: 'key', key: 'ArrowRight', code: 'ArrowRight' },
  { label: 'Home', kind: 'key', key: 'Home', code: 'Home' },
  { label: 'End', kind: 'key', key: 'End', code: 'End' },
  { label: 'PgUp', kind: 'key', key: 'PageUp', code: 'PageUp' },
  { label: 'PgDn', kind: 'key', key: 'PageDown', code: 'PageDown' },
  { label: 'F1', kind: 'key', key: 'F1', code: 'F1' },
  { label: 'F2', kind: 'key', key: 'F2', code: 'F2' },
  { label: 'F3', kind: 'key', key: 'F3', code: 'F3' },
  { label: 'F4', kind: 'key', key: 'F4', code: 'F4' },
  { label: 'F5', kind: 'key', key: 'F5', code: 'F5' },
  { label: 'F6', kind: 'key', key: 'F6', code: 'F6' },
  { label: 'F7', kind: 'key', key: 'F7', code: 'F7' },
  { label: 'F8', kind: 'key', key: 'F8', code: 'F8' },
  { label: 'F9', kind: 'key', key: 'F9', code: 'F9' },
  { label: 'F10', kind: 'key', key: 'F10', code: 'F10' },
  { label: 'F11', kind: 'key', key: 'F11', code: 'F11' },
  { label: 'F12', kind: 'key', key: 'F12', code: 'F12' },
];

export interface RemoteWindowCommonPreset {
  label: string;
  keyInput?: RemoteWindowShortcutKeySpec;
  sequence?: string;
}

export const REMOTE_WINDOW_COMMON_PRESETS: RemoteWindowCommonPreset[] = [
  { label: '边栏⌘B', keyInput: { key: 'b', code: 'KeyB', metaKey: true } },
  { label: '⌘C', keyInput: { key: 'c', code: 'KeyC', metaKey: true } },
  { label: '⌘V', keyInput: { key: 'v', code: 'KeyV', metaKey: true } },
  { label: '⌘A', keyInput: { key: 'a', code: 'KeyA', metaKey: true } },
  { label: '⌘Z', keyInput: { key: 'z', code: 'KeyZ', metaKey: true } },
  { label: '⌘W', keyInput: { key: 'w', code: 'KeyW', metaKey: true } },
  { label: '⌘S', keyInput: { key: 's', code: 'KeyS', metaKey: true } },
  { label: '⌘Space', keyInput: { key: ' ', code: 'Space', metaKey: true } },
  { label: '⌘Tab', keyInput: { key: 'Tab', code: 'Tab', metaKey: true } },
  { label: 'S-Tab', keyInput: { key: 'Tab', code: 'Tab', shiftKey: true } },
  { label: 'S-Enter', keyInput: { key: 'Enter', code: 'Enter', shiftKey: true } },
  { label: '继续执行', sequence: '继续执行\r' },
  { label: '批准', sequence: '批准\r' },
];

const CHAR_CODE_MAP: Record<string, string> = {
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '-': 'Minus',
  '=': 'Equal',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '`': 'Backquote',
  ' ': 'Space',
};

export function inferRemoteWindowKeyCode(key: string): string {
  return (/^[a-z]$/i.test(key)) ? (`Key${key.toUpperCase()}`) : (/^[0-9]$/.test(key)) ? (`Digit${key}`) : (CHAR_CODE_MAP[key] || '');
}

export function createDefaultRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  return BUILT_IN_REMOTE_WINDOW_SHORTCUTS.map((action) => ({
    ...action,
    ...(action.keyInput ? { keyInput: { ...action.keyInput } } : {}),
  }));
}

export function isBuiltInRemoteWindowShortcutAction(id: string): boolean {
  return BUILT_IN_REMOTE_WINDOW_SHORTCUT_IDS.has(id);
}

export function sortRemoteWindowShortcutActions(
  actions: RemoteWindowShortcutAction[],
): RemoteWindowShortcutAction[] {
  return actions
    .slice()
    .sort((left, right) => left.order - right.order)
    .map((action, index) => ({
      ...action,
      order: index,
    }));
}

export function moveRemoteWindowShortcutAction(
  actions: RemoteWindowShortcutAction[],
  fromIndex: number,
  toIndex: number,
): RemoteWindowShortcutAction[] {
  const sorted = sortRemoteWindowShortcutActions(actions);
  if ((fromIndex < 0
    || toIndex < 0
    || fromIndex >= sorted.length
    || toIndex >= sorted.length
    || fromIndex === toIndex)) return sorted;
  const reordered = sorted.slice();
  const [moved] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moved);
  return reordered.map((action, index) => ({
    ...action,
    order: index,
  }));
}

function isValidKeySpec(input: unknown): input is RemoteWindowShortcutKeySpec {
  if ((!input || typeof input !== 'object')) return false;
  const candidate = input as Partial<RemoteWindowShortcutKeySpec>;
  return typeof candidate.key === 'string'
    && candidate.key.length > 0
    && typeof candidate.code === 'string';
}

export function normalizeRemoteWindowShortcutActions(
  input: unknown,
): RemoteWindowShortcutAction[] {
  if ((!Array.isArray(input))) return createDefaultRemoteWindowShortcutActions();
  const filtered = input.filter((item): item is RemoteWindowShortcutAction => {
    if ((!item || typeof item !== 'object')) return false;
    const candidate = item as Partial<RemoteWindowShortcutAction>;
    const hasKeyInput = isValidKeySpec(candidate.keyInput);
    const hasSequence = typeof candidate.sequence === 'string' && candidate.sequence.length > 0;
    return (
      typeof candidate.id === 'string'
      && candidate.id.length > 0
      && typeof candidate.label === 'string'
      && typeof candidate.order === 'number'
      && (hasKeyInput || hasSequence)
    );
  });
  if ((filtered.length === 0)) return createDefaultRemoteWindowShortcutActions();
  const withoutRetired = filtered.filter((a) => !RETIRED_BUILT_IN_REMOTE_WINDOW_PHRASE_IDS.has(a.id));
  if ((withoutRetired.length === 0)) return createDefaultRemoteWindowShortcutActions();
  const existingIds = new Set(withoutRetired.map((a) => a.id));
  const merged = withoutRetired.map((a) => {
    const normalizedLabel = a.id === 'rw-preset-continue' && a.label === '继续' ? '继续执行' : a.label;
    const category = typeof a.category === 'string' && a.category.trim()
      ? resolveShortcutCategory(a, 'mobile')
      : resolveShortcutCategory(a, 'mobile');
    return {
      ...a,
      label: normalizedLabel,
      category,
      ...(typeof a.inQuickPanel === 'boolean' ? { inQuickPanel: a.inQuickPanel } : { inQuickPanel: true }),
      ...(typeof a.pinnedToStrip === 'boolean' ? { pinnedToStrip: a.pinnedToStrip } : {}),
    };
  });
  for (const preset of BUILT_IN_REMOTE_WINDOW_SHORTCUTS) {
    if ((preset.sequence && !existingIds.has(preset.id))) {
      merged.push({
        ...preset,
        category: resolveShortcutCategory(preset, 'mobile'),
        inQuickPanel: preset.inQuickPanel ?? true,
        order: merged.length,
      });
    }
  }
  return sortRemoteWindowShortcutActions(merged);
}

export function formatRemoteWindowKeySpecLabel(spec: RemoteWindowShortcutKeySpec): string {
  const parts: string[] = [];
  if ((spec.ctrlKey)) parts.push('Ctrl');
  if ((spec.altKey)) parts.push('Option');
  if ((spec.metaKey)) parts.push('⌘');
  if ((spec.shiftKey)) parts.push('Shift');
  const keyLabel = spec.key === ' '
    ? 'Space'
    : spec.key.length === 1 && /^[a-z]$/i.test(spec.key)
      ? spec.key.toUpperCase()
      : spec.key;
  parts.push(keyLabel);
  return parts.join(' + ');
}

export function buildRemoteWindowShortcutFromTokens(tokens: RemoteWindowShortcutToken[]): {
  keyInput?: RemoteWindowShortcutKeySpec;
  sequence?: string;
  preview: string;
  error: string;
} {
  if ((tokens.length === 0)) return { preview: '', error: '' };
  const modifiers = tokens.filter((t) => t.kind === 'modifier');
  const nonModifiers = tokens.filter((t) => t.kind !== 'modifier');
  if ((nonModifiers.length === 0)) return {
    preview: modifiers.map((m) => m.label).join(' + '),
    error: '请再选择一个主按键或输入单个字符',
  };
  if ((modifiers.length > 0)) {
    if ((nonModifiers.length > 1)) return {
      preview: tokens.map((t) => t.label).join(' + '),
      error: '组合键只能搭配一个主按键',
    };
    const target = nonModifiers[0];
    if ((target.kind === 'text')) {
      const text = target.sequence || target.label;
      if ((Array.from(text).length !== 1)) return {
        preview: tokens.map((t) => t.label).join(' + '),
        error: '修饰键只能搭配单个字符或功能键',
      };
      const key = text.length === 1 && /^[a-z]$/i.test(text) ? text.toLowerCase() : text;
      const code = inferRemoteWindowKeyCode(key);
      if ((!code)) return {
        preview: tokens.map((t) => t.label).join(' + '),
        error: `暂不支持将 "${text}" 作为组合键主按键`,
      };
      const keyInput: RemoteWindowShortcutKeySpec = {
        key,
        code,
        ...(modifiers.some((m) => m.modifier === 'metaKey') ? { metaKey: true } : {}),
        ...(modifiers.some((m) => m.modifier === 'altKey') ? { altKey: true } : {}),
        ...(modifiers.some((m) => m.modifier === 'ctrlKey') ? { ctrlKey: true } : {}),
        ...(modifiers.some((m) => m.modifier === 'shiftKey') ? { shiftKey: true } : {}),
      };
      return {
        keyInput,
        preview: formatRemoteWindowKeySpecLabel(keyInput),
        error: '',
      };
    }
    const keyInput: RemoteWindowShortcutKeySpec = {
      key: target.key || target.label,
      code: target.code || inferRemoteWindowKeyCode(target.key || target.label),
      ...(modifiers.some((m) => m.modifier === 'metaKey') ? { metaKey: true } : {}),
      ...(modifiers.some((m) => m.modifier === 'altKey') ? { altKey: true } : {}),
      ...(modifiers.some((m) => m.modifier === 'ctrlKey') ? { ctrlKey: true } : {}),
      ...(modifiers.some((m) => m.modifier === 'shiftKey') ? { shiftKey: true } : {}),
    };
    return {
      keyInput,
      preview: formatRemoteWindowKeySpecLabel(keyInput),
      error: '',
    };
  }
  if ((nonModifiers.length === 1 && nonModifiers[0].kind === 'key')) {
    const target = nonModifiers[0];
    const keyInput: RemoteWindowShortcutKeySpec = {
      key: target.key || target.label,
      code: target.code || inferRemoteWindowKeyCode(target.key || target.label),
    };
    return {
      keyInput,
      preview: formatRemoteWindowKeySpecLabel(keyInput),
      error: '',
    };
  }
  const sequence = nonModifiers.map((t) => t.sequence || t.key || t.label).join('');
  return {
    sequence,
    preview: sequence.replace(/\r/g, '↵').replace(/\n/g, '⏎'),
    error: '',
  };
}

export function buildTokensFromRemoteWindowShortcutAction(
  action: RemoteWindowShortcutAction,
): RemoteWindowShortcutToken[] {
  if ((action.keyInput)) {
    const tokens: RemoteWindowShortcutToken[] = [];
    if ((action.keyInput.metaKey)) tokens.push({ label: 'Command', kind: 'modifier', modifier: 'metaKey' });
    if ((action.keyInput.altKey)) tokens.push({ label: 'Option', kind: 'modifier', modifier: 'altKey' });
    if ((action.keyInput.ctrlKey)) tokens.push({ label: 'Ctrl', kind: 'modifier', modifier: 'ctrlKey' });
    if ((action.keyInput.shiftKey)) tokens.push({ label: 'Shift', kind: 'modifier', modifier: 'shiftKey' });
    const matchedKey = REMOTE_WINDOW_KEYBOARD_TOKENS.find(
      (t) => t.kind === 'key' && t.key === action.keyInput?.key && t.code === action.keyInput?.code,
    );
    if ((matchedKey)) tokens.push(matchedKey);
    else tokens.push({
      label: action.keyInput.key.toUpperCase(),
      kind: 'text',
      sequence: action.keyInput.key,
    });
    return tokens;
  }
  if ((action.sequence)) return [{ label: action.label || action.sequence, kind: 'text', sequence: action.sequence }];
  return [];
}

export function formatRemoteWindowShortcutSubtitle(action: RemoteWindowShortcutAction): string {
  return (action.keyInput) ? (formatRemoteWindowKeySpecLabel(action.keyInput)) : (action.sequence) ? (`文本：${action.sequence.replace(/\r/g, '↵').replace(/\n/g, '⏎')}`) : ('');
}

export function togglePcShortcutCardInCatalog(
  actions: RemoteWindowShortcutAction[],
  card: {
    readonly top: string;
    readonly bottom: string;
    readonly key: string;
    readonly code: string;
    readonly mods: { readonly ctrl?: boolean; readonly shift?: boolean; readonly alt?: boolean; readonly meta?: boolean };
  },
): RemoteWindowShortcutAction[] {
  const keyInput: RemoteWindowShortcutKeySpec = {
    key: card.key,
    code: card.code,
    ...(card.mods.ctrl ? { ctrlKey: true } : {}),
    ...(card.mods.shift ? { shiftKey: true } : {}),
    ...(card.mods.alt ? { altKey: true } : {}),
    ...(card.mods.meta ? { metaKey: true } : {}),
  };
  const existing = findShortcutByKeySpec(actions, keyInput);
  if (existing) {
    return toggleShortcutInQuickPanel(actions, existing.id);
  }
  return upsertShortcutInCatalog(actions, {
    id: `sys-pc-${card.code.toLowerCase()}-${card.mods.meta ? 'm' : ''}${card.mods.ctrl ? 'c' : ''}${card.mods.alt ? 'a' : ''}${card.mods.shift ? 's' : ''}`,
    label: card.bottom || card.top,
    keyInput,
    category: 'combo',
    inQuickPanel: true,
    pinnedToStrip: true,
  }, 'mobile');
}

