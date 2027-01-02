import { useEffect, useRef, useState } from 'react';
import { getBrowserStorage } from '../../lib/browser-storage';

export interface HubFloatingOrbProps {
  onOpenHub: () => void;
  onDropFiles: (files: File[]) => void;
  badgeCount?: number;
}

const ORB_POS_STORAGE_KEY = 'zterm:hub-orb-pos:v1';
const ORB_SIZE_PX = 52;

function readInitialPosition(): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const fallback = {
    left: Math.max(12, vw - ORB_SIZE_PX - 16),
    top: Math.max(76, Math.round(vh * 0.42)),
  };
  try {
    const raw = getBrowserStorage()?.getItem(ORB_POS_STORAGE_KEY);
    if ((!raw)) { return fallback; }
    const parsed = JSON.parse(raw!) as { left?: unknown; top?: unknown };
    if ((typeof parsed.left === 'number' && typeof parsed.top === 'number')) {
      const liveLeft = parsed.left as number;
      const liveTop = parsed.top as number;
      return {
        left: Math.min(Math.max(8, vw - ORB_SIZE_PX - 8), Math.max(8, liveLeft)),
        top: Math.min(Math.max(60, vh - ORB_SIZE_PX - 60), Math.max(60, liveTop)),
      };
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function HubFloatingOrb({ onOpenHub, onDropFiles, badgeCount = 0 }: HubFloatingOrbProps) {
  const [pos, setPos] = useState<{ left: number; top: number }>(() => readInitialPosition());
  const [dragHover, setDragHover] = useState(false);
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const handleResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setPos((cur) => ({
        left: Math.min(Math.max(8, vw - ORB_SIZE_PX - 8), Math.max(8, cur.left)),
        top: Math.min(Math.max(60, vh - ORB_SIZE_PX - 60), Math.max(60, cur.top)),
      }));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const persistPos = (next: { left: number; top: number }) => {
    try {
      getBrowserStorage()?.setItem(ORB_POS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const beginDrag = (clientX: number, clientY: number) => {
    dragStateRef.current = {
      startX: clientX,
      startY: clientY,
      originLeft: pos.left,
      originTop: pos.top,
      moved: false,
    };
  };

  const moveDrag = (clientX: number, clientY: number) => {
const drag = dragStateRef.current;
if ((!drag)) return undefined;
const dx = clientX - drag.startX;
const dy = clientY - drag.startY;
if ((!drag.moved && Math.hypot(dx, dy) < 6)) return undefined;
drag.moved = true;
const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
const next = {
      left: Math.min(Math.max(8, vw - ORB_SIZE_PX - 8), Math.max(8, Math.round(drag.originLeft + dx))),
      top: Math.min(Math.max(60, vh - ORB_SIZE_PX - 60), Math.max(60, Math.round(drag.originTop + dy))),
    };
setPos(next);
return undefined;
};

  const endDrag = () => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
        if ((drag?.moved)) {
      suppressClickRef.current = true;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
      setPos((cur) => {
        const snapped = {
          left: (cur.left + ORB_SIZE_PX / 2) < vw / 2 ? 12 : Math.max(12, vw - ORB_SIZE_PX - 12),
          top: cur.top,
        };
        persistPos(snapped);
        return snapped;
      });
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 120);
    }
  };

  return (
    <button
      type="button"
      data-testid="hub-floating-orb"
      data-drag-hover={dragHover ? 'true' : undefined}
      aria-label="中转站浮标（点击打开或拖入文件图片吸入）"
      title="中转站（点击打开 / 拖入文件或图片直接吸入）"
      onPointerDown={(e) => {
        e.stopPropagation();
        beginDrag(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => moveDrag(e.clientX, e.clientY)}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragHover(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
                if ((!dragHover)) setDragHover(true);
      }}
      onDragLeave={(e) => {
        e.stopPropagation();
        setDragHover(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragHover(false);
        const files = Array.from(e.dataTransfer?.files ?? []);
                if ((files.length > 0)) onDropFiles(files);
      }}
      onClick={() => {
if ((suppressClickRef.current)) return undefined;
onOpenHub();
return undefined;
}}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: ORB_SIZE_PX,
        height: ORB_SIZE_PX,
        borderRadius: 999,
        zIndex: 80,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        border: dragHover
          ? '1px solid var(--design-outline-strong, var(--zterm-panel-border))'
          : '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
        background: dragHover
          ? 'var(--design-selected-strong, var(--zterm-panel-active))'
          : 'var(--design-surface-raised, var(--zterm-panel-surface))',
        color: 'var(--design-text, var(--zterm-panel-text))',
        transition: 'background 140ms cubic-bezier(0.2, 0, 0, 1)',
        touchAction: 'none',
        cursor: 'grab',
        fontSize: 11,
        fontWeight: 600,
        padding: 0,
      }}
    >
      <span>{dragHover ? '吸入' : '中转'}</span>
      {badgeCount > 0 && !dragHover ? (
        <span
          data-testid="hub-floating-orb-badge"
          style={{
            position: 'absolute',
            top: -3,
            right: -3,
            minWidth: 16,
            height: 16,
            borderRadius: 999,
            background: 'var(--design-success, var(--zterm-settings-success))',
            color: 'var(--design-on-primary, var(--zterm-settings-accent-text))',
            fontSize: 11,
            fontWeight: 600,
            lineHeight: '16px',
            padding: '0 4px',
          }}
        >
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      ) : null}
    </button>
  );
}
