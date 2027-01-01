import { TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE, TERMINAL_KEYBOARD_TOGGLE_TABLE, TERMINAL_IME_SESSION_EMIT_TABLE, TERMINAL_IME_KEY_ROUTE_TABLE, REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE } from './terminal-keyboard-viewport-policy.tables.generated';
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

export function decideTerminalKeyboardShellHeight(
  table: readonly TerminalKeyboardShellHeightRow[],
  input: TerminalKeyboardShellHeightHotInput,
): TerminalKeyboardShellHeightOutput {
  return TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.run(table, input);
}

export type TerminalKeyboardToggleAction = 'hide-android-ime' | 'show-android-ime' | 'hide-native-keyboard' | 'show-native-keyboard';
export interface TerminalKeyboardToggleRow {
  readonly isAndroid: boolean;
  readonly androidKeyboardVisible: boolean | undefined;
  readonly nonAndroidKeyboardActive: boolean | undefined;
  readonly action: TerminalKeyboardToggleAction;
  readonly nextRequested: boolean;
}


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

export function decideTerminalKeyboardToggle(
  table: readonly TerminalKeyboardToggleRow[],
  input: TerminalKeyboardToggleHotInput,
): TerminalKeyboardToggleOutput {
  return TERMINAL_KEYBOARD_TOGGLE_CHIPS.run(table, input);
}

export type TerminalImeSessionDropReason = 'missing-active-session' | 'empty-input' | 'quick-editor-focused';
export interface TerminalImeSessionEmitRow {
  readonly hasActiveSession: boolean;
  readonly hasNonEmptyData: boolean | undefined;
  readonly quickBarEditorFocused: boolean | undefined;
  readonly shouldEmit: boolean;
  readonly dropReason: TerminalImeSessionDropReason | null;
}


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

export function decideTerminalImeSessionEmit(
  table: readonly TerminalImeSessionEmitRow[],
  input: TerminalImeSessionEmitHotInput,
): TerminalImeSessionEmitOutput {
  return TERMINAL_IME_SESSION_EMIT_CHIPS.run(table, input);
}

export type TerminalImeKeyRouteAction = 'ignore-key' | 'forward-remote-window-key' | 'ignore-meta-shortcut' | 'emit-ctrl-chord' | 'emit-terminal-key' | 'ignore-unmapped-key';
export interface TerminalImeKeyRouteRow {
  readonly sessionEligible: boolean;
  readonly hasRemoteWindowInputContext: boolean | undefined;
  readonly metaKey: boolean | undefined;
  readonly hasCtrlChord: boolean | undefined;
  readonly hasTerminalKeySequence: boolean | undefined;
  readonly action: TerminalImeKeyRouteAction;
}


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

export function decideTerminalImeKeyRoute(
  table: readonly TerminalImeKeyRouteRow[],
  input: TerminalImeKeyRouteHotInput,
): TerminalImeKeyRouteAction {
  return TERMINAL_IME_KEY_ROUTE_CHIPS.run(table, input);
}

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


export interface RemoteWindowKeyboardRequestInput {
  readonly isComposerOwner: boolean;
  readonly isAndroid: boolean;
  readonly hasHarmonyRemoteIme: boolean;
}

export function decideRemoteWindowKeyboardRequest(
  input: RemoteWindowKeyboardRequestInput,
  table: readonly RemoteWindowKeyboardRequestRow[] = REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE,
): RemoteWindowKeyboardRequestAction {
  return decideWorkspaceExact(table, {
    isComposerOwner: input.isComposerOwner,
    isAndroid: input.isAndroid,
    hasHarmonyRemoteIme: input.hasHarmonyRemoteIme,
  }).action;
}

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export { TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE, TERMINAL_KEYBOARD_TOGGLE_TABLE, TERMINAL_IME_SESSION_EMIT_TABLE, TERMINAL_IME_KEY_ROUTE_TABLE, REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE };
