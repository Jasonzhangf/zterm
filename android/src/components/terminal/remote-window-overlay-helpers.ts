import { REMOTE_WINDOW_STAGE_LABELS, REMOTE_WINDOW_LOCKED_MODE_POLICY_TABLE } from './remote-window-overlay-helpers.tables.generated';
// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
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
import {
  findFirstInList,
  mapList,
  type FullscreenViewportState,
  type NavigatorConnectionLike,
  type SurfacePointerGesture,
} from './remote-window-overlay-geometry';

const evalOverlayHelpers = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'remote_window_overlay_helpers_eval',
);

function choose<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function invokeChoice<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return choose(flag, whenTrue, whenFalse)();
}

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

const TARGET_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'iterm2-pane': 'iTerm2 Pane',
});

export function formatTargetKind(target: RemoteWindowStreamTargetManifest): string {
  return TARGET_KIND_LABELS[target.videoTarget.kind] ?? 'App Window';
}

export function isRemoteWindowChromeTarget(target: RemoteWindowStreamTargetManifest) {
  return isRemoteWindowCdpBrowserTarget(target);
}

export function triggerAutoMobileBrowserUa(options: {
  activeSessionId: string | null | undefined;
  state: RemoteWindowOverlayState;
  lastStreamIdRef: { current: string | null };
  setBrowserUserAgentRequest?: {
    (sessionId: string, target: RemoteWindowStreamTargetManifest, next: 'desktop' | 'mobile'): Promise<unknown>;
  };
  setBrowserUserAgent: { (next: 'desktop' | 'mobile'): void };
  setBrowserUserAgentStatus: { (status: 'idle' | 'pending' | 'applied' | 'rejected'): void };
  setBrowserUserAgentError: { (err: string | null): void };
}) {
  const { activeSessionId, state, lastStreamIdRef, setBrowserUserAgentRequest, setBrowserUserAgent, setBrowserUserAgentStatus, setBrowserUserAgentError } = options;
  const locked = choose(state.phase === 'targetLocked', state, null) as Extract<RemoteWindowOverlayState, { phase: 'targetLocked' }> | null;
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
  const shouldTrigger = canTrigger && lastStreamIdRef.current !== streamId;
  invokeChoice(
    shouldTrigger,
    function triggerUa() {
      lastStreamIdRef.current = streamId!;
      setBrowserUserAgent('mobile');
      setBrowserUserAgentStatus('pending');
      setBrowserUserAgentError(null);
      function onApplied() {
        setBrowserUserAgentStatus('applied');
      }
      function onRejected(e: unknown) {
        setBrowserUserAgentStatus('rejected');
        setBrowserUserAgentError(choose(e instanceof Error, (e as Error).message, String(e)));
      }
      void setBrowserUserAgentRequest!(activeSessionId!, target!, 'mobile').then(onApplied, onRejected);
    },
    function skipUa() {},
  );
}

export function formatInputRoute(target: RemoteWindowStreamTargetManifest) {
  return REMOTE_WINDOW_INPUT_ROUTE_LABEL_TABLE[target.inputRoute];
}

export function isRemoteWindowInputSupported(target: RemoteWindowStreamTargetManifest) {
  return isRemoteWindowInputSupportedTarget(target);
}

export function getRemoteWindowNetworkConnection(): NavigatorConnectionLike | null {
  return invokeChoice(
    typeof navigator === 'undefined',
    function noNav() { return null; },
    function readNav() {
      const nav = navigator as Navigator & {
        connection?: NavigatorConnectionLike;
        mozConnection?: NavigatorConnectionLike;
        webkitConnection?: NavigatorConnectionLike;
      };
      return nav.connection || nav.mozConnection || nav.webkitConnection || null;
    },
  );
}

