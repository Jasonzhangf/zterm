import { PC_MODIFIER_LABEL_UI_TABLE, PC_KEYBOARD_OVERLAY_MUTUAL_EXCLUSION_TABLE, COMPOSER_IME_DECISION_TABLE, HARMONY_IME_ROUTE_TABLE, REMOTE_WINDOW_COMPOSER_ENTER_TABLE, REMOTE_WINDOW_DRAFT_ACK_TABLE, REMOTE_WINDOW_DOCK_OCCLUSION_TABLE, REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE, REMOTE_WINDOW_INPUT_TRIGGER_PRESENTATION_TABLE, REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE, REMOTE_WINDOW_EFFECTIVE_PASTE_SHORTCUT_TABLE, REMOTE_WINDOW_HOST_CLIPBOARD_SHORTCUT_TABLE, REMOTE_WINDOW_INPUT_TRIGGER_ACTION_TABLE, REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE, REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE, HARMONY_WEB_IME_SUMMON_TABLE, REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE } from './remote-window-bottom-docks-policy.tables.generated';
// @policy-table
import {
  createTypedSignalChannel,
  evalNetworkWasm,
  isRemoteWindowBrowserTarget,
  parseRemoteWindowQuickPhraseSequence,
  type ParsedRemoteWindowQuickPhrase,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
export { parseRemoteWindowQuickPhraseSequence, type ParsedRemoteWindowQuickPhrase };
import { decideWorkspaceExact, decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { MinimalIconName } from '@zterm/shared/ui/minimal-icons';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}


export const PC_VIEWS = ['shortcuts', 'main', 'fn'] as const;
export type PcKeyboardView = (typeof PC_VIEWS)[number];


const evalBottomDocksChip = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'remote_window_bottom_docks_eval',
);

function pickByBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function dispatchDockOrCustom<T>(
  useV3: boolean,
  v3Req: Record<string, unknown>,
  pickV3: { (res: Record<string, unknown>): T },
  runCustom: { (): T },
): T {
  const handlers: Record<'true' | 'false', { (): T }> = {
    true: function runV3() {
      return pickV3(evalBottomDocksChip(v3Req));
    },
    false: runCustom,
  };
  return handlers[String(useV3) as 'true' | 'false']();
}

export function resolvePcModifierLabel(mod: keyof typeof PC_MODIFIER_LABEL_UI_TABLE, isMacHost: boolean): string {
  return pickByBool(isMacHost, PC_MODIFIER_LABEL_UI_TABLE[mod].mac, PC_MODIFIER_LABEL_UI_TABLE[mod].win);
}

export type PcKeyboardOverlayEvent =
  | 'open-pc-keyboard'
  | 'close-pc-keyboard'
  | 'switch-to-text-input'
  | 'open-tools-or-other-corner';

export interface PcKeyboardOverlayTransitionRow {
  readonly event: PcKeyboardOverlayEvent;
  readonly pcKeyboardOpen: boolean;
  readonly closeCorner: boolean;
  readonly openInputCorner: boolean;
  readonly collapseInputDock: boolean;
  readonly hideSystemIme: boolean;
}


export function decideRemoteWindowPcKeyboardTransition(
  event: PcKeyboardOverlayEvent,
  table: readonly PcKeyboardOverlayTransitionRow[] = PC_KEYBOARD_OVERLAY_MUTUAL_EXCLUSION_TABLE,
): PcKeyboardOverlayTransitionRow {
  return decideWorkspaceExact(table, { event });
}

export interface PcKeyboardKeySpec {
  readonly label: string;
  readonly shiftLabel?: string;
  readonly key: string;
  readonly code: string;
  readonly weight?: number;
  readonly iconName?: MinimalIconName;
  readonly ariaLabel?: string;
  readonly showLabelWithIcon?: boolean;
  readonly isLetter?: boolean;
}

