// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';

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
  { presetId: 'virtual-mouse', category: 'mouse', kind: 'virtual-mouse', label: '虚拟鼠标', description: '带左右键、中键与滚轮的悬浮触控鼠标（可收起为悬浮球）', defaultXPct: 0.84, defaultYPct: 0.54 },
  { presetId: 'virtual-wheel', category: 'mouse', kind: 'virtual-wheel', label: '虚拟滑轮', description: '上下拨动或点击实现细腻滚轮滚动', defaultXPct: 0.92, defaultYPct: 0.75 },
  { presetId: 'mouse-left', category: 'mouse', kind: 'mouse-left', label: '鼠标左键', description: '独立悬浮左键按钮', defaultXPct: 0.12, defaultYPct: 0.24 },
  { presetId: 'mouse-right', category: 'mouse', kind: 'mouse-right', label: '鼠标右键', description: '独立悬浮右键按钮', defaultXPct: 0.24, defaultYPct: 0.24 },
  { presetId: 'mouse-middle', category: 'mouse', kind: 'mouse-middle', label: '鼠标中键', description: '独立悬浮中键按钮', defaultXPct: 0.36, defaultYPct: 0.24 },
  { presetId: 'virtual-dpad', category: 'dpad', kind: 'virtual-dpad', label: '方向键盘', description: '上下左右方向轮盘 + Enter 确认', defaultXPct: 0.80, defaultYPct: 0.82 },
  { presetId: 'key-esc', category: 'key', kind: 'virtual-key', label: 'Esc', description: 'Escape 键', defaultXPct: 0.08, defaultYPct: 0.32, keySpec: { key: 'Escape', code: 'Escape' } },
  { presetId: 'key-tab', category: 'key', kind: 'virtual-key', label: 'Tab', description: 'Tab 键', defaultXPct: 0.08, defaultYPct: 0.41, keySpec: { key: 'Tab', code: 'Tab' } },
  { presetId: 'key-ctrl', category: 'key', kind: 'virtual-key', label: 'Ctrl', description: 'Ctrl 修饰键（点按切换锁存）', defaultXPct: 0.08, defaultYPct: 0.50, keySpec: { key: 'Control', code: 'ControlLeft', ctrlKey: true } },
  { presetId: 'key-alt', category: 'key', kind: 'virtual-key', label: 'Alt', description: 'Alt 修饰键（点按切换锁存）', defaultXPct: 0.08, defaultYPct: 0.59, keySpec: { key: 'Alt', code: 'AltLeft', altKey: true } },
  { presetId: 'key-shift', category: 'key', kind: 'virtual-key', label: 'Shift', description: 'Shift 修饰键（点按切换锁存）', defaultXPct: 0.08, defaultYPct: 0.68, keySpec: { key: 'Shift', code: 'ShiftLeft', shiftKey: true } },
  { presetId: 'key-enter', category: 'key', kind: 'virtual-key', label: 'Enter', description: '回车确认', defaultXPct: 0.08, defaultYPct: 0.77, keySpec: { key: 'Enter', code: 'Enter' } },
  { presetId: 'key-meta', category: 'key', kind: 'virtual-key', label: 'Win/⌘', description: 'Meta / Win 键（点按切换锁存）', defaultXPct: 0.20, defaultYPct: 0.32, keySpec: { key: 'Meta', code: 'MetaLeft', metaKey: true } },
  { presetId: 'key-backspace', category: 'key', kind: 'virtual-key', label: '退格', description: 'Backspace 键', defaultXPct: 0.20, defaultYPct: 0.41, keySpec: { key: 'Backspace', code: 'Backspace' } },
  { presetId: 'key-delete', category: 'key', kind: 'virtual-key', label: 'Del', description: 'Delete 删除键', defaultXPct: 0.20, defaultYPct: 0.50, keySpec: { key: 'Delete', code: 'Delete' } },
  { presetId: 'key-space', category: 'key', kind: 'virtual-key', label: 'Space', description: '空格键', defaultXPct: 0.20, defaultYPct: 0.59, keySpec: { key: ' ', code: 'Space' } },
  { presetId: 'key-copy', category: 'key', kind: 'virtual-key', label: '复制', description: 'Ctrl+C', defaultXPct: 0.20, defaultYPct: 0.68, keySpec: { key: 'c', code: 'KeyC', ctrlKey: true } },
  { presetId: 'key-paste', category: 'key', kind: 'virtual-key', label: '粘贴', description: 'Ctrl+V', defaultXPct: 0.20, defaultYPct: 0.77, keySpec: { key: 'v', code: 'KeyV', ctrlKey: true } },
  { presetId: 'key-select-all', category: 'key', kind: 'virtual-key', label: 'Ctrl+A', description: '全选 Ctrl+A', defaultXPct: 0.32, defaultYPct: 0.68, keySpec: { key: 'a', code: 'KeyA', ctrlKey: true } },
  { presetId: 'key-undo', category: 'key', kind: 'virtual-key', label: 'Ctrl+Z', description: '撤销 Ctrl+Z', defaultXPct: 0.32, defaultYPct: 0.77, keySpec: { key: 'z', code: 'KeyZ', ctrlKey: true } },
  { presetId: 'key-find', category: 'key', kind: 'virtual-key', label: '搜索', description: 'Ctrl+F', defaultXPct: 0.88, defaultYPct: 0.24, keySpec: { key: 'f', code: 'KeyF', ctrlKey: true } },
  { presetId: 'key-alt-tab', category: 'key', kind: 'virtual-key', label: '切窗', description: 'Alt+Tab 切换窗口', defaultXPct: 0.32, defaultYPct: 0.32, keySpec: { key: 'Tab', code: 'Tab', altKey: true } },
  { presetId: 'key-win-d', category: 'key', kind: 'virtual-key', label: '桌面', description: 'Win+D 显示桌面', defaultXPct: 0.32, defaultYPct: 0.41, keySpec: { key: 'd', code: 'KeyD', metaKey: true } },
  { presetId: 'key-maximize', category: 'key', kind: 'virtual-key', label: '最大化', description: 'Win+↑', defaultXPct: 0.14, defaultYPct: 0.24, keySpec: { key: 'ArrowUp', code: 'ArrowUp', metaKey: true } },
  { presetId: 'key-minimize', category: 'key', kind: 'virtual-key', label: '最小化', description: 'Win+↓', defaultXPct: 0.26, defaultYPct: 0.24, keySpec: { key: 'ArrowDown', code: 'ArrowDown', metaKey: true } },
  { presetId: 'key-back', category: 'key', kind: 'virtual-key', label: 'Back', description: 'Alt+← 返回', defaultXPct: 0.90, defaultYPct: 0.32, keySpec: { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true } },
  { presetId: 'key-home', category: 'key', kind: 'virtual-key', label: 'Home', description: 'Home 行首键', defaultXPct: 0.32, defaultYPct: 0.50, keySpec: { key: 'Home', code: 'Home' } },
  { presetId: 'key-end', category: 'key', kind: 'virtual-key', label: 'End', description: 'End 行尾键', defaultXPct: 0.32, defaultYPct: 0.59, keySpec: { key: 'End', code: 'End' } },
  { presetId: 'key-pageup', category: 'key', kind: 'virtual-key', label: 'PgUp', description: 'PageUp 向上翻页', defaultXPct: 0.44, defaultYPct: 0.50, keySpec: { key: 'PageUp', code: 'PageUp' } },
  { presetId: 'key-pagedown', category: 'key', kind: 'virtual-key', label: 'PgDn', description: 'PageDown 向下翻页', defaultXPct: 0.44, defaultYPct: 0.59, keySpec: { key: 'PageDown', code: 'PageDown' } },
  { presetId: 'key-f5', category: 'key', kind: 'virtual-key', label: 'F5', description: 'F5 刷新', defaultXPct: 0.44, defaultYPct: 0.32, keySpec: { key: 'F5', code: 'F5' } },
  { presetId: 'key-f11', category: 'key', kind: 'virtual-key', label: 'F11', description: 'F11 全屏切换', defaultXPct: 0.44, defaultYPct: 0.41, keySpec: { key: 'F11', code: 'F11' } },
]);

