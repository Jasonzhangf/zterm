// @policy-table
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { foldRemoteWindowViewportSnapshot } from '../../lib/remote-window-overlay-runtime';
import { RemoteWindowIcon } from './remote-window-icons';
import { styles } from './remote-window-overlay-styles';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import type { RemoteWindowBitrateTier, RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';
import { AmbientButton } from '../ambient';
import { useStreamCornerDrag } from './useStreamCornerDrag';
import { resolveUiSurfaceLayout } from '@zterm/shared';
import { decideFourCornerToolSurface } from './four-corner-menu-policy';

function readRemoteWindowSafeTopPx(isAndroid: boolean): number {
return (typeof window === 'undefined') ? (() => { return isAndroid ? 16 : 0; })() : (() => {
const winSafeTop = Number((window as { __ztermNativeSafeTopPx?: number }).__ztermNativeSafeTopPx);
const cssSafeTopRaw = typeof document !== 'undefined' && document.documentElement
    ? window.getComputedStyle(document.documentElement).getPropertyValue('--zterm-native-safe-top')
    : '';
const cssSafeTop = Number.parseFloat(cssSafeTopRaw || '');
return Math.max(
    isAndroid ? 16 : 0,
    Number.isFinite(winSafeTop) ? Math.round(winSafeTop) : 0,
    Number.isFinite(cssSafeTop) ? Math.round(cssSafeTop) : 0,
  );
})();
}

interface RemoteWindowMoreAnchor {
  top: number;
  left: number;
  width: number;
}

export interface RemoteWindowStreamDebugInfo {
  frameSize: { width: number; height: number } | null;
  videoSize: { width: number; height: number } | null;
  fps: number | null;
  uplinkBps: number | null;
  downlinkBps: number | null;
  // Null until a quality ACK confirms the applied profile; never the draft cap.
  targetBps: number | null;
  sample: RemoteWindowVideoStatsSample | null;
}

export interface RemoteWindowLockedToolbarProps {
  inWorkspaceHeader?: boolean;
  workspaceTabs?: ReactNode;
  webpageZoomEnabled?: boolean;
  openCorner?: RemoteWindowCorner | null;
  onToggleCorner?: (corner: RemoteWindowCorner) => void;
  activeTitle: string;
  windowCountLabel?: string;
  appSwitchContent: ReactNode;
  appSwitchOpen: boolean;
  dragHandleProps: HTMLAttributes<HTMLDivElement>;
  gestureGuide: string;
  inputMode: 'touch' | 'mouse';
  inputSupported: boolean;
  mode: 'floating' | 'fullscreen';
  moreContent: (tools: ReactNode) => ReactNode;
  moreOpen: boolean;
  networkHudOpen?: boolean;
  onToggleNetworkHud?: () => void;
  screenshotBusy: boolean;
  screenshotButtonStyle: CSSProperties;
  streamStatusText: string;
  targetKindLabel: string;
  onClose: () => void;
  onFullscreen: () => void;
  onRequestKeyboard: () => void;
  onScreenshot: () => void;
  onShrink: () => void;
  onToggleAppSwitch: () => void;
  onToggleInputMode: () => void;
  onToggleMore: () => void;
  isDesktopTarget?: boolean;
  windowPreviewActive?: boolean;
  displayOrientation?: 'portrait' | 'landscape' | 'follow-device';
  fullscreenDisplayMode?: 'fit' | 'fill';
  onToggleWindowPreview?: () => void;
  onLongPressWindowPreview?: () => void;
  onSwitchToDesktop?: () => void;
  onToggleOrientation?: () => void;
  onToggleDisplayMode?: () => void;
  onSelectDisplayMode?: (mode: 'fit' | 'fill') => void;
  resizePolicy?: import('./remote-window-overlay-helpers').RemoteWindowResizePolicy;
  onSelectResizePolicy?: (policy: import('./remote-window-overlay-helpers').RemoteWindowResizePolicy) => void;
  onSelectInputMode?: (mode: 'mouse' | 'touch') => void;
  bitrateTier?: RemoteWindowBitrateTier;
  fontScalePreset?: import('./remote-window-canvas-profile').RemoteWindowFontScalePreset;
  onSelectFontScalePreset?: (preset: import('./remote-window-canvas-profile').RemoteWindowFontScalePreset) => void;
  virtualMicActive?: boolean;
  virtualMicPending?: boolean;
  onToggleVirtualMic?: () => void;
  zoomScale?: number;
  picture?: 'operate' | 'adjust' | 'unsupported';
  deviceError: boolean;
  onPictureAction: (action: 'adjust' | 'operate' | 'reset') => void;
  onCycleQualityDirection?: () => void;
  onSelectQualityDirection?: (tier: RemoteWindowBitrateTier) => void;
  streamDebugInfo?: RemoteWindowStreamDebugInfo | null;
  passivePreview?: boolean;
}

export const RemoteWindowLockedToolbar = forwardRef<HTMLDivElement, RemoteWindowLockedToolbarProps>(function RemoteWindowLockedToolbar({
  openCorner = null,
  onToggleCorner,
  activeTitle,
  windowCountLabel,
  appSwitchContent,
  appSwitchOpen,
  dragHandleProps,
  gestureGuide,
  inputMode,
  inputSupported,
  mode,
  moreContent,
  moreOpen,
  networkHudOpen = false,
  onToggleNetworkHud,
  screenshotBusy,
  screenshotButtonStyle,
  streamStatusText,
  targetKindLabel: _targetKindLabel,
  onClose,
  onFullscreen,
  onRequestKeyboard: _onRequestKeyboard,
  onScreenshot,
  onShrink,
  onToggleAppSwitch,
  onToggleInputMode,
  onToggleMore,
  isDesktopTarget = false,
  windowPreviewActive = false,
  displayOrientation: _displayOrientation = 'follow-device',
  fullscreenDisplayMode = 'fit',
  onToggleWindowPreview,
  onLongPressWindowPreview,
  onSwitchToDesktop: _onSwitchToDesktop,
  onToggleOrientation: _onToggleOrientation,
  onToggleDisplayMode,
  onSelectDisplayMode,
  resizePolicy = 'resize-remote-ppi',
  onSelectResizePolicy,
  onSelectInputMode,
  bitrateTier = 'good',
  fontScalePreset = 'medium',
  onSelectFontScalePreset,
  virtualMicActive = false,
  virtualMicPending = false,
  onToggleVirtualMic,
  zoomScale: _zoomScale = 1,
  picture,
  deviceError,
  onPictureAction,
  onCycleQualityDirection,
  onSelectQualityDirection,
  passivePreview = false,
  inWorkspaceHeader = false,
  workspaceTabs,
  webpageZoomEnabled = false,
}, ref) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const setRootRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    ((typeof ref === 'function') ? (() => {
      ref(node);
    })() : (() => { ((ref) ? (() => {
      ref.current = node;
    })() : undefined); })());
  }, [ref]);
  const previewLongPressTimerRef = useRef<number | null>(null);
  const previewLongPressTriggeredRef = useRef(false);
  const clearPreviewLongPress = useCallback(() => {
    ((previewLongPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(previewLongPressTimerRef.current);
      previewLongPressTimerRef.current = null;
    })() : undefined);
  }, []);
  useEffect(() => clearPreviewLongPress, [clearPreviewLongPress]);
  const [openMenu, setOpenMenu] = useState<{ kind: 'quality' | 'display' | 'font-scale' | 'input'; top: number; left: number } | null>(null);
  const isAndroidPlatform = Capacitor.getPlatform() === 'android';
  const [isLandscapeViewport, setIsLandscapeViewport] = useState(() => typeof window !== 'undefined' && window.innerWidth > window.innerHeight);
  useEffect(() => {
    const sync = () => setIsLandscapeViewport(window.innerWidth > window.innerHeight);
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  const [nativeSafeTopPx, setNativeSafeTopPx] = useState<number>(() => readRemoteWindowSafeTopPx(isAndroidPlatform));
  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
const syncSafeTop = () => {
      setNativeSafeTopPx(readRemoteWindowSafeTopPx(isAndroidPlatform));
    };
syncSafeTop();
window.addEventListener('zterm-safe-area-change', syncSafeTop);
const t1 = window.setTimeout(syncSafeTop, 400);
const t2 = window.setTimeout(syncSafeTop, 1200);
return () => {
      window.removeEventListener('zterm-safe-area-change', syncSafeTop);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
})();
}, [isAndroidPlatform]);
  const toggleAnchoredMenu = useCallback((kind: 'quality' | 'display' | 'font-scale' | 'input', target: HTMLElement) => {
    setOpenMenu((current) => {
return (current?.kind === kind) ? (() => { return null; })() : (() => {
const rect = target.getBoundingClientRect();
const maxLeft = typeof window !== 'undefined' ? Math.max(8, window.innerWidth - 148) : rect.left;
return { kind, top: Math.round(rect.bottom + 4), left: Math.max(8, Math.min(Math.round(rect.left), maxLeft)) };
})();
});
  }, []);
  useEffect(() => {
return (!openMenu) ? (() => { return; })() : (() => {
const onPointerDown = (event: PointerEvent) => {
const el = event.target as HTMLElement | null;
return (el?.closest?.('[data-testid="remote-window-toolbar-dropdown"]')) ? (() => { return; })() : (() => {
setOpenMenu(null);
})();
};
window.addEventListener('pointerdown', onPointerDown, true);
return () => window.removeEventListener('pointerdown', onPointerDown, true);
})();
}, [openMenu]);
  const [moreAnchor, setMoreAnchor] = useState<RemoteWindowMoreAnchor | null>(null);
  const measureMoreAnchor = useCallback(() => {
const node = rootRef.current;
return (!node) ? (() => {
      return;
    })() : (() => {
const rect = node.getBoundingClientRect();
const next = {
      top: Math.round(rect.bottom),
      left: Math.round(rect.left),
      width: Math.round(rect.width),
    };
setMoreAnchor((current) => (
      current && current.top === next.top && current.left === next.left && current.width === next.width
        ? current
        : next
    ));
})();
}, []);
  // The floating overlay is bottom-anchored and clips with overflow:hidden, so
  // the settings sheet is portalled to the body and anchored to the toolbar.
  // Re-measure on every render (drag updates the overlay transform) and on
  // viewport scroll/resize.
  useLayoutEffect(() => {
return (!moreOpen && !appSwitchOpen) ? (() => {
      setMoreAnchor((current) => (current === null ? current : null));
      return;
    })() : (() => {
measureMoreAnchor();
})();
});
  useEffect(() => {
return (!moreOpen && !appSwitchOpen) ? (() => {
      return;
    })() : (() => {
window.addEventListener('resize', measureMoreAnchor);
window.addEventListener('scroll', measureMoreAnchor, true);
return () => {
      window.removeEventListener('resize', measureMoreAnchor);
      window.removeEventListener('scroll', measureMoreAnchor, true);
    };
})();
}, [appSwitchOpen, moreOpen, measureMoreAnchor]);
  const isCornerFullscreen = mode === 'fullscreen' && !passivePreview;
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
const node = rootRef.current;
return (!node || !isCornerFullscreen) ? (() => { return; })() : (() => {
const measure = () => {
      const width = node.getBoundingClientRect().width;
      ((width > 0) ? (() => { setCompact(width < 600); })() : undefined);
    };
measure();
const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
observer?.observe(node);
window.addEventListener('resize', measure);
return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
})();
}, [isCornerFullscreen]);
  const toolsInSheet = isCornerFullscreen && compact;
  const iconCorners = inWorkspaceHeader || (toolsInSheet && Boolean(workspaceTabs));
  const iconStyle = iconCorners ? { minWidth: 36, width: 36, padding: 0, justifyContent: 'center',
    ...(inWorkspaceHeader ? { minHeight: 36, height: 36 } : {}) } : {};
  const surfacePolicy = decideFourCornerToolSurface({
    workspace: Boolean(inWorkspaceHeader),
    hasTopNetworkHud: Boolean(inWorkspaceHeader),
    hasTopFloatingToggle: Boolean(inWorkspaceHeader),
  });
  const streamSurfaceLayout = resolveUiSurfaceLayout({
    platform: 'android',
    surface: 'remote-stream',
    presentation: 'fullscreen',
  });
  const tools = (
    <>
      {streamSurfaceLayout.showToolbar && surfacePolicy.showQuickToolsNetworkToggle && mode === 'fullscreen' && onToggleNetworkHud ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-network-hud-toggle"
          aria-label={networkHudOpen ? '隐藏网络状态浮窗' : '显示网络状态浮窗'}
          aria-pressed={networkHudOpen}
          onClick={onToggleNetworkHud}
          style={networkHudOpen ? styles.headerModeButtonActive : styles.headerModeButton}
          title={networkHudOpen ? '隐藏网络状态浮窗' : '显示网络状态浮窗'}
        >
          网络
        </AmbientButton>
      ) : null}
      {mode === 'fullscreen' ? (
        surfacePolicy.showQuickToolsFloatingToggle ? (
          <AmbientButton variant="quickbar" type="button" data-testid="remote-window-floating-toggle" aria-label="打开浮窗" onClick={onShrink} style={styles.headerModeButton} title="打开浮窗（应用最小化时保持前台悬浮）">
            浮窗
          </AmbientButton>
        ) : null
      ) : (
        <AmbientButton variant="quickbar" type="button" data-testid="remote-window-floating-toggle" aria-label="关闭浮窗" onClick={onFullscreen} style={{ ...styles.headerModeButtonActive, gap: 4 }} title="放大回到全屏">
          <RemoteWindowIcon name="fullscreen" size={14} /> <span>放大</span>
        </AmbientButton>
      )}
      {mode === 'fullscreen' && isDesktopTarget && onToggleWindowPreview ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-preview-windows-button"
          aria-label="窗口框选预览"
          onPointerDown={() => {
previewLongPressTriggeredRef.current = false;
clearPreviewLongPress();
return (!onLongPressWindowPreview) ? (() => { return; })() : (() => {
previewLongPressTimerRef.current = window.setTimeout(() => {
              previewLongPressTriggeredRef.current = true;
              previewLongPressTimerRef.current = null;
              onLongPressWindowPreview();
            }, 450);
})();
}}
          onPointerUp={clearPreviewLongPress}
          onPointerCancel={clearPreviewLongPress}
          onClick={() => {
return (previewLongPressTriggeredRef.current) ? (() => {
              previewLongPressTriggeredRef.current = false;
              return;
            })() : (() => {
onToggleWindowPreview();
})();
}}
          style={windowPreviewActive ? styles.headerModeButtonActive : styles.headerModeButton}
          title="单击框选焦点应用，长按直接切窗口"
        >
          框选
        </AmbientButton>
      ) : null}
      {mode === 'fullscreen' && onToggleVirtualMic ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-virtual-mic-toggle"
          aria-label={virtualMicActive ? '关闭麦克风' : '打开麦克风'}
          aria-pressed={virtualMicActive}
          disabled={virtualMicPending}
          onClick={onToggleVirtualMic}
          style={virtualMicActive ? styles.headerModeButtonActive : styles.headerModeButton}
          title={virtualMicActive ? '点击关闭麦克风' : '点击打开麦克风'}
        >
          {virtualMicPending ? '麦·连' : virtualMicActive ? '麦·开' : '麦克风'}
        </AmbientButton>
      ) : null}
      {mode === 'fullscreen' && (onSelectQualityDirection || onCycleQualityDirection) ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-quality-direction-toggle"
          aria-label="选择画质优化方向"
          aria-expanded={openMenu?.kind === 'quality' ? 'true' : undefined}
          onClick={(e) => {
            ((onSelectQualityDirection) ? (() => { toggleAnchoredMenu('quality', e.currentTarget); })() : (() => { onCycleQualityDirection?.(); })());
          }}
          style={bitrateTier === 'ultra-good' || bitrateTier === 'smooth' ? styles.headerModeButtonActive : styles.headerModeButton}
          title="选择优化方向：最高质量 / 自适应 / 最快速度"
        >
          {bitrateTier === 'ultra-good' ? '最高质量' : bitrateTier === 'smooth' ? '最快速度' : '自适应'}
        </AmbientButton>
      ) : null}
      {mode === 'fullscreen' && onSelectFontScalePreset ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-font-scale-toggle"
          aria-label={`选择串流字号档位（当前${fontScalePreset === 'small' ? '小' : fontScalePreset === 'large' ? '大' : '中'}）`}
          aria-expanded={openMenu?.kind === 'font-scale' ? 'true' : undefined}
          onClick={(e) => toggleAnchoredMenu('font-scale', e.currentTarget)}
          style={fontScalePreset !== 'medium' ? styles.headerModeButtonActive : styles.headerModeButton}
          title="选择统一基准分辨率字号档位：小 / 中 / 大"
        >
          {`字号·${fontScalePreset === 'small' ? '小' : fontScalePreset === 'large' ? '大' : '中'}`}
        </AmbientButton>
      ) : null}
      {mode === 'fullscreen' && (onSelectDisplayMode || onToggleDisplayMode) ? (
        <AmbientButton variant="quickbar"
          type="button"
          data-no-drag="true"
          data-testid="remote-window-display-mode-toggle"
          aria-label={fullscreenDisplayMode === 'fill' ? '选择画面显示模式（当前铺满）' : '选择画面显示模式（当前适应）'}
          aria-expanded={openMenu?.kind === 'display' ? 'true' : undefined}
          onClick={(e) => {
            ((onSelectDisplayMode) ? (() => { toggleAnchoredMenu('display', e.currentTarget); })() : (() => { onToggleDisplayMode?.(); })());
          }}
          style={fullscreenDisplayMode === 'fill' ? styles.headerModeButtonActive : styles.headerModeButton}
          title={foldRemoteWindowViewportSnapshot({
            displayMode: fullscreenDisplayMode,
            scale: _zoomScale,
          }).view.modeLabel}
        >
          {fullscreenDisplayMode === 'fill' ? '铺满' : '适应'}
        </AmbientButton>
      ) : null}
    </>
  );
  const [toolsCollapsed, setToolsCollapsed] = useState(false);
  const cornerTargetOpen = isCornerFullscreen ? openCorner === 'target' : appSwitchOpen;
  const layoutOpen = openCorner === 'layout';
  const layoutDrag = useStreamCornerDrag('top', layoutOpen || !isCornerFullscreen);
  const targetDrag = useStreamCornerDrag('top', cornerTargetOpen || !isCornerFullscreen);
  const adjusting = picture === 'adjust';
  const toolsHidden = isCornerFullscreen && toolsCollapsed && !adjusting;
  const cornerPillStyle: CSSProperties = {
    pointerEvents: 'auto',
    borderRadius: 999,
    border: '1px solid var(--zterm-panel-border)',
    background: 'var(--zterm-panel-bg)',
    padding: iconCorners ? '3px 0' : '3px 6px',
  };
  const tabStrip = workspaceTabs ? (
    <div data-testid="remote-window-workspace-tabs" data-no-drag="true"
      onPointerDown={event => event.stopPropagation()} onTouchStart={event => event.stopPropagation()}
      style={{ ...styles.workspaceTabs, ...(isCornerFullscreen ? cornerPillStyle : {}),
        flex: '1 1 155px', minWidth: 0, maxWidth: 360, overflow: 'hidden', pointerEvents: 'auto' }}>
      {workspaceTabs}
    </div>
  ) : null;
  return (
    <div
      ref={setRootRef}
      className="stream-toolbar"
      data-testid="remote-window-locked-toolbar"
      style={isCornerFullscreen ? {
        ...styles.lockedToolbar,
        position: 'absolute',
        top: inWorkspaceHeader ? 'var(--workspace-strip-top)' : `calc(max(${nativeSafeTopPx}px, var(--zterm-native-safe-top, 0px), env(safe-area-inset-top, 0px)) + 8px)`,
        left: 'calc(8px + env(safe-area-inset-left, 0px))',
        right: 'calc(8px + env(safe-area-inset-right, 0px) + var(--workspace-pane-close-space, 0px))',
        background: 'transparent',
        borderBottom: 'none',
        pointerEvents: 'none',
      } : styles.lockedToolbar}
    >
      <div {...(mode === 'floating' && isLandscapeViewport ? {} : dragHandleProps)} data-testid="remote-window-drag-handle" style={isCornerFullscreen ? { ...styles.lockedTopBar, ...(inWorkspaceHeader ? { minHeight: 36 } : {}), padding: 0, gap: 8 } : styles.lockedTopBar}>
        {mode === 'floating' && !passivePreview && !isLandscapeViewport ? (
          <span
            data-testid="remote-window-floating-drag-handle"
            aria-label="拖动浮窗"
            title="按住拖动浮窗"
            style={{
              flex: '0 0 auto',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 24,
              height: 30,
              borderRadius: 6,
              border: '1px solid var(--zterm-panel-border)',
              background: 'var(--zterm-panel-surface)',
              color: 'var(--zterm-panel-text)',
              fontSize: 13,
              fontWeight: 900,
              letterSpacing: -1,
              cursor: 'grab',
              touchAction: 'none',
              userSelect: 'none',
            }}
          >
            ⋮⋮
          </span>
        ) : null}
        {isCornerFullscreen ? (
          <div data-testid="remote-window-corner-entries" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: iconCorners ? 3 : 8, width: '100%', minWidth: 0, flex: '1 1 auto' }}>
            <div data-testid={layoutOpen ? 'remote-window-corner-panel-layout' : undefined}
              className={layoutOpen ? 'rw-corner-layout-panel' : undefined} data-no-drag="true" style={{ pointerEvents: 'auto', flexShrink: 0 }}>
            <AmbientButton variant="quickbar" type="button" data-testid="remote-window-corner-layout"
              {...layoutDrag.handlers}
              data-no-drag="true" aria-label="布局" aria-expanded={openCorner === 'layout'} onClick={() => onToggleCorner?.('layout')}
              style={{ ...styles.headerButton, ...layoutDrag.style, minWidth: 48, minHeight: 48, height: 48, flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 10, background: 'var(--zterm-panel-surface)', pointerEvents: 'auto', ...(!layoutOpen && iconStyle) }}>
              <RemoteWindowIcon name={inWorkspaceHeader ? 'split' : 'more'} size={16} /> {(!iconCorners || layoutOpen) && '布局'}
              {layoutOpen ? <span aria-hidden="true" style={{ marginLeft: 'auto' }}>▴</span> : null}
            </AmbientButton>
            {layoutOpen ? <div className="rw-layout-actions">
                {tools}
                {picture && (
                  <AmbientButton variant="quickbar" type="button" data-no-drag="true"
                    style={adjusting ? styles.headerModeButtonActive : styles.headerModeButton}
                    onClick={() => onPictureAction(adjusting ? 'operate' : 'adjust')}>
                    {adjusting ? '结束调整' : '调整画面'}
                  </AmbientButton>
                )}
                {adjusting ? <AmbientButton variant="quickbar" type="button" onClick={() => onPictureAction('reset')} style={styles.headerModeButton}>还原画面</AmbientButton> : null}
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-input-mode-toggle"
                  aria-label={inputMode === 'touch' ? '选择输入模式（当前触控）' : '选择输入模式（当前鼠标）'}
                  onClick={() => onToggleInputMode()} style={inputMode === 'touch' ? styles.headerModeButtonActive : styles.headerModeButton}>
                  输入模式 · {inputMode === 'touch' ? '触控' : '鼠标'}
                </AmbientButton>
                <AmbientButton className="rw-corner-layout-exit" variant="quickbar" type="button" data-testid="remote-window-exit-stream" aria-label="退出串流" onClick={onClose} style={{ ...styles.exitStreamButton, minHeight: 44, minWidth: 0, width: '100%', flex: '0 0 auto', whiteSpace: 'nowrap' }}>
                  × 关闭串流
                </AmbientButton>
            </div> : null}
            </div>
            {!layoutOpen && !cornerTargetOpen && tabStrip}
            <div
              data-testid="remote-window-corner-target-card"
              className="rw-corner-target-card"
              style={{
                alignSelf: 'flex-start',
                marginLeft: 'auto',
                width: cornerTargetOpen ? 'min(68vw, 310px)' : 'auto',
                minWidth: 48,
                maxWidth: cornerTargetOpen ? 'min(68vw, 310px)' : 'min(48vw, 240px)',
                ...(!cornerTargetOpen && iconStyle),
                pointerEvents: 'auto',
                ...(cornerTargetOpen ? {
                  border: '1px solid var(--zterm-panel-border)',
                  borderRadius: 10,
                  overflow: 'hidden',
                  background: 'var(--zterm-panel-bg)',
                  boxShadow: 'var(--zterm-settings-shadow)',
                } : {}),
              }}
            >
              <AmbientButton variant="quickbar" type="button" data-testid="remote-window-active-app-switch-button" data-no-drag="true"
                {...targetDrag.handlers}
                aria-label="目标" aria-haspopup="listbox" aria-expanded={cornerTargetOpen ? 'true' : 'false'}
                onClick={onToggleAppSwitch}
                style={{ ...styles.headerButton, ...targetDrag.style, minHeight: 48, height: 48, minWidth: 48, width: '100%', maxWidth: 'none', flex: '0 1 auto', display: 'inline-flex', alignItems: 'center', gap: 6, border: cornerTargetOpen ? 'none' : '1px solid var(--zterm-panel-border)', borderRadius: cornerTargetOpen ? 0 : 10, background: cornerTargetOpen ? 'var(--zterm-panel-bg)' : 'var(--zterm-panel-surface)', overflow: 'hidden', whiteSpace: 'nowrap', pointerEvents: 'auto', ...(!cornerTargetOpen && iconStyle) }}
                title={activeTitle}>
                <RemoteWindowIcon name="display" size={16} />
                {(!iconCorners || cornerTargetOpen) && <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>目标 · {activeTitle}</span>}
                {!workspaceTabs && !inWorkspaceHeader && windowCountLabel ? <span style={{ flex: '0 0 auto' }}>{windowCountLabel}</span> : null}
                {cornerTargetOpen ? <span aria-hidden="true" style={{ marginLeft: 'auto' }}>▴</span> : null}
              </AmbientButton>
              {cornerTargetOpen ? appSwitchContent : null}
            </div>
          </div>
        ) : <div style={styles.lockedTitle}>
          <span style={styles.activeAppSwitch}>
            <AmbientButton variant="quickbar"
              type="button"
              data-testid="remote-window-active-app-switch-button"
              data-no-drag="true"
              aria-haspopup="listbox"
              aria-expanded={appSwitchOpen ? 'true' : 'false'}
              onClick={onToggleAppSwitch}
              style={styles.activeAppSwitchButton}
            >
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{activeTitle}</span>
              {windowCountLabel && <span style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{windowCountLabel}</span>}
              <span aria-hidden="true">▾</span>
            </AmbientButton>
          </span>
        </div>}
        {!isCornerFullscreen && tabStrip}
        {!isCornerFullscreen ? <div data-testid="remote-window-primary-actions" style={{
          ...styles.lockedPrimaryActions,
          flexShrink: toolsInSheet ? 0 : 1,
          maxWidth: toolsInSheet ? 'calc(100% - 64px)' : '100%',
          overflow: 'hidden',
        }}>
          {isCornerFullscreen && !adjusting ? (
            <AmbientButton variant="quickbar" type="button" data-no-drag="true" aria-expanded={!toolsHidden}
              aria-label={toolsHidden ? '展开顶部工具栏' : '收起顶部工具栏'}
              style={{ ...styles.headerIconButton, flexShrink: 0 }}
              onClick={() => {
                ((moreOpen) ? (() => { onToggleMore(); })() : undefined);
                setToolsCollapsed(!toolsHidden);
              }}>{toolsHidden ? '‹' : '›'}</AmbientButton>
          ) : null}
          <div style={{ display: toolsHidden ? 'none' : 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: '1 1 auto', minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
          {mode === 'fullscreen' && !passivePreview ? <div data-testid="remote-window-control-strip" data-no-drag="true" style={{ ...styles.lockedControlStrip, flexShrink: 0 }}>
            <div data-testid="remote-window-input-group" style={styles.lockedControlGroup}>
              <span
                data-testid="remote-window-input-mode"
                aria-label={inputSupported ? '输入状态：可操作' : '输入状态：只读'}
                style={{ display: 'none' }}
              >
                {inputSupported ? '可操作' : '只读'}
              </span>
              <AmbientButton variant="quickbar"
                type="button"
                data-testid="remote-window-input-mode-toggle"
                data-no-drag="true"
                aria-label={inputMode === 'touch' ? '选择输入模式（当前触控）' : '选择输入模式（当前鼠标）'}
                aria-expanded={openMenu?.kind === 'input' ? 'true' : undefined}
                onClick={(e) => {
                  ((onSelectInputMode) ? (() => { toggleAnchoredMenu('input', e.currentTarget); })() : (() => { onToggleInputMode(); })());
                }}
                style={inputMode === 'touch' ? styles.headerModeButtonActive : styles.headerModeButton}
                title="选择输入模式：鼠标 / 触控"
              >
                {inputMode === 'touch' ? '触控' : '鼠标'}
              </AmbientButton>
            </div>
            <div data-testid="remote-window-tool-group" style={styles.lockedControlGroup}>
              <AmbientButton variant="quickbar"
                type="button"
                data-no-drag="true"
                aria-label="截屏远程窗口"
                aria-busy={screenshotBusy ? 'true' : undefined}
                disabled={screenshotBusy}
                onClick={onScreenshot}
                style={screenshotButtonStyle}
                title="截取当前窗口"
              >
                <RemoteWindowIcon name="screenshot" />
              </AmbientButton>
            </div>
          </div> : null}
          {!toolsInSheet && tools}
          </div>
          {mode === 'fullscreen' ? (
            <AmbientButton variant="quickbar"
              type="button"
              data-no-drag="true"
              data-testid="remote-window-more-toggle"
              aria-label="更多远程窗口控制"
              aria-expanded={moreOpen ? 'true' : 'false'}
              onClick={onToggleMore}
              style={moreOpen ? styles.headerIconButtonBusy : styles.headerIconButton}
              title="更多串流设置"
            >
              <RemoteWindowIcon name="more" />
            </AmbientButton>
          ) : null}
          </div>
          <AmbientButton variant="quickbar"
            type="button"
            data-no-drag="true"
            data-testid="remote-window-exit-stream"
            aria-label="退出串流"
            onClick={onClose}
            style={{ ...styles.exitStreamButton, flex: '0 0 auto' }}
            title="退出串流"
          >
            ×
          </AmbientButton>
        </div> : null}
      </div>
      <style>{`
      .rw-corner-layout-panel {
        width: min(252px, 65vw); border: 1px solid var(--zterm-panel-border);
        background: var(--zterm-panel-bg); border-radius: 10px; overflow: hidden;
        box-shadow: var(--zterm-settings-shadow); color: var(--zterm-panel-text);
      }
      .rw-corner-layout-panel > button, .rw-corner-target-card > button[aria-expanded="true"] {
        width: 100%; border: 0 !important; border-radius: 0 !important;
        background: transparent !important; box-shadow: none !important;
      }
      .rw-layout-actions {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
        max-height: min(46dvh, calc(100dvh - 134px)); overflow-y: auto; gap: 5px; padding: 0 6px 6px;
      }
      .rw-layout-actions button { min-height: 44px; min-width: 0; border-radius: 9px; }
      .rw-layout-actions [data-testid="remote-window-input-mode-toggle"], .rw-corner-layout-exit { grid-column: 1 / -1; }
      .rw-corner-target-card .rw-corner-target-list { position: static !important; inset: auto !important; width: 100% !important; max-height: min(52vh, 420px) !important; overflow-y: auto !important; gap: 6px !important; padding: 6px !important; border: 0 !important; border-radius: 0 !important; background: transparent !important; box-shadow: none !important; }
      @media (orientation: landscape) {
        [data-testid="remote-window-floating-drag-handle"] { display: none !important; }
      }`}</style>
      {deviceError || adjusting || picture === 'unsupported' || (webpageZoomEnabled && moreOpen) ? (
        <div role="status" style={{ ...cornerPillStyle, pointerEvents: 'none', alignSelf: 'center',
          marginTop: 6, padding: '6px 12px', color: 'var(--zterm-panel-text)', fontSize: 13 }}>
          {deviceError ? '无法识别设备类型，触控不可用' : adjusting
            ? '仅调整本地画面，双指缩放，拖动平移'
            : webpageZoomEnabled ? '双指缩放网页' : '远端暂不支持双指缩放，请点“调整画面”放大本地画面'}
        </div>
      ) : null}
      {mode === 'fullscreen' ? (
        <div data-testid="remote-window-toolbar-status" role="status" style={{ display: 'none' }}>
          <span>{streamStatusText}</span>
          <span data-testid="remote-window-input-mode" aria-label={inputSupported ? '输入状态：可操作' : '输入状态：只读'}>{inputSupported ? '可操作' : '只读'}</span>
          <span data-testid="remote-window-gesture-guide" data-mode={mode} style={styles.gestureGuideInline}>{gestureGuide}</span>
        </div>
      ) : null}
      {!isCornerFullscreen && appSwitchOpen && moreAnchor && typeof document !== 'undefined'
        ? createPortal(
            <div
              data-testid="remote-window-app-switch-portal"
              data-no-drag="true"
              style={{
                ...styles.morePanelPortal,
                top: moreAnchor.top,
                left: moreAnchor.left,
                width: Math.min(340, moreAnchor.width),
                zIndex: 420,
              } as CSSProperties}
            >
              {appSwitchContent}
            </div>,
            document.body,
          )
        : !isCornerFullscreen && appSwitchOpen
          ? appSwitchContent
          : null}
      {openMenu && typeof document !== 'undefined'
        ? createPortal(
            <div
              data-testid="remote-window-toolbar-dropdown"
              data-no-drag="true"
              style={{
                position: 'fixed',
                top: openMenu.top,
                left: openMenu.left,
                minWidth: 136,
                padding: 4,
                borderRadius: 10,
                background: 'var(--zterm-panel-bg)',
                border: '1px solid var(--zterm-panel-border)',
                boxShadow: 'var(--zterm-settings-shadow)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                zIndex: 430,
              }}
            >
              {(openMenu.kind === 'quality'
                ? [
                    { key: 'ultra-good', label: '最高质量', active: bitrateTier === 'ultra-good', onPick: () => onSelectQualityDirection?.('ultra-good') },
                    { key: 'good', label: '自适应', active: bitrateTier === 'good' || bitrateTier === 'ok', onPick: () => onSelectQualityDirection?.('good') },
                    { key: 'smooth', label: '最快速度', active: bitrateTier === 'smooth', onPick: () => onSelectQualityDirection?.('smooth') },
                  ]
                : openMenu.kind === 'font-scale'
                  ? [
                      { key: 'font-small', label: '小（高密视野）', active: fontScalePreset === 'small', onPick: () => onSelectFontScalePreset?.('small') },
                      { key: 'font-medium', label: '中（默认均衡）', active: fontScalePreset === 'medium', onPick: () => onSelectFontScalePreset?.('medium') },
                      { key: 'font-large', label: '大（大字清晰）', active: fontScalePreset === 'large', onPick: () => onSelectFontScalePreset?.('large') },
                    ]
                : openMenu.kind === 'display'
                  ? [
                      { key: 'fit', label: '适应（完整显示）', active: fullscreenDisplayMode !== 'fill', onPick: () => onSelectDisplayMode?.('fit') },
                      { key: 'fill', label: '铺满容器', active: fullscreenDisplayMode === 'fill', onPick: () => onSelectDisplayMode?.('fill') },
                      ...(onSelectResizePolicy ? [
                        { key: 'resize-ppi', label: '窗口：PPI 自适应字号', active: resizePolicy === 'resize-remote-ppi', onPick: () => onSelectResizePolicy('resize-remote-ppi') },
                        { key: 'resize-height', label: '窗口：只改高度（原分辨率）', active: resizePolicy === 'resize-remote', onPick: () => onSelectResizePolicy('resize-remote') },
                      ] : []),
                    ]
                  : [
                      { key: 'mouse', label: '鼠标模式', active: inputMode !== 'touch', onPick: () => onSelectInputMode?.('mouse') },
                      { key: 'touch', label: '触控模式', active: inputMode === 'touch', onPick: () => onSelectInputMode?.('touch') },
                    ]
              ).map((item) => (
                <AmbientButton variant="quickbar"
                  key={item.key}
                  type="button"
                  data-testid={`remote-window-menu-option-${item.key}`}
                  onClick={() => { item.onPick(); setOpenMenu(null); }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 7,
                    border: 'none',
                    background: item.active ? 'var(--zterm-skeu-material-active)' : 'transparent',
                    color: item.active ? 'var(--zterm-settings-accent)' : 'var(--zterm-settings-text, #f1f5f9)',
                    fontSize: 12,
                    fontWeight: item.active ? 600 : 500,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <span>{item.label}</span>
                  <span>{item.active ? '✓' : ''}</span>
                </AmbientButton>
              ))}
            </div>,
            document.body,
          )
        : null}
      {moreOpen && moreAnchor && typeof document !== 'undefined'
        ? createPortal(
            <div
              data-testid="remote-window-more-portal"
              data-no-drag="true"
              style={{
                ...styles.morePanelPortal,
                top: moreAnchor.top,
                left: moreAnchor.left,
                width: moreAnchor.width,
                ['--zterm-remote-window-more-max-height' as string]: `calc(100dvh - ${moreAnchor.top + 8}px)`,
              } as CSSProperties}
            >
              {moreContent(toolsInSheet ? tools : null)}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
});
