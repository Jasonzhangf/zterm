// @policy-table
import type {
  RemoteWindowInputEventPayload,
  RemoteWindowStreamRect,
  RemoteWindowStreamTargetManifest,
} from './types';

export type RemoteWindowTouchActionSource =
  | 'overlay'
  | 'quickbar-sequence'
  | 'quickbar-draft'
  | 'ime-input'
  | 'ime-backspace'
  | 'ime-key'
  | 'debug-input';

export interface RemoteWindowTouchSurfaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RemoteWindowTouchSurfaceGeometry {
  surfaceRect: RemoteWindowTouchSurfaceRect;
  contentRect: RemoteWindowTouchSurfaceRect;
  sourceRect: RemoteWindowStreamRect;
  atlasNormCrop?: {
    readonly nx: number;
    readonly ny: number;
    readonly nw: number;
    readonly nh: number;
  } | null;
}

export interface RemoteWindowTouchPointerSample {
  pointerId: number;
  pointerType: 'mouse' | 'pen' | 'touch' | string;
  clientX: number;
  clientY: number;
  button: number;
  buttons: number;
  timeMs: number;
}

export interface RemoteWindowTouchSurfacePoint {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
}

export type RemoteWindowTouchPointerState =
  | { mode: 'idle' }
  | {
      mode: 'actionPending';
      pointerId: number;
      button: 'left' | 'middle' | 'right';
      startClientX: number;
      startClientY: number;
      lastClientX: number;
      lastClientY: number;
      startAtMs: number;
      suppressTap?: true;
    }
  | {
      mode: 'actionScroll';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      lastClientX: number;
      lastClientY: number;
      startAtMs: number;
      scrollGestureId?: string;
    }
  | {
      mode: 'actionLongPress';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startAtMs: number;
    }
  | {
      mode: 'actionDrag';
      pointerId: number;
      button: 'left' | 'middle' | 'right';
      startClientX: number;
      startClientY: number;
      lastClientX: number;
      lastClientY: number;
      startAtMs: number;
    }
  | {
      mode: 'twoFingerCandidate';
      firstPointerId: number;
      secondPointerId: number;
      firstStart: { clientX: number; clientY: number };
      secondStart: { clientX: number; clientY: number };
      startDistance: number;
      startMidX: number;
      startMidY: number;
      lastMidX: number;
      lastMidY: number;
      startedAtMs: number;
      moveCount: number;
      upgradedFromLocalPan?: true;
      committed: false;
    }
  | {
      mode: 'twoFingerScroll';
      firstPointerId: number;
      secondPointerId: number;
      firstStart: { clientX: number; clientY: number };
      secondStart: { clientX: number; clientY: number };
      startDistance: number;
      startMidX: number;
      startMidY: number;
      lastMidX: number;
      lastMidY: number;
      startedAtMs: number;
      scrollGestureId?: string;
      committed: true;
    }
  | {
      mode: 'twoFingerPan';
      firstPointerId: number;
      secondPointerId: number;
      firstStart: { clientX: number; clientY: number };
      secondStart: { clientX: number; clientY: number };
      startDistance: number;
      startMidX: number;
      startMidY: number;
      lastMidX: number;
      lastMidY: number;
      startedAtMs: number;
      committed: true;
    }
  | {
      mode: 'pinch';
      firstPointerId: number;
      secondPointerId: number;
      firstStart: { clientX: number; clientY: number };
      secondStart: { clientX: number; clientY: number };
      startDistance: number;
      startMidX: number;
      startMidY: number;
      startedAtMs: number;
      lastMidX: number;
      lastMidY: number;
      lastScaleRatio: number;
      committed: true;
    }
  | {
      mode: 'localPan';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startAtMs: number;
      lastClientX: number;
      lastClientY: number;
      moved: boolean;
    };

