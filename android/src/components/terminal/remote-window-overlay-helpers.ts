/**
 * Remote window overlay 纯函数/类型子模块（client.remote_window_overlay）。
 * 从 RemoteWindowOverlay.tsx 拆出：几何 / 坐标 / 网络质量 / target 分组等纯逻辑，不含组件状态与 JSX。
 */
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import {
  isRemoteWindowBrowserTarget,
  isRemoteWindowCdpBrowserTarget,
} from '@zterm/shared';
import type {
  RemoteWindowInputEventPayload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowCloseResultPayload,
} from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import {
  getRemoteWindowSourceRect,
  type RemoteWindowNetworkQualityInput,
} from '../../lib/remote-window-video-quality';
import {
  createRemoteWindowTouchPointerState,
  isRemoteWindowInputSupportedTarget,
  type RemoteWindowTouchPointerSample,
  type RemoteWindowTouchPointerState,
} from '../../lib/remote-window-touch-action-runtime';
import {
  REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
  REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
  type FloatingResizeAnchor,
} from './remote-window-overlay-constants';

export interface FloatingOverlayOffset {
  x: number;
  y: number;
}

export interface SurfaceSize {
  width: number;
  height: number;
}

export interface SurfaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FloatingOverlayClampRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FullscreenViewportState {
  scale: number;
  panX: number;
  panY: number;
}

export type FullscreenDisplayMode = 'fit' | 'fill';


export type NavigatorConnectionLike = EventTarget & {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
};

export interface SurfacePointerPosition {
  clientX: number;
  clientY: number;
}

export type SurfacePointerGesture =
  | RemoteWindowTouchPointerState
  | {
      mode: 'pan';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startAtMs: number;
      lastClientX: number;
      lastClientY: number;
      startPanX: number;
      startPanY: number;
      moved: boolean;
    };

export interface FloatingOverlayResize {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startWidth: number;
  startOffset: FloatingOverlayOffset;
  minWidth: number;
  maxWidth: number;
  aspectRatio: number;
  anchor: FloatingResizeAnchor;
  captureElement: HTMLDivElement | null;
}





export const initialFullscreenViewport: FullscreenViewportState = {
  scale: 1,
  panX: 0,
  panY: 0,
};

// Keep the receiver aligned to the remote frame's intrinsic ratio. A remote
// resize request is an independent control operation and must not turn the
// local projection into a cover/crop surface.
export const initialFullscreenDisplayMode: FullscreenDisplayMode = 'fit';

export function cloneRemoteWindowCatalogPayload(
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowStreamTargetsResponsePayload {
  return {
    requestId: payload.requestId,
    targets: Array.isArray(payload.targets) ? payload.targets.slice() : [],
    errors: Array.isArray(payload.errors) ? payload.errors.slice() : undefined,
  };
}

export function clampFloatingOffset(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function toFloatingOverlayClampRect(
  rect: { left: number; top: number; right: number; bottom: number } | null | undefined,
): FloatingOverlayClampRect {
  if (!rect) {
    return { left: 0, top: 0, right: 0, bottom: 0 };
  }
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  };
}

function hasPositiveClampRect(rect: FloatingOverlayClampRect) {
  return rect.right > rect.left && rect.bottom > rect.top;
}

function isUsableFloatingOverlayContainer(
  container: FloatingOverlayClampRect,
  overlay: SurfaceSize,
  margin: number,
) {
  if (!hasPositiveClampRect(container)) {
    return false;
  }
  const width = container.right - container.left;
  const height = container.bottom - container.top;
  return width >= overlay.width + margin * 2 && height >= overlay.height + margin * 2;
}

export function readVisualViewportClampRect(fallback: SurfaceSize): FloatingOverlayClampRect {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  const width = Math.round(viewport?.width || fallback.width);
  const height = Math.round(viewport?.height || fallback.height);
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
  };
}

export function resolveFloatingOverlayBounds(options: {
  viewport: FloatingOverlayClampRect;
  container: FloatingOverlayClampRect;
  overlay: SurfaceSize;
  margin: number;
  topSafeMargin: number;
}) {
  const viewport = options.viewport;
  const container = isUsableFloatingOverlayContainer(
    options.container,
    options.overlay,
    options.margin,
  ) ? options.container : viewport;
  const minLeft = Math.max(viewport.left, container.left) + options.margin;
  const minTop = Math.max(
    viewport.top + options.topSafeMargin,
    container.top + options.margin,
  );
  return {
    minLeft,
    maxLeft: Math.max(
      minLeft,
      Math.min(viewport.right, container.right) - options.margin - options.overlay.width,
    ),
    minTop,
    maxTop: Math.max(
      minTop,
      Math.min(viewport.bottom, container.bottom) - options.margin - options.overlay.height,
    ),
  };
}

export function resolveFloatingOverlayClampBounds(options: {
  viewportFallback: SurfaceSize;
  container?: { left: number; top: number; right: number; bottom: number } | null;
  overlay: SurfaceSize;
  margin: number;
  topSafeMargin: number;
}) {
  const viewport = readVisualViewportClampRect(options.viewportFallback);
  return resolveFloatingOverlayBounds({
    viewport,
    container: toFloatingOverlayClampRect(options.container),
    overlay: options.overlay,
    margin: options.margin,
    topSafeMargin: options.topSafeMargin,
  });
}

export function resolveAspectRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  displayMode: FullscreenDisplayMode,
): SurfaceRect {
  const surfaceWidth = Math.max(1, surface.width);
  const surfaceHeight = Math.max(1, surface.height);
  const sourceWidth = Math.max(1, source.width);
  const sourceHeight = Math.max(1, source.height);
  const scale = displayMode === 'fill'
    ? Math.max(surfaceWidth / sourceWidth, surfaceHeight / sourceHeight)
    : Math.min(surfaceWidth / sourceWidth, surfaceHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return {
    left: (surfaceWidth - width) / 2,
    top: (surfaceHeight - height) / 2,
    width,
    height,
  };
}

export function resolveFullscreenViewportRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  displayMode: FullscreenDisplayMode,
): SurfaceRect {
  return resolveAspectRect(surface, source, displayMode);
}

function resolveVisibleFullscreenViewportRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  displayMode: FullscreenDisplayMode,
): SurfaceRect {
  if (displayMode === 'fill') {
    return {
      left: 0,
      top: 0,
      width: Math.max(1, surface.width),
      height: Math.max(1, surface.height),
    };
  }
  return resolveFullscreenViewportRect(surface, source, displayMode);
}

export function clampFullscreenViewport(
  viewport: FullscreenViewportState,
  surface: SurfaceSize | null,
  source: { width: number; height: number } | null,
  displayMode: FullscreenDisplayMode = initialFullscreenDisplayMode,
  keyboardPanAllowancePx = 0,
): FullscreenViewportState {
  const scale = clampNumber(
    Number.isFinite(viewport.scale) ? viewport.scale : 1,
    REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
    REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
  );
  if (!surface || !source) {
    return { scale, panX: 0, panY: 0 };
  }
  const base = resolveAspectRect(surface, source, displayMode);
  const allowKeyboardPan = keyboardPanAllowancePx > 0;
  const viewportRect = allowKeyboardPan || displayMode === 'fill'
    ? {
        left: 0,
        top: 0,
        width: Math.max(1, surface.width),
        height: Math.max(1, surface.height),
      }
    : resolveFullscreenViewportRect(surface, source, displayMode);
  const scaledWidth = base.width * scale;
  const scaledHeight = base.height * scale;
  const maxPanX = Math.max(0, Math.abs(scaledWidth - viewportRect.width) / 2);
  const maxPanY = Math.max(0, Math.abs(scaledHeight - viewportRect.height) / 2)
    + Math.max(0, keyboardPanAllowancePx);
  return {
    scale,
    panX: clampNumber(viewport.panX, -maxPanX, maxPanX),
    panY: clampNumber(viewport.panY, -maxPanY, maxPanY),
  };
}

export function isDesktopDisplayTarget(target: RemoteWindowStreamTargetManifest | null | undefined): boolean {
  if (!target) {
    return false;
  }
  return target.videoTarget.windowId.startsWith('display:')
    || target.videoTarget.appBundleId === 'com.zterm.desktop';
}

