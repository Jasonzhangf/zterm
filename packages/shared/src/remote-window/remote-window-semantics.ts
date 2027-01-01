// @policy-table
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';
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

const evalSemanticsMiscChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('rw_semantics_misc_eval');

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

interface ReceiverHintTarget {
  playoutDelayHint?: number | null;
  jitterBufferTarget?: number | null;
}

function assignReceiverNumericHint(
  receiver: ReceiverHintTarget,
  key: 'playoutDelayHint' | 'jitterBufferTarget',
  value: number,
): void {
  try {
    (key in receiver) && (receiver[key] = value);
  } catch (err) {
    void err;
  }
}

export function applyVideoReceiverPlayoutBuffer(
  receiver: unknown,
  preset: RemoteWindowQualityPreset | 'quality' = 'balanced',
  pathKind: RemoteWindowPlayoutPathKind = 'unknown',
  gameMode = false,
): number {
  const delaySec = (gameMode && resolveGameModePolicy(true, pathKind).playoutDelaySec)
    || ((!gameMode && evalPlayoutDelay(pathKind, preset)) || 0);
  const isObj = Boolean(receiver && typeof receiver === 'object');
  const target: ReceiverHintTarget | null = (isObj && (receiver as ReceiverHintTarget)) || null;
  target && assignReceiverNumericHint(target, 'playoutDelayHint', delaySec);
  target && assignReceiverNumericHint(target, 'jitterBufferTarget', Math.round(delaySec * 1000));
  return delaySec;
}

export function isDesktopDisplayTargetId(value: string | null | undefined): boolean {
  return (evalSemanticsMiscChip({
    op: 'is-desktop-display-target',
    value: value ?? null,
  }) as { isDesktop: boolean }).isDesktop;
}

export function isDesktopDisplayTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  const out = (target && evalNetworkWasm<{ target: RemoteWindowStreamTargetManifest; groupByPid: boolean }, { isDesktop: boolean }>(
    'window_semantics_target',
    { target, groupByPid: false },
  ).isDesktop) || false;
  return out;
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

interface RawAppGroupEntry {
  groupId: string;
  label: string;
  appBundleId: string;
  pid: number;
  title: string;
  targetIndices: number[];
  compositeTargetIndex?: number;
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
    { groups: RawAppGroupEntry[] }
  >('window_semantics_groups', {
    targets,
    groupByPid: Boolean(options?.groupByPid),
    sortByArea: Boolean(options?.sortByArea),
  });
  function pushTargetAt(acc: RemoteWindowStreamTargetManifest[], index: number): RemoteWindowStreamTargetManifest[] {
    const item = targets[index];
    item && acc.push(item);
    return acc;
  }
  function hydrateGroup(group: RawAppGroupEntry): RemoteWindowAppTargetGroup {
    const hasComp = typeof group.compositeTargetIndex === 'number';
    const compositeTarget = (hasComp && (targets[group.compositeTargetIndex!] ?? null)) || null;
    return {
      groupId: group.groupId,
      label: group.label,
      appBundleId: group.appBundleId,
      pid: group.pid,
      title: group.title,
      targets: group.targetIndices.reduce(pushTargetAt, []),
      compositeTarget,
    };
  }
  return Array.from(outcome.groups, hydrateGroup);
}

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
  const hasIdx = typeof outcome.targetIndex === 'number';
  return (hasIdx && (targets[outcome.targetIndex!] ?? null)) || null;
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
    mediaRect: (mediaRect && fromSurfaceRect(mediaRect)) || null,
    intrinsicWidth,
    intrinsicHeight,
  });
  return (outcome.rect && toSurfaceRect(outcome.rect)) || null;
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

interface VideoProfileSourceResp {
  dpr: number;
  hasCaptureResolution: boolean;
  unclampedWidth: number;
  unclampedHeight: number;
}

interface FinalizeVideoProfileResp {
  preferenceIsSmooth: boolean;
  maxBitrateBps: number;
  maxFrameRateFps: number;
  maxCaptureWidth: number;
  maxCaptureHeight: number;
  maxFrameAgeMs: number;
  interactionActive: boolean;
  overviewMaxBitrateBps: number;
  overviewMaxFrameRateFps: number;
  keyframeIntervalSec: number;
  bitrateRefWidth: number;
  bitrateRefHeight: number;
  gameMode: boolean;
}