export type RemoteWindowTouchLocalEffect =
  | {
      kind: 'none';
    }
  | {
      kind: 'local-pan-start';
      pointerId: number;
      clientX: number;
      clientY: number;
    }
  | {
      kind: 'local-pan-move';
      pointerId: number;
      deltaX: number;
      deltaY: number;
      moved: boolean;
    }
  | {
      kind: 'local-pan-end';
      pointerId: number;
      moved: boolean;
    }
  | {
      kind: 'two-finger-scroll-start';
      pointerId: number;
    }
  | {
      kind: 'two-finger-scroll-move';
      pointerId: number;
      deltaX: number;
      deltaY: number;
      commit: boolean;
    }
  | {
      kind: 'two-finger-scroll-end';
      pointerId: number;
      deltaX: number;
      deltaY: number;
    }
  | {
      kind: 'pinch-start';
      pointerId: number;
    }
  | {
      kind: 'pinch-move';
      pointerId: number;
      scaleRatio: number;
      anchorClientX: number;
      anchorClientY: number;
      commit: boolean;
    }
  | {
      kind: 'pinch-end';
      pointerId: number;
      scaleRatio: number;
    };

export interface RemoteWindowTouchPairPointerSample {
  pointerId: number;
  pointerType: 'mouse' | 'pen' | 'touch' | string;
  clientX: number;
  clientY: number;
  timeMs: number;
}

export interface RemoteWindowTouchPairPointerState {
  first: RemoteWindowTouchPairPointerSample;
  second: RemoteWindowTouchPairPointerSample;
}

export interface RemoteWindowTouchPairRuntimeOptions {
  state: RemoteWindowTouchPointerState;
  pair: RemoteWindowTouchPairPointerState;
  geometry: RemoteWindowTouchSurfaceGeometry;
  timeMs: number;
  scrollFraction?: number;
  invertGestureDirection?: boolean;
  pinchEnabled: boolean;
  scrollEnabled: boolean;
  panEnabled?: boolean;
}

export interface RemoteWindowTouchPairRuntimeResult {
  nextState: RemoteWindowTouchPointerState;
  remoteEvents: Array<RemoteWindowInputEventPayload['event']>;
  localEffect: RemoteWindowTouchLocalEffect;
  consumed: boolean;
}

export interface RemoteWindowTouchPointerRuntimeResult {
  nextState: RemoteWindowTouchPointerState;
  remoteEvents: Array<RemoteWindowInputEventPayload['event']>;
  localEffect: RemoteWindowTouchLocalEffect;
  consumed: boolean;
}

export const REMOTE_WINDOW_TOUCH_DRAG_THRESHOLD_PX = 8;
export const REMOTE_WINDOW_LOCAL_PAN_TAP_THRESHOLD_PX = 8;
export const REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS = 250;
export const REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX = 4;
export const REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION = 0.25;
export const REMOTE_WINDOW_TOUCH_SCROLL_MIN_FRACTION = 0.125;
export const REMOTE_WINDOW_TOUCH_SCROLL_MAX_FRACTION = 1;
export const REMOTE_WINDOW_TWO_FINGER_OBSERVE_MS = 120;
export const REMOTE_WINDOW_TWO_FINGER_OBSERVE_MOVES = 1;
export const REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO = 0.08;
// 共模（中点位移）与差模（指间距变化）在同一手势窗口内比较。Direct Touch
// 契约规定 anti-parallel distance change 一律归 pinch，因此平局判给 pinch；
// 收紧成严格占优会把“反向张指 + 同向下滑”的平局手势退回 remote scroll。
export const REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_DIFFERENTIAL_TO_COMMON_RATIO = 1;
export const REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX = 8;
export const REMOTE_WINDOW_LONG_PRESS_MS = 350;

export interface RemoteWindowTouchGestureTuning {
  fraction?: number;
  inverted?: boolean;
}

export interface RemoteWindowTouchInputAction {
  source: RemoteWindowTouchActionSource;
  sessionId: string | null;
  streamId: string | null;
  target: RemoteWindowStreamTargetManifest | null;
  layoutGeneration?: number;
  event: RemoteWindowInputEventPayload['event'];
}

export interface RemoteWindowTouchInputDebugEvent {
  source: RemoteWindowTouchActionSource;
  sent: boolean;
  sessionId: string | null;
  streamId: string | null;
  targetId: string | null;
  targetTitle: string | null;
  surfaceId?: string;
  webViewId?: string;
  event: RemoteWindowInputEventPayload['event'];
}

