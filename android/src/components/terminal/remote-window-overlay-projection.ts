import type { CSSProperties } from 'react';
import {
  buildRemoteWindowAppTargetGroups,
  getRemoteWindowAppGroupId,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  readRemoteWindowGameMode,
  readRemoteWindowKeyboardMode,
  remoteWindowFavoritesSignalChannel,
  type RemoteWindowAppTargetGroup,
} from '@zterm/shared';
import type {
  RemoteWindowCloseResultPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import {
  resolveDecoupledDisplayLayerStyles,
  type RemoteWindowOrientationPolicy,
  type RemoteWindowResizePolicy,
  type SurfaceRect,
  type SurfaceSize,
} from './remote-window-overlay-geometry';
import {
  decideRemoteWindowAspectResizePolicy,
  REMOTE_WINDOW_ASPECT_RESIZE_TABLE,
  decideRemoteWindowCloseDialogPolicy,
  REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE,
  decideRemoteWindowLockedSlicePhase,
  REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE,
  decideRemoteWindowRenderSurface,
  REMOTE_WINDOW_RENDER_SURFACE_TABLE,
  type RemoteWindowCloseActionSlot,
} from './remote-window-overlay-projection-policy';

import {
  REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY,
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE,
  REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY,
  type RemoteWindowFavoriteAppEntry,
  type RemoteWindowPasteShortcut,
} from '../../lib/mobile-ui';
export {
  REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY,
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE,
  REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY,
  type RemoteWindowFavoriteAppEntry,
  type RemoteWindowPasteShortcut,
};

export function resolveRemoteWindowFavoriteKey(group: Pick<RemoteWindowAppTargetGroup, 'appBundleId' | 'groupId'>): string {
  return (group.appBundleId || group.groupId || '').trim();
}

export const readRemoteWindowFavoriteApps = (): Record<string, RemoteWindowFavoriteAppEntry> =>
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.favoriteApps.read();

export function writeRemoteWindowFavoriteApps(favorites: Record<string, RemoteWindowFavoriteAppEntry>): void {
    if ((REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.favoriteApps.write(favorites))) remoteWindowFavoritesSignalChannel.publish();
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
  | { phase: 'not_closed'; message: string }
  | { phase: 'unverified'; message: string }
  | { phase: 'failed'; message: string }
  | { phase: 'unsupported'; message: string };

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

function bindCloseActionSlot(
  slot: RemoteWindowCloseActionSlot,
  actions: RemoteWindowCloseDialogActions,
): (() => void) | undefined {
  __policySw1: {
const __policyDisc1 = (slot);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('cancel-confirm');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return actions.onCancelConfirm;
__policyActive1 = __policyActive1 || __policyDisc1 === ('confirm');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return actions.onConfirm;
__policyActive1 = __policyActive1 || __policyDisc1 === ('exit-local');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return actions.onExitLocal;
__policyActive1 = __policyActive1 || __policyDisc1 === ('none');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return undefined;
}
}

export function resolveRemoteWindowCloseDialogProjection(
  state: RemoteWindowClosePhase,
  actions: RemoteWindowCloseDialogActions,
): RemoteWindowCloseDialogProjection {
  const stateMessage = 'message' in state ? state.message : null;
  const plan = decideRemoteWindowCloseDialogPolicy(REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE,
    {
      rawPhaseOrStatus: state.phase,
      stateOrPayloadMessage: stateMessage,
    },
  );
  return {
    open: plan.open,
    tone: plan.tone,
    title: plan.title,
    message: plan.dialogMessage,
    confirmLabel: plan.confirmLabel,
    cancelLabel: plan.cancelLabel,
    busy: plan.busy,
    showCancel: plan.showCancel,
    onCancel: bindCloseActionSlot(plan.cancelSlot, actions),
    onConfirm: bindCloseActionSlot(plan.confirmSlot, actions),
  };
}

export type RemoteWindowCloseResolution =
  | { kind: 'closed' }
  | { kind: 'outcome'; phase: 'not_closed' | 'unverified' | 'failed' | 'unsupported'; message: string };

export function resolveRemoteWindowCloseResult(result: unknown): RemoteWindowCloseResolution {
const payload = result as RemoteWindowCloseResultPayload | undefined;
const plan = decideRemoteWindowCloseDialogPolicy(REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE,
    {
      rawPhaseOrStatus: payload?.status ?? 'unverified',
      stateOrPayloadMessage: payload?.error ?? null,
    },
  );
if ((plan.isClosedOutcome)) return { kind: 'closed' };
const outcomePhase: 'not_closed' | 'unverified' | 'failed' | 'unsupported' =
    plan.phaseKind === 'not_closed'
    || plan.phaseKind === 'failed'
    || plan.phaseKind === 'unsupported'
      ? plan.phaseKind
      : 'unverified';
return {
    kind: 'outcome',
    phase: outcomePhase,
    message: plan.resolvedResultMessage,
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
void displayOrientation;
void devicePixelRatio;
const hasValidSurfaceSize = Boolean(
    surfaceSize
    && Number.isFinite(surfaceSize.width)
    && Number.isFinite(surfaceSize.height)
    && surfaceSize.width > 0
    && surfaceSize.height > 0,
  );
const targetEligibleForAdapt =
    target.geometryPolicy === 'adapt'
    && target.streamMode === 'interactive'
    && target.videoTarget.kind === 'app-window'
    && target.videoTarget.pid > 0
    && !isDesktopDisplayTarget(target)
    && !target.compositeWindows?.length;
const currentBounds = target.videoTarget.windowBoundsTopLeftPx;
const targetAspect = hasValidSurfaceSize && surfaceSize
    ? surfaceSize.width / surfaceSize.height
    : 1;
const currentAspect = currentBounds.width / Math.max(1, currentBounds.height);
const aspectDeltaExceedsThresholdOrForced =
    force || Math.abs(currentAspect - targetAspect) / targetAspect >= 0.04;
const resizePlan = decideRemoteWindowAspectResizePolicy(REMOTE_WINDOW_ASPECT_RESIZE_TABLE,
    {
      resizePolicy,
      targetEligibleForAdapt,
      hasValidSurfaceSize,
      surfaceWidthPx: surfaceSize?.width ?? 0,
      aspectDeltaExceedsThresholdOrForced,
      isBrowserTarget: isRemoteWindowBrowserTarget(target),
    },
  );
if ((resizePlan.resizeMode === 'skip-resize' || !surfaceSize)) return null;
let width =
    resizePlan.resizeMode === 'ppi-scaled-width'
      ? Math.max(
          resizePlan.minWidthPx,
          Math.min(
            resizePlan.maxWidthPx,
            Math.round(surfaceSize.width * resizePlan.ppiScale),
          ),
        )
      : Math.max(resizePlan.minWidthPx, Math.round(currentBounds.width));
let height = Math.max(1, Math.round(width / targetAspect));
const display = target.capture.displayBoundsTopLeftPx;
if ((display && display.width > 0 && display.height > 0)) {
  const safeMaxWidth = Math.max(120, Math.floor(display.width));
  const safeMaxHeight = Math.max(120, Math.floor(display.height >= 400 ? display.height - 64 : display.height));
  const scale = Math.min(1, safeMaxWidth / width, safeMaxHeight / height);
    if ((scale < 1)) {
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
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
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
}): void {
const { state, activeSessionId, surfaceSize, force, displayOrientation, resizePolicy = 'resize-remote', lastKeyRef, resizeTargetWindow } = options;
if ((state.phase !== 'targetLocked' || !state.streamStarted || !state.streamId || !activeSessionId || !resizeTargetWindow)) return undefined;
const nextSize = computeRemoteWindowAspectResizeSize({ target: state.target, surfaceSize, force, displayOrientation, resizePolicy });
if ((!nextSize)) return undefined;
const resizeKey = `${activeSessionId}:${state.streamId}:${state.target.streamTargetId}:${resizePolicy}:${surfaceSize!.width}x${surfaceSize!.height}`;
if ((lastKeyRef.current === resizeKey)) return undefined;
resizeTargetWindow(activeSessionId, {
    streamId: state.streamId,
    targetId: state.target.streamTargetId,
    event: { kind: 'window-resize', width: nextSize.width, height: nextSize.height },
  });
lastKeyRef.current = resizeKey;
return undefined;
}

export const readRemoteWindowPasteShortcut = (): RemoteWindowPasteShortcut =>
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.pasteShortcut.read();

export const writeRemoteWindowPasteShortcut = (value: RemoteWindowPasteShortcut): void => {
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.pasteShortcut.write(value);
};

export const REMOTE_WINDOW_FOUR_CORNER_CONFIG = {
  corners: {
    topLeft: { role: 'list', label: '列表栏' },
    topRight: { role: 'settings', label: '设置栏' },
    bottomLeft: { role: 'shortcuts', collapsedLabel: '⌨ 快捷键', expandedLabel: '收起快捷键 ▾' },
    bottomRight: { role: 'input-favorites', collapsedLabel: '✎ 输入 · 收藏', expandedLabel: '收起输入 ▾' },
  },
  bottomDocks: {
    horizontalInsetPx: 10,
    dockHorizontalInsetPx: 10,
    cornerPillBottomPx: 2,
    dockBaseBottomPx: 48,
    inputDockHeightPx: 98,
    dockGapPx: 8,
    maxFavoriteSlots: 3,
    autoEnterDelayMs: 1000,
  },
} as const;

export const REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX = 56;

export interface RemoteWindowPersistentBottomDockReserveInput {
  readonly phase: RemoteWindowOverlayState['phase'];
  readonly mode: 'floating' | 'fullscreen';
  readonly showBottomDock: boolean;
  readonly pipActive: boolean;
  readonly androidMinimalChrome: boolean;
  readonly immersiveFullscreen: boolean;
  readonly landscapeFullscreen: boolean;
  readonly sideRailsActive: boolean;
  readonly workspaceSplit: boolean;
  readonly workspaceQuad: boolean;
  readonly workspacePaneZoomed: boolean;
  readonly workspacePreviewTile: boolean;
}

export interface RemoteWindowPersistentBottomDockReserveRule {
  readonly id: string;
  readonly applies: (input: RemoteWindowPersistentBottomDockReserveInput) => boolean;
  readonly reservePx: number;
}

export const REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_RULES: readonly RemoteWindowPersistentBottomDockReserveRule[] = [
  { id: 'not-locked', applies: (input) => input.phase !== 'targetLocked', reservePx: 0 },
  { id: 'not-fullscreen', applies: (input) => input.mode !== 'fullscreen', reservePx: 0 },
  { id: 'dock-hidden', applies: (input) => !input.showBottomDock, reservePx: 0 },
  { id: 'pip-active', applies: (input) => input.pipActive, reservePx: 0 },
  { id: 'android-minimal-chrome', applies: (input) => input.androidMinimalChrome, reservePx: 0 },
  { id: 'immersive-fullscreen', applies: (input) => input.immersiveFullscreen, reservePx: 0 },
  { id: 'landscape-fullscreen', applies: (input) => input.landscapeFullscreen, reservePx: 0 },
  { id: 'side-rails-active', applies: (input) => input.sideRailsActive, reservePx: 0 },
  { id: 'workspace-preview-tile', applies: (input) => input.workspacePreviewTile, reservePx: 0 },
  {
    id: 'non-quad-unzoomed-split',
    applies: (input) => input.workspaceSplit && !input.workspaceQuad && !input.workspacePaneZoomed,
    reservePx: 0,
  },
  { id: 'default-persistent-dock', applies: () => true, reservePx: REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX },
];

export function resolveRemoteWindowPersistentBottomDockReservePx(
  input: RemoteWindowPersistentBottomDockReserveInput,
  table: readonly RemoteWindowPersistentBottomDockReserveRule[] = REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_RULES,
): number {
  const matched = table.find((rule) => rule.applies(input));
  return matched ? matched.reservePx : 0;
}

export async function probeRemoteWindowStatsSampleWithTimeout<T>(
  collectStats: () => Promise<T>,
  isAlive: (sample: T) => boolean,
  timeoutMs = 2500,
): Promise<boolean> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race<boolean>([
      collectStats().then((sample) => isAlive(sample), () => true),
      new Promise<boolean>((resolve) => {
        timerId = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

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
  idempotencyKey?: string;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'> & { requestId?: string },
  ) => unknown;
}): string | null {
const { activeSessionId, streamId, targetId, text, idempotencyKey, sendInput } = options;
if ((!text || !activeSessionId || !sendInput || !streamId)) return null;
const hwFlag = (readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode())
    ? { hardwareKeycode: true as const }
    : {};
const seq = sendInput(activeSessionId, {
    streamId,
    targetId,
    ...(idempotencyKey ? { requestId: idempotencyKey } : {}),
    event: { kind: 'key', phase: 'down', key: text, code: '', text, ...hwFlag },
  });
return (seq === false) ? (null) : (typeof seq === 'string' && seq.trim() ? seq.trim() : (idempotencyKey || 'sent'));
}

export function dispatchRemoteWindowStandaloneEnter(options: {
  activeSessionId?: string | null;
  streamId?: string | null;
  targetId: string;
  sendInput?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
}): boolean {
const { activeSessionId, streamId, targetId, sendInput } = options;
if ((!activeSessionId || !sendInput || !streamId)) return false;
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
if ((!options.quickBarExpanded && !options.inputDockExpanded)) return 0;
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
const pipAspectSize: SurfaceSize = displaySourceSize && displaySourceSize.width > 0 && displaySourceSize.height > 0
    ? { width: Math.max(1, Math.round(displaySourceSize.width)), height: Math.max(1, Math.round(displaySourceSize.height)) }
    : receiverFrameSize && receiverFrameSize.width > 0 && receiverFrameSize.height > 0
      ? { width: Math.max(1, Math.round(receiverFrameSize.width)), height: Math.max(1, Math.round(receiverFrameSize.height)) }
      : { width: 16, height: 9 };
if ((pipActive)) return {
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
  landscapeFullscreen?: boolean;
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
  const plan = decideRemoteWindowRenderSurface(REMOTE_WINDOW_RENDER_SURFACE_TABLE,
    {
      phase: options.phase,
      mode: options.mode,
      pipActive: options.pipActive,
      landscapeFullscreen: Boolean(options.landscapeFullscreen),
      embedded: options.embedded,
      embeddedFullscreen: options.embeddedFullscreen,
      showEmbeddedLockedToolbar: options.showEmbeddedLockedToolbar,
      isDesktopTarget: options.isDesktopTarget,
      networkHudOpen: options.networkHudOpen,
      hasCompositeLayout: options.hasCompositeLayout,
      hasLockedAppWindowGroup: options.hasLockedAppWindowGroup,
      inputModeIsMouse: options.inputMode === 'mouse',
    },
  );

  let overlayContainerStyle: CSSProperties;
    flowLabel1: switch ((plan.containerStyleKind)) {
    case ('pip-fixed-black'):
      {
        overlayContainerStyle = {
                ...options.baseFullscreenOverlayStyle,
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
              };
        break flowLabel1;
      }
    case ('fullscreen-zero-padding'):
      {
        overlayContainerStyle = {
                ...options.fullscreenOverlayStyle,
                paddingTop: 0,
                paddingLeft: 0,
                paddingRight: 0,
                paddingBottom: 0,
              };
        break flowLabel1;
      }
    case ('fullscreen-standard'):
      {
        overlayContainerStyle = options.fullscreenOverlayStyle;
        break flowLabel1;
      }
    case ('embedded-floating'):
      {
        overlayContainerStyle = options.embeddedOverlayStyle;
        break flowLabel1;
      }
    case ('standalone-floating'):
      {
        overlayContainerStyle = options.floatingOverlayStyle;
        break flowLabel1;
      }
  }

  return {
    surfaceMode: plan.surfaceMode,
    quickBarSuppressed: plan.quickBarSuppressed,
    showLockedToolbar: plan.showLockedToolbar,
    showBottomDock: plan.showBottomDock,
    showFloatingResizeHandles: plan.showFloatingResizeHandles,
    showDesktopCandidatePill: plan.showDesktopCandidatePill,
    showDesktopCandidateLayer: plan.showDesktopCandidateLayer,
    showNetworkHud: plan.showNetworkHud,
    showCompositeStrip: plan.showCompositeStrip,
    showVirtualMouseCursor: plan.showVirtualMouseCursor,
    overlayContainerStyle: overlayContainerStyle!,
  };
}

export interface RemoteWindowPhaseTraits {
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
}

export interface RemoteWindowLockedSliceProjection {
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
  readonly mode: 'floating' | 'fullscreen';
  readonly isFullscreen: boolean;
  readonly isFloating: boolean;
  readonly target: RemoteWindowStreamTargetManifest | null;
  readonly streamId: string | null;
  readonly streamTargetId: string | null;
  readonly streamStatus: Extract<RemoteWindowOverlayState, { phase: 'targetLocked' }>['streamStatus'] | null;
  readonly streamStarted: boolean;
  readonly activeStreamReady: boolean;
  readonly overviewCropVisible: boolean;
}

export function projectRemoteWindowLockedSlice(
  state: RemoteWindowOverlayState,
  dualStreamSwitchPhase: string,
): RemoteWindowLockedSliceProjection {
  const lockedState = state.phase === 'targetLocked' ? state : null;
  const streamId = lockedState ? (lockedState.streamId || null) : null;
  const streamStarted = lockedState ? Boolean(lockedState.streamStarted) : false;
  const plan = decideRemoteWindowLockedSlicePhase(REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE,
    {
      phase: state.phase,
      lockedMode: lockedState?.mode ?? 'floating',
      streamStarted,
      hasNonEmptyStreamId: Boolean(streamId),
      dualStreamSwitchPhase,
    },
  );
  return {
    isLocked: plan.isLocked,
    isPickerOrEnumerating: plan.isPickerOrEnumerating,
    isActiveOverlayPhase: plan.isActiveOverlayPhase,
    mode: plan.mode,
    isFullscreen: plan.isFullscreen,
    isFloating: plan.isFloating,
    target: plan.useLockedTargetFields && lockedState ? lockedState.target : null,
    streamId: plan.useLockedTargetFields ? streamId : null,
    streamTargetId:
      plan.useLockedTargetFields && lockedState
        ? lockedState.target.streamTargetId
        : null,
    streamStatus:
      plan.useLockedTargetFields && lockedState
        ? lockedState.streamStatus
        : null,
    streamStarted: plan.useLockedTargetFields ? streamStarted : false,
    activeStreamReady: plan.activeStreamReady,
    overviewCropVisible: plan.overviewCropVisible,
  };
}

export function isRemoteWindowVideoStatsSampleAlive(
  sample: {
    receivedBitrateBps?: number | null;
    framesPerSecond?: number | null;
    peerConnectionState?: string | null;
    iceConnectionState?: string | null;
  } | null | undefined,
): boolean {
if ((!sample)) return true;
const dead = (s?: string | null) => s === 'disconnected' || s === 'failed' || s === 'closed';
if ((dead(sample.peerConnectionState) || dead(sample.iceConnectionState))) return false;
const bps = typeof sample.receivedBitrateBps === 'number' && Number.isFinite(sample.receivedBitrateBps)
    ? sample.receivedBitrateBps
    : null;
const fps = typeof sample.framesPerSecond === 'number' && Number.isFinite(sample.framesPerSecond)
    ? sample.framesPerSecond
    : null;
return !(bps !== null && bps <= 0 && (fps === null || fps <= 0));
}
