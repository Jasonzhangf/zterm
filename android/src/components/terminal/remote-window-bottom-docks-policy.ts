// @policy-table
import {
  createTypedSignalChannel,
  evalNetworkWasm,
  isRemoteWindowBrowserTarget,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { MinimalIconName } from '@zterm/shared/ui/minimal-icons';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}


export const PC_VIEWS = ['shortcuts', 'main', 'fn'] as const;
export type PcKeyboardView = (typeof PC_VIEWS)[number];

// @table:protocols object=PcVirtualKeyboard kind=pc_modifier_label_ui module=RemoteWindowBottomDocks
export const PC_MODIFIER_LABEL_UI_TABLE = {
  ctrl: { mac: 'Ctrl', win: 'Ctrl' },
  shift: { mac: 'Shift', win: 'Shift' },
  alt: { mac: 'Opt', win: 'Alt' },
  meta: { mac: '⌘', win: 'Win' },
} as const;

export const resolvePcModifierLabel = (mod: keyof typeof PC_MODIFIER_LABEL_UI_TABLE, isMacHost: boolean): string =>
  isMacHost ? PC_MODIFIER_LABEL_UI_TABLE[mod].mac : PC_MODIFIER_LABEL_UI_TABLE[mod].win;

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

// @table:decisions module=RemoteWindowBottomDocks object=PcVirtualKeyboard
export const PC_KEYBOARD_OVERLAY_MUTUAL_EXCLUSION_TABLE: readonly PcKeyboardOverlayTransitionRow[] = Object.freeze([
  { event: 'open-pc-keyboard', pcKeyboardOpen: true, closeCorner: true, openInputCorner: false, collapseInputDock: true, hideSystemIme: true },
  { event: 'close-pc-keyboard', pcKeyboardOpen: false, closeCorner: false, openInputCorner: false, collapseInputDock: false, hideSystemIme: false },
  { event: 'switch-to-text-input', pcKeyboardOpen: false, closeCorner: false, openInputCorner: true, collapseInputDock: false, hideSystemIme: false },
  { event: 'open-tools-or-other-corner', pcKeyboardOpen: false, closeCorner: false, openInputCorner: false, collapseInputDock: false, hideSystemIme: false },
]);

export const decideRemoteWindowPcKeyboardTransition = (
  event: PcKeyboardOverlayEvent,
  table: readonly PcKeyboardOverlayTransitionRow[] = PC_KEYBOARD_OVERLAY_MUTUAL_EXCLUSION_TABLE,
): PcKeyboardOverlayTransitionRow => decideWorkspaceExact(table, { event });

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

