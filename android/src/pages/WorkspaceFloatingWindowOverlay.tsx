// @policy-table
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import ztermAppLogoUrl from '../../../assets/logo.png';

export interface WorkspaceFloatingWindowEntry {
  readonly paneId: string;
  readonly title: string;
  readonly sourceAspect?: number;
  readonly renderPreview?: () => ReactNode;
}

export interface WorkspaceFloatingWindowOverlayProps {
  readonly entries: readonly WorkspaceFloatingWindowEntry[];
  readonly floatingPaneId: string;
  readonly minimizedToOrb: boolean;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly onSelectFloatingPane: (paneId: string) => void;
  readonly onToggleMinimizedToOrb: (orb: boolean) => void;
  readonly onRestoreFromOrb?: (paneId: string) => void;
  readonly onPromoteToMain: (paneId: string) => void;
  readonly onCloseFloating: () => void;
}

const FLOATING_HEADER_HEIGHT_PX = 34;
const FLOATING_ORB_SIZE_PX = 52;
const FLOATING_MIN_WIDTH_PX = 168;

function clampAspect(raw: number | undefined): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.min(2.4, Math.max(0.4, raw))
    : 16 / 10;
}

function clampRectIntoViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const maxX = Math.max(8, viewportWidth - width - 8);
  const maxY = Math.max(8, viewportHeight - height - 8);
  return {
    x: Math.min(maxX, Math.max(8, Math.round(x))),
    y: Math.min(maxY, Math.max(8, Math.round(y))),
  };
}

