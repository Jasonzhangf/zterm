import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
} from '@zterm/shared';
import {
  DEFAULT_MAC_QUICKBAR_DRAG_POLICY,
  MAC_QUICKBAR_BUTTON_ACTION_CHIPS,
  MAC_QUICKBAR_BUTTON_ACTION_TABLE,
  MAC_QUICKBAR_DRAG_CHIPS,
  MAC_QUICKBAR_DRAG_TABLE,
  MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS,
  MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE,
  formatShortcutDraftLabel,
  keyToDomCode,
  resolveQuickBarMicBadge,
} from './mac-quickbar-chips';

describe('mac-quickbar-chips decision tables & Pure chip circuits', () => {
  it('freezes all @table:decisions tables and exposes 2-stage Pure circuits', () => {
    for (const table of [
      MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE,
      MAC_QUICKBAR_BUTTON_ACTION_TABLE,
      MAC_QUICKBAR_DRAG_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS,
      MAC_QUICKBAR_BUTTON_ACTION_CHIPS,
      MAC_QUICKBAR_DRAG_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('classifies phrase, combo, and single-key shortcuts with exact row and repeat intervals', () => {
    expect(
      MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, {
        id: 'phrase-1',
        key: '',
        code: '',
        sequence: 'hello',
      }),
    ).toEqual({
      shortcutKind: 'phrase',
      rowBucket: 'combo-row',
      dispatchKind: 'send-text',
      repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
    });

    expect(
      MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, {
        id: 'combo-1',
        key: 'c',
        code: 'KeyC',
        metaKey: true,
      }),
    ).toEqual({
      shortcutKind: 'combo',
      rowBucket: 'combo-row',
      dispatchKind: 'send-key',
      repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
    });

    expect(
      MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, {
        id: 'single-1',
        key: 'Escape',
        code: 'Escape',
      }),
    ).toEqual({
      shortcutKind: 'single',
      rowBucket: 'single-row',
      dispatchKind: 'send-key',
      repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
    });
  });

  it('routes every button click state combination cleanly', () => {
    expect(
      MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
        keysEnabled: false,
        longPressTriggered: true,
        isRepeating: true,
      }),
    ).toEqual({ action: 'ignore-disabled', clearsLongPressFlag: false });

    expect(
      MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
        keysEnabled: true,
        longPressTriggered: true,
        isRepeating: false,
      }),
    ).toEqual({ action: 'consume-long-press', clearsLongPressFlag: true });

    expect(
      MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
        keysEnabled: true,
        longPressTriggered: false,
        isRepeating: true,
      }),
    ).toEqual({ action: 'stop-repeat', clearsLongPressFlag: false });

    expect(
      MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
        keysEnabled: true,
        longPressTriggered: false,
        isRepeating: false,
      }),
    ).toEqual({ action: 'fire-shortcut', clearsLongPressFlag: false });
  });

  it('handles drag threshold, mismatched pointer, move updates, and pointer-up commit', () => {
    expect(
      MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
        phase: 'move',
        pointerMatches: false,
        alreadyMoved: true,
        dx: 20,
        dy: 0,
        originX: 0,
        originY: 0,
      }),
    ).toEqual({ outcome: 'ignore', moved: true, nextOffset: null });

    expect(
      MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
        phase: 'move',
        pointerMatches: true,
        alreadyMoved: false,
        dx: 3,
        dy: 4,
        originX: 10,
        originY: 20,
      }),
    ).toEqual({ outcome: 'noop', moved: false, nextOffset: null });

    expect(
      MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
        phase: 'move',
        pointerMatches: true,
        alreadyMoved: false,
        dx: 6.4,
        dy: 0,
        originX: 10,
        originY: 20,
      }),
    ).toEqual({ outcome: 'update-offset', moved: true, nextOffset: { x: 16, y: 20 } });

    expect(
      MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
        phase: 'up',
        pointerMatches: true,
        alreadyMoved: true,
        dx: -4.2,
        dy: 8.7,
        originX: 10,
        originY: 20,
      }),
    ).toEqual({
      outcome: 'commit-offset-and-suppress-click',
      moved: true,
      nextOffset: { x: 6, y: 29 },
    });
  });

  it('formats DOM codes, shortcut labels, and mic badge', () => {
    expect(keyToDomCode('s')).toBe('KeyS');
    expect(keyToDomCode('4')).toBe('Digit4');
    expect(keyToDomCode(' ')).toBe('Space');
    expect(keyToDomCode('Enter')).toBe('Enter');

    expect(formatShortcutDraftLabel({
      draftLabel: ' 保存 ',
      key: 's',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: true,
    })).toBe('保存');
    expect(formatShortcutDraftLabel({
      draftLabel: '',
      key: 's',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: true,
    })).toBe('⌃⇧⌘S');

    expect(resolveQuickBarMicBadge(true, true)).toBe('…');
    expect(resolveQuickBarMicBadge(false, true)).toBe('开');
    expect(resolveQuickBarMicBadge(false, false)).toBeNull();
  });
});
