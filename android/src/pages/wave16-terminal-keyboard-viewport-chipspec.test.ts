import { describe, expect, it } from 'vitest';
import {
  TERMINAL_IME_KEY_ROUTE_CHIPS,
  TERMINAL_IME_KEY_ROUTE_TABLE,
  TERMINAL_IME_SESSION_EMIT_CHIPS,
  TERMINAL_IME_SESSION_EMIT_TABLE,
  TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS,
  TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
  TERMINAL_KEYBOARD_TOGGLE_CHIPS,
  TERMINAL_KEYBOARD_TOGGLE_TABLE,
  type TerminalImeKeyRouteRow,
  type TerminalImeSessionEmitRow,
  type TerminalKeyboardShellHeightRow,
  type TerminalKeyboardToggleRow,
} from './terminal-keyboard-viewport-chips';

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
      TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.run(
        TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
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
      TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.run(
        preferCurrentLayoutTable,
        hotInput,
      ),
    ).toEqual({
      keepPreImeHeight: true,
      heightSource: 'current-layout',
      shellHeight: 540,
      syncStableHeight: false,
    });
    expect(
      TERMINAL_KEYBOARD_SHELL_HEIGHT_CHIPS.inspect().graph.nodes,
    ).toHaveLength(2);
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
      TERMINAL_KEYBOARD_TOGGLE_CHIPS.run(
        TERMINAL_KEYBOARD_TOGGLE_TABLE,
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
      TERMINAL_KEYBOARD_TOGGLE_CHIPS.run(reFocusImeTable, hotInput),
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
      TERMINAL_IME_SESSION_EMIT_CHIPS.run(
        TERMINAL_IME_SESSION_EMIT_TABLE,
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
      TERMINAL_IME_SESSION_EMIT_CHIPS.run(passthroughQuickBarTable, hotInput),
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
      TERMINAL_IME_KEY_ROUTE_CHIPS.run(TERMINAL_IME_KEY_ROUTE_TABLE, hotInput),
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
      TERMINAL_IME_KEY_ROUTE_CHIPS.run(allowMetaTerminalKeyTable, hotInput),
    ).toBe('emit-terminal-key');
  });
});
