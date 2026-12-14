import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type TouchEvent } from 'react';
import { useSharedDraggableDrag } from './draggable-bubble-shared';

// Only the collapsed entry moves. Its real corner remains the layout anchor for
// the expanded card, including the global composer and native IME.
export function useStreamCornerDrag(edge: 'top' | 'bottom', expanded: boolean) {
  const [offset, setOffset] = useState(0);
  const node = useRef<HTMLElement | null>(null);
  const viewport = useRef<HTMLElement | null>(null);
  const range = useRef({ home: 0, min: 0, max: 0 });
  const suppress = useRef(false);
  const drag = useSharedDraggableDrag({
    getRect: () => {
      const trigger = node.current;
      const host = trigger?.closest<HTMLElement>('[data-workspace-controls], [data-testid="remote-window-locked-overlay"]');
      if (!trigger || !host || expanded) return null;
      const box = host.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      const home = rect.top - offset;
      // Keep the opposite button reachable, even on a short split pane.
      const middle = box.top + box.height / 2;
      viewport.current = host;
      range.current = edge === 'top'
        ? { home, min: home, max: Math.max(home, middle - rect.height - 2) }
        : { home, min: Math.min(home, middle + 2), max: home };
      return rect;
    },
    clampPosition: (_, y) => {
      const { home, min, max } = range.current;
      return { x: 0, y: Math.round(Math.min(max, Math.max(min, y)) - home) };
    },
    onPositionChange: ({ y }) => setOffset(y),
    onDragActive: () => { suppress.current = true; },
    onDragFinished: () => { node.current = null; },
  });
  const moved = offset !== 0;
  useLayoutEffect(() => {
    if (!moved) return;
    const host = viewport.current;
    if (!host || expanded) {
      setOffset(0);
      return;
    }
    const { width, height } = host.getBoundingClientRect();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const next = host.getBoundingClientRect();
      if (width !== next.width || height !== next.height) setOffset(0);
    });
    observer?.observe(host);
    return () => observer?.disconnect();
  }, [expanded, moved]);
  return {
    style: { touchAction: 'none', translate: offset && !expanded ? `0 ${offset}px` : undefined },
    handlers: {
      ...drag,
      onPointerDown(event: PointerEvent<HTMLElement>) {
        event.stopPropagation();
        suppress.current = false;
        node.current = event.currentTarget;
        drag.onPointerDown(event);
      },
      onTouchStart(event: TouchEvent<HTMLElement>) {
        event.stopPropagation();
        suppress.current = false;
        node.current = event.currentTarget;
        drag.onTouchStart(event);
      },
      onClickCapture(event: MouseEvent<HTMLElement>) {
        if (!suppress.current) return;
        suppress.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
