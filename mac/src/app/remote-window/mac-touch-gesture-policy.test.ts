import { describe, expect, it } from 'vitest';
import {
  MAC_TOUCH_LONG_PRESS_RULES,
  MAC_TOUCH_MOVE_RULES,
  MAC_TOUCH_POINTER_DOWN_RULES,
  MAC_TOUCH_SETTLE_RULES,
  decideMacTouchLongPress,
  decideMacTouchMove,
  decideMacTouchPointerDown,
  decideMacTouchSettle,
  isPointBlockedByCroppedBox,
  resolvePanelVideoAtPoint,
} from './mac-touch-gesture-policy';

describe('mac-touch-gesture-policy', () => {
  it('routes non-Android touch pointer down to touch-gesture and supports table swap', () => {
    expect(decideMacTouchPointerDown({ isTouchPointer: true, isAndroidTarget: false })).toBe('touch-gesture');
    expect(decideMacTouchPointerDown({ isTouchPointer: true, isAndroidTarget: true })).toBe('remote-pointer');
    expect(decideMacTouchPointerDown({ isTouchPointer: false, isAndroidTarget: false })).toBe('remote-pointer');

    const swapped = MAC_TOUCH_POINTER_DOWN_RULES.map((row) => (
      row.isTouchPointer === true && row.isAndroidTarget === false
        ? { ...row, action: 'remote-pointer' as const }
        : row
    ));
    expect(decideMacTouchPointerDown({ isTouchPointer: true, isAndroidTarget: false }, swapped)).toBe('remote-pointer');
  });

  it('decides touch settle actions and timer cleanup with table swap', () => {
    expect(decideMacTouchSettle({ hasTouch: false, touchMode: 'none', isCurrentOwner: true, settleMode: 'up' }))
      .toEqual({ clearTimer: false, action: 'noop' });
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'pending', isCurrentOwner: true, settleMode: 'up' }))
      .toEqual({ clearTimer: true, action: 'click' });
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'pending', isCurrentOwner: true, settleMode: 'cancel' }))
      .toEqual({ clearTimer: true, action: 'noop' });
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'pending', isCurrentOwner: false, settleMode: 'up' }))
      .toEqual({ clearTimer: true, action: 'noop' });
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'scroll', isCurrentOwner: true, settleMode: 'up' }))
      .toEqual({ clearTimer: false, action: 'scroll-end' });
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'drag', isCurrentOwner: true, settleMode: 'cancel' }))
      .toEqual({ clearTimer: false, action: 'pointer-up' });

    const swapped = MAC_TOUCH_SETTLE_RULES.map((row) => (
      row.touchMode === 'pending' && row.settleMode === 'up'
        ? { ...row, action: 'pointer-up' as const }
        : row
    ));
    expect(decideMacTouchSettle({ hasTouch: true, touchMode: 'pending', isCurrentOwner: true, settleMode: 'up' }, swapped))
      .toEqual({ clearTimer: true, action: 'pointer-up' });
  });

  it('decides touch move transitions across pending/scroll/drag with table swap', () => {
    expect(decideMacTouchMove({ isCurrentOwner: false, touchMode: 'pending', exceededSlop: true, hasDelta: true, throttled: false }))
      .toBe('cancel-stale-owner');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'pending', exceededSlop: false, hasDelta: true, throttled: false }))
      .toBe('ignore-slop');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'pending', exceededSlop: true, hasDelta: true, throttled: false }))
      .toBe('start-scroll');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'scroll', exceededSlop: true, hasDelta: false, throttled: false }))
      .toBe('ignore-zero-scroll');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'scroll', exceededSlop: true, hasDelta: true, throttled: false }))
      .toBe('update-scroll');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'drag', exceededSlop: true, hasDelta: true, throttled: true }))
      .toBe('throttle-drag');
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'drag', exceededSlop: true, hasDelta: true, throttled: false }))
      .toBe('move-drag');

    const swapped = MAC_TOUCH_MOVE_RULES.map((row) => (
      row.touchMode === 'pending' && row.exceededSlop === true
        ? { ...row, action: 'move-drag' as const }
        : row
    ));
    expect(decideMacTouchMove({ isCurrentOwner: true, touchMode: 'pending', exceededSlop: true, hasDelta: true, throttled: false }, swapped))
      .toBe('move-drag');
  });

  it('decides long-press timer promotion with table swap', () => {
    expect(decideMacTouchLongPress({ matchesPendingPointer: false, isCurrentOwner: true })).toBe('noop');
    expect(decideMacTouchLongPress({ matchesPendingPointer: true, isCurrentOwner: false })).toBe('clear-stale');
    expect(decideMacTouchLongPress({ matchesPendingPointer: true, isCurrentOwner: true })).toBe('promote-to-drag');

    const swapped = MAC_TOUCH_LONG_PRESS_RULES.map((row) => (
      row.matchesPendingPointer === true && row.isCurrentOwner === true
        ? { ...row, action: 'clear-stale' as const }
        : row
    ));
    expect(decideMacTouchLongPress({ matchesPendingPointer: true, isCurrentOwner: true }, swapped)).toBe('clear-stale');
  });

  it('resolves panel videos and cropped-box point guards without hidden loops', () => {
    const pv1 = { id: 'a', parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) } };
    const pv2 = { id: 'b', parentElement: { getBoundingClientRect: () => ({ left: 100, top: 0, width: 100, height: 100 }) } };
    const fallback = { id: 'fb', parentElement: null };

    expect(resolvePanelVideoAtPoint([pv1, pv2], 150, 50, fallback)).toBe(pv2);
    expect(resolvePanelVideoAtPoint([pv1, pv2], 250, 50, fallback)).toBe(fallback);
    expect(resolvePanelVideoAtPoint([], 50, 50, fallback)).toBe(fallback);

    expect(isPointBlockedByCroppedBox(50, 50, { left: 0, top: 0, width: 100, height: 100 })).toBe(false);
    expect(isPointBlockedByCroppedBox(150, 50, { left: 0, top: 0, width: 100, height: 100 })).toBe(true);
    expect(isPointBlockedByCroppedBox(150, 50, { left: 0, top: 0, width: 0, height: 0 })).toBe(false);
    expect(isPointBlockedByCroppedBox(150, 50, undefined)).toBe(false);
  });
});
