import { describe, expect, it } from 'vitest';
import {
  decideTerminalImeKeyRoute,
  TERMINAL_IME_KEY_ROUTE_TABLE,
  decideTerminalImeSessionEmit,
  TERMINAL_IME_SESSION_EMIT_TABLE,
  decideTerminalKeyboardShellHeight,
  TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
  decideTerminalKeyboardToggle,
  TERMINAL_KEYBOARD_TOGGLE_TABLE,
  decideRemoteWindowKeyboardRequest,
  REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE,
  type TerminalImeKeyRouteRow,
  type TerminalImeSessionEmitRow,
  type TerminalKeyboardShellHeightRow,
  type TerminalKeyboardToggleRow,
} from './terminal-keyboard-viewport-policy';

describe('Wave 16 Android Terminal Keyboard Viewport & IME Chip Spec Circuits', () => {
  it('retains pre-IME stable shell height on Android overlay and switches to current layout via Cold-Table swap', () => {
    const hotInput = {
      isAndroid: true,
      terminalKeyboardRequested: true,
      keyboardInset: 280,
      keyboardViewportAlreadyResized: false,
      rawShellHeight: 520,
      stableLayoutViewportHeight: 820,
      currentLayoutViewportHeight: 540,
    };
    expect(
      decideTerminalKeyboardShellHeight(TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
        hotInput,
      ),
    ).toEqual({
      keepPreImeHeight: true,
      heightSource: 'stable-pre-ime',
      shellHeight: 820,
      syncStableHeight: false,
    });

    const preferCurrentLayoutTable: readonly TerminalKeyboardShellHeightRow[] =
      Object.freeze(
        TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE.map(
          (row): TerminalKeyboardShellHeightRow =>
            row.heightSource === 'stable-pre-ime'
              ? { ...row, heightSource: 'current-layout' }
              : row,
        ),
      );
    expect(
      decideTerminalKeyboardShellHeight(preferCurrentLayoutTable,
        hotInput,
      ),
    ).toEqual({
      keepPreImeHeight: true,
      heightSource: 'current-layout',
      shellHeight: 540,
      syncStableHeight: false,
    });
    expect(typeof decideTerminalKeyboardShellHeight).toBe('function');
  });

  it('toggles Android IME hide when visible and flips toggle direction via Cold-Table swap', () => {
    const hotInput = {
      isAndroid: true,
      androidKeyboardVisible: true,
      terminalKeyboardRequested: true,
      keyboardInset: 260,
      quickBarEditorFocused: true,
    };
    expect(
      decideTerminalKeyboardToggle(TERMINAL_KEYBOARD_TOGGLE_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'hide-android-ime',
      nextRequested: false,
      blurQuickBarFirst: true,
      clearAndroidEditorActive: true,
    });

    const reFocusImeTable: readonly TerminalKeyboardToggleRow[] = Object.freeze(
      TERMINAL_KEYBOARD_TOGGLE_TABLE.map(
        (row): TerminalKeyboardToggleRow =>
          row.action === 'hide-android-ime'
            ? {
                ...row,
                action: 'show-android-ime',
                nextRequested: true,
              }
            : row,
      ),
    );
    expect(
      decideTerminalKeyboardToggle(reFocusImeTable, hotInput),
    ).toEqual({
      action: 'show-android-ime',
      nextRequested: true,
      blurQuickBarFirst: true,
      clearAndroidEditorActive: true,
    });
  });

  it('drops IME terminal input while QuickBar editor is focused and admits it under Cold-Table swap', () => {
    const hotInput = {
      hasActiveSession: true,
      payloadByteCount: 5,
      quickBarEditorFocused: true,
    };
    expect(
      decideTerminalImeSessionEmit(TERMINAL_IME_SESSION_EMIT_TABLE,
        hotInput,
      ),
    ).toEqual({
      shouldEmit: false,
      dropReason: 'quick-editor-focused',
    });

    const passthroughQuickBarTable: readonly TerminalImeSessionEmitRow[] =
      Object.freeze(
        TERMINAL_IME_SESSION_EMIT_TABLE.map(
          (row): TerminalImeSessionEmitRow =>
            row.dropReason === 'quick-editor-focused'
              ? {
                  ...row,
                  shouldEmit: true,
                  dropReason: null,
                }
              : row,
        ),
      );
    expect(
      decideTerminalImeSessionEmit(passthroughQuickBarTable, hotInput),
    ).toEqual({
      shouldEmit: true,
      dropReason: null,
    });
  });

  it('ignores Meta key shortcuts in Android IME key listener and forwards terminal key under Cold-Table swap', () => {
    const hotInput = {
      disposed: false,
      hasActiveSession: true,
      quickBarEditorFocused: false,
      hasRemoteWindowInputContext: false,
      metaKey: true,
      hasCtrlChord: false,
      hasTerminalKeySequence: true,
    };
    expect(
      decideTerminalImeKeyRoute(TERMINAL_IME_KEY_ROUTE_TABLE, hotInput),
    ).toBe('ignore-meta-shortcut');

    const allowMetaTerminalKeyTable: readonly TerminalImeKeyRouteRow[] =
      Object.freeze(
        TERMINAL_IME_KEY_ROUTE_TABLE.map(
          (row): TerminalImeKeyRouteRow =>
            row.action === 'ignore-meta-shortcut'
              ? { ...row, action: 'emit-terminal-key' }
              : row,
        ),
      );
    expect(
      decideTerminalImeKeyRoute(allowMetaTerminalKeyTable, hotInput),
    ).toBe('emit-terminal-key');
    expect(decideRemoteWindowKeyboardRequest({
      isComposerOwner: false,
      isAndroid: false,
      hasHarmonyRemoteIme: true,
    })).toBe('harmony-native-remote-ime');
    expect(decideRemoteWindowKeyboardRequest({
      isComposerOwner: false,
      isAndroid: false,
      hasHarmonyRemoteIme: false,
    })).toBe('web-terminal-focus');
    expect(decideRemoteWindowKeyboardRequest({
      isComposerOwner: false,
      isAndroid: true,
      hasHarmonyRemoteIme: true,
    })).toBe('android-ime-anchor');
    expect(decideRemoteWindowKeyboardRequest({
      isComposerOwner: true,
      isAndroid: false,
      hasHarmonyRemoteIme: true,
    })).toBe('noop');

    const harmonyOverride = Object.freeze(
      REMOTE_WINDOW_KEYBOARD_REQUEST_TABLE.map((row) =>
        row.action === 'harmony-native-remote-ime'
          ? { ...row, action: 'web-terminal-focus' as const }
          : row,
      ),
    );
    expect(decideRemoteWindowKeyboardRequest({
      isComposerOwner: false,
      isAndroid: false,
      hasHarmonyRemoteIme: true,
    }, harmonyOverride)).toBe('web-terminal-focus');
  });

  it('forwards Android IME key events when remote window input context is active without an active terminal session', () => {
    expect(decideTerminalImeKeyRoute(TERMINAL_IME_KEY_ROUTE_TABLE, {
      disposed: false,
      hasActiveSession: false,
      quickBarEditorFocused: false,
      hasRemoteWindowInputContext: true,
      metaKey: false,
      hasCtrlChord: false,
      hasTerminalKeySequence: false,
    })).toBe('forward-remote-window-key');

    expect(decideTerminalImeKeyRoute(TERMINAL_IME_KEY_ROUTE_TABLE, {
      disposed: false,
      hasActiveSession: false,
      quickBarEditorFocused: false,
      hasRemoteWindowInputContext: false,
      metaKey: false,
      hasCtrlChord: false,
      hasTerminalKeySequence: false,
    })).toBe('ignore-key');
  });
});