export const VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE: readonly VirtualControlLayoutProfileSpec[] = Object.freeze([
  { profileId: 'minimal-touch', label: '极简触屏', description: '默认仅保留收起态虚拟鼠标球，其余按键按需在编辑模式添加', presetIds: ['virtual-mouse'], collapsedWidgetIds: ['virtual-mouse'] },
  { profileId: 'rustdesk-standard', label: 'RustDesk 标准', description: '虚拟鼠标、滚轮与常用修饰/控制键固定分布', presetIds: ['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-tab', 'key-ctrl', 'key-alt', 'key-shift', 'key-enter'] },
  { profileId: 'compact-mouse', label: '精简键鼠', description: '鼠标、滚轮与 Esc/Enter 轻量布局', presetIds: ['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-enter'] },
  { profileId: 'dpad-game', label: '方向与游戏', description: '方向轮盘、滚轮与常用游戏动作键', presetIds: ['virtual-mouse', 'virtual-wheel', 'virtual-dpad', 'key-esc', 'key-tab', 'key-space', 'key-shift'], collapsedWidgetIds: ['virtual-mouse'] },
  { profileId: 'office-full', label: '全能办公', description: '键鼠、修饰键与复制粘贴高频组合键', presetIds: ['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-tab', 'key-ctrl', 'key-alt', 'key-shift', 'key-meta', 'key-copy', 'key-paste', 'key-backspace', 'key-enter'] },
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

function makeLetterEntry(_v: unknown, idx: number): VirtualControlKeyCatalogEntry {
  const upper = String.fromCharCode(65 + idx);
  const lower = String.fromCharCode(97 + idx);
  return { id: `letter-${lower}`, category: 'letters', label: upper, spec: { key: lower, code: `Key${upper}` } };
}

function makeDigitEntry(_v: unknown, idx: number): VirtualControlKeyCatalogEntry {
  const d = String(idx);
  return { id: `digit-${d}`, category: 'digits', label: d, spec: { key: d, code: `Digit${d}` } };
}

function makeFunctionEntry(_v: unknown, idx: number): VirtualControlKeyCatalogEntry {
  const fk = `F${idx + 1}`;
  return { id: `fn-${fk.toLowerCase()}`, category: 'function', label: fk, spec: { key: fk, code: fk } };
}

function makeSymbolEntry(def: readonly [string, string, string]): VirtualControlKeyCatalogEntry {
  const [id, key, code] = def;
  return { id: `sym-${id}`, category: 'symbols', label: key, spec: { key, code } };
}

export const VIRTUAL_CONTROL_FULL_KEY_CATALOG: readonly VirtualControlKeyCatalogEntry[] = Object.freeze([
  { id: 'esc', category: 'common', label: 'Esc', spec: { key: 'Escape', code: 'Escape' } },
  { id: 'tab', category: 'common', label: 'Tab', spec: { key: 'Tab', code: 'Tab' } },
  { id: 'enter', category: 'common', label: 'Enter', spec: { key: 'Enter', code: 'Enter' } },
  { id: 'space', category: 'common', label: 'Space', spec: { key: ' ', code: 'Space' } },
  { id: 'backspace', category: 'common', label: 'Bksp', spec: { key: 'Backspace', code: 'Backspace' } },
  { id: 'delete', category: 'common', label: 'Del', spec: { key: 'Delete', code: 'Delete' } },
  { id: 'insert', category: 'common', label: 'Ins', spec: { key: 'Insert', code: 'Insert' } },
  ...Array.from({ length: 26 }, makeLetterEntry),
  ...Array.from({ length: 10 }, makeDigitEntry),
  ...Array.from({ length: 12 }, makeFunctionEntry),
  ...Array.from(SYMBOL_KEY_DEFS, makeSymbolEntry),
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

type WireProfileId = 'minimal-touch' | 'standard-desktop' | 'compact-mouse' | 'dpad-game' | 'office-full';

const PROFILE_TS_TO_WIRE: Readonly<Record<VirtualControlLayoutProfileId, WireProfileId>> = {
  'minimal-touch': 'minimal-touch',
  'rustdesk-standard': 'standard-desktop',
  'compact-mouse': 'compact-mouse',
  'dpad-game': 'dpad-game',
  'office-full': 'office-full',
};

const PROFILE_WIRE_TO_TS: Readonly<Record<string, VirtualControlLayoutProfileId>> = {
  'minimal-touch': 'minimal-touch',
  'standard-desktop': 'rustdesk-standard',
  'rustdesk-standard': 'rustdesk-standard',
  'compact-mouse': 'compact-mouse',
  'dpad-game': 'dpad-game',
  'office-full': 'office-full',
};

interface WireWidget {
  readonly id: string;
  readonly kind: VirtualControlKind;
  readonly label: string;
  readonly xPct: number;
  readonly yPct: number;
  readonly collapsed?: boolean | null;
  readonly keySpec?: VirtualControlKeySpec | null;
  readonly keySequence?: readonly VirtualControlKeySpec[];
  readonly textSequence?: string | null;
}

interface WireState {
  readonly visible: boolean;
  readonly profileId: WireProfileId;
  readonly opacityMode: VirtualControlOpacityMode;
  readonly dockXPct: number;
  readonly dockYPct: number;
  readonly widgets: readonly WireWidget[];
}

const evalVirtualControlsChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('virtual_controls_eval');

function fromWireKeySpec(spec: VirtualControlKeySpec | null | undefined): VirtualControlKeySpec | undefined {
  return (spec && spec.key && spec.code && {
    key: spec.key,
    code: spec.code,
    ...(spec.ctrlKey === true && { ctrlKey: true }),
    ...(spec.shiftKey === true && { shiftKey: true }),
    ...(spec.altKey === true && { altKey: true }),
    ...(spec.metaKey === true && { metaKey: true }),
  }) || undefined;
}

function toWireKeySpec(spec: VirtualControlKeySpec | null | undefined): VirtualControlKeySpec | null {
  return (spec && typeof spec === 'object' && spec.key && spec.code && {
    key: String(spec.key),
    code: String(spec.code),
    ctrlKey: Boolean(spec.ctrlKey),
    shiftKey: Boolean(spec.shiftKey),
    altKey: Boolean(spec.altKey),
    metaKey: Boolean(spec.metaKey),
  }) || null;
}

function pushWireKeySpec(acc: VirtualControlKeySpec[], raw: VirtualControlKeySpec | null | undefined): VirtualControlKeySpec[] {
  const spec = toWireKeySpec(raw);
  spec && acc.push(spec);
  return acc;
}

function pushFromWireKeySpec(acc: VirtualControlKeySpec[], raw: VirtualControlKeySpec | null | undefined): VirtualControlKeySpec[] {
  const spec = fromWireKeySpec(raw);
  spec && acc.push(spec);
  return acc;
}

function collectWireKeySequence(raw: unknown): VirtualControlKeySpec[] {
  return (Array.isArray(raw) && raw.reduce(pushWireKeySpec, [])) || [];
}

function collectKeySequenceFromWire(raw: unknown): VirtualControlKeySpec[] {
  return (Array.isArray(raw) && raw.reduce(pushFromWireKeySpec, [])) || [];
}

function toWireWidget(w: VirtualControlWidget): WireWidget {
  return {
    id: String(w.id ?? ''),
    kind: w.kind,
    label: String(w.label ?? ''),
    xPct: Number(w.xPct),
    yPct: Number(w.yPct),
    collapsed: (typeof w.collapsed === 'boolean' && w.collapsed) || (w.collapsed === false && false) || null,
    keySpec: toWireKeySpec(w.keySpec),
    keySequence: collectWireKeySequence(w.keySequence),
    textSequence: (typeof w.textSequence === 'string' && w.textSequence) || null,
  };
}

function fromWireWidget(w: WireWidget): VirtualControlWidget {
  const keySpec = fromWireKeySpec(w.keySpec);
  const keySequence = collectKeySequenceFromWire(w.keySequence);
  return {
    id: w.id,
    kind: w.kind,
    label: w.label,
    xPct: w.xPct,
    yPct: w.yPct,
    ...(typeof w.collapsed === 'boolean' && { collapsed: w.collapsed }),
    ...(keySpec && { keySpec }),
    ...(keySequence.length > 0 && { keySequence }),
    ...(typeof w.textSequence === 'string' && w.textSequence.length > 0 && { textSequence: w.textSequence }),
  };
}

interface WidgetMapperFn<TInWidget, TOutWidget> {
  (w: TInWidget): TOutWidget;
}

function convertStateShape<
  TIn extends { visible: boolean; profileId: string; opacityMode: VirtualControlOpacityMode; dockXPct: number; dockYPct: number; widgets: readonly TInWidget[] },
  TInWidget,
  TProfile extends string,
  TOutWidget,
>(
  s: TIn,
  profileTable: Readonly<Record<string, TProfile>>,
  widgetMapper: WidgetMapperFn<TInWidget, TOutWidget>,
) {
  return {
    visible: Boolean(s.visible),
    profileId: profileTable[s.profileId] ?? ('minimal-touch' as TProfile),
    opacityMode: s.opacityMode,
    dockXPct: Number(s.dockXPct),
    dockYPct: Number(s.dockYPct),
    widgets: Array.from(s.widgets, widgetMapper),
  };
}

function toWireState(s: VirtualControlsState): WireState {
  return convertStateShape(s, PROFILE_TS_TO_WIRE, toWireWidget);
}

function fromWireState(s: WireState): VirtualControlsState {
  return convertStateShape(s, PROFILE_WIRE_TO_TS, fromWireWidget);
}

export function parseVirtualControlKeyExpression(raw: string): VirtualControlKeySpec | null {
  const out = evalVirtualControlsChip({ op: 'parse-key-expression', raw }) as { spec: VirtualControlKeySpec | null };
  return fromWireKeySpec(out.spec) ?? null;
}

export function parseVirtualControlKeyFromKeyboardEvent(input: {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): VirtualControlKeySpec | null {
  const out = evalVirtualControlsChip({
    op: 'parse-key-from-event',
    key: input.key,
    code: input.code,
    ctrlKey: Boolean(input.ctrlKey),
    altKey: Boolean(input.altKey),
    shiftKey: Boolean(input.shiftKey),
    metaKey: Boolean(input.metaKey),
  }) as { spec: VirtualControlKeySpec | null };
  return fromWireKeySpec(out.spec) ?? null;
}

export function formatVirtualControlKeySpec(spec: VirtualControlKeySpec): string {
  const out = evalVirtualControlsChip({
    op: 'format-key-spec',
    spec: toWireKeySpec(spec),
  }) as { text: string };
  return out.text;
}

export function formatVirtualControlActionSummary(
  widget: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'>,
): string {
  const out = evalVirtualControlsChip({
    op: 'format-action-summary',
    keySpec: toWireKeySpec(widget.keySpec),
    keySequence: collectWireKeySequence(widget.keySequence),
    textSequence: (typeof widget.textSequence === 'string' && widget.textSequence) || null,
  }) as { summary: string };
  return out.summary;
}

export function resolveVirtualControlTapAction(
  widget: Pick<VirtualControlWidget, 'keySpec' | 'keySequence' | 'textSequence'>,
): VirtualControlTapActionKind {
  const out = evalVirtualControlsChip({
    op: 'resolve-tap-action',
    hasKeySequence: Boolean(widget.keySequence && widget.keySequence.length > 0),
    hasTextSequence: Boolean(widget.textSequence && widget.textSequence.length > 0),
    keySpec: toWireKeySpec(widget.keySpec),
  }) as { action: VirtualControlTapActionKind };
  return out.action;
}

export function resolveVirtualControlModifier(spec?: VirtualControlKeySpec): VirtualControlModifierKind | null {
  const out = evalVirtualControlsChip({
    op: 'resolve-modifier',
    spec: toWireKeySpec(spec),
  }) as { modifier: VirtualControlModifierKind | null };
  return out.modifier;
}

export function resolveVirtualControlLayerActive(input: {
  phase: string;
  mode: string;
  interactionEnabled: boolean;
  hasInputAuthority: boolean;
  pipActive: boolean;
  isAndroidTarget?: boolean;
}): boolean {
  const out = evalVirtualControlsChip({
    op: 'resolve-layer-active',
    isTargetLocked: input.phase === 'targetLocked',
    isInteractiveMode: input.mode === 'floating' || input.mode === 'fullscreen',
    interactionEnabled: Boolean(input.interactionEnabled),
    hasInputAuthority: Boolean(input.hasInputAuthority),
    pipActive: Boolean(input.pipActive),
    targetSuppressed: Boolean(input.isAndroidTarget),
  }) as { active: boolean };
  return out.active;
}

export function clampVirtualControlCoord(value: number, axis: 'x' | 'y'): number {
  const out = evalVirtualControlsChip({
    op: 'clamp-coord',
    value: (Number.isFinite(value) && value) || (value === 0 && 0) || Number.NaN,
    isYAxis: axis === 'y',
  }) as { value: number };
  return out.value;
}

export function createVirtualControlWidgetsForProfile(
  profileId: VirtualControlLayoutProfileId = 'minimal-touch',
): VirtualControlWidget[] {
  const out = evalVirtualControlsChip({
    op: 'widgets-for-profile',
    profileId: PROFILE_TS_TO_WIRE[profileId] ?? 'minimal-touch',
  }) as { widgets: WireWidget[] };
  return Array.from(out.widgets, fromWireWidget);
}

export function createDefaultVirtualControlWidgets(): VirtualControlWidget[] {
  return createVirtualControlWidgetsForProfile('minimal-touch');
}

export function createDefaultVirtualControlsState(): VirtualControlsState {
  const out = evalVirtualControlsChip({ op: 'default-state' }) as { state: WireState };
  return fromWireState(out.state);
}

function parseRawWidgetArray(items: readonly unknown[]): WireWidget[] {
  return Array.from(items as readonly VirtualControlWidget[], toWireWidget);
}

export function normalizeVirtualControlsState(raw: unknown): VirtualControlsState {
  const isObj = Boolean(raw && typeof raw === 'object');
  const obj: Record<string, unknown> | null = (isObj && (raw as Record<string, unknown>)) || null;
  const profileWire = (obj && typeof obj.profileId === 'string' && (PROFILE_TS_TO_WIRE[obj.profileId as VirtualControlLayoutProfileId] ?? obj.profileId)) || null;
  const numDockX = (obj && Number(obj.dockXPct)) ?? Number.NaN;
  const numDockY = (obj && Number(obj.dockYPct)) ?? Number.NaN;
  const out = evalVirtualControlsChip({
    op: 'normalize-state',
    visible: (obj && typeof obj.visible === 'boolean' && obj.visible) || (obj && obj.visible === false && false) || null,
    profileWire,
    opacityWire: (obj && typeof obj.opacityMode === 'string' && obj.opacityMode) || null,
    dockXPct: (Number.isFinite(numDockX) && numDockX) || (numDockX === 0 && 0) || null,
    dockYPct: (Number.isFinite(numDockY) && numDockY) || (numDockY === 0 && 0) || null,
    widgets: (obj && Array.isArray(obj.widgets) && parseRawWidgetArray(obj.widgets)) || null,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function setVirtualControlsVisible(
  state: VirtualControlsState,
  visible: boolean,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'set-visible',
    state: toWireState(state),
    visible: Boolean(visible),
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function applyVirtualControlLayoutProfile(
  state: VirtualControlsState,
  profileId: VirtualControlLayoutProfileId,
): VirtualControlsState {
  const wireProfile = PROFILE_TS_TO_WIRE[profileId];
  const out = (wireProfile && evalVirtualControlsChip({
    op: 'apply-profile',
    state: toWireState(state),
    profileId: wireProfile,
  })) as { state?: WireState } | undefined;
  return (out?.state && fromWireState(out.state)) || state;
}

export function moveVirtualControlDock(
  state: VirtualControlsState,
  xPct: number,
  yPct: number,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'move-dock',
    state: toWireState(state),
    xPct,
    yPct,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function setVirtualControlsOpacityMode(
  state: VirtualControlsState,
  opacityMode: VirtualControlOpacityMode,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'set-opacity-mode',
    state: toWireState(state),
    opacityMode,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function addVirtualControlWidget(
  state: VirtualControlsState,
  presetId: string,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'add-widget',
    state: toWireState(state),
    presetId,
  }) as { state: WireState };
  return fromWireState(out.state);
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
  const suffix = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const out = evalVirtualControlsChip({
    op: 'add-custom-key',
    state: toWireState(state),
    id: 'custom-key-' + suffix,
    label: (typeof input.label === 'string' && input.label) || null,
    keySpec: toWireKeySpec(input.keySpec),
    keySequence: collectWireKeySequence(input.keySequence),
    textSequence: (typeof input.textSequence === 'string' && input.textSequence) || null,
    xPct: input.xPct ?? null,
    yPct: input.yPct ?? null,
  }) as { state: WireState };
  return fromWireState(out.state);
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
  const out = evalVirtualControlsChip({
    op: 'update-custom-key',
    state: toWireState(state),
    widgetId,
    label: (typeof patch.label === 'string' && patch.label) || null,
    keySpec: toWireKeySpec(patch.keySpec),
    keySequence: collectWireKeySequence(patch.keySequence),
    textSequence: (typeof patch.textSequence === 'string' && patch.textSequence) || null,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function removeVirtualControlWidget(
  state: VirtualControlsState,
  widgetId: string,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'remove-widget',
    state: toWireState(state),
    widgetId,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function moveVirtualControlWidget(
  state: VirtualControlsState,
  widgetId: string,
  xPct: number,
  yPct: number,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'move-widget',
    state: toWireState(state),
    widgetId,
    xPct,
    yPct,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function toggleVirtualControlCollapsed(
  state: VirtualControlsState,
  widgetId: string,
): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'toggle-collapsed',
    state: toWireState(state),
    widgetId,
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function resetDefaultVirtualControls(visible = true): VirtualControlsState {
  const out = evalVirtualControlsChip({
    op: 'reset-default',
    visible: Boolean(visible),
  }) as { state: WireState };
  return fromWireState(out.state);
}

export function virtualControlsNeedCursor(state: VirtualControlsState): boolean {
  const out = evalVirtualControlsChip({
    op: 'need-cursor',
    state: toWireState(state),
  }) as { needCursor: boolean };
  return out.needCursor;
}

export function resolveVirtualControlDragMode(facts: {
  kind: VirtualControlKind;
  collapsed: boolean;
  editing: boolean;
  isDragHandle: boolean;
  isScrollZone?: boolean;
}): VirtualControlDragMode {
  return (evalVirtualControlsChip({ ...facts, op: 'resolve-drag-mode', isScrollZone: Boolean(facts.isScrollZone) }) as { mode: VirtualControlDragMode }).mode;
}

function parseVirtualControlsStorage(raw: string | null): unknown {
  return (raw && JSON.parse(raw)) || null;
}

function serializeVirtualControlsStorage(val: unknown): string | null {
  return ((val !== null && val !== undefined) && JSON.stringify(val)) || null;
}

const VIRTUAL_CONTROLS_STORAGE_TABLE = createStorageSchemaTable({
  state: {
    kind: 'custom',
    key: VIRTUAL_CONTROLS_STORAGE_KEY,
    fallback: null as unknown,
    parse: parseVirtualControlsStorage,
    serialize: serializeVirtualControlsStorage,
  },
});

export function readSharedVirtualControlsState(): VirtualControlsState {
  try {
    const raw = VIRTUAL_CONTROLS_STORAGE_TABLE.state.read();
    const hasRaw = Boolean(raw);
    return (hasRaw && normalizeVirtualControlsState(raw)) || createDefaultVirtualControlsState();
  } catch (err) {
    return (err === null && createDefaultVirtualControlsState()) || createDefaultVirtualControlsState();
  }
}

export function writeSharedVirtualControlsState(state: VirtualControlsState): VirtualControlsState {
  const normalized = normalizeVirtualControlsState(state);
  try {
    VIRTUAL_CONTROLS_STORAGE_TABLE.state.write(normalized);
  } catch (err) {
    void err;
  }
  remoteVirtualControlsSignalChannel.publish(normalized);
  return normalized;
}