export function readRemoteWindowNetworkQuality(): RemoteWindowNetworkQualityInput | null {
  const connection = getRemoteWindowNetworkConnection();
  return invokeChoice(
    !connection,
    function noConn() { return null; },
    function readConn() {
      const c = connection!;
      return {
        effectiveType: c.effectiveType || null,
        downlinkMbps: choose(typeof c.downlink === 'number', c.downlink as number, null),
        rttMs: choose(typeof c.rtt === 'number', c.rtt as number, null),
        saveData: Boolean(c.saveData),
      };
    },
  );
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
    invokeChoice(
      Boolean(element.hasPointerCapture?.(pointerId)),
      function release() { element.releasePointerCapture(pointerId); },
      function noop() {},
    );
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
  return invokeChoice(
    gesture.mode === 'idle',
    function idle() { return null; },
    function nonIdle() {
      return invokeChoice<SurfacePointerGesture | null>(
        gesture.mode === 'localPan',
        function pan(): SurfacePointerGesture {
          const g = gesture as Extract<RemoteWindowTouchPointerState, { mode: 'localPan' }>;
          return {
            mode: 'pan' as const,
            pointerId: g.pointerId,
            startClientX: g.startClientX,
            startClientY: g.startClientY,
            startAtMs: g.startAtMs,
            lastClientX: g.lastClientX,
            lastClientY: g.lastClientY,
            startPanX: (localPanStart ?? { startPanX: currentViewport.panX }).startPanX,
            startPanY: (localPanStart ?? { startPanY: currentViewport.panY }).startPanY,
            moved: g.moved,
          };
        },
        function passthrough(): SurfacePointerGesture { return gesture; },
      );
    },
  );
}

export function toRemoteWindowTouchGestureState(
  gesture: SurfacePointerGesture | null,
): RemoteWindowTouchPointerState {
  return invokeChoice(
    !gesture,
    function empty() { return createRemoteWindowTouchPointerState(); },
    function nonEmpty() {
      const g = gesture!;
      return invokeChoice(
        g.mode === 'pan',
        function pan() {
          const p = g as Extract<SurfacePointerGesture, { mode: 'pan' }>;
          return {
            mode: 'localPan' as const,
            pointerId: p.pointerId,
            startClientX: p.startClientX,
            startClientY: p.startClientY,
            startAtMs: p.startAtMs,
            lastClientX: p.lastClientX,
            lastClientY: p.lastClientY,
            moved: p.moved,
          };
        },
        function checkPassthrough() {
          return invokeChoice(
            PASSTHROUGH_TOUCH_GESTURE_MODE_SET.has(g.mode),
            function pass() { return g as RemoteWindowTouchPointerState; },
            function reset() { return createRemoteWindowTouchPointerState(); },
          );
        },
      );
    },
  );
}

export { formatRemoteWindowAppName } from '@zterm/shared';

export function formatTargetSubtitle(target: RemoteWindowStreamTargetManifest): string {
  const geometry = target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
  const res = evalOverlayHelpers({
    op: 'target-subtitle',
    tmuxSession: target.inputTarget.tmuxSession ?? null,
    tmuxPaneId: target.inputTarget.tmuxPaneId ?? null,
    width: geometry.width,
    height: geometry.height,
    inputRoute: target.inputRoute,
    inputSupported: isRemoteWindowInputSupported(target),
  });
  return res.subtitle as string;
}

export type RemoteWindowStageStatus = keyof typeof REMOTE_WINDOW_STAGE_LABELS;

export function formatRemoteWindowStageLabel(status: string): string {
  return evalOverlayHelpers({ op: 'stage-label', status }).label as string;
}

export interface RemoteWindowRouteLatencyFacts {
  routeLabel: string | null;
  networkRttMs: number | null;
  frameLatencyMs: number | null;
}

export function formatRemoteWindowRouteLatency(facts: RemoteWindowRouteLatencyFacts | null): string | null {
  return invokeChoice(
    !facts,
    function empty() { return null; },
    function format() {
      const f = facts!;
      const networkRttMs = choose(
        typeof f.networkRttMs === 'number' && Number.isFinite(f.networkRttMs),
        f.networkRttMs,
        null,
      );
      const frameLatencyMs = choose(
        typeof f.frameLatencyMs === 'number' && Number.isFinite(f.frameLatencyMs),
        f.frameLatencyMs,
        null,
      );
      const res = evalOverlayHelpers({
        op: 'route-latency',
        routeLabel: f.routeLabel ?? null,
        networkRttMs,
        frameLatencyMs,
      });
      return (res.text as string | null | undefined) ?? null;
    },
  );
}

function readLaneName(lane: { readonly lane: 'focus' | 'overview' }): string {
  return lane.lane;
}