export function buildPcShortcutCards(isMacHost: boolean): PcShortcutCard[] {
  const modLabel = isMacHost ? '⌘' : 'Ctrl';
  const primaryMod: PcKeyboardModifiers = isMacHost ? { meta: true } : { ctrl: true };
  const primaryShiftMod: PcKeyboardModifiers = isMacHost ? { meta: true, shift: true } : { ctrl: true, shift: true };
  const altOrMeta: PcKeyboardModifiers = isMacHost ? { meta: true } : { alt: true };
  return [
    { top: `${modLabel}+C`, bottom: '复制', key: 'c', code: 'KeyC', mods: primaryMod, iconName: 'copy' },
    { top: `${modLabel}+V`, bottom: '粘贴', key: 'v', code: 'KeyV', mods: primaryMod, iconName: 'paste' },
    { top: `${modLabel}+X`, bottom: '剪切', key: 'x', code: 'KeyX', mods: primaryMod, iconName: 'edit' },
    { top: `${modLabel}+A`, bottom: '全选', key: 'a', code: 'KeyA', mods: primaryMod, iconName: 'grid' },
    { top: `${modLabel}+Z`, bottom: '撤销', key: 'z', code: 'KeyZ', mods: primaryMod, iconName: 'back' },
    { top: isMacHost ? '⌘+⇧+Z' : 'Ctrl+Shift+Z', bottom: '重做', key: 'z', code: 'KeyZ', mods: primaryShiftMod, iconName: 'refresh' },
    { top: `${modLabel}+S`, bottom: '保存', key: 's', code: 'KeyS', mods: primaryMod, iconName: 'download' },
    { top: `${modLabel}+F`, bottom: '查找', key: 'f', code: 'KeyF', mods: primaryMod, iconName: 'search' },
    { top: isMacHost ? '⌘+Tab' : 'Alt+Tab', bottom: '切应用', key: 'Tab', code: 'Tab', mods: altOrMeta, iconName: 'window' },
    { top: isMacHost ? '⌘+W' : 'Alt+F4', bottom: '关窗口', key: isMacHost ? 'w' : 'F4', code: isMacHost ? 'KeyW' : 'F4', mods: altOrMeta, iconName: 'close-window' },
    { top: isMacHost ? '⌘+H' : 'Win+D', bottom: '隐藏/桌面', key: isMacHost ? 'h' : 'd', code: isMacHost ? 'KeyH' : 'KeyD', mods: { meta: true }, iconName: 'display' },
    { top: isMacHost ? '⌘+Space' : 'Win', bottom: isMacHost ? '搜索' : '开始菜单', key: isMacHost ? ' ' : 'Meta', code: isMacHost ? 'Space' : 'MetaLeft', mods: isMacHost ? { meta: true } : {}, iconName: isMacHost ? 'search' : 'kbd-win' },
    { top: 'Ctrl+C', bottom: '终端中断', key: 'c', code: 'KeyC', mods: { ctrl: true }, iconName: 'warning' },
    { top: 'Ctrl+L', bottom: '清屏', key: 'l', code: 'KeyL', mods: { ctrl: true }, iconName: 'terminal' },
    { top: 'Backspace', bottom: '退格', key: 'Backspace', code: 'Backspace', mods: {}, iconName: 'kbd-backspace' },
    { top: 'Delete', bottom: '删除', key: 'Delete', code: 'Delete', mods: {}, iconName: 'kbd-delete' },
  ];
}

export const stepPcKeyboardView = (current: PcKeyboardView, delta: -1 | 1): PcKeyboardView =>
  PC_VIEWS[(PC_VIEWS.indexOf(current) + delta + PC_VIEWS.length) % PC_VIEWS.length]!;

export type ComposerImeBridgeAction = 'none' | 'arkweb' | 'capacitor';
export interface ComposerImeRow { readonly editable: boolean; readonly harmony: boolean | undefined; readonly action: ComposerImeBridgeAction; }

// @table:decisions module=remote_window_composer object=RemoteWindowComposer
export const COMPOSER_IME_DECISION_TABLE: readonly ComposerImeRow[] = Object.freeze([
  { editable: false, harmony: undefined, action: 'none' },
  { editable: true, harmony: true, action: 'arkweb' },
  { editable: true, harmony: false, action: 'capacitor' },
]);

export interface ComposerImeChipInput { readonly readOnly: boolean; readonly hasHarmonyShowBridge: boolean; }

export const COMPOSER_IME_BRIDGE_CHIPS: WasmTerminalChip<readonly ComposerImeRow[], ComposerImeChipInput, ComposerImeBridgeAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly ComposerImeRow[]; input: ComposerImeChipInput }, ComposerImeBridgeAction>('android_terminal_remote_window_docks_composer_ime', { table: table, input: input });
  },
};

export const decideRemoteWindowComposerIme = (
  input: ComposerImeChipInput,
  table: readonly ComposerImeRow[] = COMPOSER_IME_DECISION_TABLE,
): ComposerImeBridgeAction => COMPOSER_IME_BRIDGE_CHIPS.run(table, input);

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

