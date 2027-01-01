import { FULLSCREEN_MANUAL_LIFT_POLICY_TABLE, REMOTE_WINDOW_GEOMETRY_LATCH_RULES } from './remote-window-overlay-geometry.tables.generated';
// @policy-table
import type { CSSProperties } from 'react';
import {
  createStorageSchemaTable,
  isDesktopDisplayTarget,
  resolveAspectRect,
  type EnabledViewportZoomPanOp,
  type RemoteWindowVerticalAlign,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { foldRemoteWindowViewportSnapshot } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowTouchPointerState } from '../../lib/remote-window-touch-action-runtime';
import type {
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from '../../lib/types';
import {
  type FloatingResizeAnchor,
} from './remote-window-overlay-constants';

const evalOverlayGeometry = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'remote_window_overlay_geometry_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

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

function stripNullClipHeight(raw: SurfaceSize | null | undefined): SurfaceSize | null {
  return callBool(
    Boolean(raw),
    function someSize() {
      const s = raw as SurfaceSize & { clipHeight?: number | null };
      return pickBool(
        typeof s.clipHeight === 'number',
        { width: s.width, height: s.height, clipHeight: s.clipHeight as number },
        { width: s.width, height: s.height },
      );
    },
    function noSize() { return null; },
  );
}

export function findFirstInList<T>(
  items: readonly T[],
  predicate: { (item: T): boolean },
): T | null {
  function step(index: number): T | null {
    return callBool(
      index >= items.length,
      function miss() { return null; },
      function check() {
        const item = items[index]!;
        return callBool(
          predicate(item),
          function hit() { return item; },
          function next() { return step(index + 1); },
        );
      },
    );
  }
  return step(0);
}

export function mapList<T, U>(
  items: readonly T[],
  transform: { (item: T): U },
): U[] {
  const out: U[] = [];
  function step(index: number): U[] {
    return callBool(
      index >= items.length,
      function done() { return out; },
      function next() {
        out.push(transform(items[index]!));
        return step(index + 1);
      },
    );
  }
  return step(0);
}

export function resolveSplitProjectionSurface(surface: SurfaceSize | null, source: SurfaceSize | null): SurfaceSize | null {
  const res = evalOverlayGeometry({
    op: 'split-projection-surface',
    surface: surface ?? null,
    source: source ?? null,
  });
  return stripNullClipHeight(res.surface as SurfaceSize | null | undefined);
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

export const initialFullscreenDisplayMode: FullscreenDisplayMode = 'fit';

export function cloneRemoteWindowCatalogPayload(
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowStreamTargetsResponsePayload {
  return {
    requestId: payload.requestId,
    targets: pickBool(Array.isArray(payload.targets), payload.targets.slice(), []),
    errors: pickBool(Array.isArray(payload.errors), payload.errors?.slice(), undefined),
  };
}

export function clampFloatingOffset(value: number, min: number, max: number): number {
  return evalOverlayGeometry({ op: 'clamp-float', value, min, max }).value as number;
}

export function clampNumber(value: number, min: number, max: number): number {
  return evalOverlayGeometry({ op: 'clamp-float', value, min, max }).value as number;
}

const ZERO_CLAMP_RECT: FloatingOverlayClampRect = { left: 0, top: 0, right: 0, bottom: 0 };

export function toFloatingOverlayClampRect(
  rect: { left: number; top: number; right: number; bottom: number } | null | undefined,
): FloatingOverlayClampRect {
  return callBool(
    Boolean(rect),
    function someRect() {
      const r = rect as { left: number; top: number; right: number; bottom: number };
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    },
    function emptyRect() {
      return ZERO_CLAMP_RECT;
    },
  );
}

export function readVisualViewportClampRect(fallback: SurfaceSize): FloatingOverlayClampRect {
  const viewport = callBool(
    typeof window === 'undefined',
    function noWin() { return null; },
    function withWin() { return window.visualViewport; },
  );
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
  return evalOverlayGeometry({
    op: 'floating-bounds',
    viewport: options.viewport,
    container: options.container,
    overlay: options.overlay,
    margin: options.margin,
    topSafeMargin: options.topSafeMargin,
  }) as { minLeft: number; maxLeft: number; minTop: number; maxTop: number };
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

export function resolveFullscreenManualUpwardLiftAllowancePx(
  surface: SurfaceSize | null,
  options: { widthFit: boolean; lockFullscreenViewport: boolean },
): number {
  return evalOverlayGeometry({
    op: 'upward-lift-allowance',
    surface: surface ?? null,
    widthFit: options.widthFit,
    lockFullscreenViewport: options.lockFullscreenViewport,
  }).allowancePx as number;
}

export function clampFullscreenViewport(
  viewport: FullscreenViewportState,
  surface: SurfaceSize | null,
  source: { width: number; height: number } | null,
  _displayMode: FullscreenDisplayMode = initialFullscreenDisplayMode,
  keyboardPanAllowancePx = 0,
  _verticalAlign: RemoteWindowVerticalAlign = 'center',
  upwardLiftAllowancePx = 0,
): FullscreenViewportState {
  const res = evalOverlayGeometry({
    op: 'clamp-fullscreen-viewport',
    viewport,
    surface: surface ?? null,
    source: source ?? null,
    isFillMode: false,
    keyboardPanAllowancePx,
    upwardLiftAllowancePx,
  });
  return {
    scale: res.scale as number,
    panX: res.panX as number,
    panY: res.panY as number,
  };
}

function matchesWindowPoint(
  target: RemoteWindowStreamTargetManifest,
  remoteX: number,
  remoteY: number,
): boolean {
  const b = target.videoTarget.windowBoundsTopLeftPx;
  return !isDesktopDisplayTarget(target)
    && target.videoTarget.kind === 'app-window'
    && remoteX >= b.x && remoteX <= b.x + b.width && remoteY >= b.y && remoteY <= b.y + b.height;
}

export function findCandidateWindowAtPoint(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remoteX: number,
  remoteY: number,
): RemoteWindowStreamTargetManifest | null {
  function hitTest(target: RemoteWindowStreamTargetManifest): boolean {
    return matchesWindowPoint(target, remoteX, remoteY);
  }
  return findFirstInList(targets, hitTest);
}

const LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY = 'zterm:remote-window-last-target:v1';

export interface RememberedRemoteWindowTarget {
  appBundleId: string;
  title: string;
}

function parseRememberedTarget(raw: string | null): RememberedRemoteWindowTarget | null {
  return callBool(
    !raw,
    function empty() { return null; },
    function parseNonEmpty() {
      const parsed = JSON.parse(raw as string) as { appBundleId?: string; title?: string };
      return callBool(
        typeof parsed?.appBundleId === 'string' && Boolean(parsed.appBundleId),
        function valid() {
          return {
            appBundleId: parsed.appBundleId as string,
            title: pickBool(typeof parsed.title === 'string', parsed.title as string, ''),
          };
        },
        function invalid() { return null; },
      );
    },
  );
}

function serializeRememberedTarget(value: RememberedRemoteWindowTarget | null): string | null {
  return callBool(
    Boolean(value),
    function encode() { return JSON.stringify(value); },
    function clear() { return null; },
  );
}

export const REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE = createStorageSchemaTable({
  lastTarget: {
    kind: 'custom',
    key: LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY,
    fallback: null as RememberedRemoteWindowTarget | null,
    parse: parseRememberedTarget,
    serialize: serializeRememberedTarget,
  },
});

export function readRememberedRemoteWindowTarget(): RememberedRemoteWindowTarget | null {
  return REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.read();
}

export function writeRememberedRemoteWindowTarget(target: RemoteWindowStreamTargetManifest | null) {
  callBool(
    Boolean(target && !isDesktopDisplayTarget(target)),
    function persist() {
      const t = target as RemoteWindowStreamTargetManifest;
      REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.write({
        appBundleId: t.videoTarget.appBundleId || '',
        title: t.videoTarget.title || '',
      });
    },
    function clear() {
      REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE.lastTarget.clear();
    },
  );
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
  const activeFullscreen = !embeddedFloatingProjection && fullscreenActive;
  const panLayerStyle = pickBool(
    activeFullscreen,
    { position: 'absolute' as const, inset: 0, transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0)`, willChange: 'transform' },
    { position: 'absolute' as const, inset: 0 },
  );
  const zoomLayerStyle = callBool(
    Boolean(activeFullscreen && baseRect),
    function activeZoom() {
      const r = baseRect as SurfaceRect;
      return {
        position: 'absolute' as const,
        inset: 0,
        transform: `scale(${Math.max(1, viewport.scale)})`,
        transformOrigin: `${r.left + r.width / 2}px ${r.top + r.height / 2}px`,
        willChange: 'transform',
      };
    },
    function plainZoom() {
      return { position: 'absolute' as const, inset: 0 };
    },
  );
  const videoContentStyle = callBool(
    Boolean(baseRect),
    function sizedVideo() {
      const r = baseRect as SurfaceRect;
      return pickBool(
        embeddedFloatingProjection,
        { ...frameStyle, left: 0, top: 0, width: '100%', height: '100%' },
        { ...frameStyle, left: r.left, top: r.top, width: r.width, height: r.height },
      );
    },
    function fallbackVideo() {
      return fallbackStyle;
    },
  );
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
  const normalizedAnchorX = callBool(
    currentRect.width > 0,
    function xNorm() { return clampNumber((anchorX - currentRect.left) / currentRect.width, 0, 1); },
    function xMid() { return 0.5; },
  );
  const normalizedAnchorY = callBool(
    currentRect.height > 0,
    function yNorm() { return clampNumber((anchorY - currentRect.top) / currentRect.height, 0, 1); },
    function yMid() { return 0.5; },
  );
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
  const sizingByBand: Readonly<Record<string, Pick<CSSProperties, 'width' | 'maxWidth'>>> = {
    portrait: { width: '64vw', maxWidth: `${Math.round(clampNumber(aspectRatio * 420, 220, 320))}px` },
    wide: { width: '84vw', maxWidth: '420px' },
    balanced: { width: '74vw', maxWidth: '360px' },
  };
  const bandKey = pickBool(aspectRatio < 0.85, 'portrait', pickBool(aspectRatio > 1.55, 'wide', 'balanced'));
  return sizingByBand[bandKey]!;
}

export function resolveStartedCaptureFrameSize(started?: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload | null): SurfaceSize | null {
  const width = started?.capture?.frameWidth;
  const height = started?.capture?.frameHeight;
  const valid = typeof width === 'number'
    && typeof height === 'number'
    && Number.isFinite(width)
    && Number.isFinite(height)
    && width > 0
    && height > 0;
  return pickBool(valid, { width: width as number, height: height as number }, null);
}

export type RemoteWindowOrientationPolicy = 'portrait' | 'landscape' | 'follow-device';
export type RemoteWindowResizePolicy = 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote';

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
  const byOrientation: Readonly<Record<RemoteWindowOrientationPolicy, SurfaceSize>> = {
    landscape: { width: Math.max(width, height), height: Math.min(width, height) },
    portrait: { width: Math.min(width, height), height: Math.max(width, height) },
    'follow-device': { width, height },
  };
  return byOrientation[options.orientation];
}

export function resolveRemoteWindowTargetResizeSize(options: {
  viewport: SurfaceSize;
  devicePixelRatio?: number;
  target?: RemoteWindowStreamTargetManifest | null;
  orientation?: RemoteWindowOrientationPolicy;
}): SurfaceSize | null {
  const orientation = options.orientation ?? 'follow-device';
  const viewport = callBool(
    orientation !== 'follow-device',
    function oriented() {
      return resolveRemoteWindowContainerViewport({ orientation, device: options.viewport });
    },
    function raw() {
      return options.viewport;
    },
  );
  const viewportWidth = Math.max(1, viewport.width);
  const viewportHeight = Math.max(1, viewport.height);
  const targetAspect = viewportWidth / viewportHeight;
  const dprValid = Number.isFinite(options.devicePixelRatio) && (options.devicePixelRatio || 0) > 0;
  const dpr = pickBool(dprValid, options.devicePixelRatio as number, 1);

  const target = options.target;
  const origWidth = target?.videoTarget.windowBoundsTopLeftPx?.width ?? 0;
  const width = pickBool(
    origWidth > 0,
    Math.max(120, Math.round(origWidth)),
    Math.max(120, Math.round(viewportWidth * dpr)),
  );
  const height = Math.max(120, Math.round(width / targetAspect));
  const display = target?.capture.displayBoundsTopLeftPx;
  const hasDisplay = Boolean(target && display && display.width > 0 && display.height > 0);
  const origin = target?.videoTarget.windowBoundsTopLeftPx;
  const hasLimit = Boolean(hasDisplay && origin);
  const limit = callBool(
    hasLimit,
    function calcLimit() {
      const d = display!;
      const o = origin!;
      return {
        maxWidth: Math.floor(d.x + d.width - o.x),
        maxHeight: Math.floor(d.y + d.height - o.y),
      };
    },
    function noLimit() { return null; },
  );
  const scale = callBool(
    Boolean(limit),
    function calcScale() {
      const l = limit!;
      return Math.min(1, l.maxWidth / Math.max(1, width), l.maxHeight / Math.max(1, height));
    },
    function unitScale() { return 1; },
  );
  const blocked = Boolean(limit && (limit.maxWidth < 120 || limit.maxHeight < 120));
  return pickBool(blocked, null, {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  });
}

export function parseCssPx(value: string | null | undefined): number {
  const match = String(value || '').match(new RegExp('-?\\d+(?:\\.\\d+)?', 'u'));
  const parsed = callBool(
    Boolean(match),
    function parseNum() { return Number.parseFloat(match![0]); },
    function nan() { return Number.NaN; },
  );
  return pickBool(Number.isFinite(parsed), parsed, 0);
}

function measureOverlayInnerSize(overlay: HTMLElement | null, toolbar: HTMLElement | null): SurfaceSize | null {
  const overlayRect = overlay?.getBoundingClientRect();
  const hasOverlay = Boolean(overlayRect && overlayRect.width > 0 && overlayRect.height > 0);
  const computed = callBool(
    hasOverlay && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function',
    function readStyle() { return window.getComputedStyle(overlay as HTMLElement); },
    function noStyle() { return null; },
  );
  const toolbarRect = toolbar?.getBoundingClientRect();
  const toolbarHeight = pickBool(Boolean(toolbarRect && toolbarRect.height > 0), toolbarRect?.height ?? 0, 0);
  const width = callBool(
    hasOverlay,
    function calcW() { return overlayRect!.width - parseCssPx(computed?.paddingLeft) - parseCssPx(computed?.paddingRight); },
    function zeroW() { return 0; },
  );
  const height = callBool(
    hasOverlay,
    function calcH() { return overlayRect!.height - parseCssPx(computed?.paddingTop) - parseCssPx(computed?.paddingBottom) - toolbarHeight; },
    function zeroH() { return 0; },
  );
  return pickBool(width > 0 && height > 0, { width, height }, null);
}

export function resolveRemoteWindowFullscreenFillReferenceSize(options: {
  overlay: HTMLElement | null;
  toolbar: HTMLElement | null;
  surface: HTMLElement | null;
  fallbackSurfaceSize: SurfaceSize | null;
}): SurfaceSize | null {
  const overlaySize = measureOverlayInnerSize(options.overlay, options.toolbar);
  return callBool(
    Boolean(overlaySize),
    function fromOverlay() { return overlaySize; },
    function fromSurface() {
      const surfaceRect = options.surface?.getBoundingClientRect();
      return pickBool(
        Boolean(surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0),
        { width: surfaceRect?.width ?? 0, height: surfaceRect?.height ?? 0 },
        options.fallbackSurfaceSize,
      );
    },
  );
}

export interface RemoteWindowGeometryLatchRow {
  readonly hasCompositeExpectation: boolean;
  readonly hasFocusedSlot: boolean | undefined;
  readonly hasDecodedFrame: boolean | undefined;
  readonly hasLastCommitted: boolean | undefined;
  readonly source: 'focused-slot' | 'hold-last' | 'target-bounds' | 'receiver-frame';
}

function resolveTargetBoundsSize(target: RemoteWindowStreamTargetManifest): SurfaceSize | null {
  const hasPixelSize = typeof target.sourcePixelWidth === 'number' && target.sourcePixelWidth > 0
    && typeof target.sourcePixelHeight === 'number' && target.sourcePixelHeight > 0;
  return callBool(
    hasPixelSize,
    function fromPixels() {
      return { width: target.sourcePixelWidth as number, height: target.sourcePixelHeight as number };
    },
    function fromRect() {
      const rect = target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
      return pickBool(
        Boolean(rect && rect.width > 0 && rect.height > 0),
        { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) },
        null,
      );
    },
  );
}

export function resolveSettledDisplaySourceSize(params: {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly receiverFrameSize: SurfaceSize | null;
  readonly focusedWindowSlot: { readonly width: number; readonly height: number } | null;
  readonly hasCompositeExpectation: boolean;
  readonly hasDecodedFrame: boolean;
  readonly lastCommittedSize: SurfaceSize | null;
}): SurfaceSize | null {
  const res = evalOverlayGeometry({
    op: 'settled-display-source',
    targetBounds: resolveTargetBoundsSize(params.target),
    receiverFrameSize: params.receiverFrameSize ?? null,
    focusedWindowSlot: params.focusedWindowSlot ?? null,
    lastCommittedSize: params.lastCommittedSize ?? null,
    hasCompositeExpectation: params.hasCompositeExpectation,
    hasDecodedFrame: params.hasDecodedFrame,
  });
  return stripNullClipHeight(res.size as SurfaceSize | null | undefined);
}

export function resolveRemoteWindowFocusedVideoStyle(params: {
  compositeLayout: { canvasWidth: number; canvasHeight: number } | null;
  focusedWindowSlot: { offsetX: number; offsetY: number; width: number; height: number } | null;
  lockedSurfaceLayout: { content: { width: number; height: number } } | null;
  hasOverviewMediaStream: boolean;
}) {
  const { compositeLayout, focusedWindowSlot, lockedSurfaceLayout, hasOverviewMediaStream } = params;
  return callBool(
    Boolean(compositeLayout && focusedWindowSlot && lockedSurfaceLayout && !hasOverviewMediaStream),
    function activeStyle() {
      const res = evalOverlayGeometry({
        op: 'focused-video-style',
        canvasW: compositeLayout!.canvasWidth,
        canvasH: compositeLayout!.canvasHeight,
        slotOx: focusedWindowSlot!.offsetX,
        slotOy: focusedWindowSlot!.offsetY,
        slotW: focusedWindowSlot!.width,
        slotH: focusedWindowSlot!.height,
        contentW: lockedSurfaceLayout!.content.width,
        contentH: lockedSurfaceLayout!.content.height,
        hasOverviewStream: hasOverviewMediaStream,
      });
      const rect = res.rect as { left: number; top: number; width: number; height: number } | null | undefined;
      return callBool(
        Boolean(rect),
        function styleObj() {
          return {
            position: 'absolute' as const,
            left: rect!.left,
            top: rect!.top,
            width: rect!.width,
            height: rect!.height,
            maxWidth: 'none',
            maxHeight: 'none',
          };
        },
        function noRect() { return null; },
      );
    },
    function noStyle() { return null; },
  );
}

export { FULLSCREEN_MANUAL_LIFT_POLICY_TABLE, REMOTE_WINDOW_GEOMETRY_LATCH_RULES };
