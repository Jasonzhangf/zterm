// @policy-table
import type {
  RemoteWindowStreamRect,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoProfile,
} from '../connection/protocol';
import { resolveGameModePolicy } from './game-mode-policy';
import {
  resolveRemoteWindowStreamResolution,
  type RemoteWindowResolutionMode,
} from './remote-window-abr';
import { evalNetworkWasm } from './zterm-network-wasm';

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
    targetFps: 60,
    minBitrateBps: 5_000_000,
    maxBitrateBps: 16_000_000,
    maxCaptureWidth: 3840,
    maxCaptureHeight: 2160,
    keyframeIntervalSec: 12,
    preferredCodec: 'auto',
  },
  sharp: {
    label: '原画',
    targetFps: 60,
    minBitrateBps: 8_000_000,
    maxBitrateBps: 22_000_000,
    maxCaptureWidth: 3840,
    maxCaptureHeight: 2160,
    keyframeIntervalSec: 15,
    preferredCodec: 'auto',
  },
  smooth: {
    label: '流畅',
    targetFps: 60,
    minBitrateBps: 1_200_000,
    maxBitrateBps: 4_000_000,
    maxCaptureWidth: 1920,
    maxCaptureHeight: 1080,
    keyframeIntervalSec: 6,
    preferredCodec: 'auto',
  },
};

export const REMOTE_WINDOW_REF_4K_PIXELS = 3840 * 2160;
export const REMOTE_WINDOW_REF_4K30_SHARP_BPS = 22_000_000;

type RawSemanticsRect = { x: number; y: number; width: number; height: number };

function toSurfaceRect(rect: RawSemanticsRect): RemoteWindowSurfaceRect {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
}

