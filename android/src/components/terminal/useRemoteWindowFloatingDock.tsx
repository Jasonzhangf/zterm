import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';

// @table:ui object=RemoteWindowFloatingDock kind=floating_panel_ui module=RemoteWindowBottomDocks
const FLOATING_DOCK_TABLE = {
  quickbar: { label: '快捷栏', width: 356, anchorX: 0, anchorY: 0.8,
    keys: { '--rw-key-min': '30px', '--rw-key-height': '30px', '--rw-key-inset': '6px', '--rw-key-font': '12px' } },
  keyboard: { label: '电脑键盘', width: 560, anchorX: 1, anchorY: 1 },
  composer: { label: '输入面板', width: 440, anchorX: 0.5, anchorY: 0 },
} as const;

type Position = { x: number; y: number };

/** Local DOM placement only. The app's keyboard and the OS IME remain separate surfaces. */
export function useRemoteWindowFloatingDock(
  kind: keyof typeof FLOATING_DOCK_TABLE,
  enabled: boolean,
  visible: boolean,
  panelRef: RefObject<HTMLDivElement | null>,
  imeInsetPx: number,
) {
  const config = FLOATING_DOCK_TABLE[kind];
  const [position, setPosition] = useState<Position | null>(null);
  const [viewport, setViewport] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const dragRef = useRef<{
    pointerId: number; clientX: number; clientY: number; origin: Position; handle: HTMLButtonElement;
  } | null>(null);

  function bounds() {
    const visual = window.visualViewport;
    const left = visual?.offsetLeft ?? 0;
    const top = visual?.offsetTop ?? 0;
    const width = visual?.width ?? window.innerWidth;
    // Either the WebView resizes or the IME overlays it; never subtract the IME twice.
    const bottom = Math.min(top + (visual?.height ?? window.innerHeight), window.innerHeight - imeInsetPx);
    return { left, top, width, height: Math.max(0, bottom - top) };
  }

  function clamp(next: Position, area = bounds()): Position {
    const rect = panelRef.current!.getBoundingClientRect();
    const width = Math.min(rect.width, Math.max(0, area.width - 16));
    const height = Math.min(rect.height, Math.max(0, area.height - 16));
    return {
      x: Math.max(area.left + 8, Math.min(next.x, area.left + area.width - width - 8)),
      y: Math.max(area.top + 8, Math.min(next.y, area.top + area.height - height - 8)),
    };
  }

  function endDrag() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
  }

  useLayoutEffect(() => {
    if (!enabled || !visible || !panelRef.current) return undefined;
    const reposition = () => {
      endDrag();
      const area = bounds();
      setViewport((prev) => prev.left === area.left && prev.top === area.top && prev.width === area.width && prev.height === area.height ? prev : area);
      const rect = panelRef.current!.getBoundingClientRect();
      setPosition((prev) => {
        const next = clamp(prev ?? {
          x: area.left + 8 + Math.max(0, area.width - rect.width - 16) * config.anchorX,
          y: area.top + 8 + Math.max(0, area.height - rect.height - 16) * config.anchorY,
        }, area);
        return prev?.x === next.x && prev?.y === next.y ? prev : next;
      });
    };
    reposition();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
    observer?.observe(panelRef.current);
    window.addEventListener('resize', reposition);
    const visual = window.visualViewport;
    visual?.addEventListener('resize', reposition);
    visual?.addEventListener('scroll', reposition);
    return () => {
      endDrag();
      observer?.disconnect();
      window.removeEventListener('resize', reposition);
      visual?.removeEventListener('resize', reposition);
      visual?.removeEventListener('scroll', reposition);
    };
  }, [enabled, visible, panelRef, imeInsetPx, config]);

  const stopPointer = (event: PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.pointerId === dragRef.current?.pointerId) endDrag();
  };
  const style: CSSProperties | undefined = enabled ? {
    ...(kind === 'quickbar' ? FLOATING_DOCK_TABLE.quickbar.keys : {}),
    position: 'fixed', left: position?.x ?? 8, top: position?.y ?? 8, right: 'auto', bottom: 'auto',
    width: Math.min(config.width, Math.max(0, (viewport.width || window.innerWidth) - 16)),
    maxHeight: Math.max(0, (viewport.height || window.innerHeight) - 16),
    boxSizing: 'border-box', transform: 'none', overflow: 'auto', overscrollBehavior: 'contain',
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridAutoRows: 'max-content', borderRadius: 14,
  } : undefined;

  const handle = enabled ? (
    <button
      type="button"
      aria-label={`拖动${config.label}`}
      data-no-drag="true"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.button !== 0 || dragRef.current || !panelRef.current) return;
        event.preventDefault();
        const rect = panelRef.current.getBoundingClientRect();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
          origin: { x: rect.left, y: rect.top }, handle: event.currentTarget };
      }}
      onPointerMove={(event) => {
        event.stopPropagation();
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        setPosition(clamp({ x: drag.origin.x + event.clientX - drag.clientX, y: drag.origin.y + event.clientY - drag.clientY }));
      }}
      onPointerUp={stopPointer}
      onPointerCancel={stopPointer}
      onLostPointerCapture={stopPointer}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
      style={{ position: 'sticky', top: 0, zIndex: 1, minHeight: kind === 'quickbar' ? 28 : 36, width: '100%', touchAction: 'none',
        userSelect: 'none', cursor: 'move', pointerEvents: 'auto', borderRadius: 10,
        border: '1px solid var(--zterm-panel-border)', background: 'var(--zterm-panel-bg)',
        color: 'var(--zterm-panel-text)', fontSize: 12, fontWeight: 700 }}
    >
      ⠿ {config.label} · 拖动
    </button>
  ) : null;
  return { style, handle };
}