export function WorkspaceFloatingWindowOverlay({
  entries,
  floatingPaneId,
  minimizedToOrb,
  viewportWidth,
  viewportHeight,
  onSelectFloatingPane,
  onToggleMinimizedToOrb,
  onRestoreFromOrb,
  onPromoteToMain,
  onCloseFloating,
}: WorkspaceFloatingWindowOverlayProps) {
  const activeEntry = entries.find((entry) => entry.paneId === floatingPaneId) ?? entries[0] ?? null;
  const safeVw = Math.max(320, viewportWidth || (typeof window !== 'undefined' ? window.innerWidth : 390));
  const safeVh = Math.max(320, viewportHeight || (typeof window !== 'undefined' ? window.innerHeight : 844));
  const maxFloatWidth = Math.max(FLOATING_MIN_WIDTH_PX, Math.round(safeVw * 0.78));
  const defaultWidth = Math.min(maxFloatWidth, Math.max(FLOATING_MIN_WIDTH_PX, Math.round(safeVw * 0.48)));

  const aspect = clampAspect(activeEntry?.sourceAspect);
  const [boxWidth, setBoxWidth] = useState<number>(defaultWidth);
  const [boxPos, setBoxPos] = useState<{ x: number; y: number }>(() => ({
    x: Math.max(8, safeVw - defaultWidth - 12),
    y: 64,
  }));
  const [orbPos, setOrbPos] = useState<{ x: number; y: number }>(() => ({
    x: Math.max(8, safeVw - FLOATING_ORB_SIZE_PX - 12),
    y: 84,
  }));

  const clampedWidth = Math.min(maxFloatWidth, Math.max(FLOATING_MIN_WIDTH_PX, Math.round(boxWidth)));
  const maxContentH = Math.max(120, Math.round(safeVh * 0.65) - FLOATING_HEADER_HEIGHT_PX);
  const contentHeight = Math.min(maxContentH, Math.max(96, Math.round(clampedWidth / aspect)));
  const totalHeight = FLOATING_HEADER_HEIGHT_PX + contentHeight;
  const clampedBoxPos = clampRectIntoViewport(boxPos.x, boxPos.y, clampedWidth, totalHeight, safeVw, safeVh);
  const clampedOrbPos = clampRectIntoViewport(orbPos.x, orbPos.y, FLOATING_ORB_SIZE_PX, FLOATING_ORB_SIZE_PX, safeVw, safeVh);

  const dragStateRef = useRef<{
    kind: 'move-box' | 'resize-box' | 'move-orb';
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originWidth: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    setBoxPos((prev) => clampRectIntoViewport(prev.x, prev.y, clampedWidth, totalHeight, safeVw, safeVh));
  }, [clampedWidth, totalHeight, safeVw, safeVh]);

  const beginDrag = (kind: 'move-box' | 'resize-box' | 'move-orb', event: ReactPointerEvent<HTMLElement>) => {
    event.stopPropagation();
    dragStateRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: kind === 'move-orb' ? clampedOrbPos.x : clampedBoxPos.x,
      originY: kind === 'move-orb' ? clampedOrbPos.y : clampedBoxPos.y,
      originWidth: clampedWidth,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    return (!drag || drag.pointerId !== event.pointerId) ? undefined : (() => {
      event.stopPropagation();
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const moved = drag.moved || Math.hypot(dx, dy) > 6;
      dragStateRef.current = { ...drag, moved };
      drag.kind === 'resize-box'
        ? setBoxWidth(Math.min(maxFloatWidth, Math.max(FLOATING_MIN_WIDTH_PX, Math.round(drag.originWidth + dx))))
        : drag.kind === 'move-orb'
          ? setOrbPos(clampRectIntoViewport(drag.originX + dx, drag.originY + dy, FLOATING_ORB_SIZE_PX, FLOATING_ORB_SIZE_PX, safeVw, safeVh))
          : setBoxPos(clampRectIntoViewport(drag.originX + dx, drag.originY + dy, clampedWidth, totalHeight, safeVw, safeVh));
    })();
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>, onTapOrb?: () => void) => {
    const drag = dragStateRef.current;
    return (!drag || drag.pointerId !== event.pointerId) ? undefined : (() => {
      event.stopPropagation();
      dragStateRef.current = null;
      (!drag.moved && onTapOrb ? onTapOrb() : undefined);
    })();
  };

  return (!activeEntry) ? null : minimizedToOrb ? (
    <button
      type="button"
      data-testid="workspace-floating-orb"
      aria-label="恢复悬浮窗"
      title={`点击展开回到 ${activeEntry.title}`}
      onPointerDown={(e) => beginDrag('move-orb', e)}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endDrag(e, () => (
        onRestoreFromOrb
          ? onRestoreFromOrb(activeEntry.paneId)
          : onToggleMinimizedToOrb(false)
      ))}
      onPointerCancel={() => { dragStateRef.current = null; }}
      style={{
        position: 'fixed',
        left: clampedOrbPos.x,
        top: clampedOrbPos.y,
        zIndex: 75,
        border: 'none',
        background: 'transparent',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 3,
        padding: 0,
        touchAction: 'none',
        cursor: 'pointer',
      }}
    >
      <span
        style={{
          width: FLOATING_ORB_SIZE_PX,
          height: FLOATING_ORB_SIZE_PX,
          borderRadius: 999,
          border: '1.5px solid rgba(255, 255, 255, 0.28)',
          background: 'rgba(15, 23, 42, 0.85)',
          boxShadow: '0 10px 24px rgba(0, 0, 0, 0.48)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <img
          src={ztermAppLogoUrl}
          alt="ZTerm"
          draggable={false}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            borderRadius: 999,
            display: 'block',
            pointerEvents: 'none',
          }}
        />
      </span>
      <span
        data-testid="workspace-floating-orb-label"
        style={{
          maxWidth: 88,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 10,
          lineHeight: '14px',
          padding: '1px 6px',
          borderRadius: 999,
          background: 'rgba(15, 23, 42, 0.88)',
          color: '#f8fafc',
          border: '1px solid rgba(255, 255, 255, 0.18)',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
          pointerEvents: 'none',
        }}
      >
        {activeEntry.title}
      </span>
    </button>
  ) : (
    <section
      data-testid="workspace-floating-window"
      data-floating-pane-id={activeEntry.paneId}
      data-floating-aspect={aspect.toFixed(4)}
      aria-label={`悬浮窗口 ${activeEntry.title}`}
      style={{
        position: 'fixed',
        left: clampedBoxPos.x,
        top: clampedBoxPos.y,
        width: clampedWidth,
        height: totalHeight,
        zIndex: 75,
        borderRadius: 12,
        overflow: 'hidden',
        border: '1px solid rgba(148, 163, 184, 0.42)',
        background: '#0f172a',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <header
        data-testid="workspace-floating-header"
        onPointerDown={(e) => beginDrag('move-box', e)}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => endDrag(e)}
        onPointerCancel={() => { dragStateRef.current = null; }}
        style={{
          height: FLOATING_HEADER_HEIGHT_PX,
          minHeight: FLOATING_HEADER_HEIGHT_PX,
          padding: '0 6px',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          background: 'rgba(15, 23, 42, 0.96)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
          color: '#f1f5f9',
          touchAction: 'none',
        }}
      >
        <select
          data-testid="workspace-floating-source-switcher"
          aria-label="切换悬浮窗目标"
          value={activeEntry.paneId}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => onSelectFloatingPane(e.target.value)}
          style={{
            flex: 1,
            minWidth: 0,
            height: 24,
            borderRadius: 6,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            background: '#1e293b',
            color: '#f8fafc',
            fontSize: 11,
            padding: '0 4px',
          }}
        >
          {entries.map((entry) => (
            <option key={entry.paneId} value={entry.paneId}>
              {entry.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="workspace-floating-minimize-orb"
          aria-label="缩小为悬浮球"
          title="缩小为悬浮小球"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onToggleMinimizedToOrb(true)}
          style={{
            height: 24,
            padding: '0 6px',
            borderRadius: 6,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            background: '#1e293b',
            color: '#e2e8f0',
            fontSize: 10,
            flexShrink: 0,
          }}
        >
          缩球
        </button>
        <button
          type="button"
          data-testid="workspace-floating-promote"
          aria-label="切回主屏"
          title="在主屏显示该窗口并关闭浮窗"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onPromoteToMain(activeEntry.paneId)}
          style={{
            height: 24,
            padding: '0 6px',
            borderRadius: 6,
            border: '1px solid rgba(56, 189, 248, 0.45)',
            background: 'rgba(14, 165, 233, 0.2)',
            color: '#bae6fd',
            fontSize: 10,
            flexShrink: 0,
          }}
        >
          主屏
        </button>
        <button
          type="button"
          data-testid="workspace-floating-close"
          aria-label="关闭悬浮窗"
          title="关闭悬浮窗"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onCloseFloating}
          style={{
            width: 24,
            height: 24,
            padding: 0,
            borderRadius: 6,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            background: '#1e293b',
            color: '#cbd5e1',
            fontSize: 13,
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          ×
        </button>
      </header>
      <div
        data-testid="workspace-floating-body"
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          width: '100%',
          background: '#020617',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'stretch',
          justifyContent: 'stretch',
        }}
      >
        {activeEntry.renderPreview ? activeEntry.renderPreview() : (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: 12 }}>
            {activeEntry.title}
          </div>
        )}
        <div
          data-testid="workspace-floating-resize-handle"
          role="separator"
          aria-label="调整悬浮窗大小"
          onPointerDown={(e) => beginDrag('resize-box', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => endDrag(e)}
          onPointerCancel={() => { dragStateRef.current = null; }}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: 22,
            height: 22,
            cursor: 'nwse-resize',
            touchAction: 'none',
            background: 'linear-gradient(135deg, transparent 50%, rgba(56, 189, 248, 0.72) 50%)',
          }}
        />
      </div>
    </section>
  );
}