export const PC_KEYBOARD_LAYOUT_TABLE = {
  mainTopRow: [
    { label: '`', shiftLabel: '~', key: '`', code: 'Backquote', weight: 1 },
    { label: '1', shiftLabel: '!', key: '1', code: 'Digit1', weight: 1 },
    { label: '2', shiftLabel: '@', key: '2', code: 'Digit2', weight: 1 },
    { label: '3', shiftLabel: '#', key: '3', code: 'Digit3', weight: 1 },
    { label: '4', shiftLabel: '$', key: '4', code: 'Digit4', weight: 1 },
    { label: '5', shiftLabel: '%', key: '5', code: 'Digit5', weight: 1 },
    { label: '6', shiftLabel: '^', key: '6', code: 'Digit6', weight: 1 },
    { label: '7', shiftLabel: '&', key: '7', code: 'Digit7', weight: 1 },
    { label: '8', shiftLabel: '*', key: '8', code: 'Digit8', weight: 1 },
    { label: '9', shiftLabel: '(', key: '9', code: 'Digit9', weight: 1 },
    { label: '0', shiftLabel: ')', key: '0', code: 'Digit0', weight: 1 },
    { label: '-', shiftLabel: '_', key: '-', code: 'Minus', weight: 1 },
    { label: '=', shiftLabel: '+', key: '=', code: 'Equal', weight: 1 },
  ] as readonly PcKeyboardKeySpec[],
  mainQRow: [
    { label: 'Q', key: 'q', code: 'KeyQ', weight: 1, isLetter: true },
    { label: 'W', key: 'w', code: 'KeyW', weight: 1, isLetter: true },
    { label: 'E', key: 'e', code: 'KeyE', weight: 1, isLetter: true },
    { label: 'R', key: 'r', code: 'KeyR', weight: 1, isLetter: true },
    { label: 'T', key: 't', code: 'KeyT', weight: 1, isLetter: true },
    { label: 'Y', key: 'y', code: 'KeyY', weight: 1, isLetter: true },
    { label: 'U', key: 'u', code: 'KeyU', weight: 1, isLetter: true },
    { label: 'I', key: 'i', code: 'KeyI', weight: 1, isLetter: true },
    { label: 'O', key: 'o', code: 'KeyO', weight: 1, isLetter: true },
    { label: 'P', key: 'p', code: 'KeyP', weight: 1, isLetter: true },
    { label: '[', shiftLabel: '{', key: '[', code: 'BracketLeft', weight: 1 },
    { label: ']', shiftLabel: '}', key: ']', code: 'BracketRight', weight: 1 },
  ] as readonly PcKeyboardKeySpec[],
  mainARow: [
    { label: 'A', key: 'a', code: 'KeyA', weight: 1, isLetter: true },
    { label: 'S', key: 's', code: 'KeyS', weight: 1, isLetter: true },
    { label: 'D', key: 'd', code: 'KeyD', weight: 1, isLetter: true },
    { label: 'F', key: 'f', code: 'KeyF', weight: 1, isLetter: true },
    { label: 'G', key: 'g', code: 'KeyG', weight: 1, isLetter: true },
    { label: 'H', key: 'h', code: 'KeyH', weight: 1, isLetter: true },
    { label: 'J', key: 'j', code: 'KeyJ', weight: 1, isLetter: true },
    { label: 'K', key: 'k', code: 'KeyK', weight: 1, isLetter: true },
    { label: 'L', key: 'l', code: 'KeyL', weight: 1, isLetter: true },
    { label: ';', shiftLabel: ':', key: ';', code: 'Semicolon', weight: 1 },
    { label: "'", shiftLabel: '"', key: "'", code: 'Quote', weight: 1 },
    { label: '\\', shiftLabel: '|', key: '\\', code: 'Backslash', weight: 1 },
  ] as readonly PcKeyboardKeySpec[],
  mainZRow: [
    { label: 'Caps', key: 'CapsLock', code: 'CapsLock', weight: 1.3, iconName: 'kbd-caps', ariaLabel: 'CapsLock' },
    { label: 'Z', key: 'z', code: 'KeyZ', weight: 1, isLetter: true },
    { label: 'X', key: 'x', code: 'KeyX', weight: 1, isLetter: true },
    { label: 'C', key: 'c', code: 'KeyC', weight: 1, isLetter: true },
    { label: 'V', key: 'v', code: 'KeyV', weight: 1, isLetter: true },
    { label: 'B', key: 'b', code: 'KeyB', weight: 1, isLetter: true },
    { label: 'N', key: 'n', code: 'KeyN', weight: 1, isLetter: true },
    { label: 'M', key: 'm', code: 'KeyM', weight: 1, isLetter: true },
    { label: ',', shiftLabel: '<', key: ',', code: 'Comma', weight: 1 },
    { label: '.', shiftLabel: '>', key: '.', code: 'Period', weight: 1 },
    { label: '/', shiftLabel: '?', key: '/', code: 'Slash', weight: 1 },
    { label: 'Backspace', key: 'Backspace', code: 'Backspace', weight: 1.5, iconName: 'kbd-backspace', ariaLabel: 'Backspace' },
  ] as readonly PcKeyboardKeySpec[],
  mainBottomRow: [
    { label: 'Del', key: 'Delete', code: 'Delete', weight: 1.15, iconName: 'kbd-delete', ariaLabel: 'Delete' },
    { label: '←', key: 'ArrowLeft', code: 'ArrowLeft', weight: 0.95, iconName: 'kbd-arrow-left', ariaLabel: '左' },
    { label: '↓', key: 'ArrowDown', code: 'ArrowDown', weight: 0.95, iconName: 'kbd-arrow-down', ariaLabel: '下' },
    { label: '↑', key: 'ArrowUp', code: 'ArrowUp', weight: 0.95, iconName: 'kbd-arrow-up', ariaLabel: '上' },
    { label: '→', key: 'ArrowRight', code: 'ArrowRight', weight: 0.95, iconName: 'kbd-arrow-right', ariaLabel: '右' },
    { label: 'Space', key: ' ', code: 'Space', weight: 3.1, iconName: 'kbd-space', ariaLabel: 'Space' },
    { label: 'Enter', key: 'Enter', code: 'Enter', weight: 1.8, iconName: 'kbd-enter', ariaLabel: 'Enter', showLabelWithIcon: true },
  ] as readonly PcKeyboardKeySpec[],
  fnRows: [
    [
      { label: 'F1', key: 'F1', code: 'F1' },
      { label: 'F2', key: 'F2', code: 'F2' },
      { label: 'F3', key: 'F3', code: 'F3' },
      { label: 'F4', key: 'F4', code: 'F4' },
      { label: 'F5', key: 'F5', code: 'F5' },
      { label: 'F6', key: 'F6', code: 'F6' },
    ],
    [
      { label: 'F7', key: 'F7', code: 'F7' },
      { label: 'F8', key: 'F8', code: 'F8' },
      { label: 'F9', key: 'F9', code: 'F9' },
      { label: 'F10', key: 'F10', code: 'F10' },
      { label: 'F11', key: 'F11', code: 'F11' },
      { label: 'F12', key: 'F12', code: 'F12' },
    ],
    [
      { label: 'Esc', key: 'Escape', code: 'Escape', iconName: 'kbd-esc', showLabelWithIcon: true, ariaLabel: 'Esc' },
      { label: 'Ins', key: 'Insert', code: 'Insert' },
      { label: 'Del', key: 'Delete', code: 'Delete', iconName: 'kbd-delete', showLabelWithIcon: true, ariaLabel: 'Delete' },
      { label: 'Home', key: 'Home', code: 'Home', iconName: 'kbd-home', showLabelWithIcon: true },
      { label: 'End', key: 'End', code: 'End', iconName: 'kbd-end', showLabelWithIcon: true },
      { label: 'PrtScr', key: 'PrintScreen', code: 'PrintScreen' },
    ],
    [
      { label: 'Tab', key: 'Tab', code: 'Tab', iconName: 'kbd-tab', showLabelWithIcon: true, ariaLabel: 'Tab' },
      { label: 'Caps', key: 'CapsLock', code: 'CapsLock', iconName: 'kbd-caps', showLabelWithIcon: true, ariaLabel: 'CapsLock' },
      { label: 'PgUp', key: 'PageUp', code: 'PageUp', iconName: 'kbd-page-up', showLabelWithIcon: true },
      { label: 'PgDn', key: 'PageDown', code: 'PageDown', iconName: 'kbd-page-down', showLabelWithIcon: true },
      { label: 'ScrLk', key: 'ScrollLock', code: 'ScrollLock' },
      { label: 'Pause', key: 'Pause', code: 'Pause' },
    ],
  ] as ReadonlyArray<ReadonlyArray<PcKeyboardKeySpec>>,
  fnUtilityQuad: [
    { label: 'Backspace', key: 'Backspace', code: 'Backspace', iconName: 'kbd-backspace', ariaLabel: 'Backspace' },
    { label: 'Space', key: ' ', code: 'Space', iconName: 'kbd-space', ariaLabel: 'Space' },
    { label: 'Menu', key: 'ContextMenu', code: 'ContextMenu', ariaLabel: 'Menu' },
    { label: 'Enter', key: 'Enter', code: 'Enter', iconName: 'kbd-enter', showLabelWithIcon: true, ariaLabel: 'Enter' },
  ] as readonly PcKeyboardKeySpec[],
  fnArrowCluster: [
    { label: '↑', key: 'ArrowUp', code: 'ArrowUp', iconName: 'kbd-arrow-up', ariaLabel: '上' },
    { label: '←', key: 'ArrowLeft', code: 'ArrowLeft', iconName: 'kbd-arrow-left', ariaLabel: '左' },
    { label: '↓', key: 'ArrowDown', code: 'ArrowDown', iconName: 'kbd-arrow-down', ariaLabel: '下' },
    { label: '→', key: 'ArrowRight', code: 'ArrowRight', iconName: 'kbd-arrow-right', ariaLabel: '右' },
  ] as readonly PcKeyboardKeySpec[],
} as const;