// @table:decisions module=remote_window_bottom_docks_policy object=HarmonyImeRoutePolicy
export const HARMONY_IME_ROUTE_TABLE: readonly HarmonyImeRouteRow[] = Object.freeze([
  { inputBlocked: true, inputDockExpanded: undefined, hasComposer: undefined, textKind: undefined, action: 'ignore' },
  { inputBlocked: false, inputDockExpanded: undefined, hasComposer: undefined, textKind: 'empty', action: 'ignore' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: true, textKind: 'enter-only', action: 'composer' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: true, textKind: 'text-with-trailing-enter', action: 'composer' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: true, textKind: 'plain-text', action: 'composer' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: false, textKind: 'enter-only', action: 'direct-enter' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: false, textKind: 'text-with-trailing-enter', action: 'direct-text-then-enter' },
  { inputBlocked: false, inputDockExpanded: true, hasComposer: false, textKind: 'plain-text', action: 'direct-text' },
  { inputBlocked: false, inputDockExpanded: false, hasComposer: undefined, textKind: 'enter-only', action: 'direct-enter' },
  { inputBlocked: false, inputDockExpanded: false, hasComposer: undefined, textKind: 'text-with-trailing-enter', action: 'direct-text-then-enter' },
  { inputBlocked: false, inputDockExpanded: false, hasComposer: undefined, textKind: 'plain-text', action: 'direct-text' },
]);

export interface HarmonyImeRouteInput {
  readonly inputBlocked: boolean;
  readonly inputDockExpanded: boolean;
  readonly hasComposer: boolean;
  readonly textKind: HarmonyImeTextKind;
}

export function classifyHarmonyImeText(text: string): HarmonyImeTextKind {
  return !text
    ? 'empty'
    : /^[\r\n]+$/.test(text)
      ? 'enter-only'
      : /[\r\n]+$/.test(text)
        ? 'text-with-trailing-enter'
        : 'plain-text';
}

export const decideHarmonyImeRoute = (
  input: HarmonyImeRouteInput,
  table: readonly HarmonyImeRouteRow[] = HARMONY_IME_ROUTE_TABLE,
): HarmonyImeRouteAction =>
  decideWorkspaceExact(table, {
    inputBlocked: input.inputBlocked,
    inputDockExpanded: input.inputDockExpanded,
    hasComposer: input.hasComposer,
    textKind: input.textKind,
  }).action;

export type RemoteWindowComposerEnterAction = 'ignore' | 'submit-draft' | 'send-remote-enter';
export interface RemoteWindowComposerEnterRow {
  readonly inputBlocked: boolean;
  readonly isComposing: boolean | undefined;
  readonly hasNonEmptyDraft: boolean | undefined;
  readonly canSendDirectEnter: boolean | undefined;
  readonly action: RemoteWindowComposerEnterAction;
}

// @table:decisions module=remote_window_bottom_docks_policy object=RemoteWindowComposer
export const REMOTE_WINDOW_COMPOSER_ENTER_TABLE: readonly RemoteWindowComposerEnterRow[] = Object.freeze([
  { inputBlocked: true, isComposing: undefined, hasNonEmptyDraft: undefined, canSendDirectEnter: undefined, action: 'ignore' },
  { inputBlocked: false, isComposing: true, hasNonEmptyDraft: undefined, canSendDirectEnter: undefined, action: 'ignore' },
  { inputBlocked: false, isComposing: false, hasNonEmptyDraft: true, canSendDirectEnter: undefined, action: 'submit-draft' },
  { inputBlocked: false, isComposing: false, hasNonEmptyDraft: false, canSendDirectEnter: true, action: 'send-remote-enter' },
  { inputBlocked: false, isComposing: false, hasNonEmptyDraft: false, canSendDirectEnter: false, action: 'ignore' },
]);

export interface RemoteWindowComposerEnterInput {
  readonly inputBlocked: boolean;
  readonly isComposing: boolean;
  readonly hasNonEmptyDraft: boolean;
  readonly canSendDirectEnter: boolean;
}

export const decideRemoteWindowComposerEnterAction = (
  input: RemoteWindowComposerEnterInput,
  table: readonly RemoteWindowComposerEnterRow[] = REMOTE_WINDOW_COMPOSER_ENTER_TABLE,
): RemoteWindowComposerEnterAction =>
  decideWorkspaceExact(table, {
    inputBlocked: input.inputBlocked,
    isComposing: input.isComposing,
    hasNonEmptyDraft: input.hasNonEmptyDraft,
    canSendDirectEnter: input.canSendDirectEnter,
  }).action;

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

