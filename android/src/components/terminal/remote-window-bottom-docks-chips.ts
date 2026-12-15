import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// PC Virtual Keyboard Declarative Layout & Shortcut Tables
// ---------------------------------------------------------------------------

export const PC_VIEWS = ['shortcuts', 'main', 'fn'] as const;
export type PcKeyboardView = (typeof PC_VIEWS)[number];

// @table:ui object=PcVirtualKeyboard kind=pc_modifier_label_ui module=RemoteWindowBottomDocks
export const PC_MODIFIER_LABEL_UI_TABLE = {
  ctrl: { mac: 'Ctrl', win: 'Ctrl' },
  shift: { mac: 'Shift', win: 'Shift' },
  alt: { mac: 'Alt', win: 'Alt' },
  meta: { mac: '⌘', win: 'Win' },
} as const;

export function resolvePcModifierLabel(
  mod: keyof typeof PC_MODIFIER_LABEL_UI_TABLE,
  isMacHost: boolean,
): string {
  return isMacHost
    ? PC_MODIFIER_LABEL_UI_TABLE[mod].mac
    : PC_MODIFIER_LABEL_UI_TABLE[mod].win;
}

export const PC_KEYBOARD_LAYOUT_TABLE = {
  symbolRow: [
    ['-', '-', 'Minus'],
    ['=', '=', 'Equal'],
    ['[', '[', 'BracketLeft'],
    [']', ']', 'BracketRight'],
    ['\\', '\\', 'Backslash'],
    [';', ';', 'Semicolon'],
    ["'", "'", 'Quote'],
    [',', ',', 'Comma'],
    ['.', '.', 'Period'],
    ['/', '/', 'Slash'],
  ] as ReadonlyArray<readonly [string, string, string]>,
  digitRow: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const,
  qRow: ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'] as const,
  aRow: ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'] as const,
  zRow: ['Z', 'X', 'C', 'V', 'B', 'N', 'M'] as const,
  fnRows: [
    [
      ['Esc', 'Escape', 'Escape'],
      ['Tab', 'Tab', 'Tab'],
      ['~ `', '`', 'Backquote'],
      ['PrtScr', 'PrintScreen', 'PrintScreen'],
      ['ScrLK', 'ScrollLock', 'ScrollLock'],
      ['Pause', 'Pause', 'Pause'],
    ],
    [
      ['F1', 'F1', 'F1'],
      ['F2', 'F2', 'F2'],
      ['F3', 'F3', 'F3'],
      ['Ins', 'Insert', 'Insert'],
      ['Home', 'Home', 'Home'],
      ['PgUp', 'PageUp', 'PageUp'],
    ],
    [
      ['F4', 'F4', 'F4'],
      ['F5', 'F5', 'F5'],
      ['F6', 'F6', 'F6'],
      ['Del', 'Delete', 'Delete'],
      ['End', 'End', 'End'],
      ['PgDn', 'PageDown', 'PageDown'],
    ],
    [
      ['F7', 'F7', 'F7'],
      ['F8', 'F8', 'F8'],
      ['F9', 'F9', 'F9'],
      ['Caps', 'CapsLock', 'CapsLock'],
      ['▲', 'ArrowUp', 'ArrowUp'],
    ],
    [
      ['F10', 'F10', 'F10'],
      ['F11', 'F11', 'F11'],
      ['F12', 'F12', 'F12'],
      ['◀', 'ArrowLeft', 'ArrowLeft'],
      ['▼', 'ArrowDown', 'ArrowDown'],
      ['▶', 'ArrowRight', 'ArrowRight'],
    ],
  ] as ReadonlyArray<ReadonlyArray<readonly [string, string, string]>>,
} as const;

export interface PcKeyboardModifiers {
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
}

export interface PcShortcutCard {
  readonly top: string;
  readonly bottom: string;
  readonly key: string;
  readonly code: string;
  readonly mods: PcKeyboardModifiers;
}