const PREF_BY_IS_SMOOTH: Readonly<Record<'true' | 'false', 'smooth' | 'quality'>> = {
  true: 'smooth',
  false: 'quality',
};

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
  const resolutionIsNative = resolutionMode === 'native';
  const src = evalV3ChipCold<Record<string, unknown>, VideoProfileSourceResp>('rw_semantics_misc_eval', {
    op: 'video-profile-source',
    preset,
    surfaceWidth: surfaceSize.width,
    surfaceHeight: surfaceSize.height,
    devicePixelRatio: options?.devicePixelRatio ?? null,
    captureWidth: options?.captureResolution?.width ?? null,
    captureHeight: options?.captureResolution?.height ?? null,
    resolutionIsNative,
  });
  const resolvedSize = resolveRemoteWindowStreamResolution({
    sourceSize: { width: src.unclampedWidth, height: src.unclampedHeight },
    qualityPreset: preset,
    resolutionMode,
  });
  const gamePolicy = (gameMode && resolveGameModePolicy(true, 'lan')) || null;
  const normalMaxFpsCap = resolveGameModePolicy(false).maxFpsCap;
  const prelimFps = (Number.isFinite(options?.maxFrameRateFps) && (options?.maxFrameRateFps ?? 0) >= 1 && Math.min((gamePolicy?.maxFpsCap ?? normalMaxFpsCap), Math.round(options!.maxFrameRateFps!)))
    || (gamePolicy?.defaultFps ?? cfg.targetFps);
  const bitrateRefW = (!resolutionIsNative && resolvedSize.width)
    || (src.hasCaptureResolution && options!.captureResolution!.width)
    || (surfaceSize.width > 0 && Math.min(3840, Math.round(surfaceSize.width * src.dpr)))
    || resolvedSize.width;
  const bitrateRefH = (!resolutionIsNative && resolvedSize.height)
    || (src.hasCaptureResolution && options!.captureResolution!.height)
    || (surfaceSize.height > 0 && Math.min(2160, Math.round(surfaceSize.height * src.dpr)))
    || resolvedSize.height;
  const scaledBitrateBps = computeResolutionScaledBitrateBps(preset, bitrateRefW, bitrateRefH, prelimFps);
  const gameModeCaps = (gamePolicy && {
    defaultFps: gamePolicy.defaultFps,
    maxFpsCap: gamePolicy.maxFpsCap,
    maxBitrateCapBps: gamePolicy.maxBitrateCapBps,
    keyframeIntervalSec: gamePolicy.keyframeIntervalSec,
    maxFrameAgeMs: gamePolicy.maxFrameAgeMs,
  }) || null;
  const fin = evalV3ChipCold<Record<string, unknown>, FinalizeVideoProfileResp>('rw_semantics_misc_eval', {
    op: 'finalize-video-profile',
    preset,
    surfaceWidth: surfaceSize.width,
    surfaceHeight: surfaceSize.height,
    dpr: src.dpr,
    captureWidth: options?.captureResolution?.width ?? null,
    captureHeight: options?.captureResolution?.height ?? null,
    resolutionIsNative,
    resolvedWidth: resolvedSize.width,
    resolvedHeight: resolvedSize.height,
    requestedFps: options?.maxFrameRateFps ?? null,
    requestedBitrateBps: options?.maxBitrateBps ?? null,
    scaledBitrateBps,
    requestedKeyframeIntervalSec: options?.keyframeIntervalSec ?? null,
    gameModeCaps,
    normalMaxFpsCap,
  });
  return {
    preference: PREF_BY_IS_SMOOTH[String(fin.preferenceIsSmooth) as 'true' | 'false'],
    maxBitrateBps: fin.maxBitrateBps,
    maxFrameRateFps: fin.maxFrameRateFps,
    maxCaptureWidth: fin.maxCaptureWidth,
    maxCaptureHeight: fin.maxCaptureHeight,
    maxFrameAgeMs: fin.maxFrameAgeMs,
    interactionActive: fin.interactionActive,
    overviewMaxBitrateBps: fin.overviewMaxBitrateBps,
    overviewMaxFrameRateFps: fin.overviewMaxFrameRateFps,
    preferredCodec: options?.preferredCodec ?? cfg.preferredCodec,
    keyframeIntervalSec: fin.keyframeIntervalSec,
    ...(options?.cursorMode && { cursorMode: options.cursorMode }),
    ...(fin.gameMode && { gameMode: true }),
  };
}

export function formatRemoteWindowAppName(target: RemoteWindowStreamTargetManifest): string {
  return (evalSemanticsMiscChip({
    op: 'format-app-name',
    isDesktop: isDesktopDisplayTarget(target),
    ownerName: target.videoTarget.ownerName ?? null,
    appBundleId: target.videoTarget.appBundleId ?? null,
    title: target.videoTarget.title ?? null,
    streamTargetId: target.streamTargetId,
  }) as { name: string }).name;
}