export interface PcKeyboardModifiers { readonly ctrl?: boolean; readonly shift?: boolean; readonly alt?: boolean; readonly meta?: boolean; }
export interface PcShortcutCard {
  readonly top: string;
  readonly bottom: string;
  readonly key: string;
  readonly code: string;
  readonly mods: PcKeyboardModifiers;
  readonly iconName: MinimalIconName;
}

const MAC_HOST_SHORTCUT_CARDS: readonly PcShortcutCard[] = Object.freeze([
  { top: '⌘+C', bottom: '复制', key: 'c', code: 'KeyC', mods: { meta: true }, iconName: 'copy' },
  { top: '⌘+V', bottom: '粘贴', key: 'v', code: 'KeyV', mods: { meta: true }, iconName: 'paste' },
  { top: '⌘+B', bottom: '边栏', key: 'b', code: 'KeyB', mods: { meta: true }, iconName: 'sidebar' },
  { top: '⌘+X', bottom: '剪切', key: 'x', code: 'KeyX', mods: { meta: true }, iconName: 'edit' },
  { top: '⌘+A', bottom: '全选', key: 'a', code: 'KeyA', mods: { meta: true }, iconName: 'grid' },
  { top: '⌘+Z', bottom: '撤销', key: 'z', code: 'KeyZ', mods: { meta: true }, iconName: 'back' },
  { top: '⌘+⇧+Z', bottom: '重做', key: 'z', code: 'KeyZ', mods: { meta: true, shift: true }, iconName: 'refresh' },
  { top: '⌘+S', bottom: '保存', key: 's', code: 'KeyS', mods: { meta: true }, iconName: 'download' },
  { top: '⌘+F', bottom: '查找', key: 'f', code: 'KeyF', mods: { meta: true }, iconName: 'search' },
  { top: '⌘+Tab', bottom: '切应用', key: 'Tab', code: 'Tab', mods: { meta: true }, iconName: 'window' },
  { top: '⌘+W', bottom: '关窗口', key: 'w', code: 'KeyW', mods: { meta: true }, iconName: 'close-window' },
  { top: '⌘+H', bottom: '隐藏/桌面', key: 'h', code: 'KeyH', mods: { meta: true }, iconName: 'display' },
  { top: '⌘+Space', bottom: '搜索', key: ' ', code: 'Space', mods: { meta: true }, iconName: 'search' },
  { top: 'Ctrl+C', bottom: '终端中断', key: 'c', code: 'KeyC', mods: { ctrl: true }, iconName: 'warning' },
  { top: 'Ctrl+L', bottom: '清屏', key: 'l', code: 'KeyL', mods: { ctrl: true }, iconName: 'terminal' },
  { top: 'Backspace', bottom: '退格', key: 'Backspace', code: 'Backspace', mods: {}, iconName: 'kbd-backspace' },
  { top: 'Delete', bottom: '删除', key: 'Delete', code: 'Delete', mods: {}, iconName: 'kbd-delete' },
]);