export function formatRemoteWindowSenderDegradedSuffix(
  lanes: ReadonlyArray<{ lane: 'focus' | 'overview' }>,
): string {
  return evalOverlayHelpers({
    op: 'degraded-suffix',
    lanes: mapList(lanes, readLaneName),
  }).suffix as string;
}

export function resolveRemoteWindowRouteLabel(resolvedPath: string | null | undefined): string | null {
  const res = evalOverlayHelpers({ op: 'route-label', resolvedPath: resolvedPath ?? null });
  return (res.label as string | null | undefined) ?? null;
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

function lockedMode(state: {
  readonly phase: string;
  readonly mode?: string;
}): string {
  return evalOverlayHelpers({
    op: 'locked-mode',
    phase: state.phase,
    mode: state.mode ?? null,
  }).mode as string;
}

export function isRemoteWindowLockedInFullscreen(state: Parameters<typeof lockedMode>[0]): boolean {
  return lockedMode(state) === 'locked-fullscreen';
}

export function isRemoteWindowLockedInFloating(state: Parameters<typeof lockedMode>[0]): boolean {
  return lockedMode(state) === 'locked-floating';
}

export function formatRemoteWindowQualityProfile(
  profile: { maxBitrateBps: number; maxFrameRateFps: number } | null,
): string {
  const res = evalOverlayHelpers({
    op: 'quality-profile',
    maxBitrateBps: profile?.maxBitrateBps ?? null,
    maxFrameRateFps: profile?.maxFrameRateFps ?? null,
  });
  return res.text as string;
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

function mapCompositeWindowRect(win: RemoteWindowCanvasLayoutV1['windows'][number]): ProjectedCompositeWindowRect {
  const { x, y, width, height } = win.canvasRectPx;
  return {
    windowId: win.windowId,
    offsetX: x,
    offsetY: y,
    width,
    height,
  };
}

function matchesCompositeFocusWindow(
  windowId: string,
  effectiveFocusedId: string | null,
  lockedTargets: readonly RemoteWindowStreamTargetManifest[],
): boolean {
  function isTargetMatch(t: RemoteWindowStreamTargetManifest): boolean {
    return t.streamTargetId === windowId && t.videoTarget.windowId === effectiveFocusedId;
  }
  return Boolean(effectiveFocusedId)
    && (
      windowId === effectiveFocusedId
      || windowId.endsWith(`:${effectiveFocusedId}`)
      || Boolean(findFirstInList(lockedTargets, isTargetMatch))
    );
}

function findFocusedCompositeSlot(
  windows: readonly ProjectedCompositeWindowRect[],
  effectiveFocusedId: string | null,
  lockedTargets: readonly RemoteWindowStreamTargetManifest[],
): ProjectedCompositeWindowRect | null {
  function isSlotMatch(w: ProjectedCompositeWindowRect): boolean {
    return matchesCompositeFocusWindow(w.windowId, effectiveFocusedId, lockedTargets);
  }
  return findFirstInList(windows, isSlotMatch) ?? windows[0] ?? null;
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
  const compositeLayout: ProjectedCompositeLayout | null = invokeChoice(
    Boolean(state.phase === 'targetLocked' && canvasLayout),
    function buildLayout() {
      const layout = canvasLayout!;
      return {
        windows: mapList(layout.windows, mapCompositeWindowRect),
        canvasWidth: layout.canvasSize.width,
        canvasHeight: layout.canvasSize.height,
        atlasBoundsKnown: layout.atlasBoundsKnown,
        layoutGeneration: layout.layoutGeneration,
      };
    },
    function noLayout() { return null; },
  );
  const lockedState = choose(state.phase === 'targetLocked', state, null) as Extract<RemoteWindowOverlayState, { phase: 'targetLocked' }> | null;
  const effectiveFocusedId = focusedWindowId ?? (lockedState?.target.streamTargetId ?? null);
  const lockedTargets = lockedState?.targets ?? [];
  const focusedWindowSlot = invokeChoice(
    Boolean(compositeLayout),
    function findSlot() {
      return findFocusedCompositeSlot(compositeLayout!.windows, effectiveFocusedId, lockedTargets);
    },
    function noSlot() { return null; },
  );
  return { compositeLayout, effectiveFocusedId, focusedWindowSlot };
}

export { REMOTE_WINDOW_STAGE_LABELS, REMOTE_WINDOW_LOCKED_MODE_POLICY_TABLE };