export function buildPcShortcutCards(isMacHost: boolean): PcShortcutCard[] {
  const modLabel = isMacHost ? '⌘' : 'Ctrl';
  const primaryMod: PcKeyboardModifiers = isMacHost ? { meta: true } : { ctrl: true };
  return [
    { top: `${modLabel}+C`, bottom: '复制', key: 'c', code: 'KeyC', mods: primaryMod },
    { top: `${modLabel}+V`, bottom: '粘贴', key: 'v', code: 'KeyV', mods: primaryMod },
    {
      top: isMacHost ? '⌘+Tab' : 'Alt+Tab',
      bottom: '切换应用',
      key: 'Tab',
      code: 'Tab',
      mods: isMacHost ? { meta: true } : { alt: true },
    },
    { top: `${modLabel}+A`, bottom: '全选', key: 'a', code: 'KeyA', mods: primaryMod },
    { top: `${modLabel}+Z`, bottom: '撤销', key: 'z', code: 'KeyZ', mods: primaryMod },
    { top: `${modLabel}+X`, bottom: '剪切', key: 'x', code: 'KeyX', mods: primaryMod },
    { top: `${modLabel}+S`, bottom: '保存', key: 's', code: 'KeyS', mods: primaryMod },
    {
      top: isMacHost ? '⌘+W' : 'Alt+F4',
      bottom: '关闭窗口',
      key: isMacHost ? 'w' : 'F4',
      code: isMacHost ? 'KeyW' : 'F4',
      mods: isMacHost ? { meta: true } : { alt: true },
    },
    {
      top: isMacHost ? '⌘+H' : 'Win+D',
      bottom: '桌面/隐藏',
      key: isMacHost ? 'h' : 'd',
      code: isMacHost ? 'KeyH' : 'KeyD',
      mods: { meta: true },
    },
    {
      top: isMacHost ? '⌘+Space' : 'Win',
      bottom: isMacHost ? '聚焦搜索' : '开始菜单',
      key: isMacHost ? ' ' : 'Meta',
      code: isMacHost ? 'Space' : 'MetaLeft',
      mods: isMacHost ? { meta: true } : {},
    },
    { top: 'Esc', bottom: '退出', key: 'Escape', code: 'Escape', mods: {} },
    { top: 'Tab', bottom: '制表符', key: 'Tab', code: 'Tab', mods: {} },
  ];
}

export function stepPcKeyboardView(current: PcKeyboardView, delta: -1 | 1): PcKeyboardView {
  const idx = PC_VIEWS.indexOf(current);
  return PC_VIEWS[(idx + delta + PC_VIEWS.length) % PC_VIEWS.length]!;
}

// ---------------------------------------------------------------------------
// 1. Composer IME Focus Bridge (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type ComposerImeBridgeAction = 'none' | 'arkweb' | 'capacitor';

type ComposerImeRow = {
  readonly editable: boolean;
  readonly harmony: boolean | undefined;
  readonly action: ComposerImeBridgeAction;
};

// @table:decisions module=remote_window_composer object=RemoteWindowComposer
export const COMPOSER_IME_DECISION_TABLE: readonly ComposerImeRow[] = [
  { editable: false, harmony: undefined, action: 'none' },
  { editable: true, harmony: true, action: 'arkweb' },
  { editable: true, harmony: false, action: 'capacitor' },
];

export interface ComposerImeChipInput {
  readonly readOnly: boolean;
  readonly hasHarmonyShowBridge: boolean;
}

export const REMOTE_WINDOW_COMPOSER_IME_CHIPS: CompositeChip<
  undefined,
  ComposerImeChipInput,
  ComposerImeBridgeAction
