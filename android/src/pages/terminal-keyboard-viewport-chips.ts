import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Terminal Keyboard Viewport Shell Height & Stable-Reference Sync Policy
//    Chip Spec §2.1 Cold Slot = readonly TerminalKeyboardShellHeightRow[]
// ---------------------------------------------------------------------------

export type TerminalKeyboardShellHeightSource =
  | 'stable-pre-ime'
  | 'current-layout';

export interface TerminalKeyboardShellHeightRow {
  readonly isAndroid: boolean;
  readonly hasImeActivity: boolean | undefined;
  readonly keyboardViewportAlreadyResized: boolean | undefined;
  readonly hasPositiveRawHeight: boolean | undefined;
  readonly keepPreImeHeight: boolean;
  readonly heightSource: TerminalKeyboardShellHeightSource;
  readonly syncStableHeight: boolean;
}

// @table:decisions module=terminal_keyboard_viewport_chips object=TerminalKeyboardShellHeightPolicy
export const TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE: readonly TerminalKeyboardShellHeightRow[] =
  Object.freeze([
    {
      isAndroid: false,
      hasImeActivity: undefined,
      keyboardViewportAlreadyResized: undefined,
      hasPositiveRawHeight: undefined,
      keepPreImeHeight: false,
      heightSource: 'current-layout',
      syncStableHeight: true,
    },
    {
      isAndroid: true,
      hasImeActivity: true,
      keyboardViewportAlreadyResized: false,
      hasPositiveRawHeight: undefined,
      keepPreImeHeight: true,
      heightSource: 'stable-pre-ime',
      syncStableHeight: false,
    },
    {
      isAndroid: true,
      hasImeActivity: true,
      keyboardViewportAlreadyResized: true,
      hasPositiveRawHeight: undefined,
      keepPreImeHeight: true,
      heightSource: 'current-layout',
      syncStableHeight: false,
    },
    {
      isAndroid: true,
      hasImeActivity: false,
      keyboardViewportAlreadyResized: undefined,
      hasPositiveRawHeight: true,
      keepPreImeHeight: false,
      heightSource: 'current-layout',
      syncStableHeight: true,
    },
    {
      isAndroid: true,
      hasImeActivity: false,
      keyboardViewportAlreadyResized: undefined,
      hasPositiveRawHeight: false,
      keepPreImeHeight: false,
      heightSource: 'current-layout',
      syncStableHeight: false,
    },
  ]);

export interface TerminalKeyboardShellHeightHotInput {
  readonly isAndroid: boolean;
  readonly terminalKeyboardRequested: boolean;
  readonly keyboardInset: number;
  readonly keyboardViewportAlreadyResized: boolean;
  readonly rawShellHeight: number;
  readonly stableLayoutViewportHeight: number;
  readonly currentLayoutViewportHeight: number;
}

interface ClassifiedKeyboardShellHeightFacts {
  readonly isAndroid: boolean;
  readonly hasImeActivity: boolean;
  readonly keyboardViewportAlreadyResized: boolean;
  readonly hasPositiveRawHeight: boolean;
  readonly rawShellHeight: number;
  readonly stableLayoutViewportHeight: number;
  readonly currentLayoutViewportHeight: number;
}

export interface TerminalKeyboardShellHeightOutput {
  readonly keepPreImeHeight: boolean;
  readonly heightSource: TerminalKeyboardShellHeightSource;
  readonly shellHeight: number;
  readonly syncStableHeight: boolean;
}

export const TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS: CompositeChip<
  readonly TerminalKeyboardShellHeightRow[],
  TerminalKeyboardShellHeightHotInput,
  TerminalKeyboardShellHeightOutput
