import { describe, expect, it } from 'vitest';
import {
  buildRemoteWindowShortcutFromTokens,
  createDefaultRemoteWindowShortcutActions,
  moveRemoteWindowShortcutAction,
  normalizeRemoteWindowShortcutActions,
} from './remote-window-shortcut-actions';

describe('remote-window-shortcut-actions', () => {
  it('provides independent streaming defaults including Cmd+C/V, nav keys, and text phrases', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const labels = defaults.map((item) => item.label);
    expect(labels).toContain('远端⌘C');
    expect(labels).toContain('远端⌘V');
    expect(labels).toContain('Esc');
    expect(labels).toContain('Bksp');
    expect(labels).toContain('Space');
    expect(labels).toContain('继续执行');
    expect(labels).toContain('同意');
  });

  it('encodes GUI modifier combinations that TUI VT composer cannot represent', () => {
    const cmdA = buildRemoteWindowShortcutFromTokens([
      { label: 'Command', kind: 'modifier', modifier: 'metaKey' },
      { label: 'a', kind: 'text', sequence: 'a' },
    ]);
    expect(cmdA.error).toBe('');
    expect(cmdA.keyInput).toEqual({ key: 'a', code: 'KeyA', metaKey: true });

    const optLeft = buildRemoteWindowShortcutFromTokens([
      { label: 'Option', kind: 'modifier', modifier: 'altKey' },
      { label: '←', kind: 'key', key: 'ArrowLeft', code: 'ArrowLeft' },
    ]);
    expect(optLeft.error).toBe('');
    expect(optLeft.keyInput).toEqual({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });

    const modOnly = buildRemoteWindowShortcutFromTokens([
      { label: 'Command', kind: 'modifier', modifier: 'metaKey' },
    ]);
    expect(modOnly.error).toBe('请再选择一个主按键或输入单个字符');
  });

  it('normalizes and reorders streaming shortcuts cleanly', () => {
    const defaults = createDefaultRemoteWindowShortcutActions();
    const moved = moveRemoteWindowShortcutAction(defaults, 0, 2);
    expect(moved[2].id).toBe(defaults[0].id);
    expect(normalizeRemoteWindowShortcutActions(null).length).toBe(defaults.length);
  });
});
