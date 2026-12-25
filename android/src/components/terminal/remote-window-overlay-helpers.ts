// @policy-table
import { decideWorkspaceStateFact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { RemoteWindowCanvasLayoutV1 } from '../../lib/types';

/**
 * Remote window overlay 纯函数/类型子模块（client.remote_window_overlay）。
 * 唯一对外重导出入口，聚合几何、投影与目标元数据/网络/指针纯算子。
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  buildRemoteWindowAppTargetGroups as buildSharedRemoteWindowAppTargetGroups,
  getRemoteWindowAppGroupId as getSharedRemoteWindowAppGroupId,
  isDesktopDisplayTarget,
  isRemoteWindowCdpBrowserTarget,
  remoteWindowTargetArea,
  resolveAspectRect,
  resolveRemoteWindowAppName,
  resolveRemoteWindowCanvasPixelSize,
  resolveRemoteWindowDisplaySourceSize,
  resolveRenderedMediaContentRect,
  type RemoteWindowAppTargetGroup,
  type RemoteWindowVerticalAlign,
} from '@zterm/shared';
export {
  isDesktopDisplayTarget,
  remoteWindowTargetArea,
  resolveAspectRect,
  resolveRemoteWindowAppName,
  resolveRemoteWindowCanvasPixelSize,
  resolveRemoteWindowDisplaySourceSize,
  resolveRenderedMediaContentRect,
  type RemoteWindowAppTargetGroup,
  type RemoteWindowVerticalAlign,
};
export * from './remote-window-overlay-geometry';
export * from './remote-window-overlay-projection';
import type {
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowNetworkQualityInput } from '../../lib/remote-window-video-quality';
import {
  createRemoteWindowTouchPointerState,
  isRemoteWindowInputSupportedTarget,
  type RemoteWindowTouchPointerSample,
  type RemoteWindowTouchPointerState,
} from '../../lib/remote-window-touch-action-runtime';
import type {
  FullscreenViewportState,
  NavigatorConnectionLike,
  SurfacePointerGesture,
} from './remote-window-overlay-geometry';

export const REMOTE_WINDOW_INPUT_ROUTE_LABEL_TABLE: Readonly<
  Record<RemoteWindowStreamTargetManifest['inputRoute'], string>
> = Object.freeze({
  'tmux-input': 'tmux',
  'iterm2-api': 'iTerm2 API',
  'os-event': 'OS event',
});

export const REMOTE_WINDOW_RESOLVED_ROUTE_LABEL_TABLE: Readonly<Record<string, string>> = Object.freeze({
  lan: '局域网直连',
  tailscale: 'Tailscale 线路',
  ipv4: '公网直连',
  ipv6: '公网直连',
  'rtc-direct': 'P2P 直连',
  'rtc-relay': '中继',
});

const PASSTHROUGH_TOUCH_GESTURE_MODE_SET: ReadonlySet<SurfacePointerGesture['mode']> = new Set([
  'actionPending',
  'actionDrag',
  'actionScroll',
  'actionLongPress',
  'twoFingerCandidate',
  'twoFingerScroll',
  'twoFingerPan',
  'pinch',
]);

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
  const locked = state.phase === 'targetLocked' ? state : null;
  const streamId = locked?.streamId;
  const target = locked?.target;
  const canTrigger = Boolean(
    activeSessionId
    && setBrowserUserAgentRequest
    && locked
    && locked.streamStarted
    && streamId
    && target
    && isRemoteWindowCdpBrowserTarget(target),
  );
  canTrigger && lastStreamIdRef.current !== streamId ? (() => {
    lastStreamIdRef.current = streamId!;
    setBrowserUserAgent('mobile');
    setBrowserUserAgentStatus('pending');
    setBrowserUserAgentError(null);
    void setBrowserUserAgentRequest!(activeSessionId!, target!, 'mobile')
      .then(() => setBrowserUserAgentStatus('applied'))
      .catch((e: unknown) => {
        setBrowserUserAgentStatus('rejected');
        setBrowserUserAgentError(e instanceof Error ? e.message : String(e));
      });
  })() : undefined;
}

export function formatInputRoute(target: RemoteWindowStreamTargetManifest) {
  return REMOTE_WINDOW_INPUT_ROUTE_LABEL_TABLE[target.inputRoute];
}

export function isRemoteWindowInputSupported(target: RemoteWindowStreamTargetManifest) {
  return isRemoteWindowInputSupportedTarget(target);
}

export function getRemoteWindowNetworkConnection(): NavigatorConnectionLike | null {
  return typeof navigator === 'undefined' ? null : (() => {
    const nav = navigator as Navigator & {
      connection?: NavigatorConnectionLike;
      mozConnection?: NavigatorConnectionLike;
      webkitConnection?: NavigatorConnectionLike;
    };
    return nav.connection || nav.mozConnection || nav.webkitConnection || null;
  })();
}

export function readRemoteWindowNetworkQuality(): RemoteWindowNetworkQualityInput | null {
  const connection = getRemoteWindowNetworkConnection();
  return !connection
    ? null
    : {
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
    element.hasPointerCapture?.(pointerId) ? element.releasePointerCapture(pointerId) : undefined;
  } catch (error) {
    console.warn('[RemoteWindowOverlay] pointer capture release unavailable:', error);
  }
}

export function setPointerCaptureSafely(element: HTMLElement, pointerId: number) {
  try {
    element.setPointerCapture?.(pointerId);
  } catch (error) {
    console.warn('[RemoteWindowOverlay] pointer capture unavailable:', error);
  }
}

export function toOverlayTouchGesture(
  gesture: RemoteWindowTouchPointerState,
  currentViewport: FullscreenViewportState,
  localPanStart: { pointerId: number; startPanX: number; startPanY: number } | null,
): SurfacePointerGesture | null {
  return gesture.mode === 'idle'
    ? null
    : gesture.mode === 'localPan'
      ? (() => {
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
      })()
      : gesture;
}

export function toRemoteWindowTouchGestureState(
  gesture: SurfacePointerGesture | null,
): RemoteWindowTouchPointerState {
  return !gesture
    ? createRemoteWindowTouchPointerState()
    : gesture.mode === 'pan'
      ? {
        mode: 'localPan',
        pointerId: gesture.pointerId,
        startClientX: gesture.startClientX,
        startClientY: gesture.startClientY,
        startAtMs: gesture.startAtMs,
        lastClientX: gesture.lastClientX,
        lastClientY: gesture.lastClientY,
        moved: gesture.moved,
      }
      : PASSTHROUGH_TOUCH_GESTURE_MODE_SET.has(gesture.mode)
        ? gesture
        : createRemoteWindowTouchPointerState();
}

export { formatRemoteWindowAppName } from '@zterm/shared';

export function formatTargetSubtitle(target: RemoteWindowStreamTargetManifest) {
  const tmux = target.inputTarget.tmuxSession
    ? `tmux ${target.inputTarget.tmuxSession}${target.inputTarget.tmuxPaneId ? ` ${target.inputTarget.tmuxPaneId}` : ''}`
    : '';
  const geometry = target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
  const route = formatInputRoute(target);
  const inputMode = isRemoteWindowInputSupported(target) ? '可操作' : '只读';
  return [tmux, `${geometry.width}x${geometry.height}`, route, inputMode].filter(Boolean).join(' · ');
}

// @table:protocols object=RemoteWindowStage kind=status_meta module=remote-window
const REMOTE_WINDOW_STAGE_LABELS = {
  starting: { label: '正在建立视频流' },
  'awaiting-first-data': { label: '已完成信令协商，等待视频数据' },
  'awaiting-first-frame': { label: '正在接收视频数据，等待首帧' },
  streaming: { label: '画面已到达' },
  error: { label: '视频流启动失败' },
} as const;
export type RemoteWindowStageStatus = keyof typeof REMOTE_WINDOW_STAGE_LABELS;

/**
 * Stage contract projection. Each stage names a different user action, so
 * text must not collapse them. Data-only stage keeps the Mac's capture state;
 * awaiting-first-frame names the real gap between data and a visible frame.
 */
export function formatRemoteWindowStageLabel(status: string) {
  return Object.prototype.hasOwnProperty.call(REMOTE_WINDOW_STAGE_LABELS, status)
    ? REMOTE_WINDOW_STAGE_LABELS[status as RemoteWindowStageStatus].label
    : '等待视频流';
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
  return !facts ? null : (() => {
    const routeLabel = (facts.routeLabel || '').trim();
    const networkRttMs = Number.isFinite(facts.networkRttMs) ? Math.round(Number(facts.networkRttMs)) : null;
    const frameLatencyMs = Number.isFinite(facts.frameLatencyMs) ? Math.round(Number(facts.frameLatencyMs)) : null;
    const routePart = routeLabel
      ? networkRttMs === null ? routeLabel : `${routeLabel} · ${networkRttMs} ms`
      : networkRttMs !== null
        ? `网络 ${networkRttMs} ms`
        : null;
    const framePart = frameLatencyMs !== null ? `帧延迟 ${frameLatencyMs} ms` : null;
    const parts = [routePart, framePart].filter((part): part is string => Boolean(part));
    return parts.length === 0 ? null : parts.join(' · ');
  })();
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
  return !resolvedPath || !Object.prototype.hasOwnProperty.call(REMOTE_WINDOW_RESOLVED_ROUTE_LABEL_TABLE, resolvedPath)
    ? null
    : REMOTE_WINDOW_RESOLVED_ROUTE_LABEL_TABLE[resolvedPath];
}

export function getRemoteWindowAppGroupId(target: RemoteWindowStreamTargetManifest) {
  return getSharedRemoteWindowAppGroupId(target, { groupByPid: true });
}

export function buildRemoteWindowAppTargetGroups(
  targets: RemoteWindowStreamTargetManifest[],
): RemoteWindowAppTargetGroup[] {
  return buildSharedRemoteWindowAppTargetGroups(targets, { groupByPid: true, sortByArea: true });
}

export function safeRemoteWindowGroupId(groupId: string) {
  return groupId.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

// @table:decisions object=RemoteWindowLockedModePolicy module=remote-window-overlay-helpers
export const REMOTE_WINDOW_LOCKED_MODE_POLICY_TABLE = [
  { state: 'targetLocked', fact: 'isFullscreenMode', op: 'locked_fullscreen' },
  { state: 'targetLocked', fact: 'isFloatingMode', op: 'locked_floating' },
  { state: 'any', fact: 'default', op: 'unlocked' },
] as const;

function lockedMode(state: {
  readonly phase: string;
  readonly mode?: string;
}) {
  const facts = {
    isFullscreenMode: state.mode === 'fullscreen',
    isFloatingMode: state.mode === 'floating',
    default: true,
  };
  return decideWorkspaceStateFact(
    REMOTE_WINDOW_LOCKED_MODE_POLICY_TABLE,
    state.phase,
    facts,
  ).op;
}

export function isRemoteWindowLockedInFullscreen(state: Parameters<typeof lockedMode>[0]): boolean {
  return lockedMode(state) === 'locked_fullscreen';
}

export function isRemoteWindowLockedInFloating(state: Parameters<typeof lockedMode>[0]): boolean {
  return lockedMode(state) === 'locked_floating';
}

export function formatRemoteWindowQualityProfile(
  profile: { maxBitrateBps: number; maxFrameRateFps: number } | null,
): string {
  return profile
    ? `${profile.maxBitrateBps / 1_000_000} Mbps / ${profile.maxFrameRateFps} FPS`
    : '尚未确认';
}

export interface ProjectedCompositeWindowRect {
  readonly windowId: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

export interface ProjectedCompositeLayout {
  readonly windows: ProjectedCompositeWindowRect[];
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly atlasBoundsKnown?: boolean;
  readonly layoutGeneration?: number;
}

export function projectRemoteWindowCompositeFocus(
  state: RemoteWindowOverlayState,
  canvasLayout: RemoteWindowCanvasLayoutV1 | null | undefined,
  focusedWindowId: string | null | undefined,
): {
  readonly compositeLayout: ProjectedCompositeLayout | null;
  readonly effectiveFocusedId: string | null;
  readonly focusedWindowSlot: ProjectedCompositeWindowRect | null;
} {
  const compositeLayout: ProjectedCompositeLayout | null =
    state.phase === 'targetLocked' && canvasLayout
      ? {
          windows: canvasLayout.windows.map((window) => ({
            windowId: window.windowId,
            offsetX: window.canvasRectPx.x,
            offsetY: window.canvasRectPx.y,
            width: window.canvasRectPx.width,
            height: window.canvasRectPx.height,
          })),
          canvasWidth: canvasLayout.canvasSize.width,
          canvasHeight: canvasLayout.canvasSize.height,
          atlasBoundsKnown: canvasLayout.atlasBoundsKnown,
          layoutGeneration: canvasLayout.layoutGeneration,
        }
      : null;
  const effectiveFocusedId =
    focusedWindowId ?? (state.phase === 'targetLocked' ? state.target.streamTargetId : null);
  const focusedWindowSlot = compositeLayout
    ? (compositeLayout.windows.find((w) =>
        Boolean(effectiveFocusedId)
        && (
          w.windowId === effectiveFocusedId
          || w.windowId.endsWith(`:${effectiveFocusedId}`)
          || (state.phase === 'targetLocked'
            ? (() => {
              const matchedTarget = state.targets.find((t) => t.streamTargetId === w.windowId);
              return Boolean(matchedTarget && matchedTarget.videoTarget.windowId === effectiveFocusedId);
            })()
            : false)
        )) ?? compositeLayout.windows[0] ?? null)
    : null;
  return { compositeLayout, effectiveFocusedId, focusedWindowSlot };
}