// @table:decisions module=remote_window_bottom_docks_policy object=RemoteWindowDraftAckSettlement
export const REMOTE_WINDOW_DRAFT_ACK_TABLE: readonly RemoteWindowDraftAckRow[] = Object.freeze([
  { matchesPendingAck: false, currentDraftMatchesPending: undefined, needsTrailingAutoEnter: undefined, action: 'ignore-unmatched-ack', shouldClearDraft: false, shouldScheduleAutoEnter: false },
  { matchesPendingAck: true, currentDraftMatchesPending: true, needsTrailingAutoEnter: true, action: 'clear-draft-and-schedule-auto-enter', shouldClearDraft: true, shouldScheduleAutoEnter: true },
  { matchesPendingAck: true, currentDraftMatchesPending: true, needsTrailingAutoEnter: false, action: 'clear-draft-only', shouldClearDraft: true, shouldScheduleAutoEnter: false },
  { matchesPendingAck: true, currentDraftMatchesPending: false, needsTrailingAutoEnter: true, action: 'schedule-auto-enter-keep-edited-draft', shouldClearDraft: false, shouldScheduleAutoEnter: true },
  { matchesPendingAck: true, currentDraftMatchesPending: false, needsTrailingAutoEnter: false, action: 'settle-only-keep-edited-draft', shouldClearDraft: false, shouldScheduleAutoEnter: false },
]);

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

export const decideRemoteWindowDraftAckSettle = (
  input: RemoteWindowDraftAckInput,
  table: readonly RemoteWindowDraftAckRow[] = REMOTE_WINDOW_DRAFT_ACK_TABLE,
): RemoteWindowDraftAckOutput => REMOTE_WINDOW_DRAFT_ACK_CHIPS.run(table, input);

export type RemoteWindowDockOcclusionMode = 'zero-landscape-floating' | 'pc-keyboard-measured-dominant' | 'pc-keyboard-fallback-dominant' | 'base-dock-occlusion';
export interface RemoteWindowDockOcclusionRow {
  readonly landscapeFloating: boolean | undefined;
  readonly pcKeyboardOpen: boolean | undefined;
  readonly pcKeyboardFloating?: boolean;
  readonly hasMeasuredPcHeight: boolean | undefined;
  readonly mode: RemoteWindowDockOcclusionMode;
}

// @table:decisions module=remote_window_bottom_docks_policy object=RemoteWindowBottomDockOcclusionPlan
export const REMOTE_WINDOW_DOCK_OCCLUSION_TABLE: readonly RemoteWindowDockOcclusionRow[] = Object.freeze([
  { landscapeFloating: undefined, pcKeyboardOpen: true, pcKeyboardFloating: true, hasMeasuredPcHeight: undefined, mode: 'zero-landscape-floating' },
  { landscapeFloating: undefined, pcKeyboardOpen: true, pcKeyboardFloating: false, hasMeasuredPcHeight: true, mode: 'pc-keyboard-measured-dominant' },
  { landscapeFloating: undefined, pcKeyboardOpen: true, pcKeyboardFloating: false, hasMeasuredPcHeight: false, mode: 'pc-keyboard-fallback-dominant' },
  { landscapeFloating: true, pcKeyboardOpen: false, pcKeyboardFloating: undefined, hasMeasuredPcHeight: undefined, mode: 'zero-landscape-floating' },
  { landscapeFloating: false, pcKeyboardOpen: false, pcKeyboardFloating: undefined, hasMeasuredPcHeight: undefined, mode: 'base-dock-occlusion' },
]);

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

export const decideRemoteWindowDockOcclusionPlan = (
  input: RemoteWindowDockOcclusionInput,
  policy: RemoteWindowDockOcclusionColdPolicy = DEFAULT_REMOTE_WINDOW_DOCK_OCCLUSION_POLICY,
): RemoteWindowDockOcclusionOutput => REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS.run(policy, input);

export type RemoteWindowPcKeyDispatchAction = 'suppress-recent-swipe' | 'drop-unready-channel' | 'dispatch-and-clear-sticky-mods' | 'dispatch-keep-mods';
export interface RemoteWindowPcKeyDispatchRow {
  readonly suppressedBySwipe: boolean;
  readonly canSendInput: boolean | undefined;
  readonly shouldClearStickyMods: boolean | undefined;
  readonly action: RemoteWindowPcKeyDispatchAction;
}