function fromSurfaceRect(rect: { left: number; top: number; width: number; height: number }): RawSemanticsRect {
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

export function workspaceWindowPixelSize(target: RemoteWindowStreamTargetManifest): RemoteWindowSurfaceSize {
  const outcome = evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, {
    pixelWidth: number;
    pixelHeight: number;
  }>('window_semantics_target', { target, groupByPid: false });
  return { width: outcome.pixelWidth, height: outcome.pixelHeight };
}

export function computeResolutionScaledBitrateBps(
  preset: RemoteWindowQualityPreset,
  width: number,
  height: number,
  fps = 30,
): number {
  return evalNetworkWasm<
    { preset: RemoteWindowQualityPreset; width: number; height: number; fps: number },
    { bitrateBps: number }
  >('window_stream_bitrate', { preset, width, height, fps }).bitrateBps;
}

// Apply the floor and ceiling once to the encoded stream. A workspace can
// contain several source windows, with no encoded detail in the empty cells.
export function computePixelBudgetBitrateBps(
  preset: RemoteWindowQualityPreset,
  pixels: number,
  fps: number,
): number {
  return evalNetworkWasm<
    { preset: RemoteWindowQualityPreset; pixels: number; fps: number },
    { bitrateBps: number }
  >('window_stream_bitrate', { preset, pixels, fps }).bitrateBps;
}

export type RemoteWindowPlayoutPathKind = 'lan' | 'tailscale' | 'p2p' | 'relay' | 'unknown';

export type RemoteWindowIceDirectTier =
  | 'same-subnet-lan'
  | 'other-lan'
  | 'tailscale'
  | 'srflx'
  | 'relay'
  | 'unknown';

export interface RemoteWindowIceDirectTierPlan {
  readonly tier: RemoteWindowIceDirectTier;
  readonly delayMs: number;
  readonly ip: string | null;
}

/**
 * Classifies an ICE candidate into a direct-first staggered release tier so shared
 * /24 LAN candidates race without contention against cross-subnet Wi-Fi, Tailscale, or TURN.
 */
export function classifyIceCandidateDirectTier(
  candidateStr: string,
  preferredHostIp?: string | null,
): RemoteWindowIceDirectTierPlan {
  const outcome = evalNetworkWasm<
    { candidateStr: string; preferredHostIp?: string | null },
    { tier: RemoteWindowIceDirectTier; delayMs: number; ip?: string }
  >('window_ice_direct_tier', {
    candidateStr,
    preferredHostIp: preferredHostIp ?? null,
  });
  return { tier: outcome.tier, delayMs: outcome.delayMs, ip: outcome.ip ?? null };
}

function evalPlayoutDelay(
  pathKind: RemoteWindowPlayoutPathKind,
  preset: RemoteWindowQualityPreset | 'quality',
): number {
  return evalNetworkWasm<{ pathKind: string; preset: string }, { delaySec: number }>(
    'window_playout_delay',
    { pathKind, preset },
  ).delaySec;
}

export interface DynamicPlayoutDelayInput {
  readonly pathKind: RemoteWindowPlayoutPathKind;
  readonly isMobileClient: boolean;
  readonly gameMode: boolean;
  readonly currentDelayMs: number;
  readonly cleanStreakTicks: number;
  readonly jitterMs: number;
  readonly lossPct: number;
  readonly freezeDelta: number;
  readonly pliDelta: number;
  readonly framesDroppedDelta: number;
}

export interface DynamicPlayoutDelayResult {
  readonly nextDelayMs: number;
  readonly nextCleanStreakTicks: number;
  readonly mode: string;
}

export function resolveDynamicPlayoutDelay(
  input: DynamicPlayoutDelayInput,
): DynamicPlayoutDelayResult {
  return evalNetworkWasm<DynamicPlayoutDelayInput, DynamicPlayoutDelayResult>(
    'window_dynamic_playout_delay',
    input,
  );
}

function assignReceiverNumericHint(
  receiver: { playoutDelayHint?: number | null; jitterBufferTarget?: number | null },
  key: 'playoutDelayHint' | 'jitterBufferTarget',
  value: number,
): void {
  try {
    const supported = key in receiver;
    receiver[key] = supported ? value : receiver[key];
  } catch {
    // ignore unsupported WebRTC implementation
  }
}

export function applyVideoReceiverPlayoutBuffer(
  receiver: unknown,
  preset: RemoteWindowQualityPreset | 'quality' = 'balanced',
  pathKind: RemoteWindowPlayoutPathKind = 'unknown',
  gameMode = false,
): number {
  const delaySec = gameMode
    ? resolveGameModePolicy(true, pathKind).playoutDelaySec
    : evalPlayoutDelay(pathKind, preset);
  const target = receiver && typeof receiver === 'object'
    ? (receiver as { playoutDelayHint?: number | null; jitterBufferTarget?: number | null })
    : null;
  const apply = target
    ? () => {
        assignReceiverNumericHint(target, 'playoutDelayHint', delaySec);
        assignReceiverNumericHint(target, 'jitterBufferTarget', Math.round(delaySec * 1000));
      }
    : () => undefined;
  apply();
  return delaySec;
}

export function isDesktopDisplayTargetId(value: string | null | undefined): boolean {
const id = value?.trim() ?? '';
return id.startsWith('display:')
  || id.startsWith('screen:')
  || id.startsWith('monitor:')
  || id.includes(':display:');
}

export function isDesktopDisplayTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  return target
    ? evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, { isDesktop: boolean }>(
        'window_semantics_target',
        { target, groupByPid: false },
      ).isDesktop
    : false;
}

export function remoteWindowTargetArea(target: RemoteWindowStreamTargetManifest): number {
  return evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, { area: number }>(
    'window_semantics_target',
    { target, groupByPid: false },
  ).area;
}

export function resolveRemoteWindowAppName(target: RemoteWindowStreamTargetManifest): string {
  return evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, { appName: string }>(
    'window_semantics_target',
    { target, groupByPid: false },
  ).appName;
}

export function getRemoteWindowAppGroupId(
  target: RemoteWindowStreamTargetManifest,
  options?: { groupByPid?: boolean },
): string | null {
  return evalNetworkWasm<
    { target: RemoteWindowStreamTargetManifest; groupByPid: boolean },
    { groupId?: string }
  >('window_semantics_target', {
    target,
    groupByPid: Boolean(options?.groupByPid),
  }).groupId ?? null;
}