const NON_MAC_HOST_SHORTCUT_CARDS: readonly PcShortcutCard[] = Object.freeze([
  { top: 'Ctrl+C', bottom: '复制', key: 'c', code: 'KeyC', mods: { ctrl: true }, iconName: 'copy' },
  { top: 'Ctrl+V', bottom: '粘贴', key: 'v', code: 'KeyV', mods: { ctrl: true }, iconName: 'paste' },
  { top: 'Ctrl+B', bottom: '边栏', key: 'b', code: 'KeyB', mods: { ctrl: true }, iconName: 'sidebar' },
  { top: 'Ctrl+X', bottom: '剪切', key: 'x', code: 'KeyX', mods: { ctrl: true }, iconName: 'edit' },
  { top: 'Ctrl+A', bottom: '全选', key: 'a', code: 'KeyA', mods: { ctrl: true }, iconName: 'grid' },
  { top: 'Ctrl+Z', bottom: '撤销', key: 'z', code: 'KeyZ', mods: { ctrl: true }, iconName: 'back' },
  { top: 'Ctrl+Shift+Z', bottom: '重做', key: 'z', code: 'KeyZ', mods: { ctrl: true, shift: true }, iconName: 'refresh' },
  { top: 'Ctrl+S', bottom: '保存', key: 's', code: 'KeyS', mods: { ctrl: true }, iconName: 'download' },
  { top: 'Ctrl+F', bottom: '查找', key: 'f', code: 'KeyF', mods: { ctrl: true }, iconName: 'search' },
  { top: 'Alt+Tab', bottom: '切应用', key: 'Tab', code: 'Tab', mods: { alt: true }, iconName: 'window' },
  { top: 'Alt+F4', bottom: '关窗口', key: 'F4', code: 'F4', mods: { alt: true }, iconName: 'close-window' },
  { top: 'Win+D', bottom: '隐藏/桌面', key: 'd', code: 'KeyD', mods: { meta: true }, iconName: 'display' },
  { top: 'Win', bottom: '开始菜单', key: 'Meta', code: 'MetaLeft', mods: {}, iconName: 'kbd-win' },
  { top: 'Ctrl+C', bottom: '终端中断', key: 'c', code: 'KeyC', mods: { ctrl: true }, iconName: 'warning' },
  { top: 'Ctrl+L', bottom: '清屏', key: 'l', code: 'KeyL', mods: { ctrl: true }, iconName: 'terminal' },
  { top: 'Backspace', bottom: '退格', key: 'Backspace', code: 'Backspace', mods: {}, iconName: 'kbd-backspace' },
  { top: 'Delete', bottom: '删除', key: 'Delete', code: 'Delete', mods: {}, iconName: 'kbd-delete' },
]);

export function buildPcShortcutCards(isMacHost: boolean): PcShortcutCard[] {
  return [...pickByBool(isMacHost, MAC_HOST_SHORTCUT_CARDS, NON_MAC_HOST_SHORTCUT_CARDS)];
}

export function stepPcKeyboardView(current: PcKeyboardView, delta: -1 | 1): PcKeyboardView {
  return PC_VIEWS[(PC_VIEWS.indexOf(current) + delta + PC_VIEWS.length) % PC_VIEWS.length]!;
}

export type ComposerImeBridgeAction = 'none' | 'arkweb' | 'capacitor';
export interface ComposerImeRow { readonly editable: boolean; readonly harmony: boolean | undefined; readonly action: ComposerImeBridgeAction; }


export interface ComposerImeChipInput { readonly readOnly: boolean; readonly hasHarmonyShowBridge: boolean; }

export const COMPOSER_IME_BRIDGE_CHIPS: WasmTerminalChip<readonly ComposerImeRow[], ComposerImeChipInput, ComposerImeBridgeAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly ComposerImeRow[]; input: ComposerImeChipInput }, ComposerImeBridgeAction>('android_terminal_remote_window_docks_composer_ime', { table: table, input: input });
  },
};

export function decideRemoteWindowComposerIme(
  input: ComposerImeChipInput,
  table: readonly ComposerImeRow[] = COMPOSER_IME_DECISION_TABLE,
): ComposerImeBridgeAction {
  return COMPOSER_IME_BRIDGE_CHIPS.run(table, input);
}

export type HarmonyImeTextKind = 'empty' | 'enter-only' | 'text-with-trailing-enter' | 'plain-text';
export type HarmonyImeRouteAction =
  | 'ignore'
  | 'composer'
  | 'direct-enter'
  | 'direct-text-then-enter'
  | 'direct-text';

export interface HarmonyImeRouteRow {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean | undefined;
  readonly hasComposer: boolean | undefined;
  readonly textKind: HarmonyImeTextKind | undefined;
  readonly action: HarmonyImeRouteAction;
}


export interface HarmonyImeRouteInput {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean;
  readonly hasComposer: boolean;
  readonly textKind: HarmonyImeTextKind;
}

const HARMONY_IME_TEXT_KIND_TABLE: Readonly<Record<string, HarmonyImeTextKind>> = Object.freeze({
  '0:0:0': 'plain-text',
  '0:0:1': 'text-with-trailing-enter',
  '0:1:0': 'enter-only',
  '0:1:1': 'enter-only',
  '1:0:0': 'empty',
  '1:0:1': 'empty',
  '1:1:0': 'empty',
  '1:1:1': 'empty',
});

export function classifyHarmonyImeText(text: string): HarmonyImeTextKind {
  const key = `${Number(!text)}:${Number(/^[\r\n]+$/.test(text))}:${Number(/[\r\n]+$/.test(text))}`;
  return HARMONY_IME_TEXT_KIND_TABLE[key] ?? 'plain-text';
}

export function decideHarmonyImeRoute(
  input: HarmonyImeRouteInput,
  table: readonly HarmonyImeRouteRow[] = HARMONY_IME_ROUTE_TABLE,
): HarmonyImeRouteAction {
  return decideWorkspaceExact(table, {
    inputBlocked: input.inputBlocked,
    inputDockExpanded: input.inputDockExpanded,
    hasComposer: input.hasComposer,
    textKind: input.textKind,
  }).action;
}

export type RemoteWindowComposerEnterAction = 'ignore' | 'submit-draft' | 'send-remote-enter';
export interface RemoteWindowComposerEnterRow {
  readonly inputBlocked: boolean;
  readonly isComposing: boolean | undefined;
  readonly hasNonEmptyDraft: boolean | undefined;
  readonly canSendDirectEnter: boolean | undefined;
  readonly action: RemoteWindowComposerEnterAction;
}


