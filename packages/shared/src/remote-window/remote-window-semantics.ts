import type {
  RemoteWindowStreamRect,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoProfile,
} from '../connection/protocol';

export type RemoteWindowDisplayMode = 'fit' | 'fill';
export type RemoteWindowResizePolicy = 'resize-remote-ppi' | 'resize-remote' | 'preserve-remote';
export type RemoteWindowQualityPreset = 'balanced' | 'sharp' | 'smooth';

export interface RemoteWindowSurfaceSize {
  width: number;
  height: number;
}

export interface RemoteWindowSurfaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RemoteWindowViewportState {
  scale: number;
  panX: number;
  panY: number;
}

export interface RemoteWindowAppTargetGroup {
  groupId: string;
  label: string;
  appBundleId: string;
  pid: number;
  title: string;
  targets: RemoteWindowStreamTargetManifest[];
  compositeTarget: RemoteWindowStreamTargetManifest | null;
}

export const REMOTE_WINDOW_QUALITY_PRESETS: Record<
  RemoteWindowQualityPreset,
  {
    label: string;
    targetFps: number;
    minBitrateBps: number;
    maxBitrateBps: number;
    maxCaptureWidth: number;
    maxCaptureHeight: number;
    keyframeIntervalSec: number;
    preferredCodec: 'auto' | 'h264' | 'hevc' | 'vp9' | 'vp8';
  }
> = {
  balanced: {
    label: '均衡',
    targetFps: 30,
    minBitrateBps: 5_000_000,
    maxBitrateBps: 16_000_000,
    maxCaptureWidth: 3840,
    maxCaptureHeight: 2160,
    keyframeIntervalSec: 12,
    preferredCodec: 'h264',
  },
  sharp: {
    label: '原画',
    targetFps: 30,
    minBitrateBps: 8_000_000,
    maxBitrateBps: 22_000_000,
    maxCaptureWidth: 3840,
    maxCaptureHeight: 2160,
    keyframeIntervalSec: 15,
    preferredCodec: 'h264',
  },
  smooth: {
    label: '流畅',
    targetFps: 30,
    minBitrateBps: 1_500_000,
    maxBitrateBps: 4_000_000,
    maxCaptureWidth: 3840,
    maxCaptureHeight: 2160,
    keyframeIntervalSec: 6,
    preferredCodec: 'h264',
  },
};

export const REMOTE_WINDOW_REF_4K_PIXELS = 3840 * 2160;
export const REMOTE_WINDOW_REF_4K30_SHARP_BPS = 22_000_000;

export function workspaceWindowPixelSize(target: RemoteWindowStreamTargetManifest): RemoteWindowSurfaceSize {
  const { sourcePixelWidth: width, sourcePixelHeight: height } = target;
  if (width !== undefined && height !== undefined) return { width, height };
  return target.videoTarget.cropRectTopLeftPx ?? target.videoTarget.windowBoundsTopLeftPx;
}

export function computeResolutionScaledBitrateBps(
  preset: RemoteWindowQualityPreset,
  width: number,
  height: number,
  fps = 30,
): number {
  const safeW = Math.max(320, Math.min(3840, Number.isFinite(width) ? width : 3840));
  const safeH = Math.max(240, Math.min(2160, Number.isFinite(height) ? height : 2160));
  return computePixelBudgetBitrateBps(preset, safeW * safeH, fps);
}

// Apply the floor and ceiling once to the encoded stream. A workspace can
// contain several source windows, with no encoded detail in the empty cells.
export function computePixelBudgetBitrateBps(
  preset: RemoteWindowQualityPreset,
  pixels: number,
  fps: number,
): number {
  const safeFps = Math.max(5, Math.min(60, Number.isFinite(fps) ? fps : 30));
  const presetRatio = preset === 'sharp' ? 1.0 : preset === 'balanced' ? 0.85 : 0.7;
  const floorBps = preset === 'sharp' ? 4_000_000 : preset === 'balanced' ? 3_000_000 : 2_500_000;
  const pixelRateRatio = (pixels / REMOTE_WINDOW_REF_4K_PIXELS) * (safeFps / 30);
  const scaled = Math.round(REMOTE_WINDOW_REF_4K30_SHARP_BPS * presetRatio * pixelRateRatio);
  return Math.max(floorBps, Math.min(30_000_000, scaled));
}

