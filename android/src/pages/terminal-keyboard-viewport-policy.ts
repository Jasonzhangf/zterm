import {
  decideRow,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Terminal Keyboard Viewport Shell Height & Stable-Reference Sync Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalKeyboardShellHeightPolicy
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

export function decideTerminalKeyboardShellHeight(
  table: readonly TerminalKeyboardShellHeightRow[],
  input: TerminalKeyboardShellHeightHotInput,
): TerminalKeyboardShellHeightOutput {
  const stage0: ClassifiedKeyboardShellHeightFacts = ((input: TerminalKeyboardShellHeightHotInput): ClassifiedKeyboardShellHeightFacts => ({
        isAndroid: input.isAndroid,
        hasImeActivity:
          input.terminalKeyboardRequested || input.keyboardInset > 0,
        keyboardViewportAlreadyResized: input.keyboardViewportAlreadyResized,
        hasPositiveRawHeight: input.rawShellHeight > 0,
        rawShellHeight: input.rawShellHeight,
        stableLayoutViewportHeight: input.stableLayoutViewportHeight,
        currentLayoutViewportHeight: input.currentLayoutViewportHeight,
      }))(input);
  return ((table: readonly TerminalKeyboardShellHeightRow[], facts: ClassifiedKeyboardShellHeightFacts): TerminalKeyboardShellHeightOutput => {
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
      })(table, stage0);
}

// ---------------------------------------------------------------------------
// 2. Terminal Keyboard Toggle Action Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalKeyboardToggleActionPolicy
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

export function decideTerminalKeyboardToggle(
  table: readonly TerminalKeyboardToggleRow[],
  input: TerminalKeyboardToggleHotInput,
): TerminalKeyboardToggleOutput {
  const stage0: ClassifiedKeyboardToggleFacts = ((input: TerminalKeyboardToggleHotInput): ClassifiedKeyboardToggleFacts => ({
        isAndroid: input.isAndroid,
        androidKeyboardVisible: input.androidKeyboardVisible,
        nonAndroidKeyboardActive:
          input.terminalKeyboardRequested || input.keyboardInset > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      }))(input);
  return ((table: readonly TerminalKeyboardToggleRow[], facts: ClassifiedKeyboardToggleFacts): TerminalKeyboardToggleOutput => {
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
      })(table, stage0);
}

// ---------------------------------------------------------------------------
// 3. Terminal IME Active-Session Input Admission Gate
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalImeSessionEmitGate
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

export function decideTerminalImeSessionEmit(
  table: readonly TerminalImeSessionEmitRow[],
  input: TerminalImeSessionEmitHotInput,
): TerminalImeSessionEmitOutput {
  const stage0: ClassifiedTerminalImeSessionEmitFacts = ((input: TerminalImeSessionEmitHotInput): ClassifiedTerminalImeSessionEmitFacts => ({
        hasActiveSession: input.hasActiveSession,
        hasNonEmptyData: input.payloadByteCount > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      }))(input);
  return ((table: readonly TerminalImeSessionEmitRow[], facts: ClassifiedTerminalImeSessionEmitFacts): TerminalImeSessionEmitOutput => {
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
      })(table, stage0);
}

// ---------------------------------------------------------------------------
// 4. Terminal IME Hardware/Soft Key Event Route Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalImeKeyEventRoutePolicy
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

export function decideTerminalImeKeyRoute(
  table: readonly TerminalImeKeyRouteRow[],
  input: TerminalImeKeyRouteHotInput,
): TerminalImeKeyRouteAction {
  const stage0: ClassifiedTerminalImeKeyRouteFacts = ((input: TerminalImeKeyRouteHotInput): ClassifiedTerminalImeKeyRouteFacts => ({
        sessionEligible:
          !input.disposed
          && input.hasActiveSession
          && !input.quickBarEditorFocused,
        hasRemoteWindowInputContext: input.hasRemoteWindowInputContext,
        metaKey: input.metaKey,
        hasCtrlChord: input.hasCtrlChord,
        hasTerminalKeySequence: input.hasTerminalKeySequence,
      }))(input);
  return ((table: readonly TerminalImeKeyRouteRow[], facts: ClassifiedTerminalImeKeyRouteFacts): TerminalImeKeyRouteAction => decideRow(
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
        ).action)(table, stage0);
}