// @table:decisions module=remote_window_bottom_docks_policy object=RemoteWindowPcKeyDispatchPolicy
export const REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE: readonly RemoteWindowPcKeyDispatchRow[] = Object.freeze([
  { suppressedBySwipe: true, canSendInput: undefined, shouldClearStickyMods: undefined, action: 'suppress-recent-swipe' },
  { suppressedBySwipe: false, canSendInput: false, shouldClearStickyMods: undefined, action: 'drop-unready-channel' },
  { suppressedBySwipe: false, canSendInput: true, shouldClearStickyMods: true, action: 'dispatch-and-clear-sticky-mods' },
  { suppressedBySwipe: false, canSendInput: true, shouldClearStickyMods: false, action: 'dispatch-keep-mods' },
]);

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

export const decideRemoteWindowPcKeyDispatch = (
  input: RemoteWindowPcKeyDispatchInput,
  policy: RemoteWindowPcKeyDispatchColdPolicy = DEFAULT_REMOTE_WINDOW_PC_KEY_DISPATCH_POLICY,
): RemoteWindowPcKeyDispatchOutput => REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS.run(policy, input);

export interface RemoteWindowInputTriggerPresentationRow {
  readonly inputOpen: boolean;
  readonly directImeInput: boolean | undefined;
  readonly iconName: MinimalIconName;
  readonly label: string;
}

// @table:decisions id=RemoteWindowBottomDocks.remote_window_input_trigger_presentation_table module=RemoteWindowBottomDocks object=RemoteWindowStream
export const REMOTE_WINDOW_INPUT_TRIGGER_PRESENTATION_TABLE: readonly RemoteWindowInputTriggerPresentationRow[] = Object.freeze([
  { inputOpen: true, directImeInput: undefined, iconName: 'close', label: '收起' },
  { inputOpen: false, directImeInput: true, iconName: 'kbd-ime', label: '输入' },
  { inputOpen: false, directImeInput: false, iconName: 'input-compose', label: '输入' },
]);

export const resolveRemoteWindowInputTriggerPresentation = (
  input: { readonly inputOpen: boolean; readonly directImeInput: boolean },
  table: readonly RemoteWindowInputTriggerPresentationRow[] = REMOTE_WINDOW_INPUT_TRIGGER_PRESENTATION_TABLE,
): RemoteWindowInputTriggerPresentationRow => decideWorkspaceExact(table, input);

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

// @table:protocols object=RemoteWindowStream kind=quick_transfer_actions_ui module=RemoteWindowBottomDocks
export const REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE: readonly RemoteWindowQuickTransferActionRow[] = Object.freeze([
  {
    id: 'image',
    label: '传图',
    ariaLabel: '选择图片并粘贴',
    title: '多选图片并粘贴到远端窗口',
    iconName: 'image',
    commandKind: 'pick-image',
  },
  {
    id: 'file',
    label: '传文件',
    ariaLabel: '发送文件并打开目录',
    title: '选择本地文件发送到目标主机并打开所在目录聚焦',
    iconName: 'file',
    commandKind: 'pick-file',
  },
]);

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

export type RemoteWindowPasteShortcutKind = 'cmd+v' | 'ctrl+v';

export interface RemoteWindowEffectivePasteShortcutRow {
  readonly isNonMacTarget: boolean;
  readonly preferredShortcut: RemoteWindowPasteShortcutKind | undefined;
  readonly effectiveShortcut: RemoteWindowPasteShortcutKind;
}

// @table:decisions id=RemoteWindowBottomDocks.remote_window_effective_paste_shortcut_table module=RemoteWindowBottomDocks object=RemoteWindowStream
export const REMOTE_WINDOW_EFFECTIVE_PASTE_SHORTCUT_TABLE: readonly RemoteWindowEffectivePasteShortcutRow[] = Object.freeze([
  { isNonMacTarget: true, preferredShortcut: undefined, effectiveShortcut: 'ctrl+v' },
  { isNonMacTarget: false, preferredShortcut: 'ctrl+v', effectiveShortcut: 'ctrl+v' },
  { isNonMacTarget: false, preferredShortcut: 'cmd+v', effectiveShortcut: 'cmd+v' },
]);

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