export function applyVideoReceiverPlayoutBuffer(
  receiver: unknown,
  preset: RemoteWindowQualityPreset | 'quality' = 'balanced',
): number {
  // Small jitter/playout buffer absorbs transient network jitter so the stream
  // stays smooth without flapping on single-packet micro-delays.
  const delaySec = preset === 'smooth'
    ? 0.025
    : preset === 'sharp' || preset === 'quality'
      ? 0.07
      : 0.05;
  if (!receiver || typeof receiver !== 'object') {
    return delaySec;
  }
  const rtpReceiver = receiver as {
    playoutDelayHint?: number | null;
    jitterBufferTarget?: number | null;
  };
  try {
    if ('playoutDelayHint' in rtpReceiver) {
      rtpReceiver.playoutDelayHint = delaySec;
    }
  } catch {
    // ignore unsupported WebRTC implementation
  }
  try {
    if ('jitterBufferTarget' in rtpReceiver) {
      rtpReceiver.jitterBufferTarget = Math.round(delaySec * 1000);
    }
  } catch {
    // ignore unsupported WebRTC implementation
  }
  return delaySec;
}

export function isDesktopDisplayTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  if (!target) {
    return false;
  }
  return (target.videoTarget.kind as string | undefined) === 'desktop'
    || (target.inputTarget.kind as string | undefined) === 'desktop-display'
    || Boolean(target.videoTarget.windowId?.startsWith('display:'))
    || target.videoTarget.appBundleId === 'com.zterm.desktop';
}