export interface RemoteWindowTouchInputDispatchResult {
  sent: boolean;
  reason?: 'missing-context' | 'unsupported-target' | 'missing-dispatcher';
}


const SUPPORTED_INTERACTIVE_TARGET_KINDS: Readonly<Record<string, boolean>> = Object.freeze({
  'app-window': true,
  'android-display': true,
});

export function isRemoteWindowInputSupportedTarget(target: RemoteWindowStreamTargetManifest) {
  return target.streamMode === 'interactive'
    && Boolean(SUPPORTED_INTERACTIVE_TARGET_KINDS[target.videoTarget.kind])
    && target.inputTarget.kind === target.videoTarget.kind
    && target.inputRoute === 'os-event'
    && target.focusPolicy === 'bring-to-focus';
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function resolveRemoteWindowTouchScrollFractionRuntime(fraction?: number) {
return (typeof fraction !== 'number' || !Number.isFinite(fraction)) ? (() => {
    return REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION;
  })() : (() => {
return clampNumber(
    fraction,
    REMOTE_WINDOW_TOUCH_SCROLL_MIN_FRACTION,
    REMOTE_WINDOW_TOUCH_SCROLL_MAX_FRACTION,
  );
})();
}

export function resolveRemoteWindowTouchScrollDeltaRuntime(
  sourceDelta: number,
  visibleSizePx: number,
  tuning: RemoteWindowTouchGestureTuning = {},
) {
return (!Number.isFinite(sourceDelta)
    || sourceDelta === 0
    || !Number.isFinite(visibleSizePx)
    || visibleSizePx <= 0) ? (() => {
    return 0;
  })() : (() => {
const direction = tuning.inverted ? -1 : 1;
return Math.sign(sourceDelta)
    * visibleSizePx
    * resolveRemoteWindowTouchScrollFractionRuntime(tuning.fraction)
    * direction;
})();
}

export function resolveRemoteWindowTouchWheelDeltaRuntime(
  sourceDelta: number,
  surfaceSizePx: number,
  visibleSizePx: number,
  tuning: RemoteWindowTouchGestureTuning = {},
) {
return (!Number.isFinite(sourceDelta)
    || sourceDelta === 0
    || !Number.isFinite(surfaceSizePx)
    || surfaceSizePx <= 0
    || !Number.isFinite(visibleSizePx)
    || visibleSizePx <= 0) ? (() => {
    return 0;
  })() : (() => {
const direction = tuning.inverted ? -1 : 1;
const maxDelta = visibleSizePx * resolveRemoteWindowTouchScrollFractionRuntime(tuning.fraction);
const proportionalDelta = (sourceDelta / surfaceSizePx) * visibleSizePx * direction;
return clampNumber(proportionalDelta, -maxDelta, maxDelta);
})();
}

export function emptyResult(
  nextState: RemoteWindowTouchPointerState,
  consumed = false,
): RemoteWindowTouchPointerRuntimeResult {
  return {
    nextState,
    remoteEvents: [],
    localEffect: { kind: 'none' },
    consumed,
  };
}

export function withRemoteEvents(
  nextState: RemoteWindowTouchPointerState,
  remoteEvents: Array<RemoteWindowInputEventPayload['event']>,
): RemoteWindowTouchPointerRuntimeResult {
  return {
    nextState,
    remoteEvents,
    localEffect: { kind: 'none' },
    consumed: true,
  };
}

export function withLocalEffect(
  nextState: RemoteWindowTouchPointerState,
  localEffect: RemoteWindowTouchLocalEffect,
): RemoteWindowTouchPointerRuntimeResult {
  return {
    nextState,
    remoteEvents: [],
    localEffect,
    consumed: true,
  };
}

export function mapMouseButton(button: number): 'left' | 'middle' | 'right' | 'none' {
return (button === 0) ? (() => {
    return 'left' as const;
  })() : (button === 1) ? (() => {
    return 'middle' as const;
  })() : (button === 2) ? (() => {
    return 'right' as const;
  })() : (() => {
return 'none' as const;
})();
}

export function createRemoteWindowTouchPointerState(): RemoteWindowTouchPointerState {
  return { mode: 'idle' };
}

export function resolveRemoteWindowTouchSurfacePointRuntime(
  geometry: RemoteWindowTouchSurfaceGeometry,
  clientX: number,
  clientY: number,
): RemoteWindowTouchSurfacePoint | null {
const { surfaceRect, contentRect, sourceRect } = geometry;
return (!Number.isFinite(surfaceRect.left)
    || !Number.isFinite(surfaceRect.top)
    || !Number.isFinite(surfaceRect.width)
    || !Number.isFinite(surfaceRect.height)
    || !Number.isFinite(contentRect.left)
    || !Number.isFinite(contentRect.top)
    || !Number.isFinite(contentRect.width)
    || !Number.isFinite(contentRect.height)
    || !Number.isFinite(sourceRect.x)
    || !Number.isFinite(sourceRect.y)
    || !Number.isFinite(sourceRect.width)
    || !Number.isFinite(sourceRect.height)
    || surfaceRect.width <= 0
    || surfaceRect.height <= 0
    || contentRect.width <= 0
    || contentRect.height <= 0
    || sourceRect.width <= 0
    || sourceRect.height <= 0) ? (() => {
    return null;
  })() : (() => {
const localNormX = (clientX - surfaceRect.left - contentRect.left) / Math.max(1, contentRect.width);
const localNormY = (clientY - surfaceRect.top - contentRect.top) / Math.max(1, contentRect.height);
return (localNormX < 0 || localNormX > 1 || localNormY < 0 || localNormY > 1) ? (() => {
    return null;
  })() : (() => {
const crop = geometry.atlasNormCrop;
const normalizedX = crop ? Math.max(0, Math.min(1, crop.nx + localNormX * crop.nw)) : localNormX;
const normalizedY = crop ? Math.max(0, Math.min(1, crop.ny + localNormY * crop.nh)) : localNormY;
return {
    x: sourceRect.x + localNormX * sourceRect.width,
    y: sourceRect.y + localNormY * sourceRect.height,
    normalizedX,
    normalizedY,
  };
})();
})();
}


export type RemoteWindowTouchMode = RemoteWindowTouchPointerState['mode'];

export interface RemoteWindowTouchModeTraits {
  readonly isMultiFingerPair: boolean;
  readonly isPanLike: boolean;
}

export const TOUCH_GESTURE_MODE_TRAITS_TABLE: Readonly<Record<string, RemoteWindowTouchModeTraits>> = {
  idle: { isMultiFingerPair: false, isPanLike: false },
  actionPending: { isMultiFingerPair: false, isPanLike: false },
  actionScroll: { isMultiFingerPair: false, isPanLike: false },
  actionLongPress: { isMultiFingerPair: false, isPanLike: false },
  actionDrag: { isMultiFingerPair: false, isPanLike: false },
  localPan: { isMultiFingerPair: false, isPanLike: true },
  pan: { isMultiFingerPair: false, isPanLike: true },
  twoFingerCandidate: { isMultiFingerPair: true, isPanLike: false },
  twoFingerScroll: { isMultiFingerPair: true, isPanLike: false },
  twoFingerPan: { isMultiFingerPair: true, isPanLike: true },
  pinch: { isMultiFingerPair: true, isPanLike: false },
};

export function isMultiFingerPairGestureState(
  state: RemoteWindowTouchPointerState,
): state is Extract<
  RemoteWindowTouchPointerState,
  { mode: 'twoFingerCandidate' | 'twoFingerScroll' | 'twoFingerPan' | 'pinch' }
> {
  return Boolean(TOUCH_GESTURE_MODE_TRAITS_TABLE[state.mode]?.isMultiFingerPair);
}

export function isPanLikeTouchMode(mode: string | null | undefined): boolean {
return (!mode) ? (() => { return false; })() : (() => {
return Boolean(TOUCH_GESTURE_MODE_TRAITS_TABLE[mode]?.isPanLike);
})();
}
