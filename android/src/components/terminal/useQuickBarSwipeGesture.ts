// @policy-table
import { useCallback, useRef, type RefObject, type TouchEvent } from "react";
import { shouldAllowQuickBarShellPointerEvent } from "./terminal-quickbar-shell-guards";

const QUICKBAR_HORIZONTAL_PAN_LOCK_PX = 8;
const QUICKBAR_COLLAPSE_SWIPE_PX = 48;

export interface UseQuickBarSwipeGestureOptions {
  rootRef: RefObject<HTMLDivElement | null>;
  collapseAvailable: boolean;
  collapsed: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

export function useQuickBarSwipeGesture({
  rootRef,
  collapseAvailable,
  collapsed,
  onCollapsedChange,
}: UseQuickBarSwipeGestureOptions) {
  const quickBarPanRef = useRef<{
    active: boolean;
    axis: "horizontal" | "vertical" | null;
    horizontalPanAllowed: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startScrollLeft: number;
  }>({
    active: false,
    axis: null,
    horizontalPanAllowed: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startScrollLeft: 0,
  });

  const collapsedRevealPanRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
  });

  const getQuickBarScrollTracks = useCallback(() => {
const root = rootRef.current;
return (!root) ? (() => {
      return [];
    })() : (() => {
return Array.from(
      root.querySelectorAll<HTMLElement>('[data-quickbar-scroll-track="true"]'),
    );
})();
}, [rootRef]);

  const getQuickBarPrimaryScrollLeft = useCallback(() => {
    return getQuickBarScrollTracks()[0]?.scrollLeft || 0;
  }, [getQuickBarScrollTracks]);

  const setQuickBarScrollLeft = useCallback(
    (nextScrollLeft: number) => {
      const tracks = getQuickBarScrollTracks();
      for (const track of tracks) {
        track.scrollLeft = Math.max(
          0,
          Math.min(nextScrollLeft, Math.max(0, track.scrollWidth - track.clientWidth)),
        );
      }
    },
    [getQuickBarScrollTracks],
  );

  const handleQuickBarRowsTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
const target = event.target as HTMLElement | null;
return (event.touches.length !== 1) ? (() => {
      quickBarPanRef.current.active = false;
      quickBarPanRef.current.axis = null;
      return;
    })() : (() => {
const touch = event.touches[0];
const horizontalPanAllowed = !(
      target?.closest('[data-quickbar-scroll-track="true"]') ||
      shouldAllowQuickBarShellPointerEvent(target)
    );
quickBarPanRef.current = {
      active: true,
      axis: null,
      horizontalPanAllowed,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      startScrollLeft: getQuickBarPrimaryScrollLeft(),
    };
})();
}, [getQuickBarPrimaryScrollLeft]);

  const handleQuickBarRowsTouchMove = useCallback((event: TouchEvent<HTMLDivElement>) => {
const pan = quickBarPanRef.current;
const touch = event.touches[0];
return (!pan.active || !touch || event.touches.length !== 1) ? (() => {
      return;
    })() : (() => {
pan.lastX = touch.clientX;
pan.lastY = touch.clientY;
const deltaX = touch.clientX - pan.startX;
const deltaY = touch.clientY - pan.startY;
for (let __policyOnce1 = (!pan.axis) ? 1 : 0; __policyOnce1-- > 0;) {
      for (let __policyOnce1 = (Math.abs(deltaX) < QUICKBAR_HORIZONTAL_PAN_LOCK_PX &&
        Math.abs(deltaY) < QUICKBAR_HORIZONTAL_PAN_LOCK_PX) ? 1 : 0; __policyOnce1-- > 0;) {
        return;
      }
      pan.axis = Math.abs(deltaX) >= Math.abs(deltaY) ? "horizontal" : "vertical";
    }
return (pan.axis !== "horizontal") ? (() => {
      return;
    })() : (!pan.horizontalPanAllowed) ? (() => {
      return;
    })() : (() => {
event.preventDefault();
setQuickBarScrollLeft(pan.startScrollLeft - deltaX);
})();
})();
}, [setQuickBarScrollLeft]);

  const resetQuickBarRowsGesture = useCallback(() => {
    quickBarPanRef.current.active = false;
    quickBarPanRef.current.axis = null;
  }, []);

  const handleQuickBarRowsTouchEnd = useCallback(() => {
    const pan = quickBarPanRef.current;
    const deltaY = pan.lastY - pan.startY;
    ((pan.active &&
      pan.axis === "vertical" &&
      collapseAvailable &&
      !collapsed &&
      deltaY >= QUICKBAR_COLLAPSE_SWIPE_PX) ? (() => {
      onCollapsedChange?.(true);
    })() : undefined);
    resetQuickBarRowsGesture();
  }, [
    collapseAvailable,
    collapsed,
    onCollapsedChange,
    resetQuickBarRowsGesture,
  ]);

  const handleCollapsedRevealTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
return (event.touches.length !== 1) ? (() => {
      collapsedRevealPanRef.current.active = false;
      return;
    })() : (() => {
const touch = event.touches[0];
collapsedRevealPanRef.current = {
      active: true,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
    };
})();
}, []);

  const handleCollapsedRevealTouchMove = useCallback((event: TouchEvent<HTMLDivElement>) => {
const touch = event.touches[0];
const pan = collapsedRevealPanRef.current;
return (!pan.active || !touch || event.touches.length !== 1) ? (() => {
      return;
    })() : (() => {
pan.lastX = touch.clientX;
pan.lastY = touch.clientY;
const deltaX = touch.clientX - pan.startX;
const deltaY = touch.clientY - pan.startY;
((Math.abs(deltaY) > Math.abs(deltaX) && deltaY < 0) ? (() => {
      event.preventDefault();
      event.stopPropagation();
    })() : undefined);
})();
}, []);

  const handleCollapsedRevealTouchEnd = useCallback(() => {
    const pan = collapsedRevealPanRef.current;
    const deltaX = pan.lastX - pan.startX;
    const deltaY = pan.lastY - pan.startY;
    ((pan.active &&
      Math.abs(deltaY) > Math.abs(deltaX) &&
      deltaY <= -QUICKBAR_COLLAPSE_SWIPE_PX) ? (() => {
      onCollapsedChange?.(false);
    })() : undefined);
    collapsedRevealPanRef.current.active = false;
  }, [onCollapsedChange]);

  const resetCollapsedRevealGesture = useCallback(() => {
    collapsedRevealPanRef.current.active = false;
  }, []);

  return {
    handleQuickBarRowsTouchStart,
    handleQuickBarRowsTouchMove,
    handleQuickBarRowsTouchEnd,
    resetQuickBarRowsGesture,
    handleCollapsedRevealTouchStart,
    handleCollapsedRevealTouchMove,
    handleCollapsedRevealTouchEnd,
    resetCollapsedRevealGesture,
  };
}
