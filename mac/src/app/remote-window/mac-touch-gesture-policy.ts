// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import { isPointInsideRect, type ViewportClientRect } from './mac-stage-context-menu-policy';

export type MacTouchGestureMode = 'none' | 'pending' | 'scroll' | 'drag';

export type MacTouchPointerDownAction = 'touch-gesture' | 'remote-pointer';

export interface MacTouchPointerDownRule {
  readonly isTouchPointer?: boolean;
  readonly isAndroidTarget?: boolean;
  readonly action: MacTouchPointerDownAction;
}

export const MAC_TOUCH_POINTER_DOWN_RULES: readonly MacTouchPointerDownRule[] = Object.freeze([
  { isTouchPointer: true, isAndroidTarget: false, action: 'touch-gesture' },
  { action: 'remote-pointer' },
]);

export function decideMacTouchPointerDown(
  facts: { readonly isTouchPointer: boolean; readonly isAndroidTarget: boolean },
  rules: readonly MacTouchPointerDownRule[] = MAC_TOUCH_POINTER_DOWN_RULES,
): MacTouchPointerDownAction {
  return decideWorkspaceOrdered(rules, {
    isTouchPointer: facts.isTouchPointer,
    isAndroidTarget: facts.isAndroidTarget,
  }).action;
}

export type MacTouchSettleAction = 'noop' | 'click' | 'scroll-end' | 'pointer-up';

export interface MacTouchSettleRule {
  readonly hasTouch?: boolean;
  readonly touchMode?: MacTouchGestureMode;
  readonly isCurrentOwner?: boolean;
  readonly settleMode?: 'cancel' | 'up';
  readonly clearTimer: boolean;
  readonly action: MacTouchSettleAction;
}

export const MAC_TOUCH_SETTLE_RULES: readonly MacTouchSettleRule[] = Object.freeze([
  { hasTouch: false, clearTimer: false, action: 'noop' },
  { hasTouch: true, touchMode: 'pending', isCurrentOwner: true, settleMode: 'up', clearTimer: true, action: 'click' },
  { hasTouch: true, touchMode: 'pending', clearTimer: true, action: 'noop' },
  { hasTouch: true, touchMode: 'scroll', isCurrentOwner: true, clearTimer: false, action: 'scroll-end' },
  { hasTouch: true, touchMode: 'drag', isCurrentOwner: true, clearTimer: false, action: 'pointer-up' },
  { clearTimer: false, action: 'noop' },
]);

export function decideMacTouchSettle(
  facts: {
    readonly hasTouch: boolean;
    readonly touchMode: MacTouchGestureMode;
    readonly isCurrentOwner: boolean;
    readonly settleMode: 'cancel' | 'up';
  },
  rules: readonly MacTouchSettleRule[] = MAC_TOUCH_SETTLE_RULES,
): { readonly clearTimer: boolean; readonly action: MacTouchSettleAction } {
  const row = decideWorkspaceOrdered(rules, {
    hasTouch: facts.hasTouch,
    touchMode: facts.touchMode,
    isCurrentOwner: facts.isCurrentOwner,
    settleMode: facts.settleMode,
  });
  return { clearTimer: row.clearTimer, action: row.action };
}

export type MacTouchMoveAction =
  | 'cancel-stale-owner'
  | 'ignore-slop'
  | 'start-scroll'
  | 'update-scroll'
  | 'ignore-zero-scroll'
  | 'throttle-drag'
  | 'move-drag';

export interface MacTouchMoveRule {
  readonly isCurrentOwner?: boolean;
  readonly touchMode?: Exclude<MacTouchGestureMode, 'none'>;
  readonly exceededSlop?: boolean;
  readonly hasDelta?: boolean;
  readonly throttled?: boolean;
  readonly action: MacTouchMoveAction;
}

export const MAC_TOUCH_MOVE_RULES: readonly MacTouchMoveRule[] = Object.freeze([
  { isCurrentOwner: false, action: 'cancel-stale-owner' },
  { isCurrentOwner: true, touchMode: 'pending', exceededSlop: false, action: 'ignore-slop' },
  { isCurrentOwner: true, touchMode: 'pending', exceededSlop: true, action: 'start-scroll' },
  { isCurrentOwner: true, touchMode: 'scroll', hasDelta: false, action: 'ignore-zero-scroll' },
  { isCurrentOwner: true, touchMode: 'scroll', hasDelta: true, action: 'update-scroll' },
  { isCurrentOwner: true, touchMode: 'drag', throttled: true, action: 'throttle-drag' },
  { isCurrentOwner: true, touchMode: 'drag', throttled: false, action: 'move-drag' },
  { action: 'cancel-stale-owner' },
]);

export function decideMacTouchMove(
  facts: {
    readonly isCurrentOwner: boolean;
    readonly touchMode: Exclude<MacTouchGestureMode, 'none'>;
    readonly exceededSlop: boolean;
    readonly hasDelta: boolean;
    readonly throttled: boolean;
  },
  rules: readonly MacTouchMoveRule[] = MAC_TOUCH_MOVE_RULES,
): MacTouchMoveAction {
  return decideWorkspaceOrdered(rules, facts).action;
}

export type MacTouchLongPressAction = 'noop' | 'clear-stale' | 'promote-to-drag';

export interface MacTouchLongPressRule {
  readonly matchesPendingPointer?: boolean;
  readonly isCurrentOwner?: boolean;
  readonly action: MacTouchLongPressAction;
}

export const MAC_TOUCH_LONG_PRESS_RULES: readonly MacTouchLongPressRule[] = Object.freeze([
  { matchesPendingPointer: false, action: 'noop' },
  { matchesPendingPointer: true, isCurrentOwner: false, action: 'clear-stale' },
  { matchesPendingPointer: true, isCurrentOwner: true, action: 'promote-to-drag' },
  { action: 'noop' },
]);

export function decideMacTouchLongPress(
  facts: { readonly matchesPendingPointer: boolean; readonly isCurrentOwner: boolean },
  rules: readonly MacTouchLongPressRule[] = MAC_TOUCH_LONG_PRESS_RULES,
): MacTouchLongPressAction {
  return decideWorkspaceOrdered(rules, {
    matchesPendingPointer: facts.matchesPendingPointer,
    isCurrentOwner: facts.isCurrentOwner,
  }).action;
}

export function resolvePanelVideoAtPoint<T extends { readonly parentElement: { getBoundingClientRect(): ViewportClientRect } | null }>(
  panelVideos: ArrayLike<T> | undefined,
  clientX: number,
  clientY: number,
  fallbackVideo: T | null,
): T | null {
  const hit = panelVideos && panelVideos.length > 0
    ? Array.from(panelVideos).find((pv) => {
        const host = pv.parentElement;
        return Boolean(host && isPointInsideRect(clientX, clientY, host.getBoundingClientRect()));
      })
    : undefined;
  return hit ?? fallbackVideo;
}

export function isPointBlockedByCroppedBox(
  clientX: number,
  clientY: number,
  boxRect: ViewportClientRect | undefined,
): boolean {
  return Boolean(
    boxRect
    && boxRect.width > 0
    && boxRect.height > 0
    && !isPointInsideRect(clientX, clientY, boxRect),
  );
}
