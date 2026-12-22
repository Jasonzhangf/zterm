// @policy-table
import type { CSSProperties } from 'react';
import {
  createStorageSchemaTable,
  isDesktopDisplayTarget,
  resolveAspectRect,
  resolveRemoteWindowSourceRect,
  type EnabledViewportZoomPanOp,
  type RemoteWindowVerticalAlign,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { foldRemoteWindowViewportSnapshot } from '../../lib/remote-window-overlay-runtime';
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

export function getRemoteWindowViewportEnabledOps(options: {
  displayMode: FullscreenDisplayMode;
  viewport: FullscreenViewportState;
  imeLiftPx?: number;
  pipActive?: boolean;
}): EnabledViewportZoomPanOp[] {
  return foldRemoteWindowViewportSnapshot({
    displayMode: options.displayMode,
    scale: options.viewport.scale,
    panX: options.viewport.panX,
    panY: options.viewport.panY,
    imeLiftPx: options.imeLiftPx,
    pipActive: options.pipActive,
  }).ops;
}

export interface FloatingOverlayOffset {
  x: number;
  y: number;
}

export interface SurfaceSize {
  width: number;
  height: number;
  /** Physical clip height when a width-fitted pane extends below its visible box. */
  clipHeight?: number;
}

export function resolveSplitProjectionSurface(surface: SurfaceSize | null, source: SurfaceSize | null): SurfaceSize | null {
  const valid = surface && source && source.width > 0 && source.height > 0
    ? { surface, source }
    : null;
  return !valid ? surface : (() => {
    const height = valid.surface.width * valid.source.height / valid.source.width;
    return height > valid.surface.height
      ? { width: valid.surface.width, height, clipHeight: valid.surface.height }
      : valid.surface;
  })();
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
  return rect
    ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    : { left: 0, top: 0, right: 0, bottom: 0 };
}

function hasPositiveClampRect(rect: FloatingOverlayClampRect) {
  return rect.right > rect.left && rect.bottom > rect.top;
}

function isUsableFloatingOverlayContainer(
  container: FloatingOverlayClampRect,
  overlay: SurfaceSize,
  margin: number,
) {
  return hasPositiveClampRect(container)
    && container.right - container.left >= overlay.width + margin * 2
    && container.bottom - container.top >= overlay.height + margin * 2;
}

export function readVisualViewportClampRect(fallback: SurfaceSize): FloatingOverlayClampRect {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  const width = Math.round(viewport?.width || fallback.width);
  const height = Math.round(viewport?.height || fallback.height);
  return { left, top, right: left + width, bottom: top + height };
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
  const minTop = Math.max(viewport.top + options.topSafeMargin, container.top + options.margin);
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
  return resolveFloatingOverlayBounds({
    viewport: readVisualViewportClampRect(options.viewportFallback),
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
  verticalAlign: RemoteWindowVerticalAlign = 'center',
): SurfaceRect {
  return resolveAspectRect(surface, source, displayMode, verticalAlign);
}

function resolveVisibleFullscreenViewportRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  displayMode: FullscreenDisplayMode,
  verticalAlign: RemoteWindowVerticalAlign = 'center',
): SurfaceRect {
  return resolveFullscreenViewportRect(surface, source, displayMode, verticalAlign);
}

// @table:decisions module=remote_window_overlay_geometry object=RemoteWindowStream
export const FULLSCREEN_MANUAL_LIFT_POLICY_TABLE = Object.freeze([
  { hasSurface: false, widthFit: undefined, lockFullscreenViewport: undefined, allowLift: false },
  { hasSurface: true, widthFit: true, lockFullscreenViewport: undefined, allowLift: false },
  { hasSurface: true, widthFit: false, lockFullscreenViewport: true, allowLift: false },
  { hasSurface: true, widthFit: false, lockFullscreenViewport: false, allowLift: true },
]);

export function resolveFullscreenManualUpwardLiftAllowancePx(
  surface: SurfaceSize | null,
  options: { widthFit: boolean; lockFullscreenViewport: boolean },
): number {
  const hasSurface = Boolean(surface && surface.height > 0);
  const allowLift = decideWorkspaceExact(FULLSCREEN_MANUAL_LIFT_POLICY_TABLE, {
    hasSurface,
    widthFit: options.widthFit,
    lockFullscreenViewport: options.lockFullscreenViewport,
  }).allowLift;
  return !allowLift || !surface
    ? 0
    : Math.round(clampNumber(surface.height * 0.45, 220, 420));
}

export function clampFullscreenViewport(
  viewport: FullscreenViewportState,
  surface: SurfaceSize | null,
  source: { width: number; height: number } | null,
  displayMode: FullscreenDisplayMode = initialFullscreenDisplayMode,
  keyboardPanAllowancePx = 0,
  verticalAlign: RemoteWindowVerticalAlign = 'center',
  upwardLiftAllowancePx = 0,
): FullscreenViewportState {
  const scale = clampNumber(
    Number.isFinite(viewport.scale) ? viewport.scale : 1,
    REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
    REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
  );
  const input = surface && source ? { surface, source } : null;
  return !input ? { scale, panX: 0, panY: 0 } : (() => {
    const surface = input.surface;
    const source = input.source;
    const base = resolveAspectRect(surface, source, displayMode, verticalAlign);
    const viewportRect = keyboardPanAllowancePx > 0
      ? { left: 0, top: 0, width: Math.max(1, surface.width), height: Math.max(1, surface.height) }
      : resolveFullscreenViewportRect(surface, source, displayMode, verticalAlign);
    const maxPanX = Math.max(0, (base.width * scale - viewportRect.width) / 2);
    const maxPanY = Math.max(0, (base.height * scale - viewportRect.height) / 2)
      + Math.max(0, keyboardPanAllowancePx);
    const overflow = surface.height - (surface.clipHeight ?? surface.height);
    const upwardLift = Math.max(0, upwardLiftAllowancePx);
    return {
      scale,
      panX: clampNumber(viewport.panX, -maxPanX, maxPanX),
      panY: clampNumber(viewport.panY, 0 - maxPanY - overflow - upwardLift, maxPanY),
    };
  })();
}

export function findCandidateWindowAtPoint(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remoteX: number,
  remoteY: number,
): RemoteWindowStreamTargetManifest | null {
  return targets.find((target) => {
    const b = target.videoTarget.windowBoundsTopLeftPx;
    return !isDesktopDisplayTarget(target)
      && target.videoTarget.kind === 'app-window'
      && remoteX >= b.x && remoteX <= b.x + b.width && remoteY >= b.y && remoteY <= b.y + b.height;
  }) ?? null;
}

const LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY = 'zterm:remote-window-last-target:v1';

export interface RememberedRemoteWindowTarget {
  appBundleId: string;
  title: string;
}

export const REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE = createStorageSchemaTable({
  lastTarget: {
    kind: 'custom',
    key: LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY,
    fallback: null as RememberedRemoteWindowTarget | null,
    parse: (raw): RememberedRemoteWindowTarget | null => !raw ? null : (() => {
      const parsed = JSON.parse(raw) as { appBundleId?: string; title?: string };
      return typeof parsed?.appBundleId === 'string' && parsed.appBundleId
        ? { appBundleId: parsed.appBundleId, title: typeof parsed.title === 'string' ? parsed.title : '' }
        : null;
    })(),
    serialize: (value: RememberedRemoteWindowTarget | null) => (value ? JSON.stringify(value) : null),
  },
});

export function readRememberedRemoteWindowTarget(): RememberedRemoteWindowTarget | null {
  return REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.read();
}

export function writeRememberedRemoteWindowTarget(target: RemoteWindowStreamTargetManifest | null) {
  target && !isDesktopDisplayTarget(target)
    ? REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.write({
      appBundleId: target.videoTarget.appBundleId || '',
      title: target.videoTarget.title || '',
    })
    : REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.clear();
}

export function resolveZoomedContentRect(
  surface: SurfaceSize,
  source: { width: number; height: number },
  viewport: FullscreenViewportState,
  displayMode: FullscreenDisplayMode = initialFullscreenDisplayMode,
  verticalAlign: RemoteWindowVerticalAlign = 'center',
): { viewport: SurfaceRect; content: SurfaceRect } {
  const base = resolveAspectRect(surface, source, displayMode, verticalAlign);
  const viewportRect = resolveVisibleFullscreenViewportRect(surface, source, displayMode, verticalAlign);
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
  fallbackStyle: CSSProperties;
  frameStyle: CSSProperties;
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
  verticalAlign?: RemoteWindowVerticalAlign;
}): FullscreenViewportState {
  const verticalAlign = options.verticalAlign ?? 'center';
  const currentRect = resolveZoomedContentRect(
    options.surface,
    options.source,
    options.current,
    options.displayMode,
    verticalAlign,
  ).content;
  const anchorX = options.anchorClientX - options.surfaceLeft;
  const anchorY = options.anchorClientY - options.surfaceTop;
  const normalizedAnchorX = currentRect.width > 0
    ? clampNumber((anchorX - currentRect.left) / currentRect.width, 0, 1)
    : 0.5;
  const normalizedAnchorY = currentRect.height > 0
    ? clampNumber((anchorY - currentRect.top) / currentRect.height, 0, 1)
    : 0.5;
  const base = resolveAspectRect(options.surface, options.source, options.displayMode, verticalAlign);
  const nextWidth = base.width * options.nextScale;
  const nextHeight = base.height * options.nextScale;
  return clampFullscreenViewport(
    {
      scale: options.nextScale,
      panX: anchorX - normalizedAnchorX * nextWidth - (base.left + (base.width - nextWidth) / 2),
      panY: anchorY - normalizedAnchorY * nextHeight - (base.top + (base.height - nextHeight) / 2),
    },
    options.surface,
    options.source,
    options.displayMode,
    options.keyboardPanAllowancePx,
    verticalAlign,
  );
}

export function resolveFloatingOverlaySizing(source: { width: number; height: number }): Pick<CSSProperties, 'width' | 'maxWidth'> {
  const aspectRatio = Math.max(0.2, Math.min(5, source.width / Math.max(1, source.height)));
  return aspectRatio < 0.85
    ? { width: '64vw', maxWidth: `${Math.round(clampNumber(aspectRatio * 420, 220, 320))}px` }
    : aspectRatio > 1.55
      ? { width: '84vw', maxWidth: '420px' }
      : { width: '74vw', maxWidth: '360px' };
}

export function resolveStartedCaptureFrameSize(started?: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload | null): SurfaceSize | null {
  const width = started?.capture?.frameWidth;
  const height = started?.capture?.frameHeight;
  return typeof width === 'number'
    && typeof height === 'number'
    && Number.isFinite(width)
    && Number.isFinite(height)
    && width > 0
    && height > 0
    ? { width, height }
    : null;
}

export type RemoteWindowOrientationPolicy = 'portrait' | 'landscape' | 'follow-device';
export type RemoteWindowResizePolicy = 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote';

export const REMOTE_WINDOW_QUALITY_SHORT_EDGE_TABLE = Object.freeze({
  'smooth-720': 720,
  'quality-1080': 1080,
  'ultra-2160': 2160,
} as const);

export function resolveRemoteWindowQualityStreamSize(options: {
  source: SurfaceSize;
  quality: keyof typeof REMOTE_WINDOW_QUALITY_SHORT_EDGE_TABLE;
  aspectRatio: number;
}): SurfaceSize {
  const sourceShortEdge = Math.min(options.source.width, options.source.height);
  const targetShortEdge = REMOTE_WINDOW_QUALITY_SHORT_EDGE_TABLE[options.quality] ?? 2160;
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
  const resolved = resolveRemoteWindowContainerViewport({
    orientation: options.orientation,
    device: options.viewport,
  });
  return resolved.width / Math.max(1, resolved.height);
}

export function resolveRemoteWindowContainerViewport(options: {
  orientation: RemoteWindowOrientationPolicy;
  device: SurfaceSize;
  visualViewport?: SurfaceSize | null;
}): SurfaceSize {
  const width = Math.max(1, Math.round(options.visualViewport?.width ?? options.device.width));
  const height = Math.max(1, Math.round(options.visualViewport?.height ?? options.device.height));
  return options.orientation === 'landscape'
    ? { width: Math.max(width, height), height: Math.min(width, height) }
    : options.orientation === 'portrait'
      ? { width: Math.min(width, height), height: Math.max(width, height) }
      : { width, height };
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
    ? (options.devicePixelRatio as number)
    : 1;

  const target = options.target;
  const origWidth = target?.videoTarget.windowBoundsTopLeftPx?.width ?? 0;
  const width = origWidth > 0
    ? Math.max(120, Math.round(origWidth))
    : Math.max(120, Math.round(viewportWidth * dpr));
  const height = Math.max(120, Math.round(width / targetAspect));
  const display = target?.capture.displayBoundsTopLeftPx;
  const validDisplay = target && display && display.width > 0 && display.height > 0 ? display : null;
  const limit = validDisplay
    ? (() => {
      const origin = target!.videoTarget.windowBoundsTopLeftPx;
      return {
        maxWidth: Math.floor(validDisplay.x + validDisplay.width - origin.x),
        maxHeight: Math.floor(validDisplay.y + validDisplay.height - origin.y),
      };
    })()
    : null;
  return limit && (limit.maxWidth < 120 || limit.maxHeight < 120)
    ? null
    : (() => {
      const scale = limit
        ? Math.min(1, limit.maxWidth / Math.max(1, width), limit.maxHeight / Math.max(1, height))
        : 1;
      return {
        width: Math.round(width * scale),
        height: Math.round(height * scale),
      };
    })();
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
  const overlaySize = overlayRect && overlayRect.width > 0 && overlayRect.height > 0
    ? (() => {
      const computed = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(options.overlay as HTMLElement)
        : null;
      const toolbarRect = options.toolbar?.getBoundingClientRect();
      const toolbarHeight = toolbarRect && toolbarRect.height > 0 ? toolbarRect.height : 0;
      const width = overlayRect.width - parseCssPx(computed?.paddingLeft) - parseCssPx(computed?.paddingRight);
      const height = overlayRect.height - parseCssPx(computed?.paddingTop) - parseCssPx(computed?.paddingBottom) - toolbarHeight;
      return width > 0 && height > 0 ? { width, height } : null;
    })()
    : null;
  return overlaySize ?? (() => {
    const surfaceRect = options.surface?.getBoundingClientRect();
    return surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0
      ? { width: surfaceRect.width, height: surfaceRect.height }
      : options.fallbackSurfaceSize;
  })();
}

export interface RemoteWindowGeometryLatchRow {
  readonly hasCompositeExpectation: boolean;
  readonly hasFocusedSlot: boolean | undefined;
  readonly hasDecodedFrame: boolean | undefined;
  readonly hasLastCommitted: boolean | undefined;
  readonly source: 'focused-slot' | 'hold-last' | 'target-bounds' | 'receiver-frame';
}

// @table:decisions object=ViewportZoomPan module=remote_window_overlay_geometry
export const REMOTE_WINDOW_GEOMETRY_LATCH_RULES: readonly RemoteWindowGeometryLatchRow[] = Object.freeze([
  { hasCompositeExpectation: true, hasFocusedSlot: true, hasDecodedFrame: undefined, hasLastCommitted: undefined, source: 'focused-slot' },
  { hasCompositeExpectation: true, hasFocusedSlot: false, hasDecodedFrame: undefined, hasLastCommitted: true, source: 'hold-last' },
  { hasCompositeExpectation: true, hasFocusedSlot: false, hasDecodedFrame: undefined, hasLastCommitted: false, source: 'target-bounds' },
  { hasCompositeExpectation: false, hasFocusedSlot: undefined, hasDecodedFrame: false, hasLastCommitted: true, source: 'hold-last' },
  { hasCompositeExpectation: false, hasFocusedSlot: undefined, hasDecodedFrame: false, hasLastCommitted: false, source: 'receiver-frame' },
  { hasCompositeExpectation: false, hasFocusedSlot: undefined, hasDecodedFrame: true, hasLastCommitted: undefined, source: 'receiver-frame' },
]);

export function resolveSettledDisplaySourceSize(params: {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly receiverFrameSize: SurfaceSize | null;
  readonly focusedWindowSlot: { readonly width: number; readonly height: number } | null;
  readonly hasCompositeExpectation: boolean;
  readonly hasDecodedFrame: boolean;
  readonly lastCommittedSize: SurfaceSize | null;
}): SurfaceSize | null {
  const {
    target,
    receiverFrameSize,
    focusedWindowSlot,
    hasCompositeExpectation,
    hasDecodedFrame,
    lastCommittedSize,
  } = params;
  const hasFocusedSlot = Boolean(focusedWindowSlot && focusedWindowSlot.width > 0 && focusedWindowSlot.height > 0);
  const hasLastCommitted = Boolean(lastCommittedSize && lastCommittedSize.width > 0 && lastCommittedSize.height > 0);
  const rule = REMOTE_WINDOW_GEOMETRY_LATCH_RULES.find(
    (row) =>
      row.hasCompositeExpectation === hasCompositeExpectation
      && (row.hasFocusedSlot === undefined || row.hasFocusedSlot === hasFocusedSlot)
      && (row.hasDecodedFrame === undefined || row.hasDecodedFrame === hasDecodedFrame)
      && (row.hasLastCommitted === undefined || row.hasLastCommitted === hasLastCommitted),
  );
  const targetBounds = (): SurfaceSize | null => {
    const hasPixelSize = typeof target.sourcePixelWidth === 'number' && target.sourcePixelWidth > 0
      && typeof target.sourcePixelHeight === 'number' && target.sourcePixelHeight > 0;
    const rect = hasPixelSize ? null : resolveRemoteWindowSourceRect(target);
    return hasPixelSize
      ? { width: target.sourcePixelWidth!, height: target.sourcePixelHeight! }
      : rect && rect.width > 0 && rect.height > 0
        ? { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) }
        : null;
  };
  const source = rule?.source;
  return source === 'focused-slot'
    ? { width: focusedWindowSlot!.width, height: focusedWindowSlot!.height }
    : source === 'hold-last'
      ? lastCommittedSize
      : source === 'target-bounds'
        ? targetBounds() ?? (hasCompositeExpectation ? null : receiverFrameSize)
        : receiverFrameSize ?? targetBounds();
}

export function resolveRemoteWindowFocusedVideoStyle(params: {
  compositeLayout: { canvasWidth: number; canvasHeight: number } | null;
  focusedWindowSlot: { offsetX: number; offsetY: number; width: number; height: number } | null;
  lockedSurfaceLayout: { content: { width: number; height: number } } | null;
  hasOverviewMediaStream: boolean;
}) {
  const { compositeLayout, focusedWindowSlot, lockedSurfaceLayout, hasOverviewMediaStream } = params;
  return !compositeLayout || !focusedWindowSlot || !lockedSurfaceLayout || hasOverviewMediaStream
    ? null
    : (() => {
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
    })();
}
