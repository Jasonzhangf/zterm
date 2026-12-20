import { bindTypedChips, chip, l0TableDecide, type CompositeChip } from '@zterm/shared';

export const PC_VIEWS = ['shortcuts', 'main', 'fn'] as const;
export type PcKeyboardView = (typeof PC_VIEWS)[number];

// @table:ui object=PcVirtualKeyboard kind=pc_modifier_label_ui module=RemoteWindowBottomDocks
export const PC_MODIFIER_LABEL_UI_TABLE = {
  ctrl: { mac: 'Ctrl', win: 'Ctrl' },
  shift: { mac: 'Shift', win: 'Shift' },
  alt: { mac: 'Alt', win: 'Alt' },
  meta: { mac: '⌘', win: 'Win' },
} as const;

export const resolvePcModifierLabel = (mod: keyof typeof PC_MODIFIER_LABEL_UI_TABLE, isMacHost: boolean): string =>
  isMacHost ? PC_MODIFIER_LABEL_UI_TABLE[mod].mac : PC_MODIFIER_LABEL_UI_TABLE[mod].win;

export const PC_KEYBOARD_LAYOUT_TABLE = {
  symbolRow: [
    ['-', '-', 'Minus'], ['=', '=', 'Equal'], ['[', '[', 'BracketLeft'], [']', ']', 'BracketRight'], ['\\', '\\', 'Backslash'],
    [';', ';', 'Semicolon'], ["'", "'", 'Quote'], [',', ',', 'Comma'], ['.', '.', 'Period'], ['/', '/', 'Slash'],
  ] as ReadonlyArray<readonly [string, string, string]>,
  digitRow: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const,
  qRow: ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'] as const,
  aRow: ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'] as const,
  zRow: ['Z', 'X', 'C', 'V', 'B', 'N', 'M'] as const,
  fnRows: [
    [['Esc', 'Escape', 'Escape'], ['Tab', 'Tab', 'Tab'], ['~ `', '`', 'Backquote'], ['PrtScr', 'PrintScreen', 'PrintScreen'], ['ScrLK', 'ScrollLock', 'ScrollLock'], ['Pause', 'Pause', 'Pause']],
    [['F1', 'F1', 'F1'], ['F2', 'F2', 'F2'], ['F3', 'F3', 'F3'], ['Ins', 'Insert', 'Insert'], ['Home', 'Home', 'Home'], ['PgUp', 'PageUp', 'PageUp']],
    [['F4', 'F4', 'F4'], ['F5', 'F5', 'F5'], ['F6', 'F6', 'F6'], ['Del', 'Delete', 'Delete'], ['End', 'End', 'End'], ['PgDn', 'PageDown', 'PageDown']],
    [['F7', 'F7', 'F7'], ['F8', 'F8', 'F8'], ['F9', 'F9', 'F9'], ['Caps', 'CapsLock', 'CapsLock'], ['▲', 'ArrowUp', 'ArrowUp']],
    [['F10', 'F10', 'F10'], ['F11', 'F11', 'F11'], ['F12', 'F12', 'F12'], ['◀', 'ArrowLeft', 'ArrowLeft'], ['▼', 'ArrowDown', 'ArrowDown'], ['▶', 'ArrowRight', 'ArrowRight']],
  ] as ReadonlyArray<ReadonlyArray<readonly [string, string, string]>>,
} as const;

export interface PcKeyboardModifiers { readonly ctrl?: boolean; readonly shift?: boolean; readonly alt?: boolean; readonly meta?: boolean; }
export interface PcShortcutCard { readonly top: string; readonly bottom: string; readonly key: string; readonly code: string; readonly mods: PcKeyboardModifiers; }

