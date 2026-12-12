import type { CSSProperties } from 'react';
import {
  buildRemoteWindowAppTargetGroups,
  createStorageSchemaTable,
  getRemoteWindowAppGroupId,
  isRemoteWindowBrowserTarget,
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

export interface RemoteWindowFavoriteAppEntry {
  favorite: boolean;
  alias?: string;
}

export type RemoteWindowPasteShortcut = 'cmd+v' | 'ctrl+v';
export const REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY = 'zterm:remote-window-favorite-apps:v1';
export const REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY = 'zterm:remote-window-paste-shortcut:v1';

export const REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE = createStorageSchemaTable({
  favoriteApps: {
    kind: 'custom',
    key: REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY,
    fallback: {} as Record<string, RemoteWindowFavoriteAppEntry>,
    parse(raw) {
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
    },
    serialize: (favorites) => JSON.stringify(favorites),
  },
  pasteShortcut: {
    kind: 'enum',
    key: REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY,
    fallback: 'cmd+v' as RemoteWindowPasteShortcut,
    allowed: ['cmd+v', 'ctrl+v'] as const,
  },
  directIme: {
    kind: 'boolean',
    key: 'zterm:remote-window-direct-ime:v1',
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0',
  },
  activeDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-active-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null),
  },
  quickbarDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-quickbar-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null),
  },
  lastSentDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-last-sent-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null),
  },
  autoCollapseAfterSend: {
    kind: 'boolean',
    key: 'zterm:remote-window-auto-collapse-after-send:v1',
    fallback: true,
    trueLiteral: '1',
    falseLiteral: '0',
  },
  inputOrbPos: {
    kind: 'custom',
    key: 'zterm:remote-window-input-orb-pos:v1',
    fallback: null as { x: number; y: number } | null,
    parse(raw) {
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      return typeof parsed?.x === 'number' && typeof parsed?.y === 'number' && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)
        ? { x: parsed.x, y: parsed.y }
        : null;
    },
    serialize: (pos) => (pos ? JSON.stringify(pos) : null),
  },
});

export function resolveRemoteWindowFavoriteKey(group: Pick<RemoteWindowAppTargetGroup, 'appBundleId' | 'groupId'>): string {
  return (group.appBundleId || group.groupId || '').trim();
}

export const readRemoteWindowFavoriteApps = (): Record<string, RemoteWindowFavoriteAppEntry> =>
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.favoriteApps.read();