export function findCandidateWindowAtPoint(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remoteX: number,
  remoteY: number,
): RemoteWindowStreamTargetManifest | null {
  for (const target of targets) {
    if (isDesktopDisplayTarget(target) || target.videoTarget.kind !== 'app-window') {
      continue;
    }
    const b = target.videoTarget.windowBoundsTopLeftPx;
    if (remoteX >= b.x && remoteX <= b.x + b.width && remoteY >= b.y && remoteY <= b.y + b.height) {
      return target;
    }
  }
  return null;
}

const LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY = 'zterm:remote-window-last-target:v1';

export function readRememberedRemoteWindowTarget(): { appBundleId: string; title: string } | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { appBundleId?: string; title?: string };
    return typeof parsed?.appBundleId === 'string' && parsed.appBundleId
      ? { appBundleId: parsed.appBundleId, title: typeof parsed.title === 'string' ? parsed.title : '' }
      : null;
  } catch {
    return null;
  }
}

export function writeRememberedRemoteWindowTarget(target: RemoteWindowStreamTargetManifest | null) {
  try {
    if (typeof window === 'undefined') return;
    if (!target || isDesktopDisplayTarget(target)) {
      window.localStorage.removeItem(LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY, JSON.stringify({
      appBundleId: target.videoTarget.appBundleId,
      title: target.videoTarget.title,
    }));
  } catch {
    // ignore storage errors
  }
}

export function resolveRenderedMediaContentRect(
  surfaceRect: { left: number; top: number },
  mediaRect: { left: number; top: number; width: number; height: number } | null | undefined,
  intrinsicWidth: number,
  intrinsicHeight: number,
): SurfaceRect | null {
  if (
    !mediaRect
    || !Number.isFinite(mediaRect.width)
    || !Number.isFinite(mediaRect.height)
    || mediaRect.width <= 0
    || mediaRect.height <= 0
  ) {
    return null;
  }
  let paintedLeft = mediaRect.left;
  let paintedTop = mediaRect.top;
  let paintedWidth = mediaRect.width;
  let paintedHeight = mediaRect.height;
  if (
    Number.isFinite(intrinsicWidth)
    && Number.isFinite(intrinsicHeight)
    && intrinsicWidth > 0
    && intrinsicHeight > 0
  ) {
    const boxAspect = mediaRect.width / mediaRect.height;
    const mediaAspect = intrinsicWidth / intrinsicHeight;
    if (mediaAspect > boxAspect) {
      paintedHeight = mediaRect.width / mediaAspect;
      paintedTop = mediaRect.top + (mediaRect.height - paintedHeight) / 2;
    } else {
      paintedWidth = mediaRect.height * mediaAspect;
      paintedLeft = mediaRect.left + (mediaRect.width - paintedWidth) / 2;
    }
  }
  return {
    left: paintedLeft - surfaceRect.left,
    top: paintedTop - surfaceRect.top,
    width: paintedWidth,
    height: paintedHeight,
  };
}

export function resolveZoomedContentRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  viewport: FullscreenViewportState,
  displayMode: FullscreenDisplayMode = initialFullscreenDisplayMode,
): { viewport: SurfaceRect; content: SurfaceRect } {
  const base = resolveAspectRect(surface, source, displayMode);
  const viewportRect = resolveVisibleFullscreenViewportRect(surface, source, displayMode);
  const scale = Math.max(1, viewport.scale);
  const width = base.width * scale;
  const height = base.height * scale;
  return {
    viewport: viewportRect,
    content: {
      left: base.left + (base.width - width) / 2 + viewport.panX,
      top: base.top + (base.height - height) / 2 + viewport.panY,
      width,
      height,
    },
  };
}

