import { createTypedSignalChannel } from '../fsm/storage-schema-table';
import { decideRow } from '../fsm/table-engine';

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

export interface VirtualControlKeySpec {
  key: string;
  code: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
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
  if (!spec) return null;
  for (const row of VIRTUAL_CONTROL_MODIFIER_KEY_TABLE) {
    if (row.codes.includes(spec.code) || spec.key === row.key) {
      return row.modifier;
    }
  }
  return null;
}

/** Independent layer activation policy: never depends on corner drawers or menu chrome. */
export function resolveVirtualControlLayerActive(input: {
  phase: string;
  mode: string;
  interactionEnabled: boolean;
  hasInputAuthority: boolean;
  pipActive: boolean;
}): boolean {
  return (
    input.phase === 'targetLocked'
    && input.mode === 'fullscreen'
    && input.interactionEnabled
    && input.hasInputAuthority
    && !input.pipActive
  );
}

export function clampVirtualControlCoord(value: number, axis: 'x' | 'y'): number {
  const min = axis === 'x' ? 0.04 : 0.10;
  const max = axis === 'x' ? 0.96 : 0.90;
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(min, Math.min(max, Number(value.toFixed(4))));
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
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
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
  if (!Array.isArray(obj.widgets)) {
    return {
      visible,
      profileId,
      opacityMode,
      dockXPct,
      dockYPct,
      widgets: createVirtualControlWidgetsForProfile(profileId),
    };
  }
  const seen = new Set<string>();
  const widgets: VirtualControlWidget[] = [];
  for (const item of obj.widgets) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const kind = rec.kind as VirtualControlKind;
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    if (!id || seen.has(id) || !VALID_KINDS.has(kind) || !label) continue;
    seen.add(id);
    const keyObj = rec.keySpec && typeof rec.keySpec === 'object' ? (rec.keySpec as Record<string, unknown>) : null;
    const keySpec = keyObj && typeof keyObj.key === 'string' && typeof keyObj.code === 'string'
      ? {
          key: keyObj.key,
          code: keyObj.code,
          ...(keyObj.ctrlKey === true ? { ctrlKey: true } : {}),
          ...(keyObj.shiftKey === true ? { shiftKey: true } : {}),
          ...(keyObj.altKey === true ? { altKey: true } : {}),
          ...(keyObj.metaKey === true ? { metaKey: true } : {}),
        }
      : undefined;
    widgets.push({
      id,
      kind,
      label,
      xPct: clampVirtualControlCoord(Number(rec.xPct), 'x'),
      yPct: clampVirtualControlCoord(Number(rec.yPct), 'y'),
      ...(typeof rec.collapsed === 'boolean' ? { collapsed: rec.collapsed } : {}),
      ...(keySpec ? { keySpec } : {}),
    });
  }
  return { visible, profileId, opacityMode, dockXPct, dockYPct, widgets };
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
  if (!VALID_PROFILE_IDS.has(profileId)) return state;
  return {
    ...state,
    visible: true,
    profileId,
    widgets: createVirtualControlWidgetsForProfile(profileId),
  };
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
  if (!preset) return state;
  if (state.widgets.some((w) => w.id === preset.presetId)) {
    return { ...state, visible: true };
  }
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
}

export function addCustomVirtualKeyWidget(
  state: VirtualControlsState,
  input: { label: string; keySpec: VirtualControlKeySpec; xPct?: number; yPct?: number },
): VirtualControlsState {
  const label = input.label.trim().slice(0, 12);
  if (!label || !input.keySpec.key || !input.keySpec.code) return state;
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    ...state,
    visible: true,
    widgets: [
      ...state.widgets,
      {
        id: `custom-key-${suffix}`,
        kind: 'virtual-key',
        label,
        xPct: clampVirtualControlCoord(input.xPct ?? 0.5, 'x'),
        yPct: clampVirtualControlCoord(input.yPct ?? 0.5, 'y'),
        keySpec: { ...input.keySpec },
      },
    ],
  };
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
  if (!state.visible) return false;
  return state.widgets.some((w) => w.kind === 'virtual-mouse' && !w.collapsed);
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
  return decideRow(VIRTUAL_CONTROL_DRAG_POLICY_TABLE, (row) => row.when(facts), 'ordered').mode;
}

export function readSharedVirtualControlsState(): VirtualControlsState {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY) : null;
    if (!raw) return createDefaultVirtualControlsState();
    return normalizeVirtualControlsState(JSON.parse(raw));
  } catch {
    return createDefaultVirtualControlsState();
  }
}

export function writeSharedVirtualControlsState(state: VirtualControlsState): VirtualControlsState {
  const normalized = normalizeVirtualControlsState(state);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIRTUAL_CONTROLS_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore restricted WebView storage errors while updating live channel.
  }
  remoteVirtualControlsSignalChannel.publish(normalized);
  return normalized;
}