export function remoteWindowTargetArea(target: RemoteWindowStreamTargetManifest): number {
  const rect = resolveRemoteWindowSourceRect(target);
  return Math.max(0, rect.width) * Math.max(0, rect.height);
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

export function getRemoteWindowAppGroupId(
  target: RemoteWindowStreamTargetManifest,
  options?: { groupByPid?: boolean },
): string | null {
  if (target.videoTarget.kind !== 'app-window') {
    return null;
  }
  if (options?.groupByPid) {
    const appBundleId = target.videoTarget.appBundleId || 'unknown-app';
    const pid = target.videoTarget.pid || 0;
    return `${appBundleId}:${pid}`;
  }
  const bundleId = target.videoTarget.appBundleId?.trim();
  if (bundleId) {
    return `bundle:${bundleId}`;
  }
  const ownerName = target.videoTarget.ownerName?.trim();
  if (ownerName) {
    return `owner:${ownerName}`;
  }
  return null;
}

export function buildRemoteWindowAppTargetGroups(
  targets: RemoteWindowStreamTargetManifest[],
  options?: { groupByPid?: boolean; sortByArea?: boolean },
): RemoteWindowAppTargetGroup[] {
  const groups = new Map<string, RemoteWindowAppTargetGroup>();
  for (const target of targets) {
    const groupId = getRemoteWindowAppGroupId(target, options);
    if (!groupId) {
      continue;
    }
    const appBundleId = target.videoTarget.appBundleId || 'unknown-app';
    const pid = target.videoTarget.pid || 0;
    const label = target.videoTarget.ownerName?.trim()
      || target.videoTarget.appBundleId?.trim()
      || target.videoTarget.title
      || target.streamTargetId;
    const existing = groups.get(groupId);
    if (existing) {
      existing.targets.push(target);
      if (!existing.compositeTarget && (target.compositeWindows?.length ?? 0) > 1) {
        existing.compositeTarget = target;
      }
      continue;
    }
    groups.set(groupId, {
      groupId,
      label,
      appBundleId,
      pid,
      title: resolveRemoteWindowAppName(target),
      targets: [target],
      compositeTarget: (target.compositeWindows?.length ?? 0) > 1 ? target : null,
    });
  }
  const result = Array.from(groups.values());
  if (!options?.sortByArea) {
    return result;
  }
  return result.map((group) => {
    const sorted = group.targets.slice().sort((left, right) => remoteWindowTargetArea(right) - remoteWindowTargetArea(left));
    const primary = sorted[0];
    return {
      ...group,
      targets: sorted,
      title: primary ? resolveRemoteWindowAppName(primary) : group.title,
    };
  });
}

/**
 * Unified default target selection: prefer remembered target if present,
 * otherwise default to fullscreen desktop (RustDesk baseline) before app windows.
 */
export function resolveDefaultRemoteWindowTarget(
  targets: RemoteWindowStreamTargetManifest[],
  rememberedTargetId?: string | null,
): RemoteWindowStreamTargetManifest | null {
  if (targets.length === 0) {
    return null;
  }
  if (rememberedTargetId) {
    const remembered = targets.find((t) => t.streamTargetId === rememberedTargetId);
    if (remembered) {
      return remembered;
    }
  }
  return targets.find((t) => isDesktopDisplayTarget(t)) ?? targets[0] ?? null;
}

export function resolveRemoteWindowSourceRect(
  target: RemoteWindowStreamTargetManifest,
): RemoteWindowStreamRect {
  return target.videoTarget.cropRectTopLeftPx ?? target.videoTarget.windowBoundsTopLeftPx;
}

export function resolveRemoteWindowDisplaySourceSize(
  target: RemoteWindowStreamTargetManifest,
  frameSize?: RemoteWindowSurfaceSize | null,
  focusedWindowSlot?: { width: number; height: number } | null,
): RemoteWindowSurfaceSize {
  if (focusedWindowSlot && focusedWindowSlot.width > 0 && focusedWindowSlot.height > 0) {
    return { width: focusedWindowSlot.width, height: focusedWindowSlot.height };
  }
  if (frameSize && frameSize.width > 0 && frameSize.height > 0) {
    return frameSize;
  }
  const rect = resolveRemoteWindowSourceRect(target);
  return {
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

export function resolveRenderedMediaContentRect(
  surfaceRect: { left: number; top: number },
  mediaRect: RemoteWindowSurfaceRect | null | undefined,
  intrinsicWidth: number,
  intrinsicHeight: number,
): RemoteWindowSurfaceRect | null {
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

export function resolveAspectRect(
  surface: RemoteWindowSurfaceSize,
  source: { width: number; height: number },
  _displayMode: RemoteWindowDisplayMode = 'fit',
): RemoteWindowSurfaceRect {
  const surfaceWidth = Math.max(1, surface.width);
  const surfaceHeight = Math.max(1, surface.height);
  const sourceWidth = Math.max(1, source.width);
  const sourceHeight = Math.max(1, source.height);
  // Fill requests source adaptation at the control boundary. Rendering always
  // uses the actual source, including while resize is pending or constrained.
  const scaleRatio = Math.min(surfaceWidth / sourceWidth, surfaceHeight / sourceHeight);
  const baseWidth = sourceWidth * scaleRatio;
  const baseHeight = sourceHeight * scaleRatio;
  return {
    left: (surfaceWidth - baseWidth) / 2,
    top: (surfaceHeight - baseHeight) / 2,
    width: baseWidth,
    height: baseHeight,
  };
}

export function resolveRemoteWindowCanvasPixelSize(
  sourceWidth: number,
  sourceHeight: number,
  pipActive: boolean,
  preserveSourceResolution = false,
): RemoteWindowSurfaceSize {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  const maxEdge = pipActive ? 640 : preserveSourceResolution ? Math.max(safeW, safeH) : 1920;
  const sourceMaxEdge = Math.max(safeW, safeH);
  const scaleDown = sourceMaxEdge > maxEdge ? maxEdge / sourceMaxEdge : 1;
  return {
    width: Math.max(1, Math.round(safeW * scaleDown)),
    height: Math.max(1, Math.round(safeH * scaleDown)),
  };
}

export function resolveZoomedContentRect(
  surface: RemoteWindowSurfaceSize,
  source: RemoteWindowSurfaceSize,
  viewport: RemoteWindowViewportState,
  displayMode: RemoteWindowDisplayMode = 'fit',
): { base: RemoteWindowSurfaceRect; content: RemoteWindowSurfaceRect } {
  const base = resolveAspectRect(surface, source, displayMode);
  const scale = Math.max(1, viewport.scale);
  const scaledWidth = base.width * scale;
  const scaledHeight = base.height * scale;
  return {
    base,
    content: {
      left: base.left - (scaledWidth - base.width) / 2 + viewport.panX,
      top: base.top - (scaledHeight - base.height) / 2 + viewport.panY,
      width: scaledWidth,
      height: scaledHeight,
    },
  };
}

export function resolveRemoteWindowNormalizedPoint(
  surfaceRect: RemoteWindowSurfaceRect,
  contentRect: RemoteWindowSurfaceRect,
  sourceRect: RemoteWindowStreamRect,
  clientX: number,
  clientY: number,
): { x: number; y: number; normalizedX: number; normalizedY: number } | null {
  if (
    surfaceRect.width <= 0
    || surfaceRect.height <= 0
    || contentRect.width <= 0
    || contentRect.height <= 0
    || sourceRect.width <= 0
    || sourceRect.height <= 0
  ) {
    return null;
  }
  const normalizedX = (clientX - surfaceRect.left - contentRect.left) / Math.max(1, contentRect.width);
  const normalizedY = (clientY - surfaceRect.top - contentRect.top) / Math.max(1, contentRect.height);
  if (normalizedX < 0 || normalizedX > 1 || normalizedY < 0 || normalizedY > 1) {
    return null;
  }
  return {
    x: sourceRect.x + normalizedX * sourceRect.width,
    y: sourceRect.y + normalizedY * sourceRect.height,
    normalizedX,
    normalizedY,
  };
}

export interface RemoteWindowNormalizedCropRect {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

/**
 * Atomic cross-platform operator: given a tiled layout and the viewer's wanted
 * target IDs, resolves the normalized [0, 1] bounding crop rect inside the shared
 * video stream. Returns null if the viewer wants the full stream.
 */
export function resolveRemoteTiledViewerCropRect(params: {
  slots: ReadonlyArray<{ targetId: string; pid: number; windowId: number; nx: number; ny: number; nw: number; nh: number }> | undefined;
  wantedTargetIds: ReadonlyArray<string>;
  activeTarget?: { pid?: number; windowId?: string } | null;
}): RemoteWindowNormalizedCropRect | null {
  const { slots, wantedTargetIds, activeTarget } = params;
  if (!slots || slots.length === 0 || wantedTargetIds.length === 0) {
    return null;
  }
  const wantedSet = new Set(wantedTargetIds);
  const matched = slots.filter(
    (s) => wantedSet.has(s.targetId)
      || (activeTarget?.pid !== undefined && activeTarget.pid === s.pid && activeTarget.windowId === String(s.windowId)),
  );
  if (matched.length === 0) {
    return null;
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const s of matched) {
    minX = Math.min(minX, s.nx);
    minY = Math.min(minY, s.ny);
    maxX = Math.max(maxX, s.nx + s.nw);
    maxY = Math.max(maxY, s.ny + s.nh);
  }
  const nw = maxX - minX;
  const nh = maxY - minY;
  if (nw <= 0.01 || nh <= 0.01 || (nw >= 0.995 && nh >= 0.995)) {
    return null;
  }
  return { nx: minX, ny: minY, nw, nh };
}

/**
 * Atomic cross-platform operator: builds 2-row x N-column grid preview slots
 * preserving each app window's original width/height for 1:1 aspect-locked preview.
 */
export function buildRemoteWindowPreviewSlots<
  T extends {
    streamTargetId: string;
    videoTarget: {
      pid: number;
      windowId: string;
      ownerName?: string;
      title?: string;
      windowBoundsTopLeftPx?: { width: number; height: number } | null;
    };
  },
>(
  targets: ReadonlyArray<T>,
): Array<{
  targetId: string;
  pid: number;
  windowId: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  origWidth?: number;
  origHeight?: number;
  title: string;
}> {
  const count = targets.length;
  if (count === 0) return [];
  const rows = count <= 2 ? 1 : 2;
  const cols = count <= 2 ? count : Math.ceil(count / 2);
  return targets.map((t, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    const bounds = t.videoTarget.windowBoundsTopLeftPx;
    const origWidth = bounds && Number.isFinite(bounds.width) && bounds.width > 0 ? Math.round(bounds.width) : undefined;
    const origHeight = bounds && Number.isFinite(bounds.height) && bounds.height > 0 ? Math.round(bounds.height) : undefined;
    return {
      targetId: t.streamTargetId,
      pid: t.videoTarget.pid,
      windowId: Number(t.videoTarget.windowId) || 0,
      nx: col / cols,
      ny: row / rows,
      nw: 1 / cols,
      nh: 1 / rows,
      ...(origWidth ? { origWidth } : {}),
      ...(origHeight ? { origHeight } : {}),
      title: t.videoTarget.ownerName || t.videoTarget.title || 'App',
    };
  });
}

export function resolveRemoteWindowVideoProfile(
  preset: RemoteWindowQualityPreset,
  surfaceSize: RemoteWindowSurfaceSize,
  options?: {
    devicePixelRatio?: number;
    captureResolution?: { width: number; height: number } | null;
    maxFrameRateFps?: number;
    maxBitrateBps?: number;
    preferredCodec?: 'auto' | 'h264' | 'hevc' | 'vp9' | 'vp8' | 'av1';
    keyframeIntervalSec?: number;
    cursorMode?: 'both' | 'local-only' | 'remote-only';
  },
): RemoteWindowVideoProfile {
  const cfg = REMOTE_WINDOW_QUALITY_PRESETS[preset];
  const dpr = Number.isFinite(options?.devicePixelRatio) && (options?.devicePixelRatio ?? 0) > 0
    ? Math.min(3, Math.max(1, options!.devicePixelRatio!))
    : 1;
  const width = cfg.maxCaptureWidth ?? Math.max(320, Math.min(3840, Math.round(surfaceSize.width * dpr)));
  const height = cfg.maxCaptureHeight ?? Math.max(240, Math.min(2160, Math.round(surfaceSize.height * dpr)));
  const maxFrameRateFps = Number.isFinite(options?.maxFrameRateFps) && (options?.maxFrameRateFps ?? 0) >= 1
    ? Math.min(60, Math.round(options!.maxFrameRateFps!))
    : cfg.targetFps;
  const capRes = options?.captureResolution;
  const bitrateRefW = capRes && capRes.width > 0
    ? capRes.width
    : surfaceSize.width > 0
      ? Math.min(3840, Math.round(surfaceSize.width * dpr))
      : width;
  const bitrateRefH = capRes && capRes.height > 0
    ? capRes.height
    : surfaceSize.height > 0
      ? Math.min(2160, Math.round(surfaceSize.height * dpr))
      : height;
  const maxBitrateBps = Number.isFinite(options?.maxBitrateBps) && (options?.maxBitrateBps ?? 0) >= 500_000
    ? Math.min(30_000_000, Math.round(options!.maxBitrateBps!))
    : computeResolutionScaledBitrateBps(preset, bitrateRefW, bitrateRefH, maxFrameRateFps);
  const keyframeIntervalSec = Number.isFinite(options?.keyframeIntervalSec) && (options?.keyframeIntervalSec ?? 0) >= 1
    ? Math.min(30, Math.round(options!.keyframeIntervalSec!))
    : cfg.keyframeIntervalSec;
  const preferredCodec = options?.preferredCodec ?? cfg.preferredCodec;
  return {
    preference: preset === 'smooth' ? 'smooth' : 'quality',
    maxBitrateBps,
    maxFrameRateFps,
    maxCaptureWidth: width,
    maxCaptureHeight: height,
    maxFrameAgeMs: 120,
    interactionActive: true,
    overviewMaxBitrateBps: Math.min(1_500_000, Math.round(maxBitrateBps * 0.25)),
    overviewMaxFrameRateFps: Math.min(6, maxFrameRateFps),
    preferredCodec,
    keyframeIntervalSec,
    ...(options?.cursorMode ? { cursorMode: options.cursorMode } : {}),
  };
}

export function formatRemoteWindowAppName(target: RemoteWindowStreamTargetManifest): string {
  const windowId = target.videoTarget.windowId || '';
  if (
    windowId.startsWith('display:')
    || target.videoTarget.appBundleId === 'com.zterm.desktop'
    || target.streamTargetId.startsWith('display:')
  ) {
    return '全屏桌面';
  }
  const owner = target.videoTarget.ownerName?.trim();
  if (owner) {
    return owner;
  }
  const bundleId = target.videoTarget.appBundleId?.trim();
  if (bundleId) {
    const parts = bundleId.split('.').filter(Boolean);
    const tail = parts[parts.length - 1];
    if (tail) {
      return tail.charAt(0).toUpperCase() + tail.slice(1);
    }
    return bundleId;
  }
  return target.videoTarget.title?.trim() || target.streamTargetId;
}
