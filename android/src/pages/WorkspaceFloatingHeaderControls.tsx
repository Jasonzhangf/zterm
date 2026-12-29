import { useEffect, useRef, useState } from 'react';
import {
  readSavedVirtualDisplayDimensions,
  VIRTUAL_DISPLAY_DEFAULT_HEIGHT,
  VIRTUAL_DISPLAY_DEFAULT_WIDTH,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
} from '@zterm/shared';
import type { RemoteWindowResolutionScale } from '../lib/remote-window-video-quality';
import type { WorkspaceFloatingWindowEntry } from './WorkspaceFloatingWindowOverlay';
import { computePhoneVirtualDisplaySize, validateWorkspaceVirtualDisplaySize } from './workspace-stream-target';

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
  readonly activeVirtualDisplayDims?: { readonly width: number; readonly height: number } | null;
  readonly virtualDisplaySizeMode?: 'manual' | 'adaptive' | null;
  readonly onApplyVirtualDisplayResolution?: (width: number, height: number) => void;
  readonly onResetVirtualDisplayAdaptive?: () => void;
  readonly onScreenshotFloating?: () => void;
  readonly onScreenshotToFileHub?: () => void;
  readonly onOpenFileHubFromFloating?: () => void;
  readonly screenshotBusy?: boolean;
  readonly floatingToast?: { readonly tone: 'success' | 'error'; readonly message: string } | null;
  readonly onDismissFloatingToast?: () => void;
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
  activeVirtualDisplayDims,
  virtualDisplaySizeMode,
  onApplyVirtualDisplayResolution,
  onResetVirtualDisplayAdaptive,
  onScreenshotFloating,
  onScreenshotToFileHub,
  onOpenFileHubFromFloating,
  screenshotBusy = false,
  floatingToast,
  onDismissFloatingToast,
  onRefreshFloating,
}: WorkspaceFloatingHeaderControlsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number; maxHeight: number }>({
    top: 44,
    left: 12,
    width: 252,
    maxHeight: 420,
  });
  const [customWidth, setCustomWidth] = useState<string>(() => {
    const saved = activeVirtualDisplayDims ?? readSavedVirtualDisplayDimensions();
    return String(saved?.width ?? VIRTUAL_DISPLAY_DEFAULT_WIDTH);
  });
  const [customHeight, setCustomHeight] = useState<string>(() => {
    const saved = activeVirtualDisplayDims ?? readSavedVirtualDisplayDimensions();
    return String(saved?.height ?? VIRTUAL_DISPLAY_DEFAULT_HEIGHT);
  });
  const [virtualError, setVirtualError] = useState<string | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [shotMenuOpen, setShotMenuOpen] = useState(false);
  const [shotMenuPos, setShotMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 44,
    left: 12,
    width: 204,
  });
  const shotBtnRef = useRef<HTMLButtonElement | null>(null);
  const shotMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!shotMenuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (shotMenuRef.current?.contains(target) || shotBtnRef.current?.contains(target))) return;
      setShotMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShotMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [shotMenuOpen]);

  const hasScreenshotMenu = Boolean(onScreenshotToFileHub || onOpenFileHubFromFloating);
  const handleScreenshotBtnClick = () => {
    if (!hasScreenshotMenu) {
      onScreenshotFloating?.();
      return;
    }
    if (!shotMenuOpen && shotBtnRef.current) {
      const rect = shotBtnRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const estW = 176;
      const left = Math.max(8, Math.min(vw - estW - 8, Math.round(rect.right - estW)));
      const top = Math.max(8, Math.min(vh - 42, Math.round(rect.bottom + 2)));
      setShotMenuPos({ top, left, width: estW });
    }
    setMenuOpen(false);
    setShotMenuOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!floatingToast || !onDismissFloatingToast) return undefined;
    const timer = window.setTimeout(onDismissFloatingToast, 2400);
    return () => window.clearTimeout(timer);
  }, [floatingToast, onDismissFloatingToast]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const saved = activeVirtualDisplayDims ?? readSavedVirtualDisplayDimensions();
    setCustomWidth(String(saved?.width ?? VIRTUAL_DISPLAY_DEFAULT_WIDTH));
    setCustomHeight(String(saved?.height ?? VIRTUAL_DISPLAY_DEFAULT_HEIGHT));
    setVirtualError(null);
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
  }, [activeVirtualDisplayDims, menuOpen]);

  const toggleMenu = () => {
    setShotMenuOpen(false);
    if (!menuOpen && menuBtnRef.current) {
      const rect = menuBtnRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const menuW = Math.min(252, Math.max(200, vw - 16));
      const left = Math.max(8, Math.min(vw - menuW - 8, Math.round(rect.right - menuW)));
      const top = Math.max(8, Math.min(vh - 180, Math.round(rect.bottom + 4)));
      const maxHeight = Math.max(160, vh - top - 8);
      setMenuPos({ top, left, width: menuW, maxHeight });
    }
    setMenuOpen((prev) => !prev);
  };

  const applyVirtualSize = (width: number, height: number) => {
    const error = validateWorkspaceVirtualDisplaySize({ width, height });
    if (error) {
      setVirtualError(error);
      return;
    }
    setVirtualError(null);
    setCustomWidth(String(width));
    setCustomHeight(String(height));
    onApplyVirtualDisplayResolution?.(width, height);
    setMenuOpen(false);
  };

  const hasControlsMenu = Boolean(
    onApplyVirtualDisplayResolution || onSelectResolutionScale || onOpenTargetPicker || onRefreshFloating,
  );
  const useSingleTargetButton = Boolean(onOpenTargetPicker) && entries.length <= 1;
  const currentScaleLabel = RESOLUTION_LABELS[resolutionScale] ?? '原画';
  const resolutionButtonLabel = activeVirtualDisplayDims
    ? `${activeVirtualDisplayDims.width}×${activeVirtualDisplayDims.height}`
    : '分辨率';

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
            minWidth: 56,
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
            minWidth: 56,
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
      {(onScreenshotFloating || hasScreenshotMenu) ? (
        <button
          ref={shotBtnRef}
          type="button"
          data-testid="workspace-floating-screenshot-btn"
          aria-label="截屏浮窗并复制"
          aria-expanded={hasScreenshotMenu ? shotMenuOpen : undefined}
          title={hasScreenshotMenu ? '截屏与文件中转站' : '截屏浮窗并复制到剪贴板'}
          disabled={screenshotBusy}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={handleScreenshotBtnClick}
          style={{
            ...headerControlStyle,
            width: 28,
            padding: 0,
            opacity: screenshotBusy ? 0.6 : 1,
            border: shotMenuOpen
              ? '1px solid var(--zterm-panel-border, rgba(226, 232, 240, 0.45))'
              : '1px solid rgba(148, 163, 184, 0.3)',
            background: shotMenuOpen ? 'var(--zterm-panel-active, #334155)' : '#1e293b',
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
            <circle cx="12" cy="13" r="3" />
          </svg>
        </button>
      ) : null}
      {shotMenuOpen ? (
        <div
          ref={shotMenuRef}
          role="menu"
          data-testid="workspace-floating-screenshot-menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: shotMenuPos.top,
            left: shotMenuPos.left,
            width: 'max-content',
            maxWidth: 'calc(100vw - 16px)',
            height: 30,
            zIndex: 185,
            padding: 2,
            borderRadius: 6,
            background: 'var(--zterm-panel-bg, #14171a)',
            border: '1px solid var(--zterm-panel-border, #252a30)',
            color: 'var(--zterm-panel-text, #eceef0)',
            display: 'inline-flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 0,
            whiteSpace: 'nowrap',
            boxSizing: 'border-box',
          }}
        >
          {onScreenshotFloating ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-floating-screenshot-copy"
              aria-label="截屏并复制"
              title="截屏并复制"
              onClick={() => {
                setShotMenuOpen(false);
                onScreenshotFloating();
              }}
              style={{
                height: 24,
                padding: '0 8px',
                borderRadius: 4,
                border: 'none',
                background: 'transparent',
                color: '#eceef0',
                fontSize: 11,
                fontWeight: 500,
                lineHeight: 1,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              复制
            </button>
          ) : null}
          {onScreenshotToFileHub ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-floating-screenshot-hub"
              aria-label="截屏传到中转站"
              title="截屏传到中转站"
              onClick={() => {
                setShotMenuOpen(false);
                onScreenshotToFileHub();
              }}
              style={{
                height: 24,
                padding: '0 8px',
                borderRadius: 4,
                border: 'none',
                borderLeft: onScreenshotFloating ? '1px solid rgba(148, 163, 184, 0.2)' : 'none',
                background: 'transparent',
                color: '#eceef0',
                fontSize: 11,
                fontWeight: 500,
                lineHeight: 1,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              传中转
            </button>
          ) : null}
          {onOpenFileHubFromFloating ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-floating-screenshot-open-hub"
              aria-label="文件中转站（拉取/贴路径）"
              title="文件中转站（拉取/贴路径）"
              onClick={() => {
                setShotMenuOpen(false);
                onOpenFileHubFromFloating();
              }}
              style={{
                height: 24,
                padding: '0 8px',
                borderRadius: 4,
                border: 'none',
                borderLeft: (onScreenshotFloating || onScreenshotToFileHub) ? '1px solid rgba(148, 163, 184, 0.2)' : 'none',
                background: 'transparent',
                color: '#eceef0',
                fontSize: 11,
                fontWeight: 500,
                lineHeight: 1,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              中转站
            </button>
          ) : null}
        </div>
      ) : null}
      {hasControlsMenu ? (
        <button
          ref={menuBtnRef}
          type="button"
          data-testid="workspace-floating-resolution-btn"
          aria-label="浮窗画质与目标设置"
          aria-expanded={menuOpen}
          title={`分辨率（当前：${currentScaleLabel}）· 点击调整触控扩展屏分辨率与画质`}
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
          {resolutionButtonLabel}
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
            width: menuPos.width,
            maxHeight: menuPos.maxHeight,
            overflowY: 'auto',
            zIndex: 180,
            padding: 10,
            borderRadius: 8,
            background: 'var(--zterm-panel-bg, #0f172a)',
            border: '1px solid var(--zterm-panel-border, rgba(148, 163, 184, 0.35))',
            color: 'var(--zterm-panel-text, #f1f5f9)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxSizing: 'border-box',
          }}
        >
          {onApplyVirtualDisplayResolution ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '0 2px' }}>
                <span style={{ fontSize: 11, opacity: 0.72 }}>
                  {activeVirtualDisplayDims
                    ? `${virtualDisplaySizeMode === 'manual' ? '手动' : '自适应'} ${activeVirtualDisplayDims.width}×${activeVirtualDisplayDims.height}`
                    : '触控扩展屏分辨率'}
                </span>
                {virtualDisplaySizeMode === 'manual' && onResetVirtualDisplayAdaptive ? (
                  <button
                    type="button"
                    data-testid="workspace-floating-vdisp-adaptive-btn"
                    onClick={() => {
                      onResetVirtualDisplayAdaptive();
                      setMenuOpen(false);
                    }}
                    style={{
                      height: 22,
                      padding: '0 6px',
                      borderRadius: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                      border: '1px solid rgba(148, 163, 184, 0.3)',
                      background: '#1e293b',
                      color: '#e2e8f0',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    恢复自适应
                  </button>
                ) : null}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                <button
                  type="button"
                  data-testid="workspace-floating-virtual-preset-phone"
                  onClick={() => {
                    const vw = typeof window !== 'undefined' ? window.innerWidth : 412;
                    const vh = typeof window !== 'undefined' ? window.innerHeight : 915;
                    const phoneSize = computePhoneVirtualDisplaySize(vw, vh);
                    applyVirtualSize(phoneSize.width, phoneSize.height);
                  }}
                  style={{
                    height: 26,
                    padding: '0 7px',
                    borderRadius: 6,
                    fontSize: 11,
                    cursor: 'pointer',
                    border: '1px solid rgba(148, 163, 184, 0.25)',
                    background: '#1e293b',
                    color: '#e2e8f0',
                  }}
                >
                  当前屏适配
                </button>
                {VIRTUAL_DISPLAY_RESOLUTION_PRESETS.map((preset) => {
                  const selected = Boolean(
                    activeVirtualDisplayDims
                    && activeVirtualDisplayDims.width === preset.width
                    && activeVirtualDisplayDims.height === preset.height,
                  );
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`workspace-floating-virtual-preset-${preset.id}`}
                      onClick={() => applyVirtualSize(preset.width, preset.height)}
                      style={{
                        height: 26,
                        padding: '0 7px',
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
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="触控扩展屏宽度"
                  data-testid="workspace-floating-virtual-width"
                  value={customWidth}
                  onChange={(e) => {
                    setCustomWidth(e.target.value);
                    setVirtualError(null);
                  }}
                  style={{
                    width: 68,
                    minWidth: 0,
                    height: 26,
                    padding: '0 6px',
                    borderRadius: 6,
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    background: '#0f172a',
                    color: '#f8fafc',
                    fontSize: 11,
                    boxSizing: 'border-box',
                  }}
                />
                <span style={{ fontSize: 11, opacity: 0.72 }}>×</span>
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="触控扩展屏高度"
                  data-testid="workspace-floating-virtual-height"
                  value={customHeight}
                  onChange={(e) => {
                    setCustomHeight(e.target.value);
                    setVirtualError(null);
                  }}
                  style={{
                    width: 68,
                    minWidth: 0,
                    height: 26,
                    padding: '0 6px',
                    borderRadius: 6,
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    background: '#0f172a',
                    color: '#f8fafc',
                    fontSize: 11,
                    boxSizing: 'border-box',
                  }}
                />
                <button
                  type="button"
                  data-testid="workspace-floating-virtual-apply"
                  onClick={() => applyVirtualSize(Math.round(Number(customWidth)), Math.round(Number(customHeight)))}
                  style={{
                    ...headerControlStyle,
                    flex: 1,
                    background: 'var(--zterm-panel-active, #334155)',
                    color: 'var(--zterm-panel-active-text, #f8fafc)',
                    border: '1px solid var(--zterm-panel-border, rgba(226, 232, 240, 0.45))',
                  }}
                >
                  应用
                </button>
              </div>
              {virtualError ? (
                <div
                  role="alert"
                  data-testid="workspace-floating-virtual-error"
                  style={{ fontSize: 11, color: '#fca5a5', lineHeight: 1.35 }}
                >
                  {virtualError}
                </div>
              ) : null}
            </div>
          ) : null}
          {onSelectResolutionScale ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingTop: onApplyVirtualDisplayResolution ? 6 : 0,
                borderTop: onApplyVirtualDisplayResolution ? '1px solid rgba(148, 163, 184, 0.18)' : undefined,
              }}
            >
              <div style={{ fontSize: 11, opacity: 0.72, padding: '0 2px' }}>串流画质缩放</div>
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
            </div>
          ) : null}
          {(onOpenTargetPicker || onRefreshFloating) ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingTop: (onApplyVirtualDisplayResolution || onSelectResolutionScale) ? 6 : 0,
                borderTop: (onApplyVirtualDisplayResolution || onSelectResolutionScale)
                  ? '1px solid rgba(148, 163, 184, 0.18)'
                  : undefined,
              }}
            >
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
        </div>
      ) : null}
      {floatingToast ? (
        <div
          role="status"
          data-testid="workspace-floating-toast"
          style={{
            position: 'fixed',
            top: 48,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 185,
            pointerEvents: 'none',
            padding: '5px 12px',
            borderRadius: 6,
            fontSize: 12,
            border: floatingToast.tone === 'error'
              ? '1px solid rgba(248, 113, 113, 0.5)'
              : '1px solid rgba(148, 163, 184, 0.4)',
            background: floatingToast.tone === 'error'
              ? 'rgba(127, 29, 29, 0.94)'
              : 'rgba(15, 23, 42, 0.94)',
            color: '#f8fafc',
            whiteSpace: 'nowrap',
            maxWidth: 'calc(100vw - 24px)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {floatingToast.message}
        </div>
      ) : null}
    </>
  );
}
