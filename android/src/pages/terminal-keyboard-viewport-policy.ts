// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  evalNetworkWasm,
} from '@zterm/shared';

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

export const TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS: WasmTerminalChip<readonly TerminalKeyboardShellHeightRow[], TerminalKeyboardShellHeightHotInput, TerminalKeyboardShellHeightOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalKeyboardShellHeightRow[]; input: TerminalKeyboardShellHeightHotInput }, TerminalKeyboardShellHeightOutput>('android_terminal_terminal_keyboard_shell_height', { table: table, input: input });
  },
};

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

export const TERMINAL_KEYBOARD_TOGGLE_CHIPS: WasmTerminalChip<readonly TerminalKeyboardToggleRow[], TerminalKeyboardToggleHotInput, TerminalKeyboardToggleOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalKeyboardToggleRow[]; input: TerminalKeyboardToggleHotInput }, TerminalKeyboardToggleOutput>('android_terminal_terminal_keyboard_toggle', { table: table, input: input });
  },
};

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

export const TERMINAL_IME_SESSION_EMIT_CHIPS: WasmTerminalChip<readonly TerminalImeSessionEmitRow[], TerminalImeSessionEmitHotInput, TerminalImeSessionEmitOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalImeSessionEmitRow[]; input: TerminalImeSessionEmitHotInput }, TerminalImeSessionEmitOutput>('android_terminal_terminal_keyboard_ime_emit', { table: table, input: input });
  },
};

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

export const TERMINAL_IME_KEY_ROUTE_CHIPS: WasmTerminalChip<readonly TerminalImeKeyRouteRow[], TerminalImeKeyRouteHotInput, TerminalImeKeyRouteAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalImeKeyRouteRow[]; input: TerminalImeKeyRouteHotInput }, TerminalImeKeyRouteAction>('android_terminal_terminal_keyboard_ime_key_route', { table: table, input: input });
  },
};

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
  decideWorkspaceExact(table, {
    isComposerOwner: input.isComposerOwner,
    isAndroid: input.isAndroid,
    hasHarmonyRemoteIme: input.hasHarmonyRemoteIme,
  }).action;

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