export function buildRemoteWindowAppTargetGroups(
  targets: RemoteWindowStreamTargetManifest[],
  options?: { groupByPid?: boolean; sortByArea?: boolean },
): RemoteWindowAppTargetGroup[] {
  const outcome = evalNetworkWasm<
    {
      targets: RemoteWindowStreamTargetManifest[];
      groupByPid: boolean;
      sortByArea: boolean;
    },
    {
      groups: Array<{
        groupId: string;
        label: string;
        appBundleId: string;
        pid: number;
        title: string;
        targetIndices: number[];
        compositeTargetIndex?: number;
      }>;
    }
  >('window_semantics_groups', {
    targets,
    groupByPid: Boolean(options?.groupByPid),
    sortByArea: Boolean(options?.sortByArea),
  });
  return outcome.groups.map((group) => ({
    groupId: group.groupId,
    label: group.label,
    appBundleId: group.appBundleId,
    pid: group.pid,
    title: group.title,
    targets: group.targetIndices
      .map((index) => targets[index])
      .filter((target): target is RemoteWindowStreamTargetManifest => Boolean(target)),
    compositeTarget:
      typeof group.compositeTargetIndex === 'number'
        ? targets[group.compositeTargetIndex] ?? null
        : null,
  }));
}

/**
 * Unified default target selection: prefer remembered target if present,
 * otherwise default to fullscreen desktop (RustDesk baseline) before app windows.
 */
export function resolveDefaultRemoteWindowTarget(
  targets: RemoteWindowStreamTargetManifest[],
  rememberedTargetId?: string | null,
): RemoteWindowStreamTargetManifest | null {
  const outcome = evalNetworkWasm<
    { targets: RemoteWindowStreamTargetManifest[]; rememberedTargetId?: string | null },
    { targetIndex?: number }
  >('window_semantics_default_target', {
    targets,
    rememberedTargetId: rememberedTargetId ?? null,
  });
  return typeof outcome.targetIndex === 'number' ? targets[outcome.targetIndex] ?? null : null;
}

export function resolveRemoteWindowSourceRect(
  target: RemoteWindowStreamTargetManifest,
): RemoteWindowStreamRect {
  return evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, { sourceRect: RemoteWindowStreamRect }>(
    'window_semantics_target',
    { target, groupByPid: false },
  ).sourceRect;
}

export function resolveRemoteWindowDisplaySourceSize(
  target: RemoteWindowStreamTargetManifest,
  frameSize?: RemoteWindowSurfaceSize | null,
  focusedWindowSlot?: { width: number; height: number } | null,
): RemoteWindowSurfaceSize {
  return evalNetworkWasm<
    {
      target: RemoteWindowStreamTargetManifest;
      frameSize?: RemoteWindowSurfaceSize | null;
      focusedWindowSlot?: { width: number; height: number } | null;
    },
    RemoteWindowSurfaceSize
  >('window_display_source_size', {
    target,
    frameSize: frameSize ?? null,
    focusedWindowSlot: focusedWindowSlot ?? null,
  });
}

export function resolveRenderedMediaContentRect(
  surfaceRect: { left: number; top: number },
  mediaRect: RemoteWindowSurfaceRect | null | undefined,
  intrinsicWidth: number,
  intrinsicHeight: number,
): RemoteWindowSurfaceRect | null {
  const outcome = evalNetworkWasm<
    {
      surfaceLeft: number;
      surfaceTop: number;
      mediaRect: RawSemanticsRect | null;
      intrinsicWidth: number;
      intrinsicHeight: number;
    },
    { rect?: RawSemanticsRect }
  >('window_media_content_rect', {
    surfaceLeft: surfaceRect.left,
    surfaceTop: surfaceRect.top,
    mediaRect: mediaRect ? fromSurfaceRect(mediaRect) : null,
    intrinsicWidth,
    intrinsicHeight,
  });
  return outcome.rect ? toSurfaceRect(outcome.rect) : null;
}

export type RemoteWindowVerticalAlign = 'center' | 'top';

export function resolveAspectRect(
  surface: RemoteWindowSurfaceSize,
  source: { width: number; height: number },
  _displayMode: RemoteWindowDisplayMode = 'fit',
  verticalAlign: RemoteWindowVerticalAlign = 'center',
): RemoteWindowSurfaceRect {
  const rect = evalNetworkWasm<
    { surface: RemoteWindowSurfaceSize; source: { width: number; height: number }; verticalAlign: string },
    RawSemanticsRect
  >('window_aspect_rect', { surface, source, verticalAlign });
  return toSurfaceRect(rect);
}

