import { useEffect, useRef, useState } from 'react';
import type { RemoteWindowResolutionScale } from '../lib/remote-window-video-quality';
import type { WorkspaceFloatingWindowEntry } from './WorkspaceFloatingWindowOverlay';

const PICK_TARGET_OPTION_VALUE = '__pick_target__';

const RESOLUTION_LABELS: Readonly<Record<RemoteWindowResolutionScale, string>> = Object.freeze({
  native: '原画',
  '2160p': '4K',
  '1080p': '1080p',
  '720p': '720p',
  half: '流畅',
});

const RESOLUTION_SCALES: readonly RemoteWindowResolutionScale[] = Object.freeze([
  'native',
  '2160p',
  '1080p',
  '720p',
  'half',
]);

export interface WorkspaceFloatingHeaderControlsProps {
  readonly entries: readonly WorkspaceFloatingWindowEntry[];
  readonly activeEntry: WorkspaceFloatingWindowEntry;
  readonly onSelectSource: (key: string) => void;
  readonly onOpenTargetPicker?: () => void;
  readonly resolutionScale?: RemoteWindowResolutionScale;
  readonly onSelectResolutionScale?: (scale: RemoteWindowResolutionScale) => void;
  readonly onRefreshFloating?: () => void;
}

const headerControlStyle = {
  height: 26,
  padding: '0 8px',
  borderRadius: 6,
  border: '1px solid rgba(148, 163, 184, 0.3)',
  background: '#1e293b',
  color: '#e2e8f0',
  fontSize: 11,
  flexShrink: 0,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  whiteSpace: 'nowrap' as const,
} as const;