// @table:decisions id=RemoteWindowBottomDocks.remote_window_host_clipboard_shortcut_table module=RemoteWindowBottomDocks object=RemoteWindowStream
export const REMOTE_WINDOW_HOST_CLIPBOARD_SHORTCUT_TABLE: readonly RemoteWindowHostClipboardShortcutRow[] = Object.freeze([
  {
    actionId: 'copy',
    effectivePasteShortcut: 'cmd+v',
    label: '拷贝 ⌘C',
    title: '发送宿主机拷贝快捷键（⌘C）',
    key: 'c',
    code: 'KeyC',
    metaKey: true,
    ctrlKey: false,
  },
  {
    actionId: 'copy',
    effectivePasteShortcut: 'ctrl+v',
    label: '拷贝 Ctrl+C',
    title: '发送宿主机拷贝快捷键（Ctrl+C）',
    key: 'c',
    code: 'KeyC',
    metaKey: false,
    ctrlKey: true,
  },
  {
    actionId: 'paste',
    effectivePasteShortcut: 'cmd+v',
    label: '粘贴 ⌘V',
    title: '发送宿主机粘贴快捷键（⌘V）',
    key: 'v',
    code: 'KeyV',
    metaKey: true,
    ctrlKey: false,
  },
  {
    actionId: 'paste',
    effectivePasteShortcut: 'ctrl+v',
    label: '粘贴 Ctrl+V',
    title: '发送宿主机粘贴快捷键（Ctrl+V）',
    key: 'v',
    code: 'KeyV',
    metaKey: false,
    ctrlKey: true,
  },
]);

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

// @table:decisions id=RemoteWindowBottomDocks.remote_window_input_trigger_action_table module=RemoteWindowBottomDocks object=RemoteWindowStream
export const REMOTE_WINDOW_INPUT_TRIGGER_ACTION_TABLE: readonly RemoteWindowInputTriggerActionRow[] = Object.freeze([
  { inputOpen: true, directImeInput: undefined, imeOpen: undefined, action: 'close-composer' },
  { inputOpen: false, directImeInput: undefined, imeOpen: undefined, action: 'open-composer' },
]);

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

// @table:decisions id=RemoteWindowBottomDocks.remote_window_browser_nav_actions_table module=RemoteWindowBottomDocks object=RemoteWindowStream
export const REMOTE_WINDOW_BROWSER_NAV_ACTIONS_TABLE: readonly RemoteWindowBrowserNavActionRow[] = Object.freeze([
  {
    actionId: 'back',
    effectivePasteShortcut: 'cmd+v',
    label: '← 后退',
    title: '浏览器后退（⌘[）',
    key: '[',
    code: 'BracketLeft',
    metaKey: true,
    altKey: false,
    ctrlKey: false,
  },
  {
    actionId: 'forward',
    effectivePasteShortcut: 'cmd+v',
    label: '前进 →',
    title: '浏览器前进（⌘]）',
    key: ']',
    code: 'BracketRight',
    metaKey: true,
    altKey: false,
    ctrlKey: false,
  },
  {
    actionId: 'refresh',
    effectivePasteShortcut: 'cmd+v',
    label: '↻ 刷新',
    title: '刷新页面（⌘R）',
    key: 'r',
    code: 'KeyR',
    metaKey: true,
    altKey: false,
    ctrlKey: false,
  },
  {
    actionId: 'back',
    effectivePasteShortcut: 'ctrl+v',
    label: '← 后退',
    title: '浏览器后退（Alt+←）',
    key: 'ArrowLeft',
    code: 'ArrowLeft',
    metaKey: false,
    altKey: true,
    ctrlKey: false,
  },
  {
    actionId: 'forward',
    effectivePasteShortcut: 'ctrl+v',
    label: '前进 →',
    title: '浏览器前进（Alt+→）',
    key: 'ArrowRight',
    code: 'ArrowRight',
    metaKey: false,
    altKey: true,
    ctrlKey: false,
  },
  {
    actionId: 'refresh',
    effectivePasteShortcut: 'ctrl+v',
    label: '↻ 刷新',
    title: '刷新页面（Ctrl+R）',
    key: 'r',
    code: 'KeyR',
    metaKey: false,
    altKey: false,
    ctrlKey: true,
  },
]);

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