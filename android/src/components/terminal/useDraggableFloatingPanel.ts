import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const LONG_PRESS_MS = 260;
const MOUSE_DRAG_SLOP_PX = 6;
const TOUCH_CANCEL_SLOP_PX = 8;
const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, label, summary, [data-no-panel-drag="true"]';

export interface FloatingPanelOffset {
  readonly x: number;
  readonly y: number;
}

export interface DraggableFloatingPanelOptions {
  readonly enabled?: boolean;
  readonly resetKey?: string | number;
}

interface ActiveGesture {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly originX: number;
  readonly originY: number;
  readonly rect: { left: number; top: number; width: number; height: number };
  dragging: boolean;
  timer: number | null;
}

function isInteractiveTarget(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  if (!hit) return false;
  if (currentTarget instanceof Element && hit === currentTarget) return false;
  return true;
}

function clampOffsetToViewport(
  nextX: number,
  nextY: number,
  rect: { left: number; top: number; width: number; height: number },
): FloatingPanelOffset {
  const vw = typeof window !== 'undefined' ? (window.visualViewport?.width || window.innerWidth || 0) : 0;
  const vh = typeof window !== 'undefined' ? (window.visualViewport?.height || window.innerHeight || 0) : 0;
  if (vw <= 0 || vh <= 0) {
    return { x: Math.round(nextX), y: Math.round(nextY) };
  }
  const minVisibleX = Math.min(64, Math.max(24, rect.width));
  const minVisibleY = Math.min(44, Math.max(24, rect.height));
  const baseLeft = rect.left;
  const baseTop = rect.top;
  const targetLeft = Math.max(minVisibleX - rect.width, Math.min(vw - minVisibleX, baseLeft + nextX));
  const targetTop = Math.max(0, Math.min(vh - minVisibleY, baseTop + nextY));
  return {
    x: Math.round(targetLeft - baseLeft),
    y: Math.round(targetTop - baseTop),
  };
}

export function useDraggableFloatingPanel(options: DraggableFloatingPanelOptions = {}) {
  const { enabled = true, resetKey } = options;
  const [offset, setOffset] = useState<FloatingPanelOffset>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const offsetRef = useRef<FloatingPanelOffset>(offset);
  offsetRef.current = offset;
  const gestureRef = useRef<ActiveGesture | null>(null);
  const panelNodeRef = useRef<HTMLElement | null>(null);
  const suppressClickUntilRef = useRef(0);

  const resetOffset = useCallback(() => {
    setOffset((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
  }, []);

  useEffect(() => {
    if (!enabled) {
      resetOffset();
    }
  }, [enabled, resetOffset]);

  useEffect(() => {
    if (resetKey !== undefined) {
      resetOffset();
    }
  }, [resetKey, resetOffset]);

  const clearTimer = useCallback((g: ActiveGesture | null) => {
    if (g && g.timer !== null) {
      window.clearTimeout(g.timer);
      g.timer = null;
    }
  }, []);

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      const dx = event.clientX - g.startX;
      const dy = event.clientY - g.startY;
      if (!g.dragging) {
        if (event.pointerType === 'mouse' && g.timer === null) {
          if (Math.hypot(dx, dy) >= MOUSE_DRAG_SLOP_PX) {
            g.dragging = true;
            setIsDragging(true);
          } else {
            return;
          }
        } else {
          if (Math.hypot(dx, dy) > TOUCH_CANCEL_SLOP_PX) {
            clearTimer(g);
            gestureRef.current = null;
          }
          return;
        }
      }
      event.preventDefault();
      const clamped = clampOffsetToViewport(g.originX + dx, g.originY + dy, g.rect);
      setOffset(clamped);
    };

    const handleFinish = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      clearTimer(g);
      gestureRef.current = null;
      if (g.dragging) {
        suppressClickUntilRef.current = Date.now() + 220;
        setIsDragging(false);
      }
    };

    window.addEventListener('pointermove', handleMove, { passive: false });
    window.addEventListener('pointerup', handleFinish);
    window.addEventListener('pointercancel', handleFinish);
    return () => {
      clearTimer(gestureRef.current);
      gestureRef.current = null;
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleFinish);
      window.removeEventListener('pointercancel', handleFinish);
    };
  }, [clearTimer]);

  const startGesture = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    mode: 'header' | 'body',
  ) => {
    if (!enabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (gestureRef.current) return;
    if (isInteractiveTarget(event.target, event.currentTarget)) return;
    const panelEl = panelNodeRef.current ?? event.currentTarget;
    const rawRect = panelEl.getBoundingClientRect();
    const origin = offsetRef.current;
    const baseRect = {
      left: rawRect.left - origin.x,
      top: rawRect.top - origin.y,
      width: rawRect.width || 240,
      height: rawRect.height || 160,
    };
    const shouldLongPress = mode === 'body' || event.pointerType !== 'mouse';
    const timer = shouldLongPress
      ? window.setTimeout(() => {
          const current = gestureRef.current;
          if (!current || current.pointerId !== event.pointerId) return;
          current.timer = null;
          current.dragging = true;
          setIsDragging(true);
        }, LONG_PRESS_MS)
      : null;
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      rect: baseRect,
      dragging: false,
      timer,
    };
  }, [enabled]);

  const onHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    startGesture(event, 'header');
  }, [startGesture]);

  const onBodyPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    startGesture(event, 'body');
  }, [startGesture]);

  const onHeaderDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target, event.currentTarget)) return;
    resetOffset();
  }, [resetOffset]);

  const onClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (Date.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const hasOffset = offset.x !== 0 || offset.y !== 0;
  const panelStyle: CSSProperties = {
    ...(hasOffset ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` } : {}),
    ...(isDragging ? { zIndex: 160, opacity: 0.96, userSelect: 'none' as const } : {}),
  };

  return {
    offset,
    isDragging,
    resetOffset,
    panelStyle,
    panelRef: useCallback((node: HTMLElement | null) => {
      panelNodeRef.current = node;
    }, []),
    headerDragProps: {
      onPointerDown: onHeaderPointerDown,
      onDoubleClick: onHeaderDoubleClick,
      style: {
        cursor: enabled ? (isDragging ? 'grabbing' : 'grab') : undefined,
        touchAction: enabled ? ('none' as const) : undefined,
        userSelect: enabled ? ('none' as const) : undefined,
      },
    },
    bodyDragProps: {
      onPointerDown: onBodyPointerDown,
      onClickCapture,
    },
  };
}