export function writeRemoteWindowFavoriteApps(favorites: Record<string, RemoteWindowFavoriteAppEntry>): void {
  if (REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.favoriteApps.write(favorites)) {
    remoteWindowFavoritesSignalChannel.publish();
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

type RemoteWindowCloseErrorPhase = 'not_closed' | 'unverified' | 'failed';

const REMOTE_WINDOW_CLOSE_OUTCOME_TITLE: Record<RemoteWindowCloseErrorPhase, string> = {
  not_closed: '远端窗口未关闭',
  failed: '远端关闭失败',
  unverified: '关闭结果未确认',
};

const buildRetryableCloseOutcomeProjection = (
  phase: RemoteWindowCloseErrorPhase,
  message: string,
  actions: RemoteWindowCloseDialogActions,
): RemoteWindowCloseDialogProjection => ({
  open: true,
  tone: 'error',
  title: REMOTE_WINDOW_CLOSE_OUTCOME_TITLE[phase],
  message,
  confirmLabel: '重试',
  cancelLabel: '本地退出',
  busy: false,
  showCancel: true,
  onCancel: actions.onExitLocal,
  onConfirm: actions.onConfirm,
});

export const REMOTE_WINDOW_CLOSE_DIALOG_PROJECTION_TABLE: {
  readonly [K in RemoteWindowClosePhase['phase']]: (
    state: Extract<RemoteWindowClosePhase, { phase: K }>,
    actions: RemoteWindowCloseDialogActions,
  ) => RemoteWindowCloseDialogProjection;
} = {
  idle: () => ({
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
  }),
  confirming: (_state, actions) => ({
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
  }),
  closing: () => ({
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
  }),
  unsupported: (state, actions) => ({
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
  }),
  not_closed: (state, actions) => buildRetryableCloseOutcomeProjection('not_closed', state.message, actions),
  failed: (state, actions) => buildRetryableCloseOutcomeProjection('failed', state.message, actions),
  unverified: (state, actions) => buildRetryableCloseOutcomeProjection('unverified', state.message, actions),
};

export function resolveRemoteWindowCloseDialogProjection(
  state: RemoteWindowClosePhase,
  actions: RemoteWindowCloseDialogActions,
): RemoteWindowCloseDialogProjection {
  const projector = REMOTE_WINDOW_CLOSE_DIALOG_PROJECTION_TABLE[state.phase] as (
    s: RemoteWindowClosePhase,
    a: RemoteWindowCloseDialogActions,
  ) => RemoteWindowCloseDialogProjection;
  return projector(state, actions);
}

export type RemoteWindowCloseResolution =
  | { kind: 'closed' }
  | { kind: 'outcome'; phase: 'not_closed' | 'unverified' | 'failed' | 'unsupported'; message: string };

const REMOTE_WINDOW_CLOSE_STATUS_RESOLUTION_TABLE: Readonly<
  Record<string, (errorMessage?: string) => RemoteWindowCloseResolution>
> = {
  closed: () => ({ kind: 'closed' }),
  not_closed: () => ({ kind: 'outcome', phase: 'not_closed', message: '远端窗口仍在运行，未确认关闭。' }),
  unsupported: (err) => ({ kind: 'outcome', phase: 'unsupported', message: err || '该远端目标不支持远程关闭。' }),
  failed: (err) => ({ kind: 'outcome', phase: 'failed', message: err || '无法确认远端窗口是否已关闭。' }),
};

export function resolveRemoteWindowCloseResult(result: unknown): RemoteWindowCloseResolution {
  const payload = result as RemoteWindowCloseResultPayload | undefined;
  const resolver = payload?.status ? REMOTE_WINDOW_CLOSE_STATUS_RESOLUTION_TABLE[payload.status] : undefined;
  return resolver
    ? resolver(payload?.error)
    : { kind: 'outcome', phase: 'unverified', message: payload?.error || '无法确认远端窗口是否已关闭。' };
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
  idempotencyKey?: string;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'> & { requestId?: string },
  ) => unknown;
}): string | null {
  const { activeSessionId, streamId, targetId, text, idempotencyKey, sendInput } = options;
  if (!text || !activeSessionId || !sendInput || !streamId) return null;
  const seq = sendInput(activeSessionId, {
    streamId,
    targetId,
    ...(idempotencyKey ? { requestId: idempotencyKey } : {}),
    event: { kind: 'key', phase: 'down', key: text, code: '', text },
  });
  sendInput(activeSessionId, {
    streamId,
    targetId,
    ...(idempotencyKey ? { requestId: `${idempotencyKey}:up` } : {}),
    event: { kind: 'key', phase: 'up', key: text, code: '', text },
  });
  return typeof seq === 'string' && seq.trim() ? seq.trim() : (idempotencyKey || 'sent');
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


export interface RemoteWindowPhaseTraits {
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
}

export const REMOTE_WINDOW_PHASE_META_TABLE: Readonly<
  Record<RemoteWindowOverlayState['phase'], RemoteWindowPhaseTraits>
> = {
  closed: { isLocked: false, isPickerOrEnumerating: false, isActiveOverlayPhase: false },
  targetEnumerating: { isLocked: false, isPickerOrEnumerating: true, isActiveOverlayPhase: true },
  pickerOpen: { isLocked: false, isPickerOrEnumerating: true, isActiveOverlayPhase: true },
  targetLocked: { isLocked: true, isPickerOrEnumerating: false, isActiveOverlayPhase: true },
};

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
  const traits = REMOTE_WINDOW_PHASE_META_TABLE[state.phase];
  if (state.phase !== 'targetLocked') {
    return {
      ...traits,
      mode: 'floating',
      isFullscreen: false,
      isFloating: true,
      target: null,
      streamId: null,
      streamTargetId: null,
      streamStatus: null,
      streamStarted: false,
      activeStreamReady: false,
      overviewCropVisible: dualStreamSwitchPhase === 'overview-crop-visible',
    };
  }
  const streamId = state.streamId || null;
  const streamStarted = Boolean(state.streamStarted);
  return {
    ...traits,
    mode: state.mode,
    isFullscreen: state.mode === 'fullscreen',
    isFloating: state.mode === 'floating',
    target: state.target,
    streamId,
    streamTargetId: state.target.streamTargetId,
    streamStatus: state.streamStatus,
    streamStarted,
    activeStreamReady: Boolean(streamStarted && streamId),
    overviewCropVisible: dualStreamSwitchPhase === 'overview-crop-visible',
  };
}