export function resolveRemoteWindowCanvasPixelSize(
  sourceWidth: number,
  sourceHeight: number,
  pipActive: boolean,
  preserveSourceResolution = false,
): RemoteWindowSurfaceSize {
  return evalNetworkWasm<
    {
      sourceWidth: number;
      sourceHeight: number;
      pipActive: boolean;
      preserveSourceResolution: boolean;
    },
    RemoteWindowSurfaceSize
  >('window_canvas_pixel_size', {
    sourceWidth,
    sourceHeight,
    pipActive,
    preserveSourceResolution,
  });
}

export function resolveZoomedContentRect(
  surface: RemoteWindowSurfaceSize,
  source: RemoteWindowSurfaceSize,
  viewport: RemoteWindowViewportState,
  _displayMode: RemoteWindowDisplayMode = 'fit',
  verticalAlign: RemoteWindowVerticalAlign = 'center',
): { base: RemoteWindowSurfaceRect; content: RemoteWindowSurfaceRect } {
  const outcome = evalNetworkWasm<
    {
      surface: RemoteWindowSurfaceSize;
      source: RemoteWindowSurfaceSize;
      viewport: RemoteWindowViewportState;
      verticalAlign: string;
    },
    { base: RawSemanticsRect; content: RawSemanticsRect }
  >('window_zoomed_content_rect', { surface, source, viewport, verticalAlign });
  return { base: toSurfaceRect(outcome.base), content: toSurfaceRect(outcome.content) };
}

export function resolveRemoteWindowNormalizedPoint(
  surfaceRect: RemoteWindowSurfaceRect,
  contentRect: RemoteWindowSurfaceRect,
  sourceRect: RemoteWindowStreamRect,
  clientX: number,
  clientY: number,
): { x: number; y: number; normalizedX: number; normalizedY: number } | null {
  const outcome = evalNetworkWasm<
    {
      surfaceRect: RawSemanticsRect;
      contentRect: RawSemanticsRect;
      sourceRect: RemoteWindowStreamRect;
      clientX: number;
      clientY: number;
    },
    { point?: { x: number; y: number; normalizedX: number; normalizedY: number } }
  >('window_normalized_point', {
    surfaceRect: fromSurfaceRect(surfaceRect),
    contentRect: fromSurfaceRect(contentRect),
    sourceRect,
    clientX,
    clientY,
  });
  return outcome.point ?? null;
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
  const outcome = evalNetworkWasm<
    {
      slots?: ReadonlyArray<{ targetId: string; pid: number; windowId: number; nx: number; ny: number; nw: number; nh: number }>;
      wantedTargetIds: ReadonlyArray<string>;
      activeTarget?: { pid?: number; windowId?: string } | null;
    },
    { crop?: RemoteWindowNormalizedCropRect }
  >('window_tiled_viewer_crop', {
    slots: params.slots,
    wantedTargetIds: params.wantedTargetIds,
    activeTarget: params.activeTarget ?? null,
  });
  return outcome.crop ?? null;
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
  return evalNetworkWasm<
    { targets: ReadonlyArray<T> },
    {
      slots: Array<{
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
      }>;
    }
  >('window_preview_slots', { targets }).slots;
}

