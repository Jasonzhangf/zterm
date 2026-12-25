import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const MOUSE_SLOP_PX = 5;
const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, label, summary, [data-no-panel-drag="true"]';

interface DragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly originX: number;
  readonly originY: number;
  readonly baseLeft: number;
  readonly baseTop: number;
  readonly width: number;
  readonly height: number;
  dragging: boolean;
}

function isInteractive(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  if (!hit) return false;
  return !(currentTarget instanceof Element && hit === currentTarget);
}

export function useMacFloatingHeaderDrag() {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<DragSession | null>(null);

  const resetOffset = useCallback(() => {
    setOffset((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
  }, []);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const s = sessionRef.current;
      if (!s || s.pointerId !== event.pointerId) return;
      const dx = event.clientX - s.startX;
      const dy = event.clientY - s.startY;
      if (!s.dragging) {
        if (Math.hypot(dx, dy) < MOUSE_SLOP_PX) return;
        s.dragging = true;
        setDragging(true);
      }
      const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
      const rawX = s.originX + dx;
      const rawY = s.originY + dy;
      if (vw > 0 && vh > 0) {
        const minX = 64 - s.width;
        const maxX = vw - 64;
        const left = Math.max(minX, Math.min(maxX, s.baseLeft + rawX));
        const top = Math.max(0, Math.min(vh - 44, s.baseTop + rawY));
        setOffset({ x: Math.round(left - s.baseLeft), y: Math.round(top - s.baseTop) });
      } else {
        setOffset({ x: Math.round(rawX), y: Math.round(rawY) });
      }
    };
    const onEnd = (event: PointerEvent) => {
      const s = sessionRef.current;
      if (!s || s.pointerId !== event.pointerId) return;
      sessionRef.current = null;
      if (s.dragging) setDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      sessionRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }, []);

  const onHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || sessionRef.current) return;
    if (isInteractive(event.target, event.currentTarget)) return;
    event.stopPropagation();
    const el = panelRef.current ?? event.currentTarget;
    const rect = el.getBoundingClientRect();
    const origin = offsetRef.current;
    sessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      baseLeft: rect.left - origin.x,
      baseTop: rect.top - origin.y,
      width: rect.width || 280,
      height: rect.height || 180,
      dragging: false,
    };
  }, []);

  const onHeaderDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (isInteractive(event.target, event.currentTarget)) return;
    resetOffset();
  }, [resetOffset]);

  const hasOffset = offset.x !== 0 || offset.y !== 0;
  const panelStyle: CSSProperties = hasOffset
    ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }
    : {};

  return {
    panelRef,
    panelStyle,
    offset,
    dragging,
    resetOffset,
    headerDragProps: {
      onPointerDown: onHeaderPointerDown,
      onDoubleClick: onHeaderDoubleClick,
      style: {
        cursor: dragging ? 'grabbing' : 'grab',
        userSelect: 'none' as const,
      },
    },
  };
}
