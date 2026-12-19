import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

export type TerminalKeyboardShellHeightSource = 'stable-pre-ime' | 'current-layout';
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
export const TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE: readonly TerminalKeyboardShellHeightRow[] = Object.freeze([
  { isAndroid: false, hasImeActivity: undefined, keyboardViewportAlreadyResized: undefined, hasPositiveRawHeight: undefined, keepPreImeHeight: false, heightSource: 'current-layout', syncStableHeight: true },
  { isAndroid: true, hasImeActivity: true, keyboardViewportAlreadyResized: false, hasPositiveRawHeight: undefined, keepPreImeHeight: true, heightSource: 'stable-pre-ime', syncStableHeight: false },
  { isAndroid: true, hasImeActivity: true, keyboardViewportAlreadyResized: true, hasPositiveRawHeight: undefined, keepPreImeHeight: true, heightSource: 'current-layout', syncStableHeight: false },
  { isAndroid: true, hasImeActivity: false, keyboardViewportAlreadyResized: undefined, hasPositiveRawHeight: true, keepPreImeHeight: false, heightSource: 'current-layout', syncStableHeight: true },
  { isAndroid: true, hasImeActivity: false, keyboardViewportAlreadyResized: undefined, hasPositiveRawHeight: false, keepPreImeHeight: false, heightSource: 'current-layout', syncStableHeight: false },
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

export interface TerminalKeyboardShellHeightOutput {
  readonly keepPreImeHeight: boolean;
  readonly heightSource: TerminalKeyboardShellHeightSource;
  readonly shellHeight: number;
  readonly syncStableHeight: boolean;
}

export const TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS: CompositeChip<readonly TerminalKeyboardShellHeightRow[], TerminalKeyboardShellHeightHotInput, TerminalKeyboardShellHeightOutput> =
  bindTypedChips('terminal_keyboard.shell_height.chips', 'shell_height_facts', 'shell_height_plan', [
    chip('classify_shell_height', 'shell_height_facts', 'classified_shell_height', 'Pure',
      (_t: readonly TerminalKeyboardShellHeightRow[], input: TerminalKeyboardShellHeightHotInput) => ({
        isAndroid: input.isAndroid,
        hasImeActivity: input.terminalKeyboardRequested || input.keyboardInset > 0,
        keyboardViewportAlreadyResized: input.keyboardViewportAlreadyResized,
        hasPositiveRawHeight: input.rawShellHeight > 0,
        rawShellHeight: input.rawShellHeight,
        stableLayoutViewportHeight: input.stableLayoutViewportHeight,
        currentLayoutViewportHeight: input.currentLayoutViewportHeight,
      })),
    chip('decide_shell_height', 'classified_shell_height', 'shell_height_plan', 'Pure',
      (table: readonly TerminalKeyboardShellHeightRow[], f: { isAndroid: boolean; hasImeActivity: boolean; keyboardViewportAlreadyResized: boolean; hasPositiveRawHeight: boolean; rawShellHeight: number; stableLayoutViewportHeight: number; currentLayoutViewportHeight: number }): TerminalKeyboardShellHeightOutput => {
        const row = decideRow(table, (c) =>
          c.isAndroid === f.isAndroid
          && (c.hasImeActivity === undefined || c.hasImeActivity === f.hasImeActivity)
          && (c.keyboardViewportAlreadyResized === undefined || c.keyboardViewportAlreadyResized === f.keyboardViewportAlreadyResized)
          && (c.hasPositiveRawHeight === undefined || c.hasPositiveRawHeight === f.hasPositiveRawHeight));
        return {
          keepPreImeHeight: row.keepPreImeHeight,
          heightSource: row.heightSource,
          shellHeight: Math.max(f.rawShellHeight, row.heightSource === 'stable-pre-ime' ? f.stableLayoutViewportHeight : f.currentLayoutViewportHeight),
          syncStableHeight: row.syncStableHeight,
        };
      }),
  ]);

export const decideTerminalKeyboardShellHeight = (
  table: readonly TerminalKeyboardShellHeightRow[],
  input: TerminalKeyboardShellHeightHotInput,
): TerminalKeyboardShellHeightOutput => TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.run(table, input);

export type TerminalKeyboardToggleAction = 'hide-android-ime' | 'show-android-ime' | 'hide-native-keyboard' | 'show-native-keyboard';
export interface TerminalKeyboardToggleRow {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean | undefined;
  readonly nonAndroidKeyboardActive: boolean | undefined;
  readonly action: TerminalKeyboardToggleAction;
  readonly nextRequested: boolean;
}

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalKeyboardToggleActionPolicy
export const TERMINAL_KEYBOARD_TOGGLE_TABLE: readonly TerminalKeyboardToggleRow[] = Object.freeze([
  { isAndroid: true, androidKeyboardVisible: true, nonAndroidKeyboardActive: undefined, action: 'hide-android-ime', nextRequested: false },
  { isAndroid: true, androidKeyboardVisible: false, nonAndroidKeyboardActive: undefined, action: 'show-android-ime', nextRequested: true },
  { isAndroid: false, androidKeyboardVisible: undefined, nonAndroidKeyboardActive: true, action: 'hide-native-keyboard', nextRequested: false },
  { isAndroid: false, androidKeyboardVisible: undefined, nonAndroidKeyboardActive: false, action: 'show-native-keyboard', nextRequested: true },
]);

export interface TerminalKeyboardToggleHotInput {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean;
  readonly terminalKeyboardRequested: boolean;
  readonly keyboardInset: number;
  readonly quickBarEditorFocused: boolean;
}

export interface TerminalKeyboardToggleOutput {
  readonly action: TerminalKeyboardToggleAction;
  readonly nextRequested: boolean;
  readonly blurQuickBarFirst: boolean;
  readonly clearAndroidEditorActive: boolean;
}

export const TERMINAL_KEYBOARD_TOGGLE_CHIPS: CompositeChip<readonly TerminalKeyboardToggleRow[], TerminalKeyboardToggleHotInput, TerminalKeyboardToggleOutput> =
  bindTypedChips('terminal_keyboard.toggle.chips', 'keyboard_toggle_facts', 'keyboard_toggle_plan', [
    chip('classify_keyboard_toggle', 'keyboard_toggle_facts', 'classified_keyboard_toggle', 'Pure',
      (_t: readonly TerminalKeyboardToggleRow[], input: TerminalKeyboardToggleHotInput) => ({
        isAndroid: input.isAndroid,
        androidKeyboardVisible: input.androidKeyboardVisible,
        nonAndroidKeyboardActive: input.terminalKeyboardRequested || input.keyboardInset > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      })),
    chip('decide_keyboard_toggle', 'classified_keyboard_toggle', 'keyboard_toggle_plan', 'Pure',
      (table: readonly TerminalKeyboardToggleRow[], f: { isAndroid: boolean; androidKeyboardVisible: boolean; nonAndroidKeyboardActive: boolean; quickBarEditorFocused: boolean }): TerminalKeyboardToggleOutput => {
        const row = decideRow(table, (c) =>
          c.isAndroid === f.isAndroid
          && (c.androidKeyboardVisible === undefined || c.androidKeyboardVisible === f.androidKeyboardVisible)
          && (c.nonAndroidKeyboardActive === undefined || c.nonAndroidKeyboardActive === f.nonAndroidKeyboardActive));
        return {
          action: row.action,
          nextRequested: row.nextRequested,
          blurQuickBarFirst: f.quickBarEditorFocused,
          clearAndroidEditorActive: f.quickBarEditorFocused && f.isAndroid,
        };
      }),
  ]);

export const decideTerminalKeyboardToggle = (
  table: readonly TerminalKeyboardToggleRow[],
  input: TerminalKeyboardToggleHotInput,
): TerminalKeyboardToggleOutput => TERMINAL_KEYBOARD_TOGGLE_CHIPS.run(table, input);

export type TerminalImeSessionDropReason = 'missing-active-session' | 'empty-input' | 'quick-editor-focused';
export interface TerminalImeSessionEmitRow {
  readonly hasActiveSession: boolean;
  readonly hasNonEmptyData: boolean | undefined;
  readonly quickBarEditorFocused: boolean | undefined;
  readonly shouldEmit: boolean;
  readonly dropReason: TerminalImeSessionDropReason | null;
}

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalImeSessionEmitGate
export const TERMINAL_IME_SESSION_EMIT_TABLE: readonly TerminalImeSessionEmitRow[] = Object.freeze([
  { hasActiveSession: false, hasNonEmptyData: undefined, quickBarEditorFocused: undefined, shouldEmit: false, dropReason: 'missing-active-session' },
  { hasActiveSession: true, hasNonEmptyData: false, quickBarEditorFocused: undefined, shouldEmit: false, dropReason: 'empty-input' },
  { hasActiveSession: true, hasNonEmptyData: true, quickBarEditorFocused: true, shouldEmit: false, dropReason: 'quick-editor-focused' },
  { hasActiveSession: true, hasNonEmptyData: true, quickBarEditorFocused: false, shouldEmit: true, dropReason: null },
]);

export interface TerminalImeSessionEmitHotInput {
  readonly hasActiveSession: boolean;
  readonly payloadByteCount: number;
  readonly quickBarEditorFocused: boolean;
}

export interface TerminalImeSessionEmitOutput { readonly shouldEmit: boolean; readonly dropReason: TerminalImeSessionDropReason | null; }

export const TERMINAL_IME_SESSION_EMIT_CHIPS: CompositeChip<readonly TerminalImeSessionEmitRow[], TerminalImeSessionEmitHotInput, TerminalImeSessionEmitOutput> =
  bindTypedChips('terminal_keyboard.ime_emit.chips', 'ime_emit_facts', 'ime_emit_gate', [
    chip('classify_ime_emit', 'ime_emit_facts', 'classified_ime_emit', 'Pure',
      (_t: readonly TerminalImeSessionEmitRow[], input: TerminalImeSessionEmitHotInput) => ({
        hasActiveSession: input.hasActiveSession,
        hasNonEmptyData: input.payloadByteCount > 0,
        quickBarEditorFocused: input.quickBarEditorFocused,
      })),
    chip('decide_ime_emit', 'classified_ime_emit', 'ime_emit_gate', 'Pure',
      (table: readonly TerminalImeSessionEmitRow[], f: { hasActiveSession: boolean; hasNonEmptyData: boolean; quickBarEditorFocused: boolean }): TerminalImeSessionEmitOutput => {
        const row = decideRow(table, (c) =>
          c.hasActiveSession === f.hasActiveSession
          && (c.hasNonEmptyData === undefined || c.hasNonEmptyData === f.hasNonEmptyData)
          && (c.quickBarEditorFocused === undefined || c.quickBarEditorFocused === f.quickBarEditorFocused));
        return { shouldEmit: row.shouldEmit, dropReason: row.dropReason };
      }),
  ]);

export const decideTerminalImeSessionEmit = (
  table: readonly TerminalImeSessionEmitRow[],
  input: TerminalImeSessionEmitHotInput,
): TerminalImeSessionEmitOutput => TERMINAL_IME_SESSION_EMIT_CHIPS.run(table, input);

export type TerminalImeKeyRouteAction = 'ignore-key' | 'forward-remote-window-key' | 'ignore-meta-shortcut' | 'emit-ctrl-chord' | 'emit-terminal-key' | 'ignore-unmapped-key';
export interface TerminalImeKeyRouteRow {
  readonly sessionEligible: boolean;
  readonly hasRemoteWindowInputContext: boolean | undefined;
  readonly metaKey: boolean | undefined;
  readonly hasCtrlChord: boolean | undefined;
  readonly hasTerminalKeySequence: boolean | undefined;
  readonly action: TerminalImeKeyRouteAction;
}

// @table:decisions module=terminal_keyboard_viewport_policy object=TerminalImeKeyEventRoutePolicy
export const TERMINAL_IME_KEY_ROUTE_TABLE: readonly TerminalImeKeyRouteRow[] = Object.freeze([
  { sessionEligible: false, hasRemoteWindowInputContext: undefined, metaKey: undefined, hasCtrlChord: undefined, hasTerminalKeySequence: undefined, action: 'ignore-key' },
  { sessionEligible: true, hasRemoteWindowInputContext: true, metaKey: undefined, hasCtrlChord: undefined, hasTerminalKeySequence: undefined, action: 'forward-remote-window-key' },
  { sessionEligible: true, hasRemoteWindowInputContext: false, metaKey: true, hasCtrlChord: undefined, hasTerminalKeySequence: undefined, action: 'ignore-meta-shortcut' },
  { sessionEligible: true, hasRemoteWindowInputContext: false, metaKey: false, hasCtrlChord: true, hasTerminalKeySequence: undefined, action: 'emit-ctrl-chord' },
  { sessionEligible: true, hasRemoteWindowInputContext: false, metaKey: false, hasCtrlChord: false, hasTerminalKeySequence: true, action: 'emit-terminal-key' },
  { sessionEligible: true, hasRemoteWindowInputContext: false, metaKey: false, hasCtrlChord: false, hasTerminalKeySequence: false, action: 'ignore-unmapped-key' },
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

export const TERMINAL_IME_KEY_ROUTE_CHIPS: CompositeChip<readonly TerminalImeKeyRouteRow[], TerminalImeKeyRouteHotInput, TerminalImeKeyRouteAction> =
  bindTypedChips('terminal_keyboard.ime_key_route.chips', 'ime_key_facts', 'ime_key_action', [
    chip('classify_ime_key_route', 'ime_key_facts', 'classified_ime_key', 'Pure',
      (_t: readonly TerminalImeKeyRouteRow[], input: TerminalImeKeyRouteHotInput) => ({
        sessionEligible: !input.disposed && input.hasActiveSession && !input.quickBarEditorFocused,
        hasRemoteWindowInputContext: input.hasRemoteWindowInputContext,
        metaKey: input.metaKey,
        hasCtrlChord: input.hasCtrlChord,
        hasTerminalKeySequence: input.hasTerminalKeySequence,
      })),
    chip('decide_ime_key_route', 'classified_ime_key', 'ime_key_action', 'Pure',
      (table: readonly TerminalImeKeyRouteRow[], f: { sessionEligible: boolean; hasRemoteWindowInputContext: boolean; metaKey: boolean; hasCtrlChord: boolean; hasTerminalKeySequence: boolean }): TerminalImeKeyRouteAction =>
        decideRow(table, (c) =>
          c.sessionEligible === f.sessionEligible
          && (c.hasRemoteWindowInputContext === undefined || c.hasRemoteWindowInputContext === f.hasRemoteWindowInputContext)
          && (c.metaKey === undefined || c.metaKey === f.metaKey)
          && (c.hasCtrlChord === undefined || c.hasCtrlChord === f.hasCtrlChord)
          && (c.hasTerminalKeySequence === undefined || c.hasTerminalKeySequence === f.hasTerminalKeySequence)).action),
  ]);

export const decideTerminalImeKeyRoute = (
  table: readonly TerminalImeKeyRouteRow[],
  input: TerminalImeKeyRouteHotInput,
): TerminalImeKeyRouteAction => TERMINAL_IME_KEY_ROUTE_CHIPS.run(table, input);

export type RemoteWindowKeyboardRequestAction =
  | 'noop'
  | 'android-ime-anchor'
  | 'harmony-native-remote-ime'
  | 'web-terminal-focus';

export interface RemoteWindowKeyboardRequestRow {
  readonly isComposerOwner: boolean;
  readonly isAndroid: boolean | undefined;
  readonly hasHarmonyRemoteIme: boolean | undefined;
  readonly action: RemoteWindowKeyboardRequestAction;
}

// @table:decisions module=terminal_keyboard_viewport_policy object=RemoteWindowKeyboardRequestPolicy
export const REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE: readonly RemoteWindowKeyboardRequestRow[] = Object.freeze([
  { isComposerOwner: true, isAndroid: undefined, hasHarmonyRemoteIme: undefined, action: 'noop' },
  { isComposerOwner: false, isAndroid: true, hasHarmonyRemoteIme: undefined, action: 'android-ime-anchor' },
  { isComposerOwner: false, isAndroid: false, hasHarmonyRemoteIme: true, action: 'harmony-native-remote-ime' },
  { isComposerOwner: false, isAndroid: false, hasHarmonyRemoteIme: false, action: 'web-terminal-focus' },
]);

export interface RemoteWindowKeyboardRequestInput {
  readonly isComposerOwner: boolean;
  readonly isAndroid: boolean;
  readonly hasHarmonyRemoteIme: boolean;
}

export const decideRemoteWindowKeyboardRequest = (
  input: RemoteWindowKeyboardRequestInput,
  table: readonly RemoteWindowKeyboardRequestRow[] = REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE,
): RemoteWindowKeyboardRequestAction =>
  decideRow(table, (c) =>
    c.isComposerOwner === input.isComposerOwner
    && (c.isAndroid === undefined || c.isAndroid === input.isAndroid)
    && (c.hasHarmonyRemoteIme === undefined || c.hasHarmonyRemoteIme === input.hasHarmonyRemoteIme)).action;