export function resolveRemoteWindowVideoProfile(
  preset: RemoteWindowQualityPreset,
  surfaceSize: RemoteWindowSurfaceSize,
  options?: {
    devicePixelRatio?: number;
    captureResolution?: { width: number; height: number } | null;
    resolutionMode?: RemoteWindowResolutionMode;
    maxFrameRateFps?: number;
    maxBitrateBps?: number;
    preferredCodec?: 'auto' | 'h264' | 'hevc' | 'vp9' | 'vp8' | 'av1';
    keyframeIntervalSec?: number;
    cursorMode?: 'both' | 'local-only' | 'remote-only';
    gameMode?: boolean;
  },
): RemoteWindowVideoProfile {
  const cfg = REMOTE_WINDOW_QUALITY_PRESETS[preset];
  const gameMode = options?.gameMode === true;
  const resolutionMode = options?.resolutionMode ?? 'native';
  const dpr = Number.isFinite(options?.devicePixelRatio) && (options?.devicePixelRatio ?? 0) > 0
    ? Math.min(3, Math.max(1, options!.devicePixelRatio!))
    : 1;
  const rawWidth = cfg.maxCaptureWidth ?? Math.max(320, Math.min(3840, Math.round(surfaceSize.width * dpr)));
  const rawHeight = cfg.maxCaptureHeight ?? Math.max(240, Math.min(2160, Math.round(surfaceSize.height * dpr)));
  const capRes = options?.captureResolution;
  const hasCapRes = Boolean(capRes && capRes.width > 0 && capRes.height > 0);
  const unclampedSource = resolutionMode === 'native'
    ? { width: rawWidth, height: rawHeight }
    : hasCapRes
      ? {
          width: Math.max(320, Math.min(3840, Math.round(capRes!.width))),
          height: Math.max(240, Math.min(2160, Math.round(capRes!.height))),
        }
      : { width: 3840, height: 2160 };
  const resolvedSize = resolveRemoteWindowStreamResolution({
    sourceSize: unclampedSource,
    qualityPreset: preset,
    resolutionMode,
  });
  const width = resolvedSize.width;
  const height = resolvedSize.height;
  const gamePolicy = gameMode ? resolveGameModePolicy(true, 'lan') : null;
  const maxFpsCap = gamePolicy ? gamePolicy.maxFpsCap : resolveGameModePolicy(false).maxFpsCap;
  const maxFrameRateFps = Number.isFinite(options?.maxFrameRateFps) && (options?.maxFrameRateFps ?? 0) >= 1
    ? Math.min(maxFpsCap, Math.round(options!.maxFrameRateFps!))
    : (gamePolicy ? gamePolicy.defaultFps : cfg.targetFps);
  const bitrateRefW = resolutionMode !== 'native'
    ? width
    : hasCapRes
      ? capRes!.width
      : surfaceSize.width > 0
        ? Math.min(3840, Math.round(surfaceSize.width * dpr))
        : width;
  const bitrateRefH = resolutionMode !== 'native'
    ? height
    : hasCapRes
      ? capRes!.height
      : surfaceSize.height > 0
        ? Math.min(2160, Math.round(surfaceSize.height * dpr))
        : height;
  const maxBpsCap = gamePolicy ? gamePolicy.maxBitrateCapBps : (maxFrameRateFps > 30 ? 80_000_000 : 30_000_000);
  const maxBitrateBps = Number.isFinite(options?.maxBitrateBps) && (options?.maxBitrateBps ?? 0) >= 500_000
    ? Math.min(maxBpsCap, Math.round(options!.maxBitrateBps!))
    : computeResolutionScaledBitrateBps(preset, bitrateRefW, bitrateRefH, maxFrameRateFps);
  const keyframeIntervalSec = Number.isFinite(options?.keyframeIntervalSec) && (options?.keyframeIntervalSec ?? 0) >= 1
    ? Math.min(30, Math.round(options!.keyframeIntervalSec!))
    : (gamePolicy ? gamePolicy.keyframeIntervalSec : cfg.keyframeIntervalSec);
  const preferredCodec = options?.preferredCodec ?? cfg.preferredCodec;
  return {
    preference: preset === 'smooth' ? 'smooth' : 'quality',
    maxBitrateBps,
    maxFrameRateFps,
    maxCaptureWidth: width,
    maxCaptureHeight: height,
    maxFrameAgeMs: gamePolicy ? gamePolicy.maxFrameAgeMs : 120,
    interactionActive: true,
    overviewMaxBitrateBps: Math.min(1_500_000, Math.round(maxBitrateBps * 0.25)),
    overviewMaxFrameRateFps: Math.min(6, maxFrameRateFps),
    preferredCodec,
    keyframeIntervalSec,
    ...(options?.cursorMode ? { cursorMode: options.cursorMode } : {}),
    ...(gameMode ? { gameMode: true } : {}),
  };
}

function formatBundleIdTail(bundleId: string): string {
  const parts = bundleId.split('.').filter(Boolean);
  const tail = parts[parts.length - 1];
  return tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : bundleId;
}

export function formatRemoteWindowAppName(target: RemoteWindowStreamTargetManifest): string {
  const owner = target.videoTarget.ownerName?.trim();
  const bundleId = target.videoTarget.appBundleId?.trim();
  const fallback = target.videoTarget.title?.trim() || target.streamTargetId;
  return isDesktopDisplayTarget(target)
    ? '全屏桌面'
    : (owner || (bundleId ? formatBundleIdTail(bundleId) : fallback));
}