> = bindTypedChips(
  'terminal_keyboard_viewport.shell_height.chips',
  'terminal_keyboard_shell_height_facts',
  'terminal_keyboard_shell_height_plan',
  [
    chip<
      readonly TerminalKeyboardShellHeightRow[],
      TerminalKeyboardShellHeightHotInput,
      ClassifiedKeyboardShellHeightFacts
    >(
      'classify_terminal_keyboard_shell_height_facts',
      'terminal_keyboard_shell_height_facts',
      'classified_terminal_keyboard_shell_height_facts',
      'Pure',
      (_table, input) => ({
        isAndroid: input.isAndroid,
        hasImeActivity:
          input.terminalKeyboardRequested || input.keyboardInset > 0,
        keyboardViewportAlreadyResized: input.keyboardViewportAlreadyResized,
        hasPositiveRawHeight: input.rawShellHeight > 0,
        rawShellHeight: input.rawShellHeight,
        stableLayoutViewportHeight: input.stableLayoutViewportHeight,
        currentLayoutViewportHeight: input.currentLayoutViewportHeight,
      }),
    ),
    chip<
      readonly TerminalKeyboardShellHeightRow[],
      ClassifiedKeyboardShellHeightFacts,
      TerminalKeyboardShellHeightOutput
    >(
      'decide_terminal_keyboard_shell_height',
      'classified_terminal_keyboard_shell_height_facts',
      'terminal_keyboard_shell_height_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isAndroid === facts.isAndroid
            && (
              candidate.hasImeActivity === undefined
              || candidate.hasImeActivity === facts.hasImeActivity
            )
            && (
              candidate.keyboardViewportAlreadyResized === undefined
              || candidate.keyboardViewportAlreadyResized
                === facts.keyboardViewportAlreadyResized
            )
            && (
              candidate.hasPositiveRawHeight === undefined
              || candidate.hasPositiveRawHeight === facts.hasPositiveRawHeight
            ),
        );
        return {
          keepPreImeHeight: row.keepPreImeHeight,
          heightSource: row.heightSource,
          shellHeight:
            row.heightSource === 'stable-pre-ime'
              ? Math.max(
                  facts.rawShellHeight,
                  facts.stableLayoutViewportHeight,
                )
              : Math.max(
                  facts.rawShellHeight,
                  facts.currentLayoutViewportHeight,
                ),
          syncStableHeight: row.syncStableHeight,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Terminal Keyboard Toggle Action Policy
//    Chip Spec §2.1 Cold Slot = readonly TerminalKeyboardToggleRow[]
// ---------------------------------------------------------------------------

export type TerminalKeyboardToggleAction =
  | 'hide-android-ime'
  | 'show-android-ime'
  | 'hide-native-keyboard'
  | 'show-native-keyboard';

export interface TerminalKeyboardToggleRow {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean | undefined;
  readonly nonAndroidKeyboardActive: boolean | undefined;
  readonly action: TerminalKeyboardToggleAction;
  readonly nextRequested: boolean;
}

// @table:decisions module=terminal_keyboard_viewport_chips object=TerminalKeyboardToggleActionPolicy
export const TERMINAL_KEYBOARD_TOGGLE_TABLE: readonly TerminalKeyboardToggleRow[] =
  Object.freeze([
    {
      isAndroid: true,
      androidKeyboardVisible: true,
      nonAndroidKeyboardActive: undefined,
      action: 'hide-android-ime',
      nextRequested: false,
    },
    {
      isAndroid: true,
      androidKeyboardVisible: false,
      nonAndroidKeyboardActive: undefined,
      action: 'show-android-ime',
      nextRequested: true,
    },
    {
      isAndroid: false,
      androidKeyboardVisible: undefined,
      nonAndroidKeyboardActive: true,
      action: 'hide-native-keyboard',
      nextRequested: false,
    },
    {
      isAndroid: false,
      androidKeyboardVisible: undefined,
      nonAndroidKeyboardActive: false,
      action: 'show-native-keyboard',
      nextRequested: true,
    },
  ]);

export interface TerminalKeyboardToggleHotInput {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean;
  readonly terminalKeyboardRequested: boolean;
  readonly keyboardInset: number;
  readonly quickBarEditorFocused: boolean;
}

interface ClassifiedKeyboardToggleFacts {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean;
  readonly nonAndroidKeyboardActive: boolean;
  readonly quickBarEditorFocused: boolean;
}

export interface TerminalKeyboardToggleOutput {
  readonly action: TerminalKeyboardToggleAction;
  readonly nextRequested: boolean;
  readonly blurQuickBarFirst: boolean;
  readonly clearAndroidEditorActive: boolean;
}

export const TERMINAL_KEYBOARD_TOGGLE_CHIPS: CompositeChip<
  readonly TerminalKeyboardToggleRow[],
  TerminalKeyboardToggleHotInput,
  TerminalKeyboardToggleOutput
> = bindTypedChips(
  'terminal_keyboard_viewport.toggle_action.chips',
  'terminal_keyboard_toggle_facts',
  'terminal_keyboard_toggle_plan',
  [
    chip<
      readonly TerminalKeyboardToggleRow[],
      TerminalKeyboardToggleHotInput,
      ClassifiedKeyboardToggleFacts
    >(
      'classify_terminal_keyboard_toggle_facts',
      'terminal_keyboard_toggle_facts',
      'classified_terminal_keyboard_toggle_facts',
      'Pure',
      (_table, input) => ({
        isAndroid: input.isAndroid,
        androidKeyboardVisible: input.androidKeyboardVisible,
        nonAndroidKeyboardActive:
          input.terminalKeyboardRequested || input.keyboardInset > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      }),
    ),
    chip<
      readonly TerminalKeyboardToggleRow[],
      ClassifiedKeyboardToggleFacts,
      TerminalKeyboardToggleOutput
    >(
      'decide_terminal_keyboard_toggle_action',
      'classified_terminal_keyboard_toggle_facts',
      'terminal_keyboard_toggle_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isAndroid === facts.isAndroid
            && (
              candidate.androidKeyboardVisible === undefined
              || candidate.androidKeyboardVisible
                === facts.androidKeyboardVisible
            )
            && (
              candidate.nonAndroidKeyboardActive === undefined
              || candidate.nonAndroidKeyboardActive
                === facts.nonAndroidKeyboardActive
            ),
        );
        return {
          action: row.action,
          nextRequested: row.nextRequested,
          blurQuickBarFirst: facts.quickBarEditorFocused,
          clearAndroidEditorActive:
            facts.quickBarEditorFocused && facts.isAndroid,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Terminal IME Active-Session Input Admission Gate
//    Chip Spec §2.1 Cold Slot = readonly TerminalImeSessionEmitRow[]
// ---------------------------------------------------------------------------

export type TerminalImeSessionDropReason =
  | 'missing-active-session'
  | 'empty-input'
  | 'quick-editor-focused';

export interface TerminalImeSessionEmitRow {
  readonly hasActiveSession: boolean;
  readonly hasNonEmptyData: boolean | undefined;
  readonly quickBarEditorFocused: boolean | undefined;
  readonly shouldEmit: boolean;
  readonly dropReason: TerminalImeSessionDropReason | null;
}

// @table:decisions module=terminal_keyboard_viewport_chips object=TerminalImeSessionEmitGate
export const TERMINAL_IME_SESSION_EMIT_TABLE: readonly TerminalImeSessionEmitRow[] =
  Object.freeze([
    {
      hasActiveSession: false,
      hasNonEmptyData: undefined,
      quickBarEditorFocused: undefined,
      shouldEmit: false,
      dropReason: 'missing-active-session',
    },
    {
      hasActiveSession: true,
      hasNonEmptyData: false,
      quickBarEditorFocused: undefined,
      shouldEmit: false,
      dropReason: 'empty-input',
    },
    {
      hasActiveSession: true,
      hasNonEmptyData: true,
      quickBarEditorFocused: true,
      shouldEmit: false,
      dropReason: 'quick-editor-focused',
    },
    {
      hasActiveSession: true,
      hasNonEmptyData: true,
      quickBarEditorFocused: false,
      shouldEmit: true,
      dropReason: null,
    },
  ]);

export interface TerminalImeSessionEmitHotInput {
  readonly hasActiveSession: boolean;
  readonly payloadByteCount: number;
  readonly quickBarEditorFocused: boolean;
}

interface ClassifiedTerminalImeSessionEmitFacts {
  readonly hasActiveSession: boolean;
  readonly hasNonEmptyData: boolean;
  readonly quickBarEditorFocused: boolean;
}

export interface TerminalImeSessionEmitOutput {
  readonly shouldEmit: boolean;
  readonly dropReason: TerminalImeSessionDropReason | null;
}

export const TERMINAL_IME_SESSION_EMIT_CHIPS: CompositeChip<
  readonly TerminalImeSessionEmitRow[],
  TerminalImeSessionEmitHotInput,
  TerminalImeSessionEmitOutput
> = bindTypedChips(
  'terminal_keyboard_viewport.ime_session_emit.chips',
  'terminal_ime_session_emit_facts',
  'terminal_ime_session_emit_plan',
  [
    chip<
      readonly TerminalImeSessionEmitRow[],
      TerminalImeSessionEmitHotInput,
      ClassifiedTerminalImeSessionEmitFacts
    >(
      'classify_terminal_ime_session_emit_facts',
      'terminal_ime_session_emit_facts',
      'classified_terminal_ime_session_emit_facts',
      'Pure',
      (_table, input) => ({
        hasActiveSession: input.hasActiveSession,
        hasNonEmptyData: input.payloadByteCount > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      }),
    ),
    chip<
      readonly TerminalImeSessionEmitRow[],
      ClassifiedTerminalImeSessionEmitFacts,
      TerminalImeSessionEmitOutput
    >(
      'decide_terminal_ime_session_emit',
      'classified_terminal_ime_session_emit_facts',
      'terminal_ime_session_emit_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasActiveSession === facts.hasActiveSession
            && (
              candidate.hasNonEmptyData === undefined
              || candidate.hasNonEmptyData === facts.hasNonEmptyData
            )
            && (
              candidate.quickBarEditorFocused === undefined
              || candidate.quickBarEditorFocused === facts.quickBarEditorFocused
            ),
        );
        return {
          shouldEmit: row.shouldEmit,
          dropReason: row.dropReason,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Terminal IME Hardware/Soft Key Event Route Policy
//    Chip Spec §2.1 Cold Slot = readonly TerminalImeKeyRouteRow[]
// ---------------------------------------------------------------------------

export type TerminalImeKeyRouteAction =
  | 'ignore-key'
  | 'forward-remote-window-key'
  | 'ignore-meta-shortcut'
  | 'emit-ctrl-chord'
  | 'emit-terminal-key'
  | 'ignore-unmapped-key';

export interface TerminalImeKeyRouteRow {
  readonly sessionEligible: boolean;
  readonly hasRemoteWindowInputContext: boolean | undefined;
  readonly metaKey: boolean | undefined;
  readonly hasCtrlChord: boolean | undefined;
  readonly hasTerminalKeySequence: boolean | undefined;
  readonly action: TerminalImeKeyRouteAction;
}

// @table:decisions module=terminal_keyboard_viewport_chips object=TerminalImeKeyEventRoutePolicy
export const TERMINAL_IME_KEY_ROUTE_TABLE: readonly TerminalImeKeyRouteRow[] =
  Object.freeze([
    {
      sessionEligible: false,
      hasRemoteWindowInputContext: undefined,
      metaKey: undefined,
      hasCtrlChord: undefined,
      hasTerminalKeySequence: undefined,
      action: 'ignore-key',
    },
    {
      sessionEligible: true,
      hasRemoteWindowInputContext: true,
      metaKey: undefined,
      hasCtrlChord: undefined,
      hasTerminalKeySequence: undefined,
      action: 'forward-remote-window-key',
    },
    {
      sessionEligible: true,
      hasRemoteWindowInputContext: false,
      metaKey: true,
      hasCtrlChord: undefined,
      hasTerminalKeySequence: undefined,
      action: 'ignore-meta-shortcut',
    },
    {
      sessionEligible: true,
      hasRemoteWindowInputContext: false,
      metaKey: false,
      hasCtrlChord: true,
      hasTerminalKeySequence: undefined,
      action: 'emit-ctrl-chord',
    },
    {
      sessionEligible: true,
      hasRemoteWindowInputContext: false,
      metaKey: false,
      hasCtrlChord: false,
      hasTerminalKeySequence: true,
      action: 'emit-terminal-key',
    },
    {
      sessionEligible: true,
      hasRemoteWindowInputContext: false,
      metaKey: false,
      hasCtrlChord: false,
      hasTerminalKeySequence: false,
      action: 'ignore-unmapped-key',
    },
  ]);

export interface TerminalImeKeyRouteHotInput {
  readonly disposed: boolean;
  readonly hasActiveSession: boolean;
  readonly quickBarEditorFocused: boolean;
  readonly hasRemoteWindowInputContext: boolean;
  readonly metaKey: boolean;
  readonly hasCtrlChord: boolean;
  readonly hasTerminalKeySequence: boolean;
}

interface ClassifiedTerminalImeKeyRouteFacts {
  readonly sessionEligible: boolean;
  readonly hasRemoteWindowInputContext: boolean;
  readonly metaKey: boolean;
  readonly hasCtrlChord: boolean;
  readonly hasTerminalKeySequence: boolean;
}

export const TERMINAL_IME_KEY_ROUTE_CHIPS: CompositeChip<
  readonly TerminalImeKeyRouteRow[],
  TerminalImeKeyRouteHotInput,
  TerminalImeKeyRouteAction
> = bindTypedChips(
  'terminal_keyboard_viewport.ime_key_route.chips',
  'terminal_ime_key_route_facts',
  'terminal_ime_key_route_action',
  [
    chip<
      readonly TerminalImeKeyRouteRow[],
      TerminalImeKeyRouteHotInput,
      ClassifiedTerminalImeKeyRouteFacts
    >(
      'classify_terminal_ime_key_route_facts',
      'terminal_ime_key_route_facts',
      'classified_terminal_ime_key_route_facts',
      'Pure',
      (_table, input) => ({
        sessionEligible:
          !input.disposed
          && input.hasActiveSession
          && !input.quickBarEditorFocused,
        hasRemoteWindowInputContext: input.hasRemoteWindowInputContext,
        metaKey: input.metaKey,
        hasCtrlChord: input.hasCtrlChord,
        hasTerminalKeySequence: input.hasTerminalKeySequence,
      }),
    ),
    chip<
      readonly TerminalImeKeyRouteRow[],
      ClassifiedTerminalImeKeyRouteFacts,
      TerminalImeKeyRouteAction
    >(
      'decide_terminal_ime_key_route_action',
      'classified_terminal_ime_key_route_facts',
      'terminal_ime_key_route_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.sessionEligible === facts.sessionEligible
            && (
              candidate.hasRemoteWindowInputContext === undefined
              || candidate.hasRemoteWindowInputContext
                === facts.hasRemoteWindowInputContext
            )
            && (
              candidate.metaKey === undefined
              || candidate.metaKey === facts.metaKey
            )
            && (
              candidate.hasCtrlChord === undefined
              || candidate.hasCtrlChord === facts.hasCtrlChord
            )
            && (
              candidate.hasTerminalKeySequence === undefined
              || candidate.hasTerminalKeySequence
                === facts.hasTerminalKeySequence
            ),
        ).action,
    ),
  ],
);