export interface RemoteWindowComposerEnterInput {
  readonly inputBlocked: boolean;
  readonly isComposing: boolean;
  readonly hasNonEmptyDraft: boolean;
  readonly canSendDirectEnter: boolean;
}

export function decideRemoteWindowComposerEnterAction(
  input: RemoteWindowComposerEnterInput,
  table: readonly RemoteWindowComposerEnterRow[] = REMOTE_WINDOW_COMPOSER_ENTER_TABLE,
): RemoteWindowComposerEnterAction {
  function pickAction(res: Record<string, unknown>): RemoteWindowComposerEnterAction {
    return res.action as RemoteWindowComposerEnterAction;
  }
  function runCustom(): RemoteWindowComposerEnterAction {
    return decideWorkspaceExact(table, {
      inputBlocked: input.inputBlocked,
      isComposing: input.isComposing,
      hasNonEmptyDraft: input.hasNonEmptyDraft,
      canSendDirectEnter: input.canSendDirectEnter,
    }).action;
  }
  return dispatchDockOrCustom(
    table === REMOTE_WINDOW_COMPOSER_ENTER_TABLE,
    { op: 'composer-enter', ...input },
    pickAction,
    runCustom,
  );
}

export { isMobileImeEnterBeforeInput } from '@zterm/shared/terminal/renderer';

export type RemoteWindowDraftAckAction =
  | 'ignore-unmatched-ack'
  | 'clear-draft-and-schedule-auto-enter'
  | 'clear-draft-only'
  | 'schedule-auto-enter-keep-edited-draft'
  | 'settle-only-keep-edited-draft';

export interface RemoteWindowDraftAckRow {
  readonly matchesPendingAck: boolean;
  readonly currentDraftMatchesPending: boolean | undefined;
  readonly needsTrailingAutoEnter: boolean | undefined;
  readonly action: RemoteWindowDraftAckAction;
  readonly shouldClearDraft: boolean;
  readonly shouldScheduleAutoEnter: boolean;
}


export interface RemoteWindowDraftAckInput {
  readonly pending: { readonly text: string; readonly sequence: string; readonly targetId: string } | null;
  readonly ackSequence?: string;
  readonly ackStreamId?: string;
  readonly ackTargetId?: string;
  readonly workspace: boolean;
  readonly activeStreamId?: string | null;
  readonly currentDraftText: string;
}

export interface RemoteWindowDraftAckOutput {
  readonly action: RemoteWindowDraftAckAction;
  readonly shouldClearDraft: boolean;
  readonly shouldScheduleAutoEnter: boolean;
}

export const REMOTE_WINDOW_DRAFT_ACK_CHIPS: WasmTerminalChip<readonly RemoteWindowDraftAckRow[], RemoteWindowDraftAckInput, RemoteWindowDraftAckOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowDraftAckRow[]; input: RemoteWindowDraftAckInput }, RemoteWindowDraftAckOutput>('android_terminal_remote_window_docks_draft_ack', { table: table, input: input });
  },
};

export function decideRemoteWindowDraftAckSettle(
  input: RemoteWindowDraftAckInput,
  table: readonly RemoteWindowDraftAckRow[] = REMOTE_WINDOW_DRAFT_ACK_TABLE,
): RemoteWindowDraftAckOutput {
  return REMOTE_WINDOW_DRAFT_ACK_CHIPS.run(table, input);
}

export type RemoteWindowDockOcclusionMode = 'zero-landscape-floating' | 'pc-keyboard-measured-dominant' | 'pc-keyboard-fallback-dominant' | 'base-dock-occlusion';
export interface RemoteWindowDockOcclusionRow {
  readonly landscapeFloating: boolean | undefined;
  readonly pcKeyboardOpen: boolean | undefined;
  readonly pcKeyboardFloating?: boolean;
  readonly hasMeasuredPcHeight: boolean | undefined;
  readonly mode: RemoteWindowDockOcclusionMode;
}


export interface RemoteWindowDockOcclusionColdPolicy {
  readonly rules: readonly RemoteWindowDockOcclusionRow[];
  readonly fallbackPcHeightPx: number;
}

export const DEFAULT_REMOTE_WINDOW_DOCK_OCCLUSION_POLICY: RemoteWindowDockOcclusionColdPolicy = Object.freeze({
  rules: REMOTE_WINDOW_DOCK_OCCLUSION_TABLE,
  fallbackPcHeightPx: 280,
});

export interface RemoteWindowDockOcclusionInput {
  readonly landscapeFloating: boolean;
  readonly baseOcclusionPx: number;
  readonly pcKeyboardOpen: boolean;
  readonly pcKeyboardFloating?: boolean;
  readonly pcMeasuredHeightPx: number;
}

export interface RemoteWindowDockOcclusionOutput { readonly mode: RemoteWindowDockOcclusionMode; readonly occlusionPx: number; }

export const REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS: WasmTerminalChip<RemoteWindowDockOcclusionColdPolicy, RemoteWindowDockOcclusionInput, RemoteWindowDockOcclusionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: RemoteWindowDockOcclusionColdPolicy; input: RemoteWindowDockOcclusionInput }, RemoteWindowDockOcclusionOutput>('android_terminal_remote_window_docks_occlusion', { table: table, input: input });
  },
};

export function decideRemoteWindowDockOcclusionPlan(
  input: RemoteWindowDockOcclusionInput,
  policy: RemoteWindowDockOcclusionColdPolicy = DEFAULT_REMOTE_WINDOW_DOCK_OCCLUSION_POLICY,
): RemoteWindowDockOcclusionOutput {
  function pickOcclusion(res: Record<string, unknown>): RemoteWindowDockOcclusionOutput {
    return {
      mode: res.mode as RemoteWindowDockOcclusionMode,
      occlusionPx: res.occlusionPx as number,
    };
  }
  function runCustom(): RemoteWindowDockOcclusionOutput {
    return REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS.run(policy, input);
  }
  return dispatchDockOrCustom(
    policy === DEFAULT_REMOTE_WINDOW_DOCK_OCCLUSION_POLICY,
    {
      op: 'dock-occlusion',
      landscapeFloating: input.landscapeFloating,
      baseOcclusionPx: input.baseOcclusionPx,
      pcKeyboardOpen: input.pcKeyboardOpen,
      pcKeyboardFloating: Boolean(input.pcKeyboardFloating),
      pcMeasuredHeightPx: input.pcMeasuredHeightPx,
    },
    pickOcclusion,
    runCustom,
  );
}