> = bindTypedChips(
  'remote_window.composer_ime.chips',
  'composer_focus_context',
  'composer_ime_bridge_action',
  [
    chip<
      undefined,
      ComposerImeChipInput,
      { readonly editable: boolean; readonly harmony: boolean }
    >(
      'inspect_composer_editability_and_bridge',
      'composer_focus_context',
      'normalized_composer_ime_facts',
      'Pure',
      (_ctx, input) => ({
        editable: !input.readOnly,
        harmony: input.hasHarmonyShowBridge,
      }),
    ),
    chip<
      undefined,
      { readonly editable: boolean; readonly harmony: boolean },
      ComposerImeBridgeAction
    >(
      'decide_composer_ime_bridge',
      'normalized_composer_ime_facts',
      'composer_ime_bridge_action',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          COMPOSER_IME_DECISION_TABLE,
          (row) =>
            row.editable === facts.editable
            && (row.harmony === undefined || row.harmony === facts.harmony),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Standalone Draft Input ACK Settlement (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowDraftAckAction =
  | 'ignore-unmatched-ack'
  | 'clear-draft-and-schedule-auto-enter'
  | 'clear-draft-only'
  | 'schedule-auto-enter-keep-edited-draft'
  | 'settle-only-keep-edited-draft';

type RemoteWindowDraftAckRow = {
  readonly matchesPendingAck: boolean;
  readonly currentDraftMatchesPending: boolean | undefined;
  readonly needsTrailingAutoEnter: boolean | undefined;
  readonly action: RemoteWindowDraftAckAction;
  readonly shouldClearDraft: boolean;
  readonly shouldScheduleAutoEnter: boolean;
};

// @table:decisions module=remote_window_bottom_docks_chips object=RemoteWindowDraftAckSettlement
export const REMOTE_WINDOW_DRAFT_ACK_TABLE: readonly RemoteWindowDraftAckRow[] = [
  {
    matchesPendingAck: false,
    currentDraftMatchesPending: undefined,
    needsTrailingAutoEnter: undefined,
    action: 'ignore-unmatched-ack',
    shouldClearDraft: false,
    shouldScheduleAutoEnter: false,
  },
  {
    matchesPendingAck: true,
    currentDraftMatchesPending: true,
    needsTrailingAutoEnter: true,
    action: 'clear-draft-and-schedule-auto-enter',
    shouldClearDraft: true,
    shouldScheduleAutoEnter: true,
  },
  {
    matchesPendingAck: true,
    currentDraftMatchesPending: true,
    needsTrailingAutoEnter: false,
    action: 'clear-draft-only',
    shouldClearDraft: true,
    shouldScheduleAutoEnter: false,
  },
  {
    matchesPendingAck: true,
    currentDraftMatchesPending: false,
    needsTrailingAutoEnter: true,
    action: 'schedule-auto-enter-keep-edited-draft',
    shouldClearDraft: false,
    shouldScheduleAutoEnter: true,
  },
  {
    matchesPendingAck: true,
    currentDraftMatchesPending: false,
    needsTrailingAutoEnter: false,
    action: 'settle-only-keep-edited-draft',
    shouldClearDraft: false,
    shouldScheduleAutoEnter: false,
  },
];

export interface RemoteWindowDraftAckInput {
  readonly pending: {
    readonly text: string;
    readonly sequence: string;
    readonly targetId: string;
  } | null;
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

export const REMOTE_WINDOW_DRAFT_ACK_SETTLE_CHIPS: CompositeChip<
  undefined,
  RemoteWindowDraftAckInput,
  RemoteWindowDraftAckOutput
> = bindTypedChips(
  'remote_window.draft_ack_settle.chips',
  'draft_input_ack_signal',
  'draft_input_ack_settlement',
  [
    chip<
      undefined,
      RemoteWindowDraftAckInput,
      {
        readonly matchesPendingAck: boolean;
        readonly currentDraftMatchesPending: boolean;
        readonly needsTrailingAutoEnter: boolean;
      }
    >(
      'correlate_pending_draft_ack',
      'draft_input_ack_signal',
      'correlated_draft_ack_facts',
      'Pure',
      (_ctx, input) => {
        const { pending } = input;
        const sequenceMatched = Boolean(
          pending
          && input.ackSequence
          && input.ackSequence === pending.sequence,
        );
        const workspaceTargetMatched =
          !input.workspace
          || (
            input.ackStreamId === input.activeStreamId
            && input.ackTargetId === pending?.targetId
          );
        const matchesPendingAck = Boolean(pending && sequenceMatched && workspaceTargetMatched);
        return {
          matchesPendingAck,
          currentDraftMatchesPending: Boolean(
            pending && input.currentDraftText === pending.text,
          ),
          needsTrailingAutoEnter: Boolean(
            pending && !pending.text.endsWith('\r') && !pending.text.endsWith('\n'),
          ),
        };
      },
    ),
    chip<
      undefined,
      {
        readonly matchesPendingAck: boolean;
        readonly currentDraftMatchesPending: boolean;
        readonly needsTrailingAutoEnter: boolean;
      },
      RemoteWindowDraftAckOutput
    >(
      'decide_draft_ack_settlement',
      'correlated_draft_ack_facts',
      'draft_input_ack_settlement',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          REMOTE_WINDOW_DRAFT_ACK_TABLE,
          (candidate) =>
            candidate.matchesPendingAck === facts.matchesPendingAck
            && (
              candidate.currentDraftMatchesPending === undefined
              || candidate.currentDraftMatchesPending === facts.currentDraftMatchesPending
            )
            && (
              candidate.needsTrailingAutoEnter === undefined
              || candidate.needsTrailingAutoEnter === facts.needsTrailingAutoEnter
            ),
        );
        return {
          action: row.action,
          shouldClearDraft: row.shouldClearDraft,
          shouldScheduleAutoEnter: row.shouldScheduleAutoEnter,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Bottom Dock Occlusion Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowDockOcclusionMode =
  | 'zero-landscape-floating'
  | 'pc-keyboard-measured-dominant'
  | 'pc-keyboard-fallback-dominant'
  | 'base-dock-occlusion';

type RemoteWindowDockOcclusionRow = {
  readonly landscapeFloating: boolean;
  readonly pcKeyboardOpen: boolean | undefined;
  readonly hasMeasuredPcHeight: boolean | undefined;
  readonly mode: RemoteWindowDockOcclusionMode;
};

// @table:decisions module=remote_window_bottom_docks_chips object=RemoteWindowBottomDockOcclusionPlan
export const REMOTE_WINDOW_DOCK_OCCLUSION_TABLE: readonly RemoteWindowDockOcclusionRow[] = [
  {
    landscapeFloating: true,
    pcKeyboardOpen: undefined,
    hasMeasuredPcHeight: undefined,
    mode: 'zero-landscape-floating',
  },
  {
    landscapeFloating: false,
    pcKeyboardOpen: true,
    hasMeasuredPcHeight: true,
    mode: 'pc-keyboard-measured-dominant',
  },
  {
    landscapeFloating: false,
    pcKeyboardOpen: true,
    hasMeasuredPcHeight: false,
    mode: 'pc-keyboard-fallback-dominant',
  },
  {
    landscapeFloating: false,
    pcKeyboardOpen: false,
    hasMeasuredPcHeight: undefined,
    mode: 'base-dock-occlusion',
  },
];

export interface RemoteWindowDockOcclusionInput {
  readonly landscapeFloating: boolean;
  readonly baseOcclusionPx: number;
  readonly pcKeyboardOpen: boolean;
  readonly pcMeasuredHeightPx: number;
}

export interface RemoteWindowDockOcclusionOutput {
  readonly mode: RemoteWindowDockOcclusionMode;
  readonly occlusionPx: number;
}

export const REMOTE_WINDOW_DOCK_OCCLUSION_PLAN_CHIPS: CompositeChip<
  undefined,
  RemoteWindowDockOcclusionInput,
  RemoteWindowDockOcclusionOutput
> = bindTypedChips(
  'remote_window.dock_occlusion_plan.chips',
  'bottom_dock_occlusion_measurements',
  'bottom_dock_occlusion_plan',
  [
    chip<
      undefined,
      RemoteWindowDockOcclusionInput,
      {
        readonly landscapeFloating: boolean;
        readonly pcKeyboardOpen: boolean;
        readonly hasMeasuredPcHeight: boolean;
        readonly baseOcclusionPx: number;
        readonly ceilPcHeightPx: number;
      }
    >(
      'normalize_dock_and_pc_keyboard_heights',
      'bottom_dock_occlusion_measurements',
      'normalized_dock_occlusion_facts',
      'Pure',
      (_ctx, input) => ({
        landscapeFloating: input.landscapeFloating,
        pcKeyboardOpen: input.pcKeyboardOpen,
        hasMeasuredPcHeight: input.pcMeasuredHeightPx > 0,
        baseOcclusionPx: Math.max(0, input.baseOcclusionPx),
        ceilPcHeightPx: input.pcMeasuredHeightPx > 0 ? Math.ceil(input.pcMeasuredHeightPx) : 0,
      }),
    ),
    chip<
      undefined,
      {
        readonly landscapeFloating: boolean;
        readonly pcKeyboardOpen: boolean;
        readonly hasMeasuredPcHeight: boolean;
        readonly baseOcclusionPx: number;
        readonly ceilPcHeightPx: number;
      },
      RemoteWindowDockOcclusionOutput
    >(
      'decide_bottom_dock_occlusion',
      'normalized_dock_occlusion_facts',
      'bottom_dock_occlusion_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          REMOTE_WINDOW_DOCK_OCCLUSION_TABLE,
          (candidate) =>
            candidate.landscapeFloating === facts.landscapeFloating
            && (
              candidate.pcKeyboardOpen === undefined
              || candidate.pcKeyboardOpen === facts.pcKeyboardOpen
            )
            && (
              candidate.hasMeasuredPcHeight === undefined
              || candidate.hasMeasuredPcHeight === facts.hasMeasuredPcHeight
            ),
        );
        const occlusionPx =
          row.mode === 'zero-landscape-floating'
            ? 0
            : row.mode === 'pc-keyboard-measured-dominant'
              ? Math.max(facts.baseOcclusionPx, facts.ceilPcHeightPx)
              : row.mode === 'pc-keyboard-fallback-dominant'
                ? Math.max(facts.baseOcclusionPx, 280)
                : facts.baseOcclusionPx;
        return { mode: row.mode, occlusionPx };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. PC Virtual Key Dispatch Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteWindowPcKeyDispatchAction =
  | 'suppress-recent-swipe'
  | 'drop-unready-channel'
  | 'dispatch-and-clear-sticky-mods'
  | 'dispatch-keep-mods';

type RemoteWindowPcKeyDispatchRow = {
  readonly suppressedBySwipe: boolean;
  readonly canSendInput: boolean | undefined;
  readonly shouldClearStickyMods: boolean | undefined;
  readonly action: RemoteWindowPcKeyDispatchAction;
};

// @table:decisions module=remote_window_bottom_docks_chips object=RemoteWindowPcKeyDispatchPolicy
export const REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE: readonly RemoteWindowPcKeyDispatchRow[] = [
  {
    suppressedBySwipe: true,
    canSendInput: undefined,
    shouldClearStickyMods: undefined,
    action: 'suppress-recent-swipe',
  },
  {
    suppressedBySwipe: false,
    canSendInput: false,
    shouldClearStickyMods: undefined,
    action: 'drop-unready-channel',
  },
  {
    suppressedBySwipe: false,
    canSendInput: true,
    shouldClearStickyMods: true,
    action: 'dispatch-and-clear-sticky-mods',
  },
  {
    suppressedBySwipe: false,
    canSendInput: true,
    shouldClearStickyMods: false,
    action: 'dispatch-keep-mods',
  },
];

export interface RemoteWindowPcKeyDispatchInput {
  readonly canSendInput: boolean;
  readonly elapsedSinceSwipeMs: number;
  readonly explicitMods?: PcKeyboardModifiers;
  readonly stickyMods: {
    readonly ctrl: boolean;
    readonly shift: boolean;
    readonly alt: boolean;
    readonly meta: boolean;
  };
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

export const REMOTE_WINDOW_PC_KEY_DISPATCH_CHIPS: CompositeChip<
  undefined,
  RemoteWindowPcKeyDispatchInput,
  RemoteWindowPcKeyDispatchOutput
> = bindTypedChips(
  'remote_window.pc_key_dispatch.chips',
  'pc_virtual_key_press',
  'pc_virtual_key_dispatch_plan',
  [
    chip<
      undefined,
      RemoteWindowPcKeyDispatchInput,
      {
        readonly suppressedBySwipe: boolean;
        readonly canSendInput: boolean;
        readonly shouldClearStickyMods: boolean;
        readonly ctrlKey: boolean;
        readonly shiftKey: boolean;
        readonly altKey: boolean;
        readonly metaKey: boolean;
      }
    >(
      'resolve_pc_key_modifiers_and_guards',
      'pc_virtual_key_press',
      'resolved_pc_key_facts',
      'Pure',
      (_ctx, input) => {
        const explicit = input.explicitMods;
        const hasAnySticky =
          input.stickyMods.ctrl
          || input.stickyMods.shift
          || input.stickyMods.alt
          || input.stickyMods.meta;
        return {
          suppressedBySwipe: input.elapsedSinceSwipeMs >= 0 && input.elapsedSinceSwipeMs < 260,
          canSendInput: input.canSendInput,
          shouldClearStickyMods: !explicit && !input.pcComboMode && hasAnySticky,
          ctrlKey: explicit ? Boolean(explicit.ctrl) : input.stickyMods.ctrl,
          shiftKey: explicit ? Boolean(explicit.shift) : input.stickyMods.shift,
          altKey: explicit ? Boolean(explicit.alt) : input.stickyMods.alt,
          metaKey: explicit ? Boolean(explicit.meta) : input.stickyMods.meta,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly suppressedBySwipe: boolean;
        readonly canSendInput: boolean;
        readonly shouldClearStickyMods: boolean;
        readonly ctrlKey: boolean;
        readonly shiftKey: boolean;
        readonly altKey: boolean;
        readonly metaKey: boolean;
      },
      RemoteWindowPcKeyDispatchOutput
    >(
      'decide_pc_key_dispatch_action',
      'resolved_pc_key_facts',
      'pc_virtual_key_dispatch_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          REMOTE_WINDOW_PC_KEY_DISPATCH_TABLE,
          (candidate) =>
            candidate.suppressedBySwipe === facts.suppressedBySwipe
            && (
              candidate.canSendInput === undefined
              || candidate.canSendInput === facts.canSendInput
            )
            && (
              candidate.shouldClearStickyMods === undefined
              || candidate.shouldClearStickyMods === facts.shouldClearStickyMods
            ),
        );
        return {
          action: row.action,
          ctrlKey: facts.ctrlKey,
          shiftKey: facts.shiftKey,
          altKey: facts.altKey,
          metaKey: facts.metaKey,
          shouldDispatch:
            row.action === 'dispatch-and-clear-sticky-mods'
            || row.action === 'dispatch-keep-mods',
          resetStickyMods: row.action === 'dispatch-and-clear-sticky-mods',
        };
      },
    ),
  ],
);