export function buildPcShortcutCards(isMacHost: boolean): PcShortcutCard[] {
  const modLabel = isMacHost ? '⌘' : 'Ctrl';
  const primaryMod: PcKeyboardModifiers = isMacHost ? { meta: true } : { ctrl: true };
  const altOrMeta: PcKeyboardModifiers = isMacHost ? { meta: true } : { alt: true };
  return [
    { top: `${modLabel}+C`, bottom: '复制', key: 'c', code: 'KeyC', mods: primaryMod },
    { top: `${modLabel}+V`, bottom: '粘贴', key: 'v', code: 'KeyV', mods: primaryMod },
    { top: isMacHost ? '⌘+Tab' : 'Alt+Tab', bottom: '切换应用', key: 'Tab', code: 'Tab', mods: altOrMeta },
    { top: `${modLabel}+A`, bottom: '全选', key: 'a', code: 'KeyA', mods: primaryMod },
    { top: `${modLabel}+Z`, bottom: '撤销', key: 'z', code: 'KeyZ', mods: primaryMod },
    { top: `${modLabel}+X`, bottom: '剪切', key: 'x', code: 'KeyX', mods: primaryMod },
    { top: `${modLabel}+S`, bottom: '保存', key: 's', code: 'KeyS', mods: primaryMod },
    { top: isMacHost ? '⌘+W' : 'Alt+F4', bottom: '关闭窗口', key: isMacHost ? 'w' : 'F4', code: isMacHost ? 'KeyW' : 'F4', mods: altOrMeta },
    { top: isMacHost ? '⌘+H' : 'Win+D', bottom: '桌面/隐藏', key: isMacHost ? 'h' : 'd', code: isMacHost ? 'KeyH' : 'KeyD', mods: { meta: true } },
    { top: isMacHost ? '⌘+Space' : 'Win', bottom: isMacHost ? '聚焦搜索' : '开始菜单', key: isMacHost ? ' ' : 'Meta', code: isMacHost ? 'Space' : 'MetaLeft', mods: isMacHost ? { meta: true } : {} },
    { top: 'Esc', bottom: '退出', key: 'Escape', code: 'Escape', mods: {} },
    { top: 'Tab', bottom: '制表符', key: 'Tab', code: 'Tab', mods: {} },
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

export const COMPOSER_IME_BRIDGE_CHIPS: CompositeChip<readonly ComposerImeRow[], ComposerImeChipInput, ComposerImeBridgeAction> =
  bindTypedChips('remote_window_docks.composer_ime.chips', 'composer_ime_facts', 'composer_ime_action', [
    chip('classify_composer_ime', 'composer_ime_facts', 'classified_composer_ime', 'Pure',
      (_t: readonly ComposerImeRow[], input: ComposerImeChipInput) => ({ editable: !input.readOnly, harmony: input.hasHarmonyShowBridge })),
    chip('decide_composer_ime', 'classified_composer_ime', 'composer_ime_action', 'Pure',
      (table: readonly ComposerImeRow[], f: { readonly editable: boolean; readonly harmony: boolean }): ComposerImeBridgeAction =>
        l0TableDecide(table, { editable: f.editable, harmony: f.harmony }).action),
  ]);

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
  if (!text) return 'empty';
  if (/^[\r\n]+$/.test(text)) return 'enter-only';
  if (/[\r\n]+$/.test(text)) return 'text-with-trailing-enter';
  return 'plain-text';
}

export const decideHarmonyImeRoute = (
  input: HarmonyImeRouteInput,
  table: readonly HarmonyImeRouteRow[] = HARMONY_IME_ROUTE_TABLE,
): HarmonyImeRouteAction =>
  l0TableDecide(table, {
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
  l0TableDecide(table, {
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

export const REMOTE_WINDOW_DRAFT_ACK_CHIPS: CompositeChip<readonly RemoteWindowDraftAckRow[], RemoteWindowDraftAckInput, RemoteWindowDraftAckOutput> =
  bindTypedChips('remote_window_docks.draft_ack.chips', 'draft_ack_facts', 'draft_ack_settlement', [
    chip('classify_draft_ack', 'draft_ack_facts', 'classified_draft_ack', 'Pure',
      (_t: readonly RemoteWindowDraftAckRow[], input: RemoteWindowDraftAckInput) => {
        const { pending } = input;
        const sequenceMatched = Boolean(pending && input.ackSequence && input.ackSequence === pending.sequence);
        const workspaceTargetMatched = !input.workspace || (input.ackStreamId === input.activeStreamId && input.ackTargetId === pending?.targetId);
        return {
          matchesPendingAck: Boolean(pending && sequenceMatched && workspaceTargetMatched),
          currentDraftMatchesPending: Boolean(pending && input.currentDraftText === pending.text),
          needsTrailingAutoEnter: Boolean(pending && !pending.text.endsWith('\r') && !pending.text.endsWith('\n')),
        };
      }),
    chip('decide_draft_ack', 'classified_draft_ack', 'draft_ack_settlement', 'Pure',
      (table: readonly RemoteWindowDraftAckRow[], f: { matchesPendingAck: boolean; currentDraftMatchesPending: boolean; needsTrailingAutoEnter: boolean }): RemoteWindowDraftAckOutput => {
        const row = l0TableDecide(table, {
          matchesPendingAck: f.matchesPendingAck,
          currentDraftMatchesPending: f.currentDraftMatchesPending,
          needsTrailingAutoEnter: f.needsTrailingAutoEnter,
        });
        return { action: row.action, shouldClearDraft: row.shouldClearDraft, shouldScheduleAutoEnter: row.shouldScheduleAutoEnter };
      }),
  ]);

export const decideRemoteWindowDraftAckSettle = (
  input: RemoteWindowDraftAckInput,
  table: readonly RemoteWindowDraftAckRow[] = REMOTE_WINDOW_DRAFT_ACK_TABLE,
): RemoteWindowDraftAckOutput => REMOTE_WINDOW_DRAFT_ACK_CHIPS.run(table, input);

export type RemoteWindowDockOcclusionMode = 'zero-landscape-floating' | 'pc-keyboard-measured-dominant' | 'pc-keyboard-fallback-dominant' | 'base-dock-occlusion';
export interface RemoteWindowDockOcclusionRow {
  readonly landscapeFloating: boolean;
  readonly pcKeyboardOpen: boolean | undefined;
  readonly hasMeasuredPcHeight: boolean | undefined;
  readonly mode: RemoteWindowDockOcclusionMode;
}

// @table:decisions module=remote_window_bottom_docks_policy object=RemoteWindowBottomDockOcclusionPlan
export const REMOTE_WINDOW_DOCK_OCCLUSION_TABLE: readonly RemoteWindowDockOcclusionRow[] = Object.freeze([
  { landscapeFloating: true, pcKeyboardOpen: undefined, hasMeasuredPcHeight: undefined, mode: 'zero-landscape-floating' },
  { landscapeFloating: false, pcKeyboardOpen: true, hasMeasuredPcHeight: true, mode: 'pc-keyboard-measured-dominant' },
  { landscapeFloating: false, pcKeyboardOpen: true, hasMeasuredPcHeight: false, mode: 'pc-keyboard-fallback-dominant' },
  { landscapeFloating: false, pcKeyboardOpen: false, hasMeasuredPcHeight: undefined, mode: 'base-dock-occlusion' },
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
  readonly pcMeasuredHeightPx: number;
}

export interface RemoteWindowDockOcclusionOutput { readonly mode: RemoteWindowDockOcclusionMode; readonly occlusionPx: number; }

export const REMOTE_WINDOW_DOCK_OCCLUSION_CHIPS: CompositeChip<RemoteWindowDockOcclusionColdPolicy, RemoteWindowDockOcclusionInput, RemoteWindowDockOcclusionOutput> =
  bindTypedChips('remote_window_docks.occlusion.chips', 'dock_occlusion_facts', 'dock_occlusion_plan', [
    chip('classify_dock_occlusion', 'dock_occlusion_facts', 'classified_dock_occlusion', 'Pure',
      (_c: RemoteWindowDockOcclusionColdPolicy, input: RemoteWindowDockOcclusionInput) => ({
        landscapeFloating: input.landscapeFloating,
        pcKeyboardOpen: input.pcKeyboardOpen,
        hasMeasuredPcHeight: input.pcMeasuredHeightPx > 0,
        baseOcclusionPx: Math.max(0, input.baseOcclusionPx),
        ceilPcHeightPx: input.pcMeasuredHeightPx > 0 ? Math.ceil(input.pcMeasuredHeightPx) : 0,
      })),
    chip('decide_dock_occlusion', 'classified_dock_occlusion', 'dock_occlusion_plan', 'Pure',
      (cold: RemoteWindowDockOcclusionColdPolicy, f: { landscapeFloating: boolean; pcKeyboardOpen: boolean; hasMeasuredPcHeight: boolean; baseOcclusionPx: number; ceilPcHeightPx: number }): RemoteWindowDockOcclusionOutput => {
        const row = l0TableDecide(cold.rules, {
          landscapeFloating: f.landscapeFloating,
          pcKeyboardOpen: f.pcKeyboardOpen,
          hasMeasuredPcHeight: f.hasMeasuredPcHeight,
        });
        const occlusionPx = row.mode === 'zero-landscape-floating' ? 0
          : row.mode === 'pc-keyboard-measured-dominant' ? Math.max(f.baseOcclusionPx, f.ceilPcHeightPx)
          : row.mode === 'pc-keyboard-fallback-dominant' ? Math.max(f.baseOcclusionPx, cold.fallbackPcHeightPx)
          : f.baseOcclusionPx;
        return { mode: row.mode, occlusionPx };
      }),
  ]);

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

export const REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS: CompositeChip<RemoteWindowPcKeyDispatchColdPolicy, RemoteWindowPcKeyDispatchInput, RemoteWindowPcKeyDispatchOutput> =
  bindTypedChips('remote_window_docks.pc_key_dispatch.chips', 'pc_key_facts', 'pc_key_plan', [
    chip('classify_pc_key_dispatch', 'pc_key_facts', 'classified_pc_key', 'Pure',
      (cold: RemoteWindowPcKeyDispatchColdPolicy, input: RemoteWindowPcKeyDispatchInput) => {
        const ex = input.explicitMods;
        const hasAnySticky = input.stickyMods.ctrl || input.stickyMods.shift || input.stickyMods.alt || input.stickyMods.meta;
        return {
          suppressedBySwipe: input.elapsedSinceSwipeMs >= 0 && input.elapsedSinceSwipeMs < cold.swipeSuppressWindowMs,
          canSendInput: input.canSendInput,
          shouldClearStickyMods: !ex && !input.pcComboMode && hasAnySticky,
          ctrlKey: ex ? Boolean(ex.ctrl) : input.stickyMods.ctrl,
          shiftKey: ex ? Boolean(ex.shift) : input.stickyMods.shift,
          altKey: ex ? Boolean(ex.alt) : input.stickyMods.alt,
          metaKey: ex ? Boolean(ex.meta) : input.stickyMods.meta,
        };
      }),
    chip('decide_pc_key_dispatch', 'classified_pc_key', 'pc_key_plan', 'Pure',
      (cold: RemoteWindowPcKeyDispatchColdPolicy, f: { suppressedBySwipe: boolean; canSendInput: boolean; shouldClearStickyMods: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }): RemoteWindowPcKeyDispatchOutput => {
        const row = l0TableDecide(cold.rules, {
          suppressedBySwipe: f.suppressedBySwipe,
          canSendInput: f.canSendInput,
          shouldClearStickyMods: f.shouldClearStickyMods,
        });
        return {
          action: row.action,
          ctrlKey: f.ctrlKey, shiftKey: f.shiftKey, altKey: f.altKey, metaKey: f.metaKey,
          shouldDispatch: row.action === 'dispatch-and-clear-sticky-mods' || row.action === 'dispatch-keep-mods',
          resetStickyMods: row.action === 'dispatch-and-clear-sticky-mods',
        };
      }),
  ]);

export const decideRemoteWindowPcKeyDispatch = (
  input: RemoteWindowPcKeyDispatchInput,
  policy: RemoteWindowPcKeyDispatchColdPolicy = DEFAULT_REMOTE_WINDOW_PC_KEY_DISPATCH_POLICY,
): RemoteWindowPcKeyDispatchOutput => REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS.run(policy, input);