export type RemoteWindowPcKeyDispatchAction = 'suppress-recent-swipe' | 'drop-unready-channel' | 'dispatch-and-clear-sticky-mods' | 'dispatch-keep-mods';
export interface RemoteWindowPcKeyDispatchRow {
  readonly suppressedBySwipe: boolean;
  readonly canSendInput: boolean | undefined;
  readonly shouldClearStickyMods: boolean | undefined;
  readonly action: RemoteWindowPcKeyDispatchAction;
}


export interface RemoteWindowPcKeyDispatchColdPolicy {
  readonly rules: readonly RemoteWindowPcKeyDispatchRow[];
  readonly swipeSuppressWindowMs: number;
}

export const DEFAULT_REMOTE_WINDOW_PC_KEY_DISPATCH_POLICY: RemoteWindowPcKeyDispatchColdPolicy = Object.freeze({
  rules: REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE,
  swipeSuppressWindowMs: 260,
});

export interface RemoteWindowPcKeyDispatchInput {
  readonly canSendInput: boolean;
  readonly elapsedSinceSwipeMs: number;
  readonly explicitMods?: PcKeyboardModifiers;
  readonly stickyMods: { readonly ctrl: boolean; readonly shift: boolean; readonly alt: boolean; readonly meta: boolean };
  readonly pcComboMode: boolean;
}

export interface RemoteWindowPcKeyDispatchOutput {
  readonly action: RemoteWindowPcKeyDispatchAction;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shouldDispatch: boolean;
  readonly resetStickyMods: boolean;
}

export const REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS: WasmTerminalChip<RemoteWindowPcKeyDispatchColdPolicy, RemoteWindowPcKeyDispatchInput, RemoteWindowPcKeyDispatchOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: RemoteWindowPcKeyDispatchColdPolicy; input: RemoteWindowPcKeyDispatchInput }, RemoteWindowPcKeyDispatchOutput>('android_terminal_remote_window_docks_pc_key_dispatch', { table: table, input: input });
  },
};

export function decideRemoteWindowPcKeyDispatch(
  input: RemoteWindowPcKeyDispatchInput,
  policy: RemoteWindowPcKeyDispatchColdPolicy = DEFAULT_REMOTE_WINDOW_PC_KEY_DISPATCH_POLICY,
): RemoteWindowPcKeyDispatchOutput {
  return REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS.run(policy, input);
}

export interface RemoteWindowInputTriggerPresentationRow {
  readonly inputOpen: boolean;
  readonly directImeInput: boolean | undefined;
  readonly iconName: MinimalIconName;
  readonly label: string;
}


export function resolveRemoteWindowInputTriggerPresentation(
  input: { readonly inputOpen: boolean; readonly directImeInput: boolean },
  table: readonly RemoteWindowInputTriggerPresentationRow[] = REMOTE_WINDOW_INPUT_TRIGGER_PRESENTATION_TABLE,
): RemoteWindowInputTriggerPresentationRow {
  return decideWorkspaceExact(table, input);
}

export type RemoteWindowQuickInputCommandKind = 'toggle-input' | 'toggle-pc-keyboard' | 'pick-image' | 'pick-file';

export interface RemoteWindowQuickInputCommand {
  readonly kind: RemoteWindowQuickInputCommandKind;
  readonly sessionId?: string;
  readonly streamId?: string | null;
}

export const remoteWindowQuickInputCommandChannel = createTypedSignalChannel<RemoteWindowQuickInputCommand>();
export const remoteWindowPcKeyboardStateSignalChannel = createTypedSignalChannel<boolean>();

export interface RemoteWindowQuickTransferActionRow {
  readonly id: 'image' | 'file';
  readonly label: string;
  readonly ariaLabel: string;
  readonly title: string;
  readonly iconName: MinimalIconName;
  readonly commandKind: 'pick-image' | 'pick-file';
}


export type RemoteWindowPasteShortcutKind = 'cmd+v' | 'ctrl+v';

export interface RemoteWindowEffectivePasteShortcutRow {
  readonly isNonMacTarget: boolean;
  readonly preferredShortcut: RemoteWindowPasteShortcutKind | undefined;
  readonly effectiveShortcut: RemoteWindowPasteShortcutKind;
}


export function resolveRemoteWindowEffectivePasteShortcut(input: {
  readonly coordinateSpace?: string | null;
  readonly preferredShortcut: RemoteWindowPasteShortcutKind;
}): RemoteWindowPasteShortcutKind {
  const space = (input.coordinateSpace ?? '').trim().toLowerCase();
  const isNonMacTarget = space === 'windows-top-left-px' || space === 'x11-root-px';
  return decideWorkspaceExact(REMOTE_WINDOW_EFFECTIVE_PASTE_SHORTCUT_TABLE, {
    isNonMacTarget,
    preferredShortcut: input.preferredShortcut,
  }).effectiveShortcut;
}

export type RemoteWindowHostClipboardActionId = 'copy' | 'paste';

export interface RemoteWindowHostClipboardShortcutRow {
  readonly actionId: RemoteWindowHostClipboardActionId;
  readonly effectivePasteShortcut: RemoteWindowPasteShortcutKind;
  readonly label: string;
  readonly title: string;
  readonly key: 'c' | 'v';
  readonly code: 'KeyC' | 'KeyV';
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}


