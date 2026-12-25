// @policy-table
import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';
import { evalNetworkWasm } from './zterm-network-wasm';

export type VirtualControlDragMode = 'immediate-drag' | 'long-press-drag' | 'widget-local';

export type VirtualControlKind =
  | 'virtual-mouse'
  | 'virtual-wheel'
  | 'mouse-left'
  | 'mouse-right'
  | 'mouse-middle'
  | 'virtual-dpad'
  | 'virtual-key';

export type VirtualControlLayoutProfileId =
  | 'minimal-touch'
  | 'rustdesk-standard'
  | 'compact-mouse'
  | 'dpad-game'
  | 'office-full';

export type VirtualControlOpacityMode = 'standard' | 'translucent';

export type VirtualControlModifierKind = 'ctrl' | 'alt' | 'shift' | 'meta';

export type VirtualControlKeyCatalogCategory =
  | 'common'
  | 'letters'
  | 'digits'
  | 'function'
  | 'symbols'
  | 'navigation'
  | 'modifiers';

export type VirtualControlTapActionKind =
  | 'latched-modifier'
  | 'key-sequence'
  | 'text-sequence'
  | 'single-key'
  | 'none';

export interface VirtualControlKeySpec {
  key: string;
  code: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface VirtualControlKeyCatalogEntry {
  readonly id: string;
  readonly category: VirtualControlKeyCatalogCategory;
  readonly label: string;
  readonly spec: VirtualControlKeySpec;
}

export interface VirtualControlWidget {
  id: string;
  kind: VirtualControlKind;
  label: string;
  /** Normalized horizontal center within the remote surface [0.04, 0.96]. */
  xPct: number;
  /** Normalized vertical center within the remote surface [0.10, 0.90]. */
  yPct: number;
  collapsed?: boolean;
  keySpec?: VirtualControlKeySpec;
  keySequence?: VirtualControlKeySpec[];
  textSequence?: string;
}

export interface VirtualControlsState {
  visible: boolean;
  profileId: VirtualControlLayoutProfileId;
  opacityMode: VirtualControlOpacityMode;
  dockXPct: number;
  dockYPct: number;
  widgets: VirtualControlWidget[];
}

export interface VirtualControlPreset {
  presetId: string;
  category: 'mouse' | 'dpad' | 'key';
  kind: VirtualControlKind;
  label: string;
  description: string;
  defaultXPct: number;
  defaultYPct: number;
  keySpec?: VirtualControlKeySpec;
}

export interface VirtualControlLayoutProfileSpec {
  profileId: VirtualControlLayoutProfileId;
  label: string;
  description: string;
  presetIds: readonly string[];
  collapsedWidgetIds?: readonly string[];
}

export interface VirtualControlOpacitySpec {
  label: string;
  widgetOpacity: number;
  panelAlpha: number;
}

export type VirtualControlsMenuCommand =
  | 'toggle-visible'
  | 'toggle-edit'
  | 'open-picker'
  | 'toggle-opacity';

export const VIRTUAL_CONTROLS_STORAGE_KEY = 'zterm:remote-window:virtual-controls:v3';
export const VIRTUAL_MOUSE_IDLE_SHRINK_MS = 12_000;

export const remoteVirtualControlsSignalChannel = createTypedSignalChannel<VirtualControlsState>();
export const remoteVirtualControlsCommandChannel = createTypedSignalChannel<VirtualControlsMenuCommand>();
export const remoteVirtualControlsEditingSignalChannel = createTypedSignalChannel<boolean>();

export const VIRTUAL_CONTROL_PRESET_TABLE: readonly VirtualControlPreset[] = Object.freeze([
  {
    presetId: 'virtual-mouse',
    category: 'mouse',
    kind: 'virtual-mouse',
    label: '虚拟鼠标',
    description: '带左右键、中键与滚轮的悬浮触控鼠标（可收起为悬浮球）',
    defaultXPct: 0.84,
    defaultYPct: 0.54,
  },
  {
    presetId: 'virtual-wheel',
    category: 'mouse',
    kind: 'virtual-wheel',
    label: '虚拟滑轮',
    description: '上下拨动或点击实现细腻滚轮滚动',
    defaultXPct: 0.92,
    defaultYPct: 0.75,
  },
  {
    presetId: 'mouse-left',
    category: 'mouse',
    kind: 'mouse-left',
    label: '鼠标左键',
    description: '独立悬浮左键按钮',
    defaultXPct: 0.12,
    defaultYPct: 0.24,
  },
  {
    presetId: 'mouse-right',
    category: 'mouse',
    kind: 'mouse-right',
    label: '鼠标右键',
    description: '独立悬浮右键按钮',
    defaultXPct: 0.24,
    defaultYPct: 0.24,
  },
  {
    presetId: 'mouse-middle',
    category: 'mouse',
    kind: 'mouse-middle',
    label: '鼠标中键',
    description: '独立悬浮中键按钮',
    defaultXPct: 0.36,
    defaultYPct: 0.24,
  },
  {
    presetId: 'virtual-dpad',
    category: 'dpad',
    kind: 'virtual-dpad',
    label: '方向键盘',
    description: '上下左右方向轮盘 + Enter 确认',
    defaultXPct: 0.80,
    defaultYPct: 0.82,
  },
  {
    presetId: 'key-esc',
    category: 'key',
    kind: 'virtual-key',
    label: 'Esc',
    description: 'Escape 键',
    defaultXPct: 0.08,
    defaultYPct: 0.32,
    keySpec: { key: 'Escape', code: 'Escape' },
  },
  {
    presetId: 'key-tab',
    category: 'key',
    kind: 'virtual-key',
    label: 'Tab',
    description: 'Tab 键',
    defaultXPct: 0.08,
    defaultYPct: 0.41,
    keySpec: { key: 'Tab', code: 'Tab' },
  },
  {
    presetId: 'key-ctrl',
    category: 'key',
    kind: 'virtual-key',
    label: 'Ctrl',
    description: 'Ctrl 修饰键（点按切换锁存）',
    defaultXPct: 0.08,
    defaultYPct: 0.50,
    keySpec: { key: 'Control', code: 'ControlLeft', ctrlKey: true },
  },
  {
    presetId: 'key-alt',
    category: 'key',
    kind: 'virtual-key',
    label: 'Alt',
    description: 'Alt 修饰键（点按切换锁存）',
    defaultXPct: 0.08,
    defaultYPct: 0.59,
    keySpec: { key: 'Alt', code: 'AltLeft', altKey: true },
  },
  {
    presetId: 'key-shift',
    category: 'key',
    kind: 'virtual-key',
    label: 'Shift',
    description: 'Shift 修饰键（点按切换锁存）',
    defaultXPct: 0.08,
    defaultYPct: 0.68,
    keySpec: { key: 'Shift', code: 'ShiftLeft', shiftKey: true },
  },
  {
    presetId: 'key-enter',
    category: 'key',
    kind: 'virtual-key',
    label: 'Enter',
    description: '回车确认',
    defaultXPct: 0.08,
    defaultYPct: 0.77,
    keySpec: { key: 'Enter', code: 'Enter' },
  },
  {
    presetId: 'key-meta',
    category: 'key',
    kind: 'virtual-key',
    label: 'Win/⌘',
    description: 'Meta / Win 键（点按切换锁存）',
    defaultXPct: 0.20,
    defaultYPct: 0.32,
    keySpec: { key: 'Meta', code: 'MetaLeft', metaKey: true },
  },
  {
    presetId: 'key-backspace',
    category: 'key',
    kind: 'virtual-key',
    label: '退格',
    description: 'Backspace 键',
    defaultXPct: 0.20,
    defaultYPct: 0.41,
    keySpec: { key: 'Backspace', code: 'Backspace' },
  },
  {
    presetId: 'key-delete',
    category: 'key',
    kind: 'virtual-key',
    label: 'Del',
    description: 'Delete 删除键',
    defaultXPct: 0.20,
    defaultYPct: 0.50,
    keySpec: { key: 'Delete', code: 'Delete' },
  },
  {
    presetId: 'key-space',
    category: 'key',
    kind: 'virtual-key',
    label: 'Space',
    description: '空格键',
    defaultXPct: 0.20,
    defaultYPct: 0.59,
    keySpec: { key: ' ', code: 'Space' },
  },
  {
    presetId: 'key-copy',
    category: 'key',
    kind: 'virtual-key',
    label: '复制',
    description: 'Ctrl+C',
    defaultXPct: 0.20,
    defaultYPct: 0.68,
    keySpec: { key: 'c', code: 'KeyC', ctrlKey: true },
  },
  {
    presetId: 'key-paste',
    category: 'key',
    kind: 'virtual-key',
    label: '粘贴',
    description: 'Ctrl+V',
    defaultXPct: 0.20,
    defaultYPct: 0.77,
    keySpec: { key: 'v', code: 'KeyV', ctrlKey: true },
  },
  {
    presetId: 'key-select-all',
    category: 'key',
    kind: 'virtual-key',
    label: 'Ctrl+A',
    description: '全选 Ctrl+A',
    defaultXPct: 0.32,
    defaultYPct: 0.68,
    keySpec: { key: 'a', code: 'KeyA', ctrlKey: true },
  },
  {
    presetId: 'key-undo',
    category: 'key',
    kind: 'virtual-key',
    label: 'Ctrl+Z',
    description: '撤销 Ctrl+Z',
    defaultXPct: 0.32,
    defaultYPct: 0.77,
    keySpec: { key: 'z', code: 'KeyZ', ctrlKey: true },
  },
  {
    presetId: 'key-find',
    category: 'key',
    kind: 'virtual-key',
    label: '搜索',
    description: 'Ctrl+F',
    defaultXPct: 0.88,
    defaultYPct: 0.24,
    keySpec: { key: 'f', code: 'KeyF', ctrlKey: true },
  },
  {
    presetId: 'key-alt-tab',
    category: 'key',
    kind: 'virtual-key',
    label: '切窗',
    description: 'Alt+Tab 切换窗口',
    defaultXPct: 0.32,
    defaultYPct: 0.32,
    keySpec: { key: 'Tab', code: 'Tab', altKey: true },
  },
  {
    presetId: 'key-win-d',
    category: 'key',
    kind: 'virtual-key',
    label: '桌面',
    description: 'Win+D 显示桌面',
    defaultXPct: 0.32,
    defaultYPct: 0.41,
    keySpec: { key: 'd', code: 'KeyD', metaKey: true },
  },
  {
    presetId: 'key-maximize',
    category: 'key',
    kind: 'virtual-key',
    label: '最大化',
    description: 'Win+↑',
    defaultXPct: 0.14,
    defaultYPct: 0.24,
    keySpec: { key: 'ArrowUp', code: 'ArrowUp', metaKey: true },
  },
  {
    presetId: 'key-minimize',
    category: 'key',
    kind: 'virtual-key',
    label: '最小化',
    description: 'Win+↓',
    defaultXPct: 0.26,
    defaultYPct: 0.24,
    keySpec: { key: 'ArrowDown', code: 'ArrowDown', metaKey: true },
  },
  {
    presetId: 'key-back',
    category: 'key',
    kind: 'virtual-key',
    label: 'Back',
    description: 'Alt+← 返回',
    defaultXPct: 0.90,
    defaultYPct: 0.32,
    keySpec: { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true },
  },
  {
    presetId: 'key-home',
    category: 'key',
    kind: 'virtual-key',
    label: 'Home',
    description: 'Home 行首键',
    defaultXPct: 0.32,
    defaultYPct: 0.50,
    keySpec: { key: 'Home', code: 'Home' },
  },
  {
    presetId: 'key-end',
    category: 'key',
    kind: 'virtual-key',
    label: 'End',
    description: 'End 行尾键',
    defaultXPct: 0.32,
    defaultYPct: 0.59,
    keySpec: { key: 'End', code: 'End' },
  },
  {
    presetId: 'key-pageup',
    category: 'key',
    kind: 'virtual-key',
    label: 'PgUp',
    description: 'PageUp 向上翻页',
    defaultXPct: 0.44,
    defaultYPct: 0.50,
    keySpec: { key: 'PageUp', code: 'PageUp' },
  },
  {
    presetId: 'key-pagedown',
    category: 'key',
    kind: 'virtual-key',
    label: 'PgDn',
    description: 'PageDown 向下翻页',
    defaultXPct: 0.44,
    defaultYPct: 0.59,
    keySpec: { key: 'PageDown', code: 'PageDown' },
  },
  {
    presetId: 'key-f5',
    category: 'key',
    kind: 'virtual-key',
    label: 'F5',
    description: 'F5 刷新',
    defaultXPct: 0.44,
    defaultYPct: 0.32,
    keySpec: { key: 'F5', code: 'F5' },
  },
  {
    presetId: 'key-f11',
    category: 'key',
    kind: 'virtual-key',
    label: 'F11',
    description: 'F11 全屏切换',
    defaultXPct: 0.44,
    defaultYPct: 0.41,
    keySpec: { key: 'F11', code: 'F11' },
  },
]);

export const VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE: readonly VirtualControlLayoutProfileSpec[] = Object.freeze([
  {
    profileId: 'minimal-touch',
    label: '极简触屏',
    description: '默认仅保留收起态虚拟鼠标球，其余按键按需在编辑模式添加',
    presetIds: ['virtual-mouse'],
    collapsedWidgetIds: ['virtual-mouse'],
  },
  {
    profileId: 'rustdesk-standard',
    label: 'RustDesk 标准',
    description: '虚拟鼠标、滚轮与常用修饰/控制键固定分布',
    presetIds: [
      'virtual-mouse',
      'virtual-wheel',
      'key-esc',
      'key-tab',
      'key-ctrl',
      'key-alt',
      'key-shift',
      'key-enter',
    ],
  },
  {
    profileId: 'compact-mouse',
    label: '精简键鼠',
    description: '鼠标、滚轮与 Esc/Enter 轻量布局',
    presetIds: ['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-enter'],
  },
  {
    profileId: 'dpad-game',
    label: '方向与游戏',
    description: '方向轮盘、滚轮与常用游戏动作键',
    presetIds: ['virtual-mouse', 'virtual-wheel', 'virtual-dpad', 'key-esc', 'key-tab', 'key-space', 'key-shift'],
    collapsedWidgetIds: ['virtual-mouse'],
  },
  {
    profileId: 'office-full',
    label: '全能办公',
    description: '键鼠、修饰键与复制粘贴高频组合键',
    presetIds: [
      'virtual-mouse',
      'virtual-wheel',
      'key-esc',
      'key-tab',
      'key-ctrl',
      'key-alt',
      'key-shift',
      'key-meta',
      'key-copy',
      'key-paste',
      'key-backspace',
      'key-enter',
    ],
  },
]);

export const VIRTUAL_CONTROL_OPACITY_TABLE: Readonly<Record<VirtualControlOpacityMode, VirtualControlOpacitySpec>> = Object.freeze({
  standard: { label: '清晰', widgetOpacity: 0.96, panelAlpha: 0.88 },
  translucent: { label: '半透', widgetOpacity: 0.72, panelAlpha: 0.62 },
});

export const VIRTUAL_CONTROL_MODIFIER_KEY_TABLE: ReadonlyArray<{
  modifier: VirtualControlModifierKind;
  key: string;
  codes: readonly string[];
}> = Object.freeze([
  { modifier: 'ctrl', key: 'Control', codes: ['ControlLeft', 'ControlRight'] },
  { modifier: 'alt', key: 'Alt', codes: ['AltLeft', 'AltRight'] },
  { modifier: 'shift', key: 'Shift', codes: ['ShiftLeft', 'ShiftRight'] },
  { modifier: 'meta', key: 'Meta', codes: ['MetaLeft', 'MetaRight'] },
]);

export const VIRTUAL_CONTROL_KEY_CATEGORY_TABS: ReadonlyArray<{
  readonly category: VirtualControlKeyCatalogCategory;
  readonly label: string;
}> = Object.freeze([
  { category: 'common', label: '常用' },
  { category: 'letters', label: 'A-Z' },
  { category: 'digits', label: '0-9' },
  { category: 'function', label: 'F1-F12' },
  { category: 'symbols', label: '符号' },
  { category: 'navigation', label: '方向' },
  { category: 'modifiers', label: '修饰' },
]);

const SYMBOL_KEY_DEFS: ReadonlyArray<readonly [string, string, string]> = [
  ['minus', '-', 'Minus'],
  ['equal', '=', 'Equal'],
  ['bracket-left', '[', 'BracketLeft'],
  ['bracket-right', ']', 'BracketRight'],
  ['backslash', '\\', 'Backslash'],
  ['semicolon', ';', 'Semicolon'],
  ['quote', "'", 'Quote'],
  ['comma', ',', 'Comma'],
  ['period', '.', 'Period'],
  ['slash', '/', 'Slash'],
  ['backquote', '`', 'Backquote'],
];

const SHIFTED_SYMBOL_MAP: Readonly<Record<string, { code: string; baseKey: string }>> = {
  '!': { code: 'Digit1', baseKey: '1' },
  '@': { code: 'Digit2', baseKey: '2' },
  '#': { code: 'Digit3', baseKey: '3' },
  '$': { code: 'Digit4', baseKey: '4' },
  '%': { code: 'Digit5', baseKey: '5' },
  '^': { code: 'Digit6', baseKey: '6' },
  '&': { code: 'Digit7', baseKey: '7' },
  '*': { code: 'Digit8', baseKey: '8' },
  '(': { code: 'Digit9', baseKey: '9' },
  ')': { code: 'Digit0', baseKey: '0' },
  '_': { code: 'Minus', baseKey: '-' },
  '+': { code: 'Equal', baseKey: '=' },
  '{': { code: 'BracketLeft', baseKey: '[' },
  '}': { code: 'BracketRight', baseKey: ']' },
  '|': { code: 'Backslash', baseKey: '\\' },
  ':': { code: 'Semicolon', baseKey: ';' },
  '"': { code: 'Quote', baseKey: "'" },
  '<': { code: 'Comma', baseKey: ',' },
  '>': { code: 'Period', baseKey: '.' },
  '?': { code: 'Slash', baseKey: '/' },
  '~': { code: 'Backquote', baseKey: '`' },
};

const SPECIAL_KEY_ALIASES: Readonly<Record<string, VirtualControlKeySpec>> = Object.freeze({
  esc: { key: 'Escape', code: 'Escape' },
  escape: { key: 'Escape', code: 'Escape' },
  tab: { key: 'Tab', code: 'Tab' },
  enter: { key: 'Enter', code: 'Enter' },
  return: { key: 'Enter', code: 'Enter' },
  cr: { key: 'Enter', code: 'Enter' },
  space: { key: ' ', code: 'Space' },
  spc: { key: ' ', code: 'Space' },
  bksp: { key: 'Backspace', code: 'Backspace' },
  bs: { key: 'Backspace', code: 'Backspace' },
  backspace: { key: 'Backspace', code: 'Backspace' },
  del: { key: 'Delete', code: 'Delete' },
  delete: { key: 'Delete', code: 'Delete' },
  ins: { key: 'Insert', code: 'Insert' },
  insert: { key: 'Insert', code: 'Insert' },
  up: { key: 'ArrowUp', code: 'ArrowUp' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp' },
  '↑': { key: 'ArrowUp', code: 'ArrowUp' },
  down: { key: 'ArrowDown', code: 'ArrowDown' },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown' },
  '↓': { key: 'ArrowDown', code: 'ArrowDown' },
  left: { key: 'ArrowLeft', code: 'ArrowLeft' },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft' },
  '←': { key: 'ArrowLeft', code: 'ArrowLeft' },
  right: { key: 'ArrowRight', code: 'ArrowRight' },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight' },
  '→': { key: 'ArrowRight', code: 'ArrowRight' },
  home: { key: 'Home', code: 'Home' },
  end: { key: 'End', code: 'End' },
  pgup: { key: 'PageUp', code: 'PageUp' },
  pageup: { key: 'PageUp', code: 'PageUp' },
  pgdn: { key: 'PageDown', code: 'PageDown' },
  pagedown: { key: 'PageDown', code: 'PageDown' },
  plus: { key: '+', code: 'Equal', shiftKey: true },
  minus: { key: '-', code: 'Minus' },
  comma: { key: ',', code: 'Comma' },
  period: { key: '.', code: 'Period' },
  slash: { key: '/', code: 'Slash' },
  backslash: { key: '\\', code: 'Backslash' },
  semicolon: { key: ';', code: 'Semicolon' },
  quote: { key: "'", code: 'Quote' },
  backquote: { key: '`', code: 'Backquote' },
  tilde: { key: '~', code: 'Backquote', shiftKey: true },
  caps: { key: 'CapsLock', code: 'CapsLock' },
  capslock: { key: 'CapsLock', code: 'CapsLock' },
});

const MODIFIER_ALIAS_MAP: Readonly<Record<string, VirtualControlModifierKind>> = Object.freeze({
  ctrl: 'ctrl',
  control: 'ctrl',
  ctl: 'ctrl',
  alt: 'alt',
  opt: 'alt',
  option: 'alt',
  shift: 'shift',
  shf: 'shift',
  meta: 'meta',
  win: 'meta',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
  '⌘': 'meta',
});

export const VIRTUAL_CONTROL_FULL_KEY_CATALOG: readonly VirtualControlKeyCatalogEntry[] = Object.freeze([
  { id: 'esc', category: 'common', label: 'Esc', spec: { key: 'Escape', code: 'Escape' } },
  { id: 'tab', category: 'common', label: 'Tab', spec: { key: 'Tab', code: 'Tab' } },
  { id: 'enter', category: 'common', label: 'Enter', spec: { key: 'Enter', code: 'Enter' } },
  { id: 'space', category: 'common', label: 'Space', spec: { key: ' ', code: 'Space' } },
  { id: 'backspace', category: 'common', label: 'Bksp', spec: { key: 'Backspace', code: 'Backspace' } },
  { id: 'delete', category: 'common', label: 'Del', spec: { key: 'Delete', code: 'Delete' } },
  { id: 'insert', category: 'common', label: 'Ins', spec: { key: 'Insert', code: 'Insert' } },
  ...Array.from({ length: 26 }, (_, idx) => {
    const upper = String.fromCharCode(65 + idx);
    const lower = String.fromCharCode(97 + idx);
    return {
      id: `letter-${lower}`,
      category: 'letters' as const,
      label: upper,
      spec: { key: lower, code: `Key${upper}` },
    };
  }),
  ...Array.from({ length: 10 }, (_, idx) => {
    const d = String(idx);
    return {
      id: `digit-${d}`,
      category: 'digits' as const,
      label: d,
      spec: { key: d, code: `Digit${d}` },
    };
  }),
  ...Array.from({ length: 12 }, (_, idx) => {
    const fk = `F${idx + 1}`;
    return {
      id: `fn-${fk.toLowerCase()}`,
      category: 'function' as const,
      label: fk,
      spec: { key: fk, code: fk },
    };
  }),
  ...SYMBOL_KEY_DEFS.map(([id, key, code]) => ({
    id: `sym-${id}`,
    category: 'symbols' as const,
    label: key,
    spec: { key, code },
  })),
  { id: 'nav-up', category: 'navigation', label: '↑', spec: { key: 'ArrowUp', code: 'ArrowUp' } },
  { id: 'nav-down', category: 'navigation', label: '↓', spec: { key: 'ArrowDown', code: 'ArrowDown' } },
  { id: 'nav-left', category: 'navigation', label: '←', spec: { key: 'ArrowLeft', code: 'ArrowLeft' } },
  { id: 'nav-right', category: 'navigation', label: '→', spec: { key: 'ArrowRight', code: 'ArrowRight' } },
  { id: 'nav-home', category: 'navigation', label: 'Home', spec: { key: 'Home', code: 'Home' } },
  { id: 'nav-end', category: 'navigation', label: 'End', spec: { key: 'End', code: 'End' } },
  { id: 'nav-pgup', category: 'navigation', label: 'PgUp', spec: { key: 'PageUp', code: 'PageUp' } },
  { id: 'nav-pgdn', category: 'navigation', label: 'PgDn', spec: { key: 'PageDown', code: 'PageDown' } },
  { id: 'mod-ctrl', category: 'modifiers', label: 'Ctrl', spec: { key: 'Control', code: 'ControlLeft', ctrlKey: true } },
  { id: 'mod-alt', category: 'modifiers', label: 'Alt', spec: { key: 'Alt', code: 'AltLeft', altKey: true } },
  { id: 'mod-shift', category: 'modifiers', label: 'Shift', spec: { key: 'Shift', code: 'ShiftLeft', shiftKey: true } },
  { id: 'mod-meta', category: 'modifiers', label: 'Win/⌘', spec: { key: 'Meta', code: 'MetaLeft', metaKey: true } },
]);

function normalizeKeySpec(raw: unknown): VirtualControlKeySpec | undefined {
return (!raw || typeof raw !== 'object') ? (() => { return undefined; })() : (() => {
const obj = raw as Record<string, unknown>;
return (typeof obj.key !== 'string' || obj.key.length === 0 || typeof obj.code !== 'string' || obj.code.length === 0) ? (() => {
    return undefined;
  })() : (() => {
return {
    key: obj.key,
    code: obj.code,
    ...(obj.ctrlKey === true ? { ctrlKey: true } : {}),
    ...(obj.shiftKey === true ? { shiftKey: true } : {}),
    ...(obj.altKey === true ? { altKey: true } : {}),
    ...(obj.metaKey === true ? { metaKey: true } : {}),
  };
})();
})();
}

function resolveSingleKeyToken(token: string): VirtualControlKeySpec | null {
return (!token) ? (() => { return null; })() : (token === ' ') ? (() => { return { key: ' ', code: 'Space' }; })() : (() => {
const lower = token.toLowerCase();
const alias = SPECIAL_KEY_ALIASES[lower];
return (alias) ? (() => { return { ...alias }; })() : (/^f([1-9]|1[0-2])$/i.test(token)) ? (() => {
    const fk = token.toUpperCase();
    return { key: fk, code: fk };
  })() : (() => {
const mod = MODIFIER_ALIAS_MAP[lower];
for (let __policyOnce1 = (mod) ? 1 : 0; __policyOnce1-- > 0;) {
    const entry = VIRTUAL_CONTROL_MODIFIER_KEY_TABLE.find((row) => row.modifier === mod);
    for (let __policyOnce1 = (entry) ? 1 : 0; __policyOnce1-- > 0;) {
      return {
        key: entry!.key,
        code: entry!.codes[0]!,
        ...(mod === 'ctrl' ? { ctrlKey: true } : {}),
        ...(mod === 'alt' ? { altKey: true } : {}),
        ...(mod === 'shift' ? { shiftKey: true } : {}),
        ...(mod === 'meta' ? { metaKey: true } : {}),
      };
    }
  }
return (/^[a-zA-Z]$/.test(token)) ? (() => {
    return { key: token.toLowerCase(), code: `Key${token.toUpperCase()}` };
  })() : (/^[0-9]$/.test(token)) ? (() => {
    return { key: token, code: `Digit${token}` };
  })() : (() => {
const unshifted = SYMBOL_KEY_DEFS.find(([, key]) => key === token);
return (unshifted) ? (() => {
    return { key: unshifted[1], code: unshifted[2] };
  })() : (() => {
const shifted = SHIFTED_SYMBOL_MAP[token];
return (shifted) ? (() => {
    return { key: token, code: shifted.code, shiftKey: true };
  })() : (() => {
return null;
})();
})();
})();
})();
})();
}

export function parseVirtualControlKeyExpression(raw: string): VirtualControlKeySpec | null {
return (!raw) ? (() => { return null; })() : (raw === ' ') ? (() => { return { key: ' ', code: 'Space' }; })() : (() => {
const trimmed = raw.trim();
return (!trimmed) ? (() => { return null; })() : (trimmed === '+') ? (() => {
    return { key: '+', code: 'Equal', shiftKey: true };
  })() : (() => {
const singleDirect = resolveSingleKeyToken(trimmed);
return (singleDirect && !trimmed.includes('+') && !/\s/.test(trimmed)) ? (() => {
    return singleDirect;
  })() : (() => {
let parts: string[];
((trimmed.includes('+')) ? (() => {
    const prepared = trimmed.replace(/\+\+$/, '+__PLUS__');
    parts = prepared.split('+').map((part) => (part === '__PLUS__' ? '+' : part.trim())).filter(Boolean);
  })() : (() => {
    parts = trimmed.split(/\s+/).filter(Boolean);
  })());
return (parts.length === 0) ? (() => { return null; })() : (parts.length === 1) ? (() => {
    return resolveSingleKeyToken(parts[0]!);
  })() : (() => {
const mods: Record<VirtualControlModifierKind, boolean> = {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  };
for (let i = 0; i < parts.length - 1; i++) {
    const mod = MODIFIER_ALIAS_MAP[parts[i]!.toLowerCase()];
    for (let __policyOnce3 = (!mod) ? 1 : 0; __policyOnce3-- > 0;) { return null; }
    mods[mod] = true;
  }
const baseSpec = resolveSingleKeyToken(parts[parts.length - 1]!);
return (!baseSpec) ? (() => { return null; })() : (resolveVirtualControlModifier(baseSpec)) ? (() => { return null; })() : (() => {
const ctrlKey = mods.ctrl || baseSpec.ctrlKey === true;
const altKey = mods.alt || baseSpec.altKey === true;
const shiftKey = mods.shift || baseSpec.shiftKey === true;
const metaKey = mods.meta || baseSpec.metaKey === true;
return {
    key: baseSpec.key,
    code: baseSpec.code,
    ...(ctrlKey ? { ctrlKey: true } : {}),
    ...(altKey ? { altKey: true } : {}),
    ...(shiftKey ? { shiftKey: true } : {}),
    ...(metaKey ? { metaKey: true } : {}),
  };
})();
})();
})();
})();
})();
}

export function parseVirtualControlKeyFromKeyboardEvent(input: {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): VirtualControlKeySpec | null {
const key = input.key;
const code = input.code;
return (!key || !code || key === 'Process' || key === 'Unidentified') ? (() => { return null; })() : (['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(code)) ? (() => {
    return null;
  })() : (() => {
const base =
    /^[a-zA-Z]$/.test(key) && /^Key[A-Z]$/.test(code)
      ? { key: key.toLowerCase(), code }
      : /^[0-9]$/.test(key) && /^Digit[0-9]$/.test(code)
        ? { key, code }
        : { key, code };
return {
    ...base,
    ...(input.ctrlKey ? { ctrlKey: true } : {}),
    ...(input.altKey ? { altKey: true } : {}),
    ...(input.shiftKey ? { shiftKey: true } : {}),
    ...(input.metaKey ? { metaKey: true } : {}),
  };
})();
}

export function formatVirtualControlKeySpec(spec: VirtualControlKeySpec): string {
const standaloneMod = resolveVirtualControlModifier(spec);
return (standaloneMod) ? (() => {
return (standaloneMod === 'ctrl') ? (() => { return 'Ctrl'; })() : (standaloneMod === 'alt') ? (() => { return 'Alt'; })() : (standaloneMod === 'shift') ? (() => { return 'Shift'; })() : (() => {
return 'Win/⌘';
})();
})() : (() => {
const parts: string[] = [];
((spec.ctrlKey) ? (() => { parts.push('Ctrl'); })() : undefined);
((spec.altKey) ? (() => { parts.push('Alt'); })() : undefined);
((spec.shiftKey) ? (() => { parts.push('Shift'); })() : undefined);
((spec.metaKey) ? (() => { parts.push('⌘'); })() : undefined);
const keyName =
    spec.key === ' ' ? 'Space'
      : spec.key === 'Escape' ? 'Esc'
      : spec.key === 'Backspace' ? 'Bksp'
      : spec.key === 'Delete' ? 'Del'
      : spec.key === 'ArrowUp' ? '↑'
      : spec.key === 'ArrowDown' ? '↓'
      : spec.key === 'ArrowLeft' ? '←'
      : spec.key === 'ArrowRight' ? '→'
      : spec.key === 'PageUp' ? 'PgUp'
      : spec.key === 'PageDown' ? 'PgDn'
      : /^[a-z]$/.test(spec.key) ? spec.key.toUpperCase()
      : spec.key;
parts.push(keyName);
return parts.join('+');
})();
}

export function formatVirtualControlActionSummary(
  widget: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'>,
): string {
return (widget.keySequence && widget.keySequence.length > 0) ? (() => {
    return widget.keySequence.map((step) => formatVirtualControlKeySpec(step)).join(' → ');
  })() : (widget.textSequence && widget.textSequence.length > 0) ? (() => {
    const cleaned = widget.textSequence.replace(/\r$/, '');
    const withEnter = widget.textSequence.endsWith('\r');
    return `${cleaned || '⏎'}${withEnter ? ' ⏎' : ''}`;
  })() : (widget.keySpec) ? (() => {
    return formatVirtualControlKeySpec(widget.keySpec);
  })() : (() => {
return '';
})();
}

export interface VirtualControlTapActionRow {
  readonly ruleId: string;
  readonly when: (widget: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'>) => boolean;
  readonly action: VirtualControlTapActionKind;
}

/**
 * @table:decisions 虚拟浮钮点击动作分派表：
 * - 单一修饰键 -> 开关锁存状态（Ctrl/Alt/Shift/Win）
 * - 多步键序列 -> 按顺序依次发送各步组合键
 * - 文本/指令序列 -> 发送文本与控制符（含可选自动回车）
 * - 单键或组合键 -> 发送按键 down/up 事件
 */
export const VIRTUAL_CONTROL_TAP_ACTION_TABLE: readonly VirtualControlTapActionRow[] = Object.freeze([
  {
    ruleId: 'latched-modifier',
    when: (widget) => Boolean(resolveVirtualControlModifier(widget.keySpec) && !widget.keySequence?.length && !widget.textSequence),
    action: 'latched-modifier',
  },
  {
    ruleId: 'key-sequence-macro',
    when: (widget) => Boolean(widget.keySequence && widget.keySequence.length > 0),
    action: 'key-sequence',
  },
  {
    ruleId: 'text-sequence-command',
    when: (widget) => Boolean(widget.textSequence && widget.textSequence.length > 0),
    action: 'text-sequence',
  },
  {
    ruleId: 'single-key-spec',
    when: (widget) => Boolean(widget.keySpec?.key && widget.keySpec?.code),
    action: 'single-key',
  },
  {
    ruleId: 'no-op',
    when: () => true,
    action: 'none',
  },
]);

export function resolveVirtualControlTapAction(
  widget: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'>,
): VirtualControlTapActionKind {
  return evalNetworkWasm<{ table: typeof VIRTUAL_CONTROL_TAP_ACTION_TABLE; input: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'> }, { action: VirtualControlTapActionKind }>(
    'shared_remote_window_virtual_control_tap_action',
    { table: VIRTUAL_CONTROL_TAP_ACTION_TABLE, input: widget },
  ).action;
}

const VALID_KINDS = new Set<VirtualControlKind>([
  'virtual-mouse',
  'virtual-wheel',
  'mouse-left',
  'mouse-right',
  'mouse-middle',
  'virtual-dpad',
  'virtual-key',
]);

const VALID_PROFILE_IDS = new Set<VirtualControlLayoutProfileId>(
  VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE.map((entry) => entry.profileId),
);

export function resolveVirtualControlModifier(spec?: VirtualControlKeySpec): VirtualControlModifierKind | null {
return (!spec) ? (() => { return null; })() : (() => {
for (const row of VIRTUAL_CONTROL_MODIFIER_KEY_TABLE) {
    for (let __policyOnce8 = (row.codes.includes(spec.code) || spec.key === row.key) ? 1 : 0; __policyOnce8-- > 0;) {
      return row.modifier;
    }
  }
return null;
})();
}

/** Independent layer activation policy: never depends on corner drawers or menu chrome.
 * Floating covers the floating window, workspace-embedded pane, and business floating window,
 * so the default virtual mouse ball must remain available in every interactive remote surface. */
export function resolveVirtualControlLayerActive(input: {
  phase: string;
  mode: string;
  interactionEnabled: boolean;
  hasInputAuthority: boolean;
  pipActive: boolean;
}): boolean {
  return (
    input.phase === 'targetLocked'
    && (input.mode === 'floating' || input.mode === 'fullscreen')
    && input.interactionEnabled
    && input.hasInputAuthority
    && !input.pipActive
  );
}

export function clampVirtualControlCoord(value: number, axis: 'x' | 'y'): number {
const min = axis === 'x' ? 0.04 : 0.10;
const max = axis === 'x' ? 0.96 : 0.90;
return (!Number.isFinite(value)) ? (() => { return 0.5; })() : (() => {
return Math.max(min, Math.min(max, Number(value.toFixed(4))));
})();
}

export function createVirtualControlWidgetsForProfile(
  profileId: VirtualControlLayoutProfileId = 'minimal-touch',
): VirtualControlWidget[] {
  const profile =
    VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE.find((row) => row.profileId === profileId)
    ?? VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE[0]!;
  const collapsedSet = new Set<string>(profile.collapsedWidgetIds ?? []);
  return profile.presetIds
    .map((presetId) => VIRTUAL_CONTROL_PRESET_TABLE.find((row) => row.presetId === presetId))
    .filter((preset): preset is VirtualControlPreset => Boolean(preset))
    .map((preset) => ({
      id: preset.presetId,
      kind: preset.kind,
      label: preset.label,
      xPct: preset.defaultXPct,
      yPct: preset.defaultYPct,
      ...(preset.kind === 'virtual-mouse' ? { collapsed: collapsedSet.has(preset.presetId) } : {}),
      ...(preset.keySpec ? { keySpec: { ...preset.keySpec } } : {}),
    }));
}

export function createDefaultVirtualControlWidgets(): VirtualControlWidget[] {
  return createVirtualControlWidgetsForProfile('minimal-touch');
}

export function createDefaultVirtualControlsState(): VirtualControlsState {
  return {
    visible: true,
    profileId: 'minimal-touch',
    opacityMode: 'standard',
    dockXPct: 0.93,
    dockYPct: 0.22,
    widgets: createDefaultVirtualControlWidgets(),
  };
}

export function normalizeVirtualControlsState(raw: unknown): VirtualControlsState {
const defaults = createDefaultVirtualControlsState();
return (!raw || typeof raw !== 'object') ? (() => {
    return defaults;
  })() : (() => {
const obj = raw as Record<string, unknown>;
const visible = typeof obj.visible === 'boolean' ? obj.visible : defaults.visible;
const profileId = VALID_PROFILE_IDS.has(obj.profileId as VirtualControlLayoutProfileId)
    ? (obj.profileId as VirtualControlLayoutProfileId)
    : defaults.profileId;
const opacityMode: VirtualControlOpacityMode =
    obj.opacityMode === 'translucent' || obj.opacityMode === 'standard'
      ? obj.opacityMode
      : defaults.opacityMode;
const dockXPct = Number.isFinite(Number(obj.dockXPct))
    ? clampVirtualControlCoord(Number(obj.dockXPct), 'x')
    : defaults.dockXPct;
const dockYPct = Number.isFinite(Number(obj.dockYPct))
    ? clampVirtualControlCoord(Number(obj.dockYPct), 'y')
    : defaults.dockYPct;
return (!Array.isArray(obj.widgets)) ? (() => {
    return {
      visible,
      profileId,
      opacityMode,
      dockXPct,
      dockYPct,
      widgets: createVirtualControlWidgetsForProfile(profileId),
    };
  })() : (() => {
const seen = new Set<string>();
const widgets: VirtualControlWidget[] = [];
__policyT1: for (const item of obj.widgets) {
    for (let __policyOnce9 = (!item || typeof item !== 'object') ? 1 : 0; __policyOnce9-- > 0;) { continue __policyT1; }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const kind = rec.kind as VirtualControlKind;
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    for (let __policyOnce10 = (!id || seen.has(id) || !VALID_KINDS.has(kind) || !label) ? 1 : 0; __policyOnce10-- > 0;) { continue __policyT1; }
    seen.add(id);
    const keySpec = normalizeKeySpec(rec.keySpec);
    const keySequence = Array.isArray(rec.keySequence)
      ? rec.keySequence.map((item) => normalizeKeySpec(item)).filter((item): item is VirtualControlKeySpec => Boolean(item)).slice(0, 12)
      : undefined;
    const textSequence = typeof rec.textSequence === 'string' && rec.textSequence.length > 0
      ? rec.textSequence.slice(0, 512)
      : undefined;
    widgets.push({
      id,
      kind,
      label,
      xPct: clampVirtualControlCoord(Number(rec.xPct), 'x'),
      yPct: clampVirtualControlCoord(Number(rec.yPct), 'y'),
      ...(typeof rec.collapsed === 'boolean' ? { collapsed: rec.collapsed } : {}),
      ...(keySpec ? { keySpec } : {}),
      ...(keySequence && keySequence.length > 0 ? { keySequence } : {}),
      ...(textSequence ? { textSequence } : {}),
    });
  }
return { visible, profileId, opacityMode, dockXPct, dockYPct, widgets };
})();
})();
}

export function setVirtualControlsVisible(
  state: VirtualControlsState,
  visible: boolean,
): VirtualControlsState {
  const widgets =
    visible && state.widgets.length === 0
      ? createVirtualControlWidgetsForProfile(state.profileId)
      : state.widgets;
  return { ...state, visible, widgets };
}

export function applyVirtualControlLayoutProfile(
  state: VirtualControlsState,
  profileId: VirtualControlLayoutProfileId,
): VirtualControlsState {
return (!VALID_PROFILE_IDS.has(profileId)) ? (() => { return state; })() : (() => {
return {
    ...state,
    visible: true,
    profileId,
    widgets: createVirtualControlWidgetsForProfile(profileId),
  };
})();
}

export function moveVirtualControlDock(
  state: VirtualControlsState,
  xPct: number,
  yPct: number,
): VirtualControlsState {
  return {
    ...state,
    dockXPct: clampVirtualControlCoord(xPct, 'x'),
    dockYPct: clampVirtualControlCoord(yPct, 'y'),
  };
}

export function setVirtualControlsOpacityMode(
  state: VirtualControlsState,
  opacityMode: VirtualControlOpacityMode,
): VirtualControlsState {
  return { ...state, opacityMode };
}

export function addVirtualControlWidget(
  state: VirtualControlsState,
  presetId: string,
): VirtualControlsState {
const preset = VIRTUAL_CONTROL_PRESET_TABLE.find((item) => item.presetId === presetId);
return (!preset) ? (() => { return state; })() : (state.widgets.some((w) => w.id === preset.presetId)) ? (() => {
    return { ...state, visible: true };
  })() : (() => {
return {
    ...state,
    visible: true,
    widgets: [
      ...state.widgets,
      {
        id: preset.presetId,
        kind: preset.kind,
        label: preset.label,
        xPct: preset.defaultXPct,
        yPct: preset.defaultYPct,
        ...(preset.kind === 'virtual-mouse' ? { collapsed: false } : {}),
        ...(preset.keySpec ? { keySpec: { ...preset.keySpec } } : {}),
      },
    ],
  };
})();
}

function normalizeCustomActionInput(input: {
  label?: string;
  keySpec?: VirtualControlKeySpec;
  keySequence?: VirtualControlKeySpec[];
  textSequence?: string;
}): {
  label: string;
  keySpec?: VirtualControlKeySpec;
  keySequence?: VirtualControlKeySpec[];
  textSequence?: string;
} | null {
const keySequence = Array.isArray(input.keySequence)
    ? input.keySequence.map((item) => normalizeKeySpec(item)).filter((item): item is VirtualControlKeySpec => Boolean(item)).slice(0, 12)
    : undefined;
const textSequence = typeof input.textSequence === 'string' && input.textSequence.length > 0
    ? input.textSequence.slice(0, 512)
    : undefined;
const keySpec = !keySequence?.length && !textSequence ? normalizeKeySpec(input.keySpec) : undefined;
return (!keySpec && !keySequence?.length && !textSequence) ? (() => { return null; })() : (() => {
const fallbackLabel = formatVirtualControlActionSummary({ keySpec, keySequence, textSequence }) || '按键';
const label = (input.label?.trim() || fallbackLabel).slice(0, 16);
return {
    label,
    ...(keySpec ? { keySpec } : {}),
    ...(keySequence && keySequence.length > 0 ? { keySequence } : {}),
    ...(textSequence ? { textSequence } : {}),
  };
})();
}

export function addCustomVirtualKeyWidget(
  state: VirtualControlsState,
  input: {
    label: string;
    keySpec?: VirtualControlKeySpec;
    keySequence?: VirtualControlKeySpec[];
    textSequence?: string;
    xPct?: number;
    yPct?: number;
  },
): VirtualControlsState {
const normalized = normalizeCustomActionInput(input);
return (!normalized) ? (() => { return state; })() : (() => {
const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
return {
    ...state,
    visible: true,
    widgets: [
      ...state.widgets,
      {
        id: `custom-key-${suffix}`,
        kind: 'virtual-key',
        ...normalized,
        xPct: clampVirtualControlCoord(input.xPct ?? 0.5, 'x'),
        yPct: clampVirtualControlCoord(input.yPct ?? 0.5, 'y'),
      },
    ],
  };
})();
}

export function updateCustomVirtualKeyWidget(
  state: VirtualControlsState,
  widgetId: string,
  patch: {
    label: string;
    keySpec?: VirtualControlKeySpec;
    keySequence?: VirtualControlKeySpec[];
    textSequence?: string;
  },
): VirtualControlsState {
const normalized = normalizeCustomActionInput(patch);
return (!normalized) ? (() => { return state; })() : (() => {
return {
    ...state,
    widgets: state.widgets.map((widget) => {
return (widget.id !== widgetId || widget.kind !== 'virtual-key') ? (() => { return widget; })() : (() => {
return {
        id: widget.id,
        kind: widget.kind,
        xPct: widget.xPct,
        yPct: widget.yPct,
        ...(typeof widget.collapsed === 'boolean' ? { collapsed: widget.collapsed } : {}),
        ...normalized,
      };
})();
}),
  };
})();
}

export function removeVirtualControlWidget(
  state: VirtualControlsState,
  widgetId: string,
): VirtualControlsState {
  return {
    ...state,
    widgets: state.widgets.filter((w) => w.id !== widgetId),
  };
}

export function moveVirtualControlWidget(
  state: VirtualControlsState,
  widgetId: string,
  xPct: number,
  yPct: number,
): VirtualControlsState {
  return {
    ...state,
    widgets: state.widgets.map((w) => (
      w.id === widgetId
        ? { ...w, xPct: clampVirtualControlCoord(xPct, 'x'), yPct: clampVirtualControlCoord(yPct, 'y') }
        : w
    )),
  };
}

export function toggleVirtualControlCollapsed(
  state: VirtualControlsState,
  widgetId: string,
): VirtualControlsState {
  return {
    ...state,
    widgets: state.widgets.map((w) => (
      w.id === widgetId ? { ...w, collapsed: !w.collapsed } : w
    )),
  };
}

export function resetDefaultVirtualControls(visible = true): VirtualControlsState {
  return {
    ...createDefaultVirtualControlsState(),
    visible,
  };
}

export function virtualControlsNeedCursor(state: VirtualControlsState): boolean {
return (!state.visible) ? (() => { return false; })() : (() => {
return state.widgets.some((w) => w.kind === 'virtual-mouse' && !w.collapsed);
})();
}

export interface VirtualControlDragPolicyRow {
  readonly ruleId: string;
  readonly when: (facts: {
    kind: VirtualControlKind;
    collapsed: boolean;
    editing: boolean;
    isDragHandle: boolean;
    isScrollZone?: boolean;
  }) => boolean;
  readonly mode: VirtualControlDragMode;
}

/**
 * @table:decisions 虚拟键鼠拖拽交互策略表：
 * - 编辑态：所有控件支持短按立即拖动摆位
 * - 虚拟鼠标收起（悬浮球）：短按拖动即可移动
 * - 虚拟鼠标展开滚轮区：保留滚轮局部滑动交互
 * - 虚拟鼠标展开本体（含左/右键及拖动区）：短按立即拖动整只鼠标
 * - 其余固定按键/滑轮/轮盘：默认固定，长按解锁移动
 */
export const VIRTUAL_CONTROL_DRAG_POLICY_TABLE: readonly VirtualControlDragPolicyRow[] = Object.freeze([
  {
    ruleId: 'editing-immediate-drag',
    when: (facts) => facts.editing,
    mode: 'immediate-drag',
  },
  {
    ruleId: 'collapsed-virtual-mouse-short-drag',
    when: (facts) => !facts.editing && facts.kind === 'virtual-mouse' && facts.collapsed,
    mode: 'immediate-drag',
  },
  {
    ruleId: 'expanded-mouse-wheel-local',
    when: (facts) => !facts.editing && facts.kind === 'virtual-mouse' && !facts.collapsed && Boolean(facts.isScrollZone),
    mode: 'widget-local',
  },
  {
    ruleId: 'expanded-mouse-body-short-drag',
    when: (facts) => !facts.editing && facts.kind === 'virtual-mouse' && !facts.collapsed,
    mode: 'immediate-drag',
  },
  {
    ruleId: 'fixed-widget-long-press-drag',
    when: () => true,
    mode: 'long-press-drag',
  },
]);

export function resolveVirtualControlDragMode(facts: {
  kind: VirtualControlKind;
  collapsed: boolean;
  editing: boolean;
  isDragHandle: boolean;
  isScrollZone?: boolean;
}): VirtualControlDragMode {
  return evalNetworkWasm<{ table: typeof VIRTUAL_CONTROL_DRAG_POLICY_TABLE; input: typeof facts }, { mode: VirtualControlDragMode }>(
    'shared_remote_window_virtual_control_drag_mode',
    { table: VIRTUAL_CONTROL_DRAG_POLICY_TABLE, input: facts },
  ).mode;
}

const VIRTUAL_CONTROLS_STORAGE_TABLE = createStorageSchemaTable({
  state: {
    kind: 'custom',
    key: VIRTUAL_CONTROLS_STORAGE_KEY,
    fallback: null as unknown,
    parse: (raw) => (raw ? JSON.parse(raw) : null),
    serialize: (val) => (val === null || val === undefined ? null : JSON.stringify(val)),
  },
});

export function readSharedVirtualControlsState(): VirtualControlsState {
  try {
    const raw = VIRTUAL_CONTROLS_STORAGE_TABLE.state.read();
    for (let __policyOnce11 = (!raw) ? 1 : 0; __policyOnce11-- > 0;) { return createDefaultVirtualControlsState(); }
    return normalizeVirtualControlsState(raw);
  } catch {
    return createDefaultVirtualControlsState();
  }
}

export function writeSharedVirtualControlsState(state: VirtualControlsState): VirtualControlsState {
  const normalized = normalizeVirtualControlsState(state);
  try {
    VIRTUAL_CONTROLS_STORAGE_TABLE.state.write(normalized);
  } catch {
    // Ignore restricted WebView storage errors while updating live channel.
  }
  remoteVirtualControlsSignalChannel.publish(normalized);
  return normalized;
}