export function resolveDecoupledDisplayLayerStyles(options: {
  fullscreenActive: boolean;
  embeddedFloatingProjection: boolean;
  baseRect: SurfaceRect | null;
  viewport: FullscreenViewportState;
  fallbackStyle: import('react').CSSProperties;
  frameStyle: import('react').CSSProperties;
}) {
  const { fullscreenActive, embeddedFloatingProjection, baseRect, viewport, fallbackStyle, frameStyle } = options;
  const panLayerStyle = !embeddedFloatingProjection && fullscreenActive
    ? { position: 'absolute' as const, inset: 0, transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0)`, willChange: 'transform' }
    : { position: 'absolute' as const, inset: 0 };
  const zoomLayerStyle = !embeddedFloatingProjection && fullscreenActive && baseRect
    ? {
        position: 'absolute' as const,
        inset: 0,
        transform: `scale(${Math.max(1, viewport.scale)})`,
        transformOrigin: `${baseRect.left + baseRect.width / 2}px ${baseRect.top + baseRect.height / 2}px`,
        willChange: 'transform',
      }
    : { position: 'absolute' as const, inset: 0 };
  const videoContentStyle = baseRect
    ? embeddedFloatingProjection
      ? { ...frameStyle, left: 0, top: 0, width: '100%', height: '100%' }
      : { ...frameStyle, left: baseRect.left, top: baseRect.top, width: baseRect.width, height: baseRect.height }
    : fallbackStyle;
  return { panLayerStyle, zoomLayerStyle, videoContentStyle };
}

export function resolveAnchoredFullscreenViewportScale(options: {
  surface: SurfaceSize;
  source: { width: number; height: number };
  current: FullscreenViewportState;
  nextScale: number;
  anchorClientX: number;
  anchorClientY: number;
  surfaceLeft: number;
  surfaceTop: number;
  displayMode: FullscreenDisplayMode;
  keyboardPanAllowancePx: number;
}): FullscreenViewportState {
  const currentRect = resolveZoomedContentRect(
    options.surface,
    options.source,
    options.current,
    options.displayMode,
  ).content;
  const anchorX = options.anchorClientX - options.surfaceLeft;
  const anchorY = options.anchorClientY - options.surfaceTop;
  const normalizedAnchorX = currentRect.width > 0
    ? clampNumber((anchorX - currentRect.left) / currentRect.width, 0, 1)
    : 0.5;
  const normalizedAnchorY = currentRect.height > 0
    ? clampNumber((anchorY - currentRect.top) / currentRect.height, 0, 1)
    : 0.5;
  const base = resolveAspectRect(options.surface, options.source, options.displayMode);
  const nextWidth = base.width * options.nextScale;
  const nextHeight = base.height * options.nextScale;
  const nextLeft = anchorX - normalizedAnchorX * nextWidth;
  const nextTop = anchorY - normalizedAnchorY * nextHeight;
  return clampFullscreenViewport(
    {
      scale: options.nextScale,
      panX: nextLeft - (base.left + (base.width - nextWidth) / 2),
      panY: nextTop - (base.top + (base.height - nextHeight) / 2),
    },
    options.surface,
    options.source,
    options.displayMode,
    options.keyboardPanAllowancePx,
  );
}


















export function resolveFloatingOverlaySizing(source: { width: number; height: number }): Pick<CSSProperties, 'width' | 'maxWidth'> {
  const aspectRatio = Math.max(0.2, Math.min(5, source.width / Math.max(1, source.height)));
  if (aspectRatio < 0.85) {
    const maxWidthPx = Math.round(clampNumber(aspectRatio * 420, 220, 320));
    return { width: '64vw', maxWidth: `${maxWidthPx}px` };
  }
  if (aspectRatio > 1.55) {
    return { width: '84vw', maxWidth: '420px' };
  }
  return { width: '74vw', maxWidth: '360px' };
}

export function resolveStartedCaptureFrameSize(started?: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload | null): SurfaceSize | null {
  const width = started?.capture?.frameWidth;
  const height = started?.capture?.frameHeight;
  if (
    typeof width !== 'number'
    || typeof height !== 'number'
    || !Number.isFinite(width)
    || !Number.isFinite(height)
    || width <= 0
    || height <= 0
  ) {
    return null;
  }
  return {
    width,
    height,
  };
}

export function resolveRemoteWindowDisplaySourceSize(
  target: RemoteWindowStreamTargetManifest,
  receiverFrameSize: SurfaceSize | null,
  focusedWindowSlot?: { width: number; height: number } | null,
): SurfaceSize {
  // 组合模式：主画面显示焦点窗口（裁切放大），显示源尺寸 = 焦点窗口尺寸，
  // 否则坐标/布局会按整个画布比例计算，与 video 实际显示不一致
  if (focusedWindowSlot && focusedWindowSlot.width > 0 && focusedWindowSlot.height > 0) {
    return { width: focusedWindowSlot.width, height: focusedWindowSlot.height };
  }
  if (receiverFrameSize) {
    return receiverFrameSize;
  }
  const sourceRect = getRemoteWindowSourceRect(target);
  return {
    width: sourceRect.width,
    height: sourceRect.height,
  };
}

export type RemoteWindowOrientationPolicy = 'portrait' | 'landscape' | 'follow-device';
export type RemoteWindowResizePolicy = 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote';

export function resolveRemoteWindowQualityStreamSize(options: {
  source: SurfaceSize;
  quality: 'smooth-720' | 'quality-1080' | 'ultra-2160';
  aspectRatio: number;
}): SurfaceSize {
  const sourceShortEdge = Math.min(options.source.width, options.source.height);
  const targetShortEdge = options.quality === 'smooth-720' ? 720 : options.quality === 'quality-1080' ? 1080 : 2160;
  const shortEdge = Math.max(1, Math.min(sourceShortEdge, targetShortEdge));
  const ratio = Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
    ? options.aspectRatio
    : options.source.width / Math.max(1, options.source.height);
  const width = ratio >= 1 ? Math.round(shortEdge * ratio) : shortEdge;
  const height = ratio >= 1 ? shortEdge : Math.round(shortEdge / ratio);
  return { width: Math.max(1, width & ~1), height: Math.max(1, height & ~1) };
}

export function resolveRemoteWindowTargetAspectRatio(options: {
  viewport: SurfaceSize;
  orientation: RemoteWindowOrientationPolicy;
}): number {
  const portrait = options.viewport.height >= options.viewport.width;
  if (options.orientation === 'portrait') {
    return portrait ? options.viewport.width / Math.max(1, options.viewport.height) : options.viewport.height / Math.max(1, options.viewport.width);
  }
  if (options.orientation === 'landscape') {
    return portrait ? options.viewport.height / Math.max(1, options.viewport.width) : options.viewport.width / Math.max(1, options.viewport.height);
  }
  return options.viewport.width / Math.max(1, options.viewport.height);
}

export function resolveRemoteWindowContainerViewport(options: {
  orientation: RemoteWindowOrientationPolicy;
  device: SurfaceSize;
  visualViewport?: SurfaceSize | null;
}): SurfaceSize {
  const width = Math.max(1, Math.round(options.visualViewport?.width ?? options.device.width));
  const height = Math.max(1, Math.round(options.visualViewport?.height ?? options.device.height));
  if (options.orientation === 'landscape') {
    return {
      width: Math.max(width, height),
      height: Math.min(width, height),
    };
  }
  if (options.orientation === 'portrait') {
    return {
      width: Math.min(width, height),
      height: Math.max(width, height),
    };
  }
  return { width, height };
}

export function resolveRemoteWindowTargetResizeSize(options: {
  viewport: SurfaceSize;
  devicePixelRatio?: number;
  target?: RemoteWindowStreamTargetManifest | null;
  orientation?: RemoteWindowOrientationPolicy;
}): SurfaceSize | null {
  const viewport = options.orientation && options.orientation !== 'follow-device'
    ? resolveRemoteWindowContainerViewport({
        orientation: options.orientation,
        device: options.viewport,
      })
    : options.viewport;
  const viewportWidth = Math.max(1, viewport.width);
  const viewportHeight = Math.max(1, viewport.height);
  const targetAspect = viewportWidth / viewportHeight;
  const dpr = Number.isFinite(options.devicePixelRatio) && (options.devicePixelRatio || 0) > 0
    ? options.devicePixelRatio as number
    : 1;

  const target = options.target;
  const origWidth = target?.videoTarget.windowBoundsTopLeftPx?.width ?? 0;
  // Preserve the remote window's horizontal width whenever possible and only
  // adjust vertical height to match the device container aspect ratio, so the
  // host renders at native resolution and zooming on mobile stays crisp.
  let width = origWidth > 0
    ? Math.max(120, Math.round(origWidth))
    : Math.max(120, Math.round(viewportWidth * dpr));
  let height = Math.max(120, Math.round(width / targetAspect));

  if (target) {
    const display = target.capture.displayBoundsTopLeftPx;
    if (display && display.width > 0 && display.height > 0) {
      // The daemon validates x + width <= display.x + display.width, so the
      // current window origin must be subtracted before clamping.
      const origin = target.videoTarget.windowBoundsTopLeftPx;
      const maxWidth = Math.floor(display.x + display.width - origin.x);
      const maxHeight = Math.floor(display.y + display.height - origin.y);
      if (maxWidth < 120 || maxHeight < 120) {
        return null;
      }
      const scale = Math.min(1, maxWidth / Math.max(1, width), maxHeight / Math.max(1, height));
      if (scale < 1) {
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
    }
  }

  return {
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function parseCssPx(value: string | null | undefined) {
  const match = String(value || '').match(/-?\d+(?:\.\d+)?/u);
  const parsed = match ? Number.parseFloat(match[0]) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveRemoteWindowFullscreenFillReferenceSize(options: {
  overlay: HTMLElement | null;
  toolbar: HTMLElement | null;
  surface: HTMLElement | null;
  fallbackSurfaceSize: SurfaceSize | null;
}): SurfaceSize | null {
  const overlayRect = options.overlay?.getBoundingClientRect();
  if (overlayRect && overlayRect.width > 0 && overlayRect.height > 0) {
    const computed = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(options.overlay as HTMLElement)
      : null;
    const toolbarRect = options.toolbar?.getBoundingClientRect();
    const toolbarHeight = toolbarRect && toolbarRect.height > 0 ? toolbarRect.height : 0;
    const width = overlayRect.width
      - parseCssPx(computed?.paddingLeft)
      - parseCssPx(computed?.paddingRight);
    const height = overlayRect.height
      - parseCssPx(computed?.paddingTop)
      - parseCssPx(computed?.paddingBottom)
      - toolbarHeight;
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }

  const surfaceRect = options.surface?.getBoundingClientRect();
  if (surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0) {
    return { width: surfaceRect.width, height: surfaceRect.height };
  }

  return options.fallbackSurfaceSize;
}

export function formatTargetKind(target: RemoteWindowStreamTargetManifest) {
  return target.videoTarget.kind === 'iterm2-pane' ? 'iTerm2 Pane' : 'App Window';
}

export function isRemoteWindowChromeTarget(target: RemoteWindowStreamTargetManifest) {
  return isRemoteWindowCdpBrowserTarget(target);
}

export function triggerAutoMobileBrowserUa(options: {
  activeSessionId: string | null | undefined;
  state: RemoteWindowOverlayState;
  lastStreamIdRef: { current: string | null };
  setBrowserUserAgentRequest?: (sessionId: string, target: RemoteWindowStreamTargetManifest, next: 'desktop' | 'mobile') => Promise<unknown>;
  setBrowserUserAgent: (next: 'desktop' | 'mobile') => void;
  setBrowserUserAgentStatus: (status: 'idle' | 'pending' | 'applied' | 'rejected') => void;
  setBrowserUserAgentError: (err: string | null) => void;
}) {
  const { activeSessionId, state, lastStreamIdRef, setBrowserUserAgentRequest, setBrowserUserAgent, setBrowserUserAgentStatus, setBrowserUserAgentError } = options;
  if (!activeSessionId || !setBrowserUserAgentRequest || state.phase !== 'targetLocked' || !state.streamStarted || !state.streamId || !isRemoteWindowCdpBrowserTarget(state.target)) return;
  if (lastStreamIdRef.current === state.streamId) return;
  lastStreamIdRef.current = state.streamId;
  setBrowserUserAgent('mobile'); setBrowserUserAgentStatus('pending'); setBrowserUserAgentError(null);
  void setBrowserUserAgentRequest(activeSessionId, state.target, 'mobile').then(() => setBrowserUserAgentStatus('applied')).catch((e: unknown) => { setBrowserUserAgentStatus('rejected'); setBrowserUserAgentError(e instanceof Error ? e.message : String(e)); });
}

export function formatInputRoute(target: RemoteWindowStreamTargetManifest) {
  switch (target.inputRoute) {
    case 'tmux-input':
      return 'tmux';
    case 'iterm2-api':
      return 'iTerm2 API';
    case 'os-event':
      return 'OS event';
  }
}

export function isRemoteWindowInputSupported(target: RemoteWindowStreamTargetManifest) {
  return isRemoteWindowInputSupportedTarget(target);
}

export function readRemoteWindowNetworkQuality(): RemoteWindowNetworkQualityInput | null {
  const connection = typeof navigator === 'undefined'
    ? null
    : ((navigator as Navigator & {
        connection?: NavigatorConnectionLike;
        mozConnection?: NavigatorConnectionLike;
        webkitConnection?: NavigatorConnectionLike;
      }).connection
      || (navigator as Navigator & { mozConnection?: NavigatorConnectionLike }).mozConnection
      || (navigator as Navigator & { webkitConnection?: NavigatorConnectionLike }).webkitConnection
      || null);
  if (!connection) {
    return null;
  }
  return {
    effectiveType: connection.effectiveType || null,
    downlinkMbps: typeof connection.downlink === 'number' ? connection.downlink : null,
    rttMs: typeof connection.rtt === 'number' ? connection.rtt : null,
    saveData: Boolean(connection.saveData),
  };
}

export function pointerSampleFromReactEvent(
  event: ReactPointerEvent<HTMLDivElement>,
): RemoteWindowTouchPointerSample {
  return {
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'mouse',
    clientX: event.clientX,
    clientY: event.clientY,
    button: event.button,
    buttons: event.buttons,
    timeMs: Date.now(),
  };
}

export function releasePointerCaptureSafely(element: HTMLElement, pointerId: number) {
  try {
    if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
  } catch (error) {
    console.warn('[RemoteWindowOverlay] pointer capture release unavailable:', error);
  }
}

export function setPointerCaptureSafely(element: HTMLElement, pointerId: number) {
  try { element.setPointerCapture?.(pointerId); } catch (error) { console.warn('[RemoteWindowOverlay] pointer capture unavailable:', error); }
}

export function toOverlayTouchGesture(
  gesture: RemoteWindowTouchPointerState,
  currentViewport: FullscreenViewportState,
  localPanStart: { pointerId: number; startPanX: number; startPanY: number } | null,
): SurfacePointerGesture | null {
  if (gesture.mode === 'idle') {
    return null;
  }
  if (gesture.mode === 'localPan') {
    const start = localPanStart || {
      pointerId: gesture.pointerId,
      startPanX: currentViewport.panX,
      startPanY: currentViewport.panY,
    };
    return {
      mode: 'pan',
      pointerId: gesture.pointerId,
      startClientX: gesture.startClientX,
      startClientY: gesture.startClientY,
      startAtMs: gesture.startAtMs,
      lastClientX: gesture.lastClientX,
      lastClientY: gesture.lastClientY,
      startPanX: start.startPanX,
      startPanY: start.startPanY,
      moved: gesture.moved,
    };
  }
  return gesture;
}

export function toRemoteWindowTouchGestureState(
  gesture: SurfacePointerGesture | null,
): RemoteWindowTouchPointerState {
  if (!gesture) {
    return createRemoteWindowTouchPointerState();
  }
  if (gesture.mode === 'pan') {
    return {
      mode: 'localPan',
      pointerId: gesture.pointerId,
      startClientX: gesture.startClientX,
      startClientY: gesture.startClientY,
      startAtMs: gesture.startAtMs,
      lastClientX: gesture.lastClientX,
      lastClientY: gesture.lastClientY,
      moved: gesture.moved,
    };
  }
  if (
    gesture.mode === 'actionPending'
    || gesture.mode === 'actionDrag'
    || gesture.mode === 'actionScroll'
    || gesture.mode === 'actionLongPress'
    || gesture.mode === 'twoFingerCandidate'
    || gesture.mode === 'twoFingerScroll'
    || gesture.mode === 'twoFingerPan'
    || gesture.mode === 'pinch'
  ) {
    return gesture;
  }
  return createRemoteWindowTouchPointerState();
}

export function getRemoteWindowNetworkConnection(): NavigatorConnectionLike | null {
  if (typeof navigator === 'undefined') {
    return null;
  }
  return ((navigator as Navigator & {
    connection?: NavigatorConnectionLike;
    mozConnection?: NavigatorConnectionLike;
    webkitConnection?: NavigatorConnectionLike;
  }).connection
    || (navigator as Navigator & { mozConnection?: NavigatorConnectionLike }).mozConnection
    || (navigator as Navigator & { webkitConnection?: NavigatorConnectionLike }).webkitConnection
    || null);
}


export function formatTargetSubtitle(target: RemoteWindowStreamTargetManifest) {
  const tmux = target.inputTarget.tmuxSession
    ? `tmux ${target.inputTarget.tmuxSession}${target.inputTarget.tmuxPaneId ? ` ${target.inputTarget.tmuxPaneId}` : ''}`
    : '';
  const geometry = target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
  const route = formatInputRoute(target);
  const inputMode = isRemoteWindowInputSupported(target) ? '可操作' : '只读';
  return [tmux, `${geometry.width}x${geometry.height}`, route, inputMode].filter(Boolean).join(' · ');
}

export type RemoteWindowStageStatus = 'starting' | 'awaiting-first-frame' | 'streaming' | 'error';

/**
 * Stage contract projection. Each stage names a different user action, so
 * text must not collapse them. Data-only stage keeps the Mac's capture state;
 * awaiting-first-frame names the real gap between data and a visible frame.
 */
export function formatRemoteWindowStageLabel(status: string) {
  if (status === 'awaiting-first-data') {
    return '已连接，正在传输数据';
  }
  if (status === 'awaiting-first-frame') {
    return '正在接收画面数据';
  }
  if (status === 'streaming') {
    return '画面已到达';
  }
  if (status === 'starting') {
    return '正在建立视频流';
  }
  if (status === 'error') {
    return '视频流启动失败';
  }
  return '等待视频流';
}

export interface RemoteWindowRouteLatencyFacts {
  /** Resolved traversal path label, for example 局域网直连 or 中继. Null means unknown. */
  routeLabel: string | null;
  /** Traversal round trip, not a frame latency. Null means unmeasured. */
  networkRttMs: number | null;
  /** Decode-to-present latency. Null means unmeasured. */
  frameLatencyMs: number | null;
}

/**
 * Builds the A-2 session line. Network delay and frame delay stay separate
 * numbers because they point at different user actions, and an unmeasured
 * value is omitted instead of being rendered as zero.
 */
export function formatRemoteWindowRouteLatency(facts: RemoteWindowRouteLatencyFacts | null): string | null {
  if (!facts) {
    return null;
  }
  const routeLabel = (facts.routeLabel || '').trim();
  const networkRttMs = Number.isFinite(facts.networkRttMs) ? Math.round(Number(facts.networkRttMs)) : null;
  const frameLatencyMs = Number.isFinite(facts.frameLatencyMs) ? Math.round(Number(facts.frameLatencyMs)) : null;
  if (!routeLabel && networkRttMs === null && frameLatencyMs === null) {
    return null;
  }
  const parts: string[] = [];
  if (routeLabel) {
    parts.push(networkRttMs === null ? routeLabel : `${routeLabel} · ${networkRttMs} ms`);
  } else if (networkRttMs !== null) {
    parts.push(`网络 ${networkRttMs} ms`);
  }
  if (frameLatencyMs !== null) {
    parts.push(`帧延迟 ${frameLatencyMs} ms`);
  }
  return parts.join(' · ');
}

/**
 * The quality ACK's applied profile already carries the encoder bitrate that
 * is actually in force. This suffix names the lanes whose requested budget the
 * pinned wrtc build rejected, so "confirmed" never hides a missing change.
 */
export function formatRemoteWindowSenderDegradedSuffix(
  lanes: ReadonlyArray<{ lane: 'focus' | 'overview' }>,
): string {
  return lanes.length === 0 ? '' : ` · 码率未生效：${lanes.map((lane) => lane.lane).join('、')}`;
}

/**
 * Maps the traversal owner's resolved path to a short user label. Unknown or
 * missing paths return null so the caller keeps the plain stage wording.
 */
export function resolveRemoteWindowRouteLabel(resolvedPath: string | null | undefined): string | null {
  switch (resolvedPath) {
    case 'lan':
      return '局域网直连';
    case 'tailscale':
      return 'Tailscale 线路';
    case 'ipv4':
    case 'ipv6':
      return '公网直连';
    case 'rtc-direct':
      return 'P2P 直连';
    case 'rtc-relay':
      return '中继';
    default:
      return null;
  }
}

export interface RemoteWindowAppTargetGroup {
  groupId: string;
  appBundleId: string;
  pid: number;
  title: string;
  targets: RemoteWindowStreamTargetManifest[];
}

export function remoteWindowTargetArea(target: RemoteWindowStreamTargetManifest) {
  const rect = target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

export function getRemoteWindowAppGroupId(target: RemoteWindowStreamTargetManifest) {
  if (target.videoTarget.kind !== 'app-window') {
    return null;
  }
  const appBundleId = target.videoTarget.appBundleId || 'unknown-app';
  const pid = target.videoTarget.pid || 0;
  return `${appBundleId}:${pid}`;
}

export function resolveRemoteWindowAppName(target: RemoteWindowStreamTargetManifest): string {
  const vt = target.videoTarget;
  if ('ownerName' in vt && typeof vt.ownerName === 'string' && vt.ownerName.trim()) {
    return vt.ownerName.trim();
  }
  if (vt.kind === 'iterm2-pane' || vt.appBundleId === 'com.googlecode.iterm2') {
    return 'iTerm2';
  }
  const bundleId = (vt.appBundleId || '').trim();
  if (bundleId && bundleId !== 'unknown-app') {
    const lastSegment = bundleId.split('.').pop()?.trim();
    if (lastSegment) return lastSegment;
  }
  return vt.title || bundleId || 'App';
}

export function buildRemoteWindowAppTargetGroups(
  targets: RemoteWindowStreamTargetManifest[],
): RemoteWindowAppTargetGroup[] {
  const groups = new Map<string, RemoteWindowAppTargetGroup>();
  for (const target of targets) {
    const groupId = getRemoteWindowAppGroupId(target);
    if (!groupId) {
      continue;
    }
    const appBundleId = target.videoTarget.appBundleId || 'unknown-app';
    const pid = target.videoTarget.pid || 0;
    const existing = groups.get(groupId);
    if (existing) {
      existing.targets.push(target);
      continue;
    }
    groups.set(groupId, {
      groupId,
      appBundleId,
      pid,
      title: resolveRemoteWindowAppName(target),
      targets: [target],
    });
  }
  return Array.from(groups.values()).map((group) => {
    const targets = group.targets.slice().sort((left, right) => remoteWindowTargetArea(right) - remoteWindowTargetArea(left));
    const primary = targets[0];
    return {
      ...group,
      targets,
      title: primary ? resolveRemoteWindowAppName(primary) : group.title,
    };
  });
}

export function safeRemoteWindowGroupId(groupId: string) {
  return groupId.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

export interface RemoteWindowFavoriteAppEntry {
  favorite: boolean;
  alias?: string;
}

export const REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY = 'zterm:remote-window-favorite-apps:v1';

export function resolveRemoteWindowFavoriteKey(group: Pick<RemoteWindowAppTargetGroup, 'appBundleId' | 'groupId'>): string {
  return (group.appBundleId || group.groupId || '').trim();
}

export function readRemoteWindowFavoriteApps(): Record<string, RemoteWindowFavoriteAppEntry> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, RemoteWindowFavoriteAppEntry> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val && typeof val === 'object' && typeof (val as RemoteWindowFavoriteAppEntry).favorite === 'boolean') {
        const entry = val as RemoteWindowFavoriteAppEntry;
        result[key] = {
          favorite: entry.favorite,
          ...(typeof entry.alias === 'string' && entry.alias.trim() ? { alias: entry.alias.trim() } : {}),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function writeRemoteWindowFavoriteApps(favorites: Record<string, RemoteWindowFavoriteAppEntry>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY, JSON.stringify(favorites));
    window.dispatchEvent(new Event('zterm-rw-favorites-change'));
  } catch {
    // ignore storage failures
  }
}

export function sortRemoteWindowAppGroupsByFavorite(
  groups: RemoteWindowAppTargetGroup[],
  favorites: Record<string, RemoteWindowFavoriteAppEntry>,
): Array<RemoteWindowAppTargetGroup & { favorite: boolean; favoriteKey: string; displayTitle: string }> {
  const decorated = groups.map((group) => {
    const favoriteKey = resolveRemoteWindowFavoriteKey(group);
    const entry = favorites[favoriteKey];
    const favorite = Boolean(entry?.favorite);
    const displayTitle = (favorite && entry?.alias?.trim()) ? entry.alias.trim() : (group.title || group.appBundleId);
    return { ...group, favorite, favoriteKey, displayTitle };
  });
  return [
    ...decorated.filter((g) => g.favorite),
    ...decorated.filter((g) => !g.favorite),
  ];
}

/**
 * Pure projection of the remote-close control round-trip into ZtermDialog props.
 * The controller owns the `remoteCloseState` machine; this owner only maps a
 * resolved phase to the exact typed dialog projection so the JSX stays a spread.
 */
export type RemoteWindowClosePhase =
  | { phase: 'idle' }
  | { phase: 'confirming' }
  | { phase: 'closing' }
  | { phase: 'not_closed' | 'unverified' | 'failed' | 'unsupported'; message: string };

export type RemoteWindowCloseTone = 'warning' | 'error';

export interface RemoteWindowCloseDialogProjection {
  open: boolean;
  tone: RemoteWindowCloseTone;
  title: string;
  message: string | undefined;
  confirmLabel: string | undefined;
  cancelLabel: string | undefined;
  busy: boolean;
  showCancel: boolean;
  onCancel: (() => void) | undefined;
  onConfirm: (() => void) | undefined;
}

export interface RemoteWindowCloseDialogActions {
  onCancelConfirm: () => void;
  onConfirm: () => void;
  onExitLocal: () => void;
}

const REMOTE_WINDOW_CLOSE_OUTCOME_TITLE: Record<'not_closed' | 'unverified' | 'failed', string> = {
  not_closed: '远端窗口未关闭',
  failed: '远端关闭失败',
  unverified: '关闭结果未确认',
};

export function resolveRemoteWindowCloseDialogProjection(
  state: RemoteWindowClosePhase,
  actions: RemoteWindowCloseDialogActions,
): RemoteWindowCloseDialogProjection {
  switch (state.phase) {
    case 'idle':
      return {
        open: false,
        tone: 'warning',
        title: '',
        message: undefined,
        confirmLabel: undefined,
        cancelLabel: undefined,
        busy: false,
        showCancel: false,
        onCancel: undefined,
        onConfirm: undefined,
      };
    case 'confirming':
      return {
        open: true,
        tone: 'warning',
        title: '关闭远端窗口？',
        message: '这会请求远端关闭当前窗口并释放该串流资源，操作不可撤销。',
        confirmLabel: '关闭远端窗口',
        cancelLabel: '取消',
        busy: false,
        showCancel: true,
        onCancel: actions.onCancelConfirm,
        onConfirm: actions.onConfirm,
      };
    case 'closing':
      return {
        open: true,
        tone: 'warning',
        title: '正在关闭远端窗口…',
        message: '关闭请求已发出，正在等待远端确认。',
        confirmLabel: '关闭中…',
        cancelLabel: '',
        busy: true,
        showCancel: false,
        onCancel: undefined,
        onConfirm: undefined,
      };
    case 'unsupported':
      return {
        open: true,
        tone: 'warning',
        title: '远端不支持关闭',
        message: state.message,
        confirmLabel: '本地退出',
        cancelLabel: '',
        busy: false,
        showCancel: false,
        onCancel: undefined,
        onConfirm: actions.onExitLocal,
      };
    default:
      return {
        open: true,
        tone: 'error',
        title: REMOTE_WINDOW_CLOSE_OUTCOME_TITLE[state.phase],
        message: state.message,
        confirmLabel: '重试',
        cancelLabel: '本地退出',
        busy: false,
        showCancel: true,
        onCancel: actions.onExitLocal,
        onConfirm: actions.onConfirm,
      };
  }
}

export type RemoteWindowCloseResolution =
  | { kind: 'closed' }
  | { kind: 'outcome'; phase: 'not_closed' | 'unverified' | 'failed' | 'unsupported'; message: string };

export function resolveRemoteWindowCloseResult(result: unknown): RemoteWindowCloseResolution {
  const payload = result as RemoteWindowCloseResultPayload | undefined;
  const status = payload?.status;
  const errorMessage = payload?.error;
  if (status === 'closed') {
    return { kind: 'closed' };
  }
  if (status === 'not_closed') {
    return { kind: 'outcome', phase: 'not_closed', message: '远端窗口仍在运行，未确认关闭。' };
  }
  if (status === 'unsupported') {
    return { kind: 'outcome', phase: 'unsupported', message: errorMessage || '该远端目标不支持远程关闭。' };
  }
  return {
    kind: 'outcome',
    phase: status === 'failed' ? 'failed' : 'unverified',
    message: errorMessage || '无法确认远端窗口是否已关闭。',
  };
}

export function computeRemoteWindowAspectResizeSize(options: {
  target: RemoteWindowStreamTargetManifest;
  surfaceSize: SurfaceSize | null;
  force: boolean;
  displayOrientation?: RemoteWindowOrientationPolicy;
  resizePolicy?: RemoteWindowResizePolicy;
  devicePixelRatio?: number;
}): { width: number; height: number } | null {
  const {
    target,
    surfaceSize,
    force,
    displayOrientation,
    resizePolicy = 'resize-remote-ppi',
    devicePixelRatio,
  } = options;
  if (resizePolicy === 'preserve-remote') {
    return null;
  }
  if (target.videoTarget.kind !== 'app-window') {
    return null;
  }
  if (!surfaceSize || surfaceSize.width <= 0 || surfaceSize.height <= 0) {
    return null;
  }
  const rawAspect = Math.max(0.35, Math.min(2.8, surfaceSize.width / surfaceSize.height));
  const targetAspect = displayOrientation === 'landscape'
    ? Math.max(rawAspect, 1 / rawAspect, 1.35)
    : displayOrientation === 'portrait'
      ? Math.min(rawAspect, 1 / rawAspect, 0.75)
      : rawAspect;
  const currentBounds = target.videoTarget.windowBoundsTopLeftPx;
  const currentAspect = currentBounds.width / Math.max(1, currentBounds.height);
  if (!force && Math.abs(currentAspect - targetAspect) / targetAspect < 0.04) {
    return null;
  }
  // Two resize modes:
  // 1. 'resize-remote': preserve the original horizontal width and adjust only
  //    vertical height to match targetAspect (native resolution, 1:1 sharp on zoom).
  // 2. 'resize-remote-ppi': align remote logical width to the target device's
  //    PPI & readable minimum font size (dp * factor), so text is crisp and
  //    readable at 1x without needing to zoom.
  const _dpr = Number.isFinite(devicePixelRatio) && (devicePixelRatio ?? 0) > 0
    ? (devicePixelRatio as number)
    : (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 2);
  void _dpr;
  const isBrowser = isRemoteWindowBrowserTarget(target);
  const ppiScale = isBrowser && surfaceSize.width < 520
    ? 1.15
    : surfaceSize.width < 520
      ? 1.30
      : 1.18;
  const ppiTargetWidth = isBrowser && surfaceSize.width < 520
    ? Math.max(390, Math.min(540, Math.round(surfaceSize.width * ppiScale)))
    : Math.max(
        450,
        Math.min(1150, Math.round(surfaceSize.width * ppiScale)),
      );
  let width = resizePolicy === 'resize-remote-ppi'
    ? ppiTargetWidth
    : Math.max(360, Math.round(currentBounds.width));
  let height = Math.max(320, Math.round(width / targetAspect));
  const display = target.capture.displayBoundsTopLeftPx;
  if (display && display.width > 0 && display.height > 0) {
    const safeMaxWidth = Math.max(120, Math.floor(display.width));
    const safeMaxHeight = Math.max(120, Math.floor(display.height >= 400 ? display.height - 64 : display.height));
    const scale = Math.min(1, safeMaxWidth / width, safeMaxHeight / height);
    if (scale < 1) {
      width = Math.max(120, Math.round(width * scale));
      height = Math.max(120, Math.round(height * scale));
    }
  }
  return { width, height };
}

export function dispatchRemoteWindowAspectResize(options: {
  state: RemoteWindowOverlayState;
  activeSessionId: string | null | undefined;
  surfaceSize: SurfaceSize | null;
  force: boolean;
  displayOrientation?: RemoteWindowOrientationPolicy;
  resizePolicy?: RemoteWindowResizePolicy;
  lastKeyRef: { current: string | null };
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => string;
}): void {
  const { state, activeSessionId, surfaceSize, force, displayOrientation, resizePolicy = 'resize-remote', lastKeyRef, resizeTargetWindow } = options;
  if (state.phase !== 'targetLocked' || !state.streamStarted || !state.streamId || !activeSessionId || !resizeTargetWindow) return;
  if (state.target.videoTarget.kind !== 'app-window' || state.target.videoTarget.pid <= 0) return;
  const nextSize = computeRemoteWindowAspectResizeSize({ target: state.target, surfaceSize, force, displayOrientation, resizePolicy });
  if (!nextSize) return;
  const surfaceBucket = surfaceSize ? `${Math.round(surfaceSize.width / 20)}x${Math.round(surfaceSize.height / 20)}` : 'none';
  const resizeKey = `${state.streamId}:${state.target.streamTargetId}:${state.mode}:${resizePolicy}:${displayOrientation ?? 'follow-device'}:${surfaceBucket}`;
  if (!force && lastKeyRef.current === resizeKey) return;
  lastKeyRef.current = resizeKey;
  resizeTargetWindow(activeSessionId, {
    streamId: state.streamId,
    targetId: state.target.streamTargetId,
    event: { kind: 'window-resize', width: nextSize.width, height: nextSize.height },
  });
}

export type RemoteWindowPasteShortcut = 'cmd+v' | 'ctrl+v';
export const REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY = 'zterm:remote-window-paste-shortcut:v1';

export function readRemoteWindowPasteShortcut(): RemoteWindowPasteShortcut {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'cmd+v';
    const raw = window.localStorage.getItem(REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY);
    return raw === 'ctrl+v' ? 'ctrl+v' : 'cmd+v';
  } catch {
    return 'cmd+v';
  }
}

export function writeRemoteWindowPasteShortcut(value: RemoteWindowPasteShortcut): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY, value);
  } catch {
    // ignore storage failures
  }
}

export const REMOTE_WINDOW_FOUR_CORNER_CONFIG = {
  corners: {
    topLeft: { role: 'list', label: '列表栏' },
    topRight: { role: 'settings', label: '设置栏' },
    bottomLeft: { role: 'shortcuts', collapsedLabel: '⌨ 快捷键', expandedLabel: '收起快捷键 ▾' },
    bottomRight: { role: 'input-favorites', collapsedLabel: '✎ 输入 · 收藏', expandedLabel: '收起输入 ▾' },
  },
  bottomDocks: {
    horizontalInsetPx: 12,
    dockHorizontalInsetPx: 10,
    cornerPillBottomPx: 10,
    dockBaseBottomPx: 52,
    inputDockHeightPx: 98,
    dockGapPx: 8,
    maxFavoriteSlots: 3,
    autoEnterDelayMs: 1000,
  },
} as const;

export interface RemoteWindowBottomDockLayout {
  imeLift: number;
  shortcutPillBottom: number;
  inputPillBottom: number;
  quickBarBottom: number;
  inputDockBottom: number;
  horizontalInsetPx: number;
  dockHorizontalInsetPx: number;
}

export function resolveRemoteWindowBottomDockLayout(options: {
  imeOpen: boolean;
  bottomInsetPx: number;
  bottomChromeInsetPx: number;
  quickBarExpanded: boolean;
  inputDockExpanded: boolean;
  inputDockMeasuredHeightPx?: number;
}): RemoteWindowBottomDockLayout {
  const cfg = REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks;
  const imeLift = options.imeOpen ? Math.max(0, Math.round(options.bottomInsetPx - options.bottomChromeInsetPx)) : 0;
  const cornerBottom = cfg.cornerPillBottomPx;
  const inputDockBottom = cfg.dockBaseBottomPx;
  const effectiveInputDockHeight = (
    options.inputDockMeasuredHeightPx
    && Number.isFinite(options.inputDockMeasuredHeightPx)
    && options.inputDockMeasuredHeightPx > 0
  )
    ? Math.ceil(options.inputDockMeasuredHeightPx)
    : cfg.inputDockHeightPx;
  const quickBarBottom = options.inputDockExpanded
    ? inputDockBottom + effectiveInputDockHeight + cfg.dockGapPx
    : cfg.dockBaseBottomPx;
  return {
    imeLift,
    shortcutPillBottom: cornerBottom,
    inputPillBottom: cornerBottom,
    quickBarBottom,
    inputDockBottom,
    horizontalInsetPx: cfg.horizontalInsetPx,
    dockHorizontalInsetPx: cfg.dockHorizontalInsetPx,
  };
}

export function resolveRemoteWindowFavoriteQuickSlots(
  targets: RemoteWindowStreamTargetManifest[],
  activeTarget: RemoteWindowStreamTargetManifest,
  favoriteApps: Record<string, RemoteWindowFavoriteAppEntry>,
  maxSlots = REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.maxFavoriteSlots,
) {
  const appGroups = sortRemoteWindowAppGroupsByFavorite(buildRemoteWindowAppTargetGroups(targets), favoriteApps);
  const starred = appGroups.filter((g) => g.favorite).slice(0, maxSlots);
  const quickSlots = starred.length >= maxSlots
    ? starred
    : [...starred, ...appGroups.filter((g) => !g.favorite).slice(0, maxSlots - starred.length)];
  const currentAppGroupId = activeTarget.videoTarget.kind === 'app-window' ? getRemoteWindowAppGroupId(activeTarget) : '';
  const currentAppGroup = currentAppGroupId ? appGroups.find((g) => g.groupId === currentAppGroupId) : undefined;
  return { appGroups, quickSlots, currentAppGroup };
}

export function toggleRemoteWindowFavoriteApp(
  favoriteApps: Record<string, RemoteWindowFavoriteAppEntry>,
  favoriteKey: string,
  favorite: boolean,
): Record<string, RemoteWindowFavoriteAppEntry> {
  const next = {
    ...favoriteApps,
    [favoriteKey]: { ...favoriteApps[favoriteKey], favorite },
  };
  writeRemoteWindowFavoriteApps(next);
  return next;
}

export function dispatchRemoteWindowStandaloneText(options: {
  activeSessionId?: string | null;
  streamId?: string | null;
  targetId: string;
  text: string;
  sendInput?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
}): boolean {
  const { activeSessionId, streamId, targetId, text, sendInput } = options;
  if (!text || !activeSessionId || !sendInput || !streamId) return false;
  sendInput(activeSessionId, { streamId, targetId, event: { kind: 'key', phase: 'down', key: text, code: '', text } });
  sendInput(activeSessionId, { streamId, targetId, event: { kind: 'key', phase: 'up', key: text, code: '', text } });
  return true;
}

export function dispatchRemoteWindowStandaloneEnter(options: {
  activeSessionId?: string | null;
  streamId?: string | null;
  targetId: string;
  sendInput?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
}): boolean {
  const { activeSessionId, streamId, targetId, sendInput } = options;
  if (!activeSessionId || !sendInput || !streamId) return false;
  sendInput(activeSessionId, { streamId, targetId, event: { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' } });
  sendInput(activeSessionId, { streamId, targetId, event: { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' } });
  return true;
}

export interface RemoteWindowNetStatsProjection {
  pillLabel: string;
  downlinkLabel: string;
  uplinkLabel: string;
  lossLabel: string;
  rttLabel: string;
  fpsLabel: string;
  resLabel: string;
}

export function formatRemoteWindowNetStats(info?: {
  frameSize?: { width: number; height: number } | null;
  fps?: number | null;
  uplinkBps?: number | null;
  downlinkBps?: number | null;
  sample?: {
    rttMs?: number | null;
    receivedPacketLossRatio?: number | null;
    availableOutgoingBitrateBps?: number | null;
  } | null;
} | null): RemoteWindowNetStatsProjection {
  const downMbps = info?.downlinkBps != null ? (info.downlinkBps / 1_000_000).toFixed(2) : null;
  const upBps = info?.uplinkBps ?? info?.sample?.availableOutgoingBitrateBps ?? null;
  const upKbps = upBps != null ? (upBps / 1_000).toFixed(1) : null;
  const rtt = info?.sample?.rttMs != null ? Math.round(info.sample.rttMs) : null;
  const lossPct = info?.sample?.receivedPacketLossRatio != null
    ? (info.sample.receivedPacketLossRatio * 100).toFixed(2)
    : '0.00';
  const fps = info?.fps != null ? Math.round(info.fps) : null;
  const res = info?.frameSize ? `${info.frameSize.width}×${info.frameSize.height}` : '--';
  return {
    pillLabel: rtt != null || downMbps != null ? `📶 ${rtt ?? '--'}ms · ${downMbps ?? '--'}M` : '📶 网络',
    downlinkLabel: downMbps != null ? `${downMbps} Mbps` : '--',
    uplinkLabel: upKbps != null ? `${upKbps} kbps` : '--',
    lossLabel: `${lossPct}%`,
    rttLabel: rtt != null ? `${rtt} ms` : '--',
    fpsLabel: fps != null ? `${fps} fps` : '--',
    resLabel: res,
  };
}

export function resolveRemoteWindowBottomOcclusionPx(options: {
  quickBarExpanded: boolean;
  inputDockExpanded: boolean;
  quickBarMeasuredHeightPx: number;
  inputDockMeasuredHeightPx: number;
}): number {
  const cfg = REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks;
  if (!options.quickBarExpanded && !options.inputDockExpanded) return 0;
  const inputH = options.inputDockExpanded
    ? Math.max(cfg.inputDockHeightPx, Math.round(options.inputDockMeasuredHeightPx))
    : 0;
  const quickH = options.quickBarExpanded
    ? Math.max(48, Math.round(options.quickBarMeasuredHeightPx))
    : 0;
  const gap = options.inputDockExpanded && options.quickBarExpanded ? cfg.dockGapPx : 0;
  return cfg.dockBaseBottomPx + inputH + quickH + gap;
}

// ─── Unified Geometry, Scale & Render Projection Operators (Single Entry / Single Exit) ───

export function resolveRemoteWindowCanvasPixelSize(
  sourceWidth: number,
  sourceHeight: number,
  pipActive: boolean,
): SurfaceSize {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  const maxEdge = pipActive ? 640 : 1920;
  const sourceMaxEdge = Math.max(safeW, safeH);
  const scaleDown = sourceMaxEdge > maxEdge ? maxEdge / sourceMaxEdge : 1;
  return {
    width: Math.max(1, Math.round(safeW * scaleDown)),
    height: Math.max(1, Math.round(safeH * scaleDown)),
  };
}

export interface RemoteWindowGeometrySnapshot {
  pipAspectSize: SurfaceSize;
  videoSurfaceStyle: CSSProperties;
  embeddedProjectionStyle: CSSProperties | null;
  panLayerStyle: CSSProperties;
  zoomLayerStyle: CSSProperties;
  videoContentStyle: CSSProperties;
}

export function resolveRemoteWindowGeometrySnapshot(options: {
  locked: boolean;
  mode: 'floating' | 'fullscreen';
  pipActive: boolean;
  embedded: boolean;
  receiverFrameSize: SurfaceSize | null;
  displaySourceSize: SurfaceSize | null;
  baseRect: SurfaceRect | null;
  surfaceLayout: { content: SurfaceRect } | null;
  viewport: { scale: number; panX: number; panY: number };
  floatingVideoHeightPx: number | null;
  bottomInsetPx: number;
  placeholderStyle: CSSProperties;
  fallbackStyle: CSSProperties;
  frameStyle: CSSProperties;
}): RemoteWindowGeometrySnapshot {
  const {
    locked,
    mode,
    pipActive,
    embedded,
    receiverFrameSize,
    displaySourceSize,
    baseRect,
    surfaceLayout,
    viewport,
    floatingVideoHeightPx,
    bottomInsetPx,
    placeholderStyle,
    fallbackStyle,
    frameStyle,
  } = options;

  const pipAspectSize: SurfaceSize = {
    width: receiverFrameSize?.width && receiverFrameSize.width > 0
      ? receiverFrameSize.width
      : Math.max(1, Math.round(displaySourceSize?.width ?? 16)),
    height: receiverFrameSize?.height && receiverFrameSize.height > 0
      ? receiverFrameSize.height
      : Math.max(1, Math.round(displaySourceSize?.height ?? 9)),
  };

  if (pipActive) {
    return {
      pipAspectSize,
      videoSurfaceStyle: {
        ...placeholderStyle,
        width: '100%',
        height: '100%',
        minHeight: 0,
        maxHeight: 'none',
        aspectRatio: 'auto',
        flex: '1 1 auto',
        background: '#000',
      },
      embeddedProjectionStyle: null,
      panLayerStyle: { position: 'absolute', inset: 0, width: '100%', height: '100%', transform: 'none' },
      zoomLayerStyle: { position: 'absolute', inset: 0, width: '100%', height: '100%', transform: 'none' },
      videoContentStyle: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' },
    };
  }

  const embeddedFloatingProjection = embedded && locked && mode === 'floating';
  const embeddedProjectionStyle = embeddedFloatingProjection && surfaceLayout
    ? {
        position: 'absolute' as const,
        left: surfaceLayout.content.left,
        top: surfaceLayout.content.top,
        width: surfaceLayout.content.width,
        height: surfaceLayout.content.height,
      }
    : null;

  const { panLayerStyle, zoomLayerStyle, videoContentStyle } = resolveDecoupledDisplayLayerStyles({
    fullscreenActive: locked && mode === 'fullscreen',
    embeddedFloatingProjection,
    baseRect,
    viewport,
    fallbackStyle,
    frameStyle,
  });

  const srcW = Math.max(1, Math.round(displaySourceSize?.width ?? 16));
  const srcH = Math.max(1, Math.round(displaySourceSize?.height ?? 10));
  const floatingAspectRatio = srcW / srcH < 0.5
    ? `${srcW} / ${Math.max(1, Math.round(srcW / 0.5))}`
    : `${srcW} / ${srcH}`;
  const floatingMaxHeightExpr = bottomInsetPx > 0
    ? `min(52vh, max(160px, calc(100vh - ${Math.round(bottomInsetPx + 140)}px)))`
    : 'min(52vh, 420px)';

  const videoSurfaceStyle: CSSProperties = locked && mode === 'floating' && !embedded && displaySourceSize
    ? {
        ...placeholderStyle,
        flex: '1 1 auto',
        aspectRatio: floatingAspectRatio,
        ...(floatingVideoHeightPx
          ? { height: `${floatingVideoHeightPx}px`, maxHeight: floatingMaxHeightExpr }
          : { maxHeight: floatingMaxHeightExpr }),
      }
    : embeddedFloatingProjection
      ? { ...placeholderStyle, width: '100%', height: '100%', minHeight: 0, flex: '1 1 auto' }
      : placeholderStyle;

  return {
    pipAspectSize,
    videoSurfaceStyle,
    embeddedProjectionStyle,
    panLayerStyle,
    zoomLayerStyle,
    videoContentStyle,
  };
}

export interface RemoteWindowRenderProjection {
  surfaceMode: 'pip-pure-video' | 'fullscreen' | 'floating' | 'embedded';
  quickBarSuppressed: boolean;
  showLockedToolbar: boolean;
  showBottomDock: boolean;
  showWindowGroupRail: boolean;
  showFloatingResizeHandles: boolean;
  showDesktopCandidatePill: boolean;
  showDesktopCandidateLayer: boolean;
  showNetworkHud: boolean;
  showCompositeStrip: boolean;
  showVirtualMouseCursor: boolean;
  overlayContainerStyle: CSSProperties;
}

export function resolveRemoteWindowRenderProjection(options: {
  phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  mode: 'floating' | 'fullscreen';
  pipActive: boolean;
  embedded: boolean;
  embeddedFullscreen: boolean;
  showEmbeddedLockedToolbar: boolean;
  hasRenderStreamQuickBar: boolean;
  isDesktopTarget: boolean;
  networkHudOpen: boolean;
  hasCompositeLayout: boolean;
  hasLockedAppWindowGroup: boolean;
  inputMode: 'touch' | 'mouse';
  fullscreenOverlayStyle: CSSProperties;
  floatingOverlayStyle: CSSProperties;
  embeddedOverlayStyle: CSSProperties;
  baseFullscreenOverlayStyle: CSSProperties;
}): RemoteWindowRenderProjection {
  const {
    phase,
    mode,
    pipActive,
    embedded,
    embeddedFullscreen,
    showEmbeddedLockedToolbar,
    hasRenderStreamQuickBar,
    isDesktopTarget,
    networkHudOpen,
    hasCompositeLayout,
    hasLockedAppWindowGroup,
    inputMode,
    fullscreenOverlayStyle,
    floatingOverlayStyle,
    embeddedOverlayStyle,
    baseFullscreenOverlayStyle,
  } = options;

  const locked = phase === 'targetLocked';
  const surfaceMode: RemoteWindowRenderProjection['surfaceMode'] = pipActive
    ? 'pip-pure-video'
    : mode === 'fullscreen'
      ? 'fullscreen'
      : embedded
        ? 'embedded'
        : 'floating';

  const quickBarSuppressed = pipActive || (!embedded && (
    phase === 'targetEnumerating'
    || phase === 'pickerOpen'
    || (locked && mode === 'fullscreen')
  ));

  if (pipActive) {
    return {
      surfaceMode,
      quickBarSuppressed: true,
      showLockedToolbar: false,
      showBottomDock: false,
      showWindowGroupRail: false,
      showFloatingResizeHandles: false,
      showDesktopCandidatePill: false,
      showDesktopCandidateLayer: false,
      showNetworkHud: false,
      showCompositeStrip: false,
      showVirtualMouseCursor: false,
      overlayContainerStyle: {
        ...baseFullscreenOverlayStyle,
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        maxWidth: 'none',
        maxHeight: 'none',
        paddingTop: 0,
        paddingRight: 0,
        paddingBottom: 0,
        paddingLeft: 0,
        margin: 0,
        border: 0,
        borderRadius: 0,
        transform: 'none',
        zIndex: 2147483640,
        background: '#000',
      },
    };
  }

  return {
    surfaceMode,
    quickBarSuppressed,
    showLockedToolbar: !embedded || mode === 'fullscreen' || showEmbeddedLockedToolbar,
    showBottomDock: mode === 'fullscreen' && (!embedded || embeddedFullscreen) && hasRenderStreamQuickBar,
    showWindowGroupRail: locked && hasLockedAppWindowGroup,
    showFloatingResizeHandles: mode === 'floating',
    showDesktopCandidatePill: locked && isDesktopTarget,
    showDesktopCandidateLayer: locked && isDesktopTarget,
    showNetworkHud: networkHudOpen,
    showCompositeStrip: hasCompositeLayout && !hasLockedAppWindowGroup,
    showVirtualMouseCursor: inputMode === 'mouse',
    overlayContainerStyle: mode === 'fullscreen'
      ? fullscreenOverlayStyle
      : embedded
        ? embeddedOverlayStyle
        : floatingOverlayStyle,
  };
}