export function resolveRemoteWindowHostClipboardShortcuts(input: {
  readonly coordinateSpace?: string | null;
  readonly preferredShortcut: RemoteWindowPasteShortcutKind;
}): readonly RemoteWindowHostClipboardShortcutRow[] {
  const effectivePasteShortcut = resolveRemoteWindowEffectivePasteShortcut(input);
  return [
    decideWorkspaceExact(REMOTE_WINDOW_HOST_CLIPBOARD_SHORTCUT_TABLE, {
      actionId: 'copy',
      effectivePasteShortcut,
    }),
    decideWorkspaceExact(REMOTE_WINDOW_HOST_CLIPBOARD_SHORTCUT_TABLE, {
      actionId: 'paste',
      effectivePasteShortcut,
    }),
  ];
}

export type RemoteWindowInputTriggerAction =
  | 'close-composer'
  | 'open-composer';

export interface RemoteWindowInputTriggerActionRow {
  readonly inputOpen: boolean;
  readonly directImeInput: boolean | undefined;
  readonly imeOpen: boolean | undefined;
  readonly action: RemoteWindowInputTriggerAction;
}


export function decideRemoteWindowInputTriggerAction(input: {
  readonly inputOpen: boolean;
  readonly directImeInput: boolean;
  readonly imeOpen: boolean;
}): RemoteWindowInputTriggerAction {
  return decideWorkspaceExact(REMOTE_WINDOW_INPUT_TRIGGER_ACTION_TABLE, input).action;
}

export type RemoteWindowBrowserNavActionId = 'back' | 'forward' | 'refresh';

export interface RemoteWindowBrowserNavActionRow {
  readonly actionId: RemoteWindowBrowserNavActionId;
  readonly effectivePasteShortcut: RemoteWindowPasteShortcutKind;
  readonly label: string;
  readonly title: string;
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
}


export function resolveRemoteWindowBrowserNavShortcuts(input: {
  readonly coordinateSpace?: string | null;
  readonly preferredShortcut: RemoteWindowPasteShortcutKind;
}): readonly RemoteWindowBrowserNavActionRow[] {
  const effectivePasteShortcut = resolveRemoteWindowEffectivePasteShortcut(input);
  return [
    decideWorkspaceExact(REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE, {
      actionId: 'back',
      effectivePasteShortcut,
    }),
    decideWorkspaceExact(REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE, {
      actionId: 'forward',
      effectivePasteShortcut,
    }),
    decideWorkspaceExact(REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE, {
      actionId: 'refresh',
      effectivePasteShortcut,
    }),
  ];
}

export interface BottomQuickStripLayoutFacts {
  readonly stageWidthPx: number;
  readonly stageHeightPx: number;
  readonly bottomBlankPx?: number;
  readonly itemCount: number;
  readonly landscapeFloating: boolean;
  readonly hasSideRails: boolean;
}

export interface BottomQuickStripLayoutRule {
  readonly portraitNarrow: boolean;
  readonly hasVerticalSpace: boolean;
  readonly enoughItems: boolean;
  readonly suppressedByWideOrRails: boolean;
  readonly rows: 1 | 2;
  readonly containerPadding: string;
  readonly buttonPadding: string;
  readonly rowGapPx: number;
  readonly bottomOffsetPx: number;
  readonly cornerClearancePx: number;
}

const BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE = {
  rows: 1 as const,
  containerPadding: '0 6px',
  buttonPadding: '0 10px',
  rowGapPx: 0,
  bottomOffsetPx: 4,
  cornerClearancePx: 176,
};

const BOTTOM_QUICK_STRIP_TWO_ROW_STYLE = {
  rows: 2 as const,
  containerPadding: '5px 6px',
  buttonPadding: '0 8px',
  rowGapPx: 5,
  bottomOffsetPx: 0,
  cornerClearancePx: 164,
};