export function WorkspaceFloatingHeaderControls({
  entries,
  activeEntry,
  onSelectSource,
  onOpenTargetPicker,
  resolutionScale = 'native',
  onSelectResolutionScale,
  onRefreshFloating,
}: WorkspaceFloatingHeaderControlsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 44, left: 12 });
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || menuBtnRef.current?.contains(target))) return;
      setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const toggleMenu = () => {
    if (!menuOpen && menuBtnRef.current) {
      const rect = menuBtnRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const menuW = 196;
      const left = Math.max(8, Math.min(vw - menuW - 8, Math.round(rect.right - menuW)));
      const top = Math.max(8, Math.min(vh - 220, Math.round(rect.bottom + 4)));
      setMenuPos({ top, left });
    }
    setMenuOpen((prev) => !prev);
  };

  const hasControlsMenu = Boolean(onSelectResolutionScale || onOpenTargetPicker || onRefreshFloating);
  const useSingleTargetButton = Boolean(onOpenTargetPicker) && entries.length <= 1;

  return (
    <>
      {useSingleTargetButton ? (
        <button
          type="button"
          data-testid="workspace-floating-source-switcher"
          aria-label="选择浮窗机器与目标"
          title="选择机器或窗口目标"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onOpenTargetPicker?.()}
          style={{
            ...headerControlStyle,
            flex: 1,
            minWidth: 0,
            justifyContent: 'space-between',
            gap: 4,
            color: '#f8fafc',
            overflow: 'hidden',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {activeEntry.title}
          </span>
          <span style={{ opacity: 0.72, flexShrink: 0 }}>▾</span>
        </button>
      ) : (
        <select
          data-testid="workspace-floating-source-switcher"
          aria-label="切换悬浮窗目标"
          value={activeEntry.key}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            if (e.target.value === PICK_TARGET_OPTION_VALUE) {
              onOpenTargetPicker?.();
              return;
            }
            onSelectSource(e.target.value);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            height: 26,
            borderRadius: 6,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            background: '#1e293b',
            color: '#f8fafc',
            fontSize: 11,
            padding: '0 4px',
          }}
        >
          {entries.map((entry) => (
            <option key={entry.key} value={entry.key}>
              {entry.subtitle ? `${entry.title} · ${entry.subtitle}` : entry.title}
            </option>
          ))}
          {onOpenTargetPicker ? (
            <option value={PICK_TARGET_OPTION_VALUE}>＋ 选择机器 / 窗口目标…</option>
          ) : null}
        </select>
      )}
      {onOpenTargetPicker && entries.length > 1 ? (
        <button
          type="button"
          data-testid="workspace-floating-target-picker"
          aria-label="切换浮窗机器与目标"
          title="选择机器或窗口目标"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onOpenTargetPicker()}
          style={headerControlStyle}
        >
          换源
        </button>
      ) : null}
      {hasControlsMenu ? (
        <button
          ref={menuBtnRef}
          type="button"
          data-testid="workspace-floating-resolution-btn"
          aria-label="浮窗画质与目标设置"
          aria-expanded={menuOpen}
          title="调整分辨率与目标"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={toggleMenu}
          style={{
            ...headerControlStyle,
            border: menuOpen
              ? '1px solid var(--zterm-panel-border, rgba(226, 232, 240, 0.45))'
              : '1px solid rgba(148, 163, 184, 0.3)',
            background: menuOpen ? 'var(--zterm-panel-active, #334155)' : '#1e293b',
            color: menuOpen ? 'var(--zterm-panel-active-text, #f8fafc)' : '#e2e8f0',
          }}
        >
          {RESOLUTION_LABELS[resolutionScale] ?? '原画'}
        </button>
      ) : null}
      {menuOpen ? (
        <div
          ref={menuRef}
          role="menu"
          data-testid="workspace-floating-controls-menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: menuPos.top,
            left: menuPos.left,
            width: 196,
            maxHeight: 'calc(100dvh - 24px)',
            overflowY: 'auto',
            zIndex: 100,
            padding: 8,
            borderRadius: 8,
            background: 'var(--zterm-panel-bg, #0f172a)',
            border: '1px solid var(--zterm-panel-border, rgba(148, 163, 184, 0.35))',
            color: 'var(--zterm-panel-text, #f1f5f9)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            boxSizing: 'border-box',
          }}
        >
          {onSelectResolutionScale ? (
            <>
              <div style={{ fontSize: 11, opacity: 0.72, padding: '0 2px' }}>分辨率</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {RESOLUTION_SCALES.map((scale) => {
                  const selected = resolutionScale === scale;
                  return (
                    <button
                      key={scale}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      data-testid={`workspace-floating-resolution-${scale}`}
                      onClick={() => {
                        onSelectResolutionScale(scale);
                        setMenuOpen(false);
                      }}
                      style={{
                        height: 28,
                        padding: '0 8px',
                        borderRadius: 6,
                        fontSize: 11,
                        cursor: 'pointer',
                        border: selected
                          ? '1px solid var(--zterm-panel-border, rgba(226, 232, 240, 0.45))'
                          : '1px solid rgba(148, 163, 184, 0.25)',
                        background: selected ? 'var(--zterm-panel-active, #334155)' : '#1e293b',
                        color: selected ? 'var(--zterm-panel-active-text, #f8fafc)' : '#e2e8f0',
                      }}
                    >
                      {RESOLUTION_LABELS[scale]}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          {onOpenTargetPicker ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-floating-menu-pick-target"
              onClick={() => {
                setMenuOpen(false);
                onOpenTargetPicker();
              }}
              style={{
                height: 30,
                padding: '0 10px',
                borderRadius: 6,
                border: '1px solid rgba(148, 163, 184, 0.28)',
                background: '#1e293b',
                color: '#f8fafc',
                fontSize: 11,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              选择机器 / 替换目标
            </button>
          ) : null}
          {onRefreshFloating ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-floating-menu-refresh"
              onClick={() => {
                setMenuOpen(false);
                onRefreshFloating();
              }}
              style={{
                height: 30,
                padding: '0 10px',
                borderRadius: 6,
                border: '1px solid rgba(148, 163, 184, 0.28)',
                background: '#1e293b',
                color: '#f8fafc',
                fontSize: 11,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              刷新重连
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
