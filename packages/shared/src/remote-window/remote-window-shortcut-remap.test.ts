import { describe, expect, it } from 'vitest';
import {
  MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES,
  resolveRemoteHostShortcutFamily,
  translateMacRemoteKeyEvent,
  type MacToCtrlPrimaryKeyRemapRule,
  type RemoteWindowKeyInputEvent,
} from './remote-window-shortcut-remap';

function keyEvent(overrides: Partial<RemoteWindowKeyInputEvent>): RemoteWindowKeyInputEvent {
  return {
    kind: 'key',
    phase: 'down',
    key: 'c',
    code: 'KeyC',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe('remote-window-shortcut-remap', () => {
  it('classifies Windows and Linux hosts as ctrl-primary and macOS hosts as meta-primary', () => {
    expect(resolveRemoteHostShortcutFamily('Windows x64')).toBe('ctrl-primary');
    expect(resolveRemoteHostShortcutFamily('win32')).toBe('ctrl-primary');
    expect(resolveRemoteHostShortcutFamily('Ubuntu 24.04')).toBe('ctrl-primary');
    expect(resolveRemoteHostShortcutFamily('Debian 12')).toBe('ctrl-primary');
    expect(resolveRemoteHostShortcutFamily(undefined, 'x11-root-px')).toBe('ctrl-primary');
    expect(resolveRemoteHostShortcutFamily('macOS arm64')).toBe('meta-primary');
    expect(resolveRemoteHostShortcutFamily('darwin')).toBe('meta-primary');
    expect(resolveRemoteHostShortcutFamily(undefined, 'macos-top-left-px')).toBe('meta-primary');
    expect(resolveRemoteHostShortcutFamily(undefined, undefined)).toBe('meta-primary');
  });

  it('drops bare MetaLeft/MetaRight on ctrl-primary hosts so Windows Start Menu never pops', () => {
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true }),
        'Windows x64',
      ),
    ).toBeNull();
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ phase: 'up', key: 'Meta', code: 'MetaRight', metaKey: false }),
        'Windows x64',
      ),
    ).toBeNull();
  });

  it('remaps Mac Command chords semantically onto Windows/Linux Ctrl and editing keys', () => {
    for (const [key, code] of [
      ['c', 'KeyC'],
      ['v', 'KeyV'],
      ['x', 'KeyX'],
      ['z', 'KeyZ'],
      ['a', 'KeyA'],
      ['s', 'KeyS'],
    ] as const) {
      expect(
        translateMacRemoteKeyEvent(keyEvent({ key, code, metaKey: true }), 'Windows x64'),
      ).toMatchObject({ key, code, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false });
    }

    // Cmd+Shift+Z -> Ctrl+Shift+Z
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'z', code: 'KeyZ', metaKey: false, ctrlKey: true, shiftKey: true });

    // Cmd+Opt+I -> Ctrl+Alt+I (DevTools)
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'i', code: 'KeyI', metaKey: true, altKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'i', code: 'KeyI', metaKey: false, ctrlKey: true, altKey: true });

    // Navigation & editing semantics
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, shiftKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'Home', code: 'Home', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true });
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'ArrowRight', code: 'ArrowRight', metaKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'End', code: 'End', metaKey: false, ctrlKey: false, altKey: false });
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'ArrowUp', code: 'ArrowUp', metaKey: true, shiftKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'Home', code: 'Home', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true });
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'ArrowDown', code: 'ArrowDown', metaKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'End', code: 'End', metaKey: false, ctrlKey: true, altKey: false });
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'Tab', code: 'Tab', metaKey: true, shiftKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'Tab', code: 'Tab', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true });
    expect(
      translateMacRemoteKeyEvent(
        keyEvent({ key: 'Backspace', code: 'Backspace', metaKey: true }),
        'Windows x64',
      ),
    ).toMatchObject({ key: 'Backspace', code: 'Backspace', metaKey: false, ctrlKey: true, altKey: false });
  });

  it('passes through Ctrl, Alt, ReleaseAll, macOS hosts, and hardware/game mode unchanged', () => {
    const ctrlC = keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true });
    expect(translateMacRemoteKeyEvent(ctrlC, 'Windows x64')).toEqual(ctrlC);

    const altTab = keyEvent({ key: 'Tab', code: 'Tab', altKey: true });
    expect(translateMacRemoteKeyEvent(altTab, 'Windows x64')).toEqual(altTab);

    const releaseAll = keyEvent({ phase: 'up', key: 'ReleaseAll', code: 'ReleaseAll' });
    expect(translateMacRemoteKeyEvent(releaseAll, 'Windows x64')).toEqual(releaseAll);

    const macCmdC = keyEvent({ key: 'c', code: 'KeyC', metaKey: true });
    expect(translateMacRemoteKeyEvent(macCmdC, 'macOS arm64')).toEqual(macCmdC);

    const macBareMeta = keyEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true });
    expect(translateMacRemoteKeyEvent(macBareMeta, 'macOS arm64')).toEqual(macBareMeta);

    const hwMeta = keyEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true, hardwareKeycode: true });
    expect(translateMacRemoteKeyEvent(hwMeta, 'Windows x64')).toEqual(hwMeta);

    const hwCmdC = keyEvent({ key: 'c', code: 'KeyC', metaKey: true, hardwareKeycode: true });
    expect(translateMacRemoteKeyEvent(hwCmdC, 'Windows x64')).toEqual(hwCmdC);
  });

  it('respects swapped policy rules (behavioral table-swap test)', () => {
    expect(MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES.length).toBeGreaterThan(0);
    const swappedRules: readonly MacToCtrlPrimaryKeyRemapRule[] = [
      { action: 'passthrough' },
    ];
    const cmdC = keyEvent({ key: 'c', code: 'KeyC', metaKey: true });
    expect(translateMacRemoteKeyEvent(cmdC, 'Windows x64', undefined, swappedRules)).toEqual(cmdC);
  });
});