export const REMOTE_WINDOW_BOTTOM_QUICK_STRIP_LAYOUT_TABLE: readonly BottomQuickStripLayoutRule[] = [
  { portraitNarrow: true, hasVerticalSpace: true, enoughItems: true, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_TWO_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: true, enoughItems: true, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: true, enoughItems: false, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: true, enoughItems: false, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: false, enoughItems: true, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: false, enoughItems: true, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: false, enoughItems: false, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: true, hasVerticalSpace: false, enoughItems: false, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: true, enoughItems: true, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: true, enoughItems: true, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: true, enoughItems: false, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: true, enoughItems: false, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: false, enoughItems: true, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: false, enoughItems: true, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: false, enoughItems: false, suppressedByWideOrRails: false, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
  { portraitNarrow: false, hasVerticalSpace: false, enoughItems: false, suppressedByWideOrRails: true, ...BOTTOM_QUICK_STRIP_SINGLE_ROW_STYLE },
];

const BOTTOM_QUICK_STRIP_VERTICAL_SPACE_RULES = [
  { hasMeasuredBlank: true, measuredBlankEnough: true, hasVerticalSpace: true },
  { hasMeasuredBlank: true, measuredBlankEnough: false, hasVerticalSpace: false },
  { hasMeasuredBlank: false, heightEnough: true, hasVerticalSpace: true },
  { hasMeasuredBlank: false, heightEnough: false, hasVerticalSpace: false },
] as const;

export function decideBottomQuickStripLayout(
  facts: BottomQuickStripLayoutFacts,
  table: readonly BottomQuickStripLayoutRule[] = REMOTE_WINDOW_BOTTOM_QUICK_STRIP_LAYOUT_TABLE,
): BottomQuickStripLayoutRule {
  const width = Math.max(0, facts.stageWidthPx);
  const height = Math.max(0, facts.stageHeightPx);
  const hasMeasuredBlank = typeof facts.bottomBlankPx === 'number' && Number.isFinite(facts.bottomBlankPx);
  const portraitNarrow = width > 0 && width < 560 && (height <= 0 || height > width);
  const hasVerticalSpace = decideWorkspaceOrdered(BOTTOM_QUICK_STRIP_VERTICAL_SPACE_RULES, {
    hasMeasuredBlank,
    measuredBlankEnough: Number(facts.bottomBlankPx) >= 72,
    heightEnough: height >= 520 && height >= width * 1.15,
  }).hasVerticalSpace;
  const enoughItems = facts.itemCount >= 4;
  const suppressedByWideOrRails = Boolean(facts.landscapeFloating || facts.hasSideRails);
  return decideWorkspaceExact(table, {
    portraitNarrow,
    hasVerticalSpace,
    enoughItems,
    suppressedByWideOrRails,
  });
}

export function splitBottomQuickStripItems<T>(
  items: readonly T[],
  rows: 1 | 2,
): readonly (readonly T[])[] {
  const splitIndex = Math.ceil(items.length / 2);
  const partitions: Record<1 | 2, readonly (readonly T[])[]> = {
    1: [items],
    2: [items.slice(0, splitIndex), items.slice(splitIndex)],
  };
  return partitions[rows];
}

export function isRemoteWindowBrowserStreamTarget(input: {
  readonly browserOnly?: boolean;
  readonly activeTarget: RemoteWindowStreamTargetManifest;
}): boolean {
  const { browserOnly, activeTarget } = input;
  const title = activeTarget.videoTarget.title || '';
  return Boolean(browserOnly)
    || isRemoteWindowBrowserTarget(activeTarget)
    || Boolean(activeTarget.adaptedAppTarget && isRemoteWindowBrowserTarget(activeTarget.adaptedAppTarget))
    || /chrome|chromium|edge|safari|firefox|ego|浏览器/i.test(title);
}
export interface BottomQuickStripVisibilityRow {
  readonly suppressCornerTriggers: boolean;
  readonly pcKeyboardOpen: boolean | undefined;
  readonly hasOpenCorner: boolean | undefined;
  readonly showInputCard: boolean | undefined;
  readonly hasStripContent: boolean | undefined;
  readonly visible: boolean;
}

export interface BottomQuickStripVisibilityInput {
  readonly suppressCornerTriggers: boolean;
  readonly pcKeyboardOpen: boolean;
  readonly hasOpenCorner: boolean;
  readonly showInputCard: boolean;
  readonly hasStripContent: boolean;
}

export function decideBottomQuickStripVisibility(
  input: BottomQuickStripVisibilityInput,
  table: readonly BottomQuickStripVisibilityRow[] = REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE,
): boolean {
  function pickVisible(res: Record<string, unknown>): boolean {
    return res.visible as boolean;
  }
  function runCustom(): boolean {
    return decideWorkspaceExact(table, input as unknown as Record<string, unknown>).visible;
  }
  return dispatchDockOrCustom(
    table === REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE,
    { op: 'quick-strip-visibility', ...input },
    pickVisible,
    runCustom,
  );
}

export type HarmonyWebImeSummonAction =
  | 'keep-open'
  | 'call-remote-ime-and-retry'
  | 'call-show-and-retry'
  | 'call-show-only';

export interface HarmonyWebImeSummonRow {
  readonly keyboardAlreadyVisible: boolean;
  readonly hasRemoteImeBridge: boolean | undefined;
  readonly preferRemoteIme: boolean | undefined;
  readonly action: HarmonyWebImeSummonAction;
}

export interface HarmonyWebImeSummonInput {
  readonly keyboardAlreadyVisible: boolean;
  readonly hasRemoteImeBridge: boolean;
  readonly preferRemoteIme: boolean;
}

export function decideHarmonyWebImeSummon(
  input: HarmonyWebImeSummonInput,
  table: readonly HarmonyWebImeSummonRow[] = HARMONY_WEB_IME_SUMMON_TABLE,
): HarmonyWebImeSummonAction {
  return decideWorkspaceExact(table, {
    keyboardAlreadyVisible: input.keyboardAlreadyVisible,
    hasRemoteImeBridge: input.hasRemoteImeBridge,
    preferRemoteIme: input.preferRemoteIme,
  }).action;
}

export type BottomQuickStripOrder = 'user-first' | 'primary-first';

export interface BottomQuickStripOrderRow {
  readonly imeOpen: boolean;
  readonly order: BottomQuickStripOrder;
}

export function decideBottomQuickStripOrder(
  input: { readonly imeOpen: boolean },
  table: readonly BottomQuickStripOrderRow[] = REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE,
): BottomQuickStripOrder {
  function pickOrder(res: Record<string, unknown>): BottomQuickStripOrder {
    return res.order as BottomQuickStripOrder;
  }
  function runCustom(): BottomQuickStripOrder {
    return decideWorkspaceExact(table, { imeOpen: input.imeOpen }).order;
  }
  return dispatchDockOrCustom(
    table === REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE,
    { op: 'quick-strip-order', imeOpen: input.imeOpen },
    pickOrder,
    runCustom,
  );
}

export { PC_MODIFIER_LABEL_UI_TABLE, PC_KEYBOARD_OVERLAY_MUTUAL_EXCLUSION_TABLE, COMPOSER_IME_DECISION_TABLE, HARMONY_IME_ROUTE_TABLE, REMOTE_WINDOW_COMPOSER_ENTER_TABLE, REMOTE_WINDOW_DRAFT_ACK_TABLE, REMOTE_WINDOW_DOCK_OCCLUSION_TABLE, REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE, REMOTE_WINDOW_INPUT_TRIGGER_PRESENTATION_TABLE, REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE, REMOTE_WINDOW_EFFECTIVE_PASTE_SHORTCUT_TABLE, REMOTE_WINDOW_HOST_CLIPBOARD_SHORTCUT_TABLE, REMOTE_WINDOW_INPUT_TRIGGER_ACTION_TABLE, REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE, REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE, HARMONY_WEB_IME_SUMMON_TABLE, REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE };
