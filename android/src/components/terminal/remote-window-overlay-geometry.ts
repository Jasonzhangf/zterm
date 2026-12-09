import type { CSSProperties } from 'react';
import {
  createInitialViewportZoomPanMemory,
  enabledViewportZoomPanOperations,
  isDesktopDisplayTarget,
  resolveAspectRect,
  type EnabledViewportZoomPanOp,
} from '@zterm/shared';

export function getRemoteWindowViewportEnabledOps(options: {
  displayMode: FullscreenDisplayMode;
  viewport: FullscreenViewportState;
  imeLiftPx?: number;
  pipActive?: boolean;
}): EnabledViewportZoomPanOp[] {
  const base = createInitialViewportZoomPanMemory(0, options.displayMode);
  const imeLift = Math.max(0, Math.round(options.imeLiftPx ?? 0));
  const state = options.pipActive
    ? 'PIP_LOCKED'
    : imeLift > 0
      ? 'IME_LIFTED'
      : options.viewport.scale > 1.01
        ? 'ZOOMED_INTERACTIVE'
        : options.displayMode === 'fill'
          ? 'FILL_CONTAINER'
          : 'FIT_WIDTH_CENTERED';
  return enabledViewportZoomPanOperations({
    ...base,
    state,
    displayMode: options.displayMode,
    scale: options.viewport.scale,
    panX: options.viewport.panX,
    panY: options.viewport.panY,
    imeLiftPx: imeLift,
  });
}
import type { RemoteWindowTouchPointerState } from '../../lib/remote-window-touch-action-runtime';
import type {
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from '../../lib/types';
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

export function resolveRemoteWindowFocusedVideoStyle(params: {
  compositeLayout: { canvasWidth: number; canvasHeight: number } | null;
  focusedWindowSlot: { offsetX: number; offsetY: number; width: number; height: number } | null;
  lockedSurfaceLayout: { content: { width: number; height: number } } | null;
  hasOverviewMediaStream: boolean;
}) {
  const { compositeLayout, focusedWindowSlot, lockedSurfaceLayout, hasOverviewMediaStream } = params;
  if (!compositeLayout || !focusedWindowSlot || !lockedSurfaceLayout || hasOverviewMediaStream) {
    return null;
  }
  const scale = Math.min(
    Math.max(1, lockedSurfaceLayout.content.width) / Math.max(1, focusedWindowSlot.width),
    Math.max(1, lockedSurfaceLayout.content.height) / Math.max(1, focusedWindowSlot.height),
  );
  return {
    position: 'absolute' as const,
    left: -focusedWindowSlot.offsetX * scale,
    top: -focusedWindowSlot.offsetY * scale,
    width: compositeLayout.canvasWidth * scale,
    height: compositeLayout.canvasHeight * scale,
    maxWidth: 'none',
    maxHeight: 'none',
  };
}

