// @policy-table
/**
 * Pure declarative tables and operators for controlling an Android Host
 * (`platform=android`, `videoTarget.kind === 'android-display'`) across
 * Android and macOS controllers. Zero I/O, zero discrete policy branching.
 */

import type {
  RemoteWindowAndroidAction,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
} from '../connection/remote-window-protocol';

export type AndroidHostQuickActionGroup = 'nav' | 'system' | 'device';

export interface AndroidHostQuickActionDescriptor {
  readonly action: RemoteWindowAndroidAction;
  readonly label: string;
  readonly shortLabel: string;
  readonly group: AndroidHostQuickActionGroup;
}

export type RemoteWindowPointerInputEvent = Extract<
  RemoteWindowInputEventPayload['event'],
  { kind: 'pointer' }
>;

export type AndroidRemoteTargetCandidate = {
  readonly videoTarget?: {
    readonly kind?: string;
    readonly windowBoundsTopLeftPx?: {
      readonly width?: number;
      readonly height?: number;
    };
  };
  readonly capture?: {
    readonly coordinateSpace?: string;
  };
  readonly sourcePixelWidth?: number;
  readonly sourcePixelHeight?: number;
  readonly displayRotationDeg?: 0 | 90 | 180 | 270;
};

export interface VirtualPinchParams {
  readonly centerNormX: number;
  readonly centerNormY: number;
  readonly startSpread: number;
  readonly endSpread: number;
  readonly steps?: number;
  readonly basePointerId?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

export interface DragSwipeParams {
  readonly startNormX: number;
  readonly startNormY: number;
  readonly endNormX: number;
  readonly endNormY: number;
  readonly steps?: number;
  readonly pointerId?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

export const ANDROID_HOST_QUICK_ACTIONS: readonly AndroidHostQuickActionDescriptor[] = Object.freeze([
  Object.freeze({ action: 'back', label: '返回', shortLabel: '返回', group: 'nav' }),
  Object.freeze({ action: 'home', label: '主页', shortLabel: '主页', group: 'nav' }),
  Object.freeze({ action: 'recents', label: '多任务', shortLabel: '多任务', group: 'nav' }),
  Object.freeze({ action: 'notifications', label: '通知栏', shortLabel: '通知', group: 'system' }),
  Object.freeze({ action: 'quick-settings', label: '快捷设置', shortLabel: '快捷', group: 'system' }),
  Object.freeze({ action: 'lock', label: '锁屏', shortLabel: '锁屏', group: 'device' }),
  Object.freeze({ action: 'wake', label: '唤醒', shortLabel: '唤醒', group: 'device' }),
  Object.freeze({ action: 'power', label: '电源', shortLabel: '电源', group: 'device' }),
  Object.freeze({ action: 'volume-up', label: '音量+', shortLabel: '音量+', group: 'device' }),
  Object.freeze({ action: 'volume-down', label: '音量-', shortLabel: '音量-', group: 'device' }),
  Object.freeze({ action: 'rotate', label: '旋转', shortLabel: '旋转', group: 'device' }),
]);

export interface AndroidFullscreenNavActionDescriptor {
  readonly action: 'back' | 'home' | 'recents';
  readonly label: string;
  readonly symbol: string;
}

export const ANDROID_FULLSCREEN_THREE_BUTTON_ACTIONS: readonly AndroidFullscreenNavActionDescriptor[] = Object.freeze([
  Object.freeze({ action: 'back', label: '返回', symbol: '◁' }),
  Object.freeze({ action: 'home', label: '主页', symbol: '○' }),
  Object.freeze({ action: 'recents', label: '多任务', symbol: '□' }),
]);

export type AndroidFullscreenChromeMode = 'immersive-three-button' | 'standard-quickbar' | 'none';

export interface AndroidFullscreenChromeModeRow {
  readonly isAndroidTarget: boolean;
  readonly pipActive: boolean | null;
  readonly immersiveFullscreen: boolean | null;
  readonly chromeMode: AndroidFullscreenChromeMode;
}

// @table:decisions id=android_host_controls.android_fullscreen_chrome_mode_table module=android_host_controls object=WorkspaceLayout
export const ANDROID_FULLSCREEN_CHROME_MODE_TABLE: readonly AndroidFullscreenChromeModeRow[] = Object.freeze([
  { isAndroidTarget: false, pipActive: null, immersiveFullscreen: null, chromeMode: 'none' },
  { isAndroidTarget: true, pipActive: true, immersiveFullscreen: null, chromeMode: 'none' },
  { isAndroidTarget: true, pipActive: false, immersiveFullscreen: true, chromeMode: 'immersive-three-button' },
  { isAndroidTarget: true, pipActive: false, immersiveFullscreen: false, chromeMode: 'standard-quickbar' },
]);

/**
 * Resolves which Android host control chrome should be rendered for the current surface state.
 */
export function resolveAndroidFullscreenChromeMode(
  input: {
    readonly isAndroidTarget: boolean;
    readonly immersiveFullscreen: boolean;
    readonly pipActive: boolean;
  },
  table: readonly AndroidFullscreenChromeModeRow[] = ANDROID_FULLSCREEN_CHROME_MODE_TABLE,
): AndroidFullscreenChromeMode {
  const matched = table.find((row) =>
    row.isAndroidTarget === input.isAndroidTarget
    && (row.pipActive === null || row.pipActive === input.pipActive)
    && (row.immersiveFullscreen === null || row.immersiveFullscreen === input.immersiveFullscreen),
  );
  return matched?.chromeMode ?? 'none';
}

const ANDROID_VIDEO_TARGET_KIND_TABLE: Readonly<Record<string, boolean>> = Object.freeze({
  'android-display': true,
});

const ANDROID_COORDINATE_SPACE_TABLE: Readonly<Record<string, boolean>> = Object.freeze({
  'android-display-px': true,
});

const ROTATION_SWAP_AXES_TABLE: Readonly<Record<number, boolean>> = Object.freeze({
  0: false,
  90: true,
  180: false,
  270: true,
});

const DEFAULT_ANDROID_ASPECT_RATIO = 9 / 16;
export const DEFAULT_TOUCH_FLOATING_ASPECT_RATIO = 9 / 19.5;
export const DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO = 16 / 10;

const TOUCH_CAPABILITY_TABLE: Readonly<Record<string, boolean>> = Object.freeze({
  'android-host': true,
});

export type TouchStreamLaunchMode = 'floating-window' | 'tab';

export interface TouchStreamLaunchPolicy {
  readonly showFloatingOption: boolean;
  readonly recommendedLaunchMode: TouchStreamLaunchMode;
  readonly defaultAspectRatio: number;
}

export interface TouchStreamLaunchPolicyRow extends TouchStreamLaunchPolicy {
  readonly isTouchTarget: boolean;
}

// @table:decisions id=android_host_controls.touch_stream_launch_policy_table module=android_host_controls object=InputQueue
export const TOUCH_STREAM_LAUNCH_POLICY_TABLE: readonly TouchStreamLaunchPolicyRow[] = Object.freeze([
  {
    isTouchTarget: true,
    showFloatingOption: true,
    recommendedLaunchMode: 'floating-window',
    defaultAspectRatio: DEFAULT_TOUCH_FLOATING_ASPECT_RATIO,
  },
  {
    isTouchTarget: false,
    showFloatingOption: false,
    recommendedLaunchMode: 'tab',
    defaultAspectRatio: DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO,
  },
]);

function clampUnit(value: number): number {
  const safe = Number.isFinite(value) ? value : 0;
  return Math.min(1, Math.max(0, safe));
}

function normalizeStepCount(steps: number | undefined, fallback: number): number {
  const raw = typeof steps === 'number' && Number.isFinite(steps) ? Math.round(steps) : fallback;
  return Math.max(1, raw);
}

function positiveFinite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function toPointerEvent(
  phase: 'down' | 'move' | 'up',
  pointerId: number,
  normalizedX: number,
  normalizedY: number,
  viewportWidth: number,
  viewportHeight: number,
): RemoteWindowPointerInputEvent {
  const nx = clampUnit(normalizedX);
  const ny = clampUnit(normalizedY);
  const active = phase !== 'up';
  return {
    kind: 'pointer',
    phase,
    pointerId,
    button: active ? 'left' : 'none',
    buttons: active ? 1 : 0,
    x: nx * viewportWidth,
    y: ny * viewportHeight,
    normalizedX: nx,
    normalizedY: ny,
  };
}

/**
 * Returns true when the stream target represents an Android display host.
 */
export function isAndroidRemoteTarget(
  target: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  const videoKind = target?.videoTarget?.kind ?? '';
  const coordSpace = target?.capture?.coordinateSpace ?? '';
  return Boolean(ANDROID_VIDEO_TARGET_KIND_TABLE[videoKind] || ANDROID_COORDINATE_SPACE_TABLE[coordSpace]);
}

/**
 * Returns true when the host capabilities or target manifest denote a touch-screen device.
 */
export function isTouchScreenHostOrTarget(input: {
  readonly hostCapabilities?: readonly string[] | null;
  readonly target?: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null;
}): boolean {
  const hasTouchCap = Boolean(
    input.hostCapabilities?.some((cap) => Boolean(TOUCH_CAPABILITY_TABLE[cap.trim().toLowerCase()])),
  );
  return hasTouchCap || isAndroidRemoteTarget(input.target);
}

/**
 * Resolves declarative launch options for touch-screen vs standard desktop stream targets.
 */
export function resolveTouchStreamLaunchPolicy(
  isTouchTarget: boolean,
  table: readonly TouchStreamLaunchPolicyRow[] = TOUCH_STREAM_LAUNCH_POLICY_TABLE,
): TouchStreamLaunchPolicy {
  const row = table.find((entry) => entry.isTouchTarget === isTouchTarget) ?? table[table.length - 1]!;
  return {
    showFloatingOption: row.showFloatingOption,
    recommendedLaunchMode: row.recommendedLaunchMode,
    defaultAspectRatio: row.defaultAspectRatio,
  };
}

/**
 * Resolves display aspect ratio (`width / height`), swapping axes for 90/270 deg rotations.
 */
export function resolveAndroidStageAspectRatio(
  target: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null | undefined,
): number {
  const srcW = positiveFinite(target?.sourcePixelWidth);
  const srcH = positiveFinite(target?.sourcePixelHeight);
  const boundW = positiveFinite(target?.videoTarget?.windowBoundsTopLeftPx?.width);
  const boundH = positiveFinite(target?.videoTarget?.windowBoundsTopLeftPx?.height);
  const useSource = srcW > 0 && srcH > 0;
  const rawW = useSource ? srcW : boundW;
  const rawH = useSource ? srcH : boundH;
  const hasDims = rawW > 0 && rawH > 0;
  const swapAxes = Boolean(ROTATION_SWAP_AXES_TABLE[target?.displayRotationDeg ?? 0]);
  const width = hasDims ? (swapAxes ? rawH : rawW) : (swapAxes ? 16 : 9);
  const height = hasDims ? (swapAxes ? rawW : rawH) : (swapAxes ? 9 : 16);
  return width / height || DEFAULT_ANDROID_ASPECT_RATIO;
}

/**
 * Builds a symmetric two-finger pinch gesture sequence clamped to `[0, 1]`.
 */
export function buildVirtualPinchPointerEvents(
  params: VirtualPinchParams,
): RemoteWindowPointerInputEvent[] {
  const steps = normalizeStepCount(params.steps, 6);
  const baseId = typeof params.basePointerId === 'number' && Number.isFinite(params.basePointerId)
    ? Math.trunc(params.basePointerId)
    : 10;
  const vpW = positiveFinite(params.viewportWidth) || 1;
  const vpH = positiveFinite(params.viewportHeight) || 1;
  const cx = clampUnit(params.centerNormX);
  const cy = clampUnit(params.centerNormY);
  const startHalf = Math.max(0, Number.isFinite(params.startSpread) ? params.startSpread : 0) / 2;
  const endHalf = Math.max(0, Number.isFinite(params.endSpread) ? params.endSpread : 0) / 2;

  const events: RemoteWindowPointerInputEvent[] = [];
  const pushPair = (phase: 'down' | 'move' | 'up', halfSpread: number) => {
    events.push(toPointerEvent(phase, baseId, cx - halfSpread, cy, vpW, vpH));
    events.push(toPointerEvent(phase, baseId + 1, cx + halfSpread, cy, vpW, vpH));
  };

  pushPair('down', startHalf);
  Array.from({ length: steps }, (_, index) => {
    const t = (index + 1) / steps;
    return startHalf + (endHalf - startHalf) * t;
  }).forEach((halfSpread) => pushPair('move', halfSpread));
  pushPair('up', endHalf);

  return events;
}

/**
 * Builds a single-finger normalized drag/swipe gesture sequence clamped to `[0, 1]`.
 */
export function buildDragSwipePointerEvents(
  params: DragSwipeParams,
): RemoteWindowPointerInputEvent[] {
  const steps = normalizeStepCount(params.steps, 6);
  const pointerId = typeof params.pointerId === 'number' && Number.isFinite(params.pointerId)
    ? Math.trunc(params.pointerId)
    : 1;
  const vpW = positiveFinite(params.viewportWidth) || 1;
  const vpH = positiveFinite(params.viewportHeight) || 1;
  const sx = clampUnit(params.startNormX);
  const sy = clampUnit(params.startNormY);
  const ex = clampUnit(params.endNormX);
  const ey = clampUnit(params.endNormY);

  const events: RemoteWindowPointerInputEvent[] = [
    toPointerEvent('down', pointerId, sx, sy, vpW, vpH),
  ];
  Array.from({ length: steps }, (_, index) => (index + 1) / steps).forEach((t) => {
    events.push(toPointerEvent('move', pointerId, sx + (ex - sx) * t, sy + (ey - sy) * t, vpW, vpH));
  });
  events.push(toPointerEvent('up', pointerId, ex, ey, vpW, vpH));

  return events;
}
