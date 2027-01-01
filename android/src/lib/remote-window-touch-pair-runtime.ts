// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import {
  REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
  createRemoteWindowTouchPointerState,
  resolveRemoteWindowTouchSurfacePointRuntime,
  resolveRemoteWindowTouchWheelDeltaRuntime,
  type RemoteWindowTouchLocalEffect,
  type RemoteWindowTouchPairPointerSample,
  type RemoteWindowTouchPairPointerState,
  type RemoteWindowTouchPairRuntimeOptions,
  type RemoteWindowTouchPairRuntimeResult,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from './remote-window-touch-action-types';
import { REMOTE_WINDOW_TWO_FINGER_TAP_RIGHT_CLICK_TABLE } from './remote-window-touch-pair-runtime.tables.generated';
import type { RemoteWindowInputEventPayload } from './types';

const evalTouchGestures = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'rw_touch_gestures_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

export const REMOTE_WINDOW_TWO_FINGER_TAP_MAX_MS = 380;
export const REMOTE_WINDOW_TWO_FINGER_TAP_MAX_DRIFT_PX = 14;
export const REMOTE_WINDOW_TWO_FINGER_TAP_MAX_SCALE_DELTA = 0.08;

export type RemoteWindowTwoFingerTapAction = 'emit-right-click' | 'none';

export interface RemoteWindowTwoFingerTapRow {
  readonly isCandidateMode: boolean;
  readonly upgradedFromLocalPan: boolean | undefined;
  readonly rightClickEnabled: boolean | undefined;
  readonly withinDuration: boolean | undefined;
  readonly withinDrift: boolean | undefined;
  readonly action: RemoteWindowTwoFingerTapAction;
}

export function decideRemoteWindowTwoFingerTapAction(facts: {
  readonly isCandidateMode: boolean;
  readonly upgradedFromLocalPan: boolean;
  readonly rightClickEnabled: boolean;
  readonly withinDuration: boolean;
  readonly withinDrift: boolean;
}): RemoteWindowTwoFingerTapAction {
  return evalTouchGestures({
    op: 'two-finger-tap',
    isCandidateMode: facts.isCandidateMode,
    upgradedFromLocalPan: facts.upgradedFromLocalPan,
    rightClickEnabled: facts.rightClickEnabled,
    withinDuration: facts.withinDuration,
    withinDrift: facts.withinDrift,
  }).action as RemoteWindowTwoFingerTapAction;
}

export function resolveRemoteWindowPairPointerGeometry(options: {
  geometry: RemoteWindowTouchSurfaceGeometry;
  clientX: number;
  clientY: number;
}) {
  return resolveRemoteWindowTouchSurfacePointRuntime(
    options.geometry,
    options.clientX,
    options.clientY,
  ) ?? null;
}

export function resolveRemoteWindowPairScrollDeltaRuntime(options: {
  rawDeltaX: number;
  rawDeltaY: number;
  surfaceRect: { width: number; height: number };
  sourceRect: { width: number; height: number };
  scrollFraction: number;
  inverted: boolean;
}) {
  const { rawDeltaX, rawDeltaY, surfaceRect, sourceRect } = options;
  const tuning = {
    fraction: options.scrollFraction,
    inverted: options.inverted,
  };
  const deltaX = resolveRemoteWindowTouchWheelDeltaRuntime(
    rawDeltaX,
    surfaceRect.width,
    sourceRect.width,
    tuning,
  );
  const deltaY = resolveRemoteWindowTouchWheelDeltaRuntime(
    rawDeltaY,
    surfaceRect.height,
    sourceRect.height,
    tuning,
  );
  return { deltaX, deltaY };
}

type WirePairMode =
  | 'idle'
  | 'action-pending'
  | 'local-pan'
  | 'two-finger-candidate'
  | 'two-finger-scroll'
  | 'two-finger-pan'
  | 'pinch';

type WirePairEffect =
  | 'none'
  | 'local-pan-start'
  | 'local-pan-move'
  | 'local-pan-end'
  | 'two-finger-scroll-start'
  | 'two-finger-scroll-move'
  | 'two-finger-scroll-end'
  | 'pinch-move'
  | 'pinch-end';

interface WirePairState {
  mode: WirePairMode;
  firstPointerId: number;
  secondPointerId: number;
  firstStartX: number;
  firstStartY: number;
  secondStartX: number;
  secondStartY: number;
  startDistance: number;
  startMidX: number;
  startMidY: number;
  lastMidX: number;
  lastMidY: number;
  lastScaleRatio: number;
  startedAtMs: number;
  moveCount: number;
  upgradedFromLocalPan: boolean;
  committed: boolean;
}

interface WireMoveOut {
  nextState: WirePairState;
  consumed: boolean;
  effectKind: WirePairEffect;
  effectPointerId: number;
  deltaX: number;
  deltaY: number;
  scaleRatio: number;
  anchorX: number;
  anchorY: number;
  commit: boolean;
  scrollPhase: 'none' | 'start' | 'update';
  scrollMidX: number;
  scrollMidY: number;
}

interface WireUpOut {
  nextState: WirePairState;
  consumed: boolean;
  effectKind: WirePairEffect;
  effectPointerId: number;
  scaleRatio: number;
  emitRightClick: boolean;
  tapMidX: number;
  tapMidY: number;
}

function toWireSample(sample: RemoteWindowTouchPairPointerSample) {
  return {
    pointerId: sample.pointerId,
    isTouch: sample.pointerType === 'touch',
    x: sample.clientX,
    y: sample.clientY,
  };
}

function scrollGestureIdFor(firstPointerId: number, startedAtMs: number): string {
  return `scroll-${firstPointerId}-${startedAtMs}`;
}

function encodePairState(state: RemoteWindowTouchPointerState): WirePairState {
  const base: WirePairState = {
    mode: 'idle',
    firstPointerId: 0,
    secondPointerId: 0,
    firstStartX: 0,
    firstStartY: 0,
    secondStartX: 0,
    secondStartY: 0,
    startDistance: 1,
    startMidX: 0,
    startMidY: 0,
    lastMidX: 0,
    lastMidY: 0,
    lastScaleRatio: 1,
    startedAtMs: 0,
    moveCount: 0,
    upgradedFromLocalPan: false,
    committed: false,
  };
  const encoders: Record<string, { (): WirePairState }> = {
    twoFingerCandidate: function encCand() {
      const s = state as Extract<RemoteWindowTouchPointerState, { mode: 'twoFingerCandidate' }>;
      return {
        ...base,
        mode: 'two-finger-candidate',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStartX: s.firstStart.clientX,
        firstStartY: s.firstStart.clientY,
        secondStartX: s.secondStart.clientX,
        secondStartY: s.secondStart.clientY,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        moveCount: s.moveCount,
        upgradedFromLocalPan: Boolean(s.upgradedFromLocalPan),
        committed: s.committed,
      };
    },
    twoFingerScroll: function encScroll() {
      const s = state as Extract<RemoteWindowTouchPointerState, { mode: 'twoFingerScroll' }>;
      return {
        ...base,
        mode: 'two-finger-scroll',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStartX: s.firstStart.clientX,
        firstStartY: s.firstStart.clientY,
        secondStartX: s.secondStart.clientX,
        secondStartY: s.secondStart.clientY,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        committed: s.committed,
      };
    },
    twoFingerPan: function encPan() {
      const s = state as Extract<RemoteWindowTouchPointerState, { mode: 'twoFingerPan' }>;
      return {
        ...base,
        mode: 'two-finger-pan',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStartX: s.firstStart.clientX,
        firstStartY: s.firstStart.clientY,
        secondStartX: s.secondStart.clientX,
        secondStartY: s.secondStart.clientY,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        committed: s.committed,
      };
    },
    pinch: function encPinch() {
      const s = state as Extract<RemoteWindowTouchPointerState, { mode: 'pinch' }>;
      return {
        ...base,
        mode: 'pinch',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStartX: s.firstStart.clientX,
        firstStartY: s.firstStart.clientY,
        secondStartX: s.secondStart.clientX,
        secondStartY: s.secondStart.clientY,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        lastScaleRatio: s.lastScaleRatio,
        startedAtMs: s.startedAtMs,
        committed: s.committed,
      };
    },
  };
  const fn = encoders[state.mode];
  return callBool(Boolean(fn), function run() { return fn!(); }, function fallback() { return base; });
}

function decodePairState(s: WirePairState): RemoteWindowTouchPointerState {
  const firstStart = { clientX: s.firstStartX, clientY: s.firstStartY };
  const secondStart = { clientX: s.secondStartX, clientY: s.secondStartY };
  const decoders: Record<WirePairMode, { (): RemoteWindowTouchPointerState }> = {
    idle: function decIdle() { return createRemoteWindowTouchPointerState(); },
    'local-pan': function decLocalPan() {
      return {
        mode: 'localPan',
        pointerId: s.firstPointerId,
        startClientX: s.firstStartX,
        startClientY: s.firstStartY,
        startAtMs: s.startedAtMs,
        lastClientX: s.lastMidX,
        lastClientY: s.lastMidY,
        moved: true,
      };
    },
    'action-pending': function decPending() {
      return {
        mode: 'actionPending',
        pointerId: s.firstPointerId,
        button: 'left',
        startClientX: s.firstStartX,
        startClientY: s.firstStartY,
        lastClientX: s.lastMidX,
        lastClientY: s.lastMidY,
        startAtMs: s.startedAtMs,
        suppressTap: true,
      };
    },
    'two-finger-candidate': function decCand() {
      const upgradedPatch = pickBool<Record<string, unknown>>(
        s.upgradedFromLocalPan,
        { upgradedFromLocalPan: true as const },
        {},
      );
      return {
        mode: 'twoFingerCandidate',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStart,
        secondStart,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        moveCount: s.moveCount,
        ...upgradedPatch,
        committed: false as const,
      };
    },
    'two-finger-scroll': function decScroll() {
      return {
        mode: 'twoFingerScroll',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStart,
        secondStart,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        scrollGestureId: scrollGestureIdFor(s.firstPointerId, s.startedAtMs),
        committed: true as const,
      };
    },
    'two-finger-pan': function decPan() {
      return {
        mode: 'twoFingerPan',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStart,
        secondStart,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        startedAtMs: s.startedAtMs,
        committed: true as const,
      };
    },
    pinch: function decPinch() {
      return {
        mode: 'pinch',
        firstPointerId: s.firstPointerId,
        secondPointerId: s.secondPointerId,
        firstStart,
        secondStart,
        startDistance: s.startDistance,
        startMidX: s.startMidX,
        startMidY: s.startMidY,
        startedAtMs: s.startedAtMs,
        lastMidX: s.lastMidX,
        lastMidY: s.lastMidY,
        lastScaleRatio: s.lastScaleRatio,
        committed: true as const,
      };
    },
  };
  return decoders[s.mode]();
}

function decodeLocalEffect(
  kind: WirePairEffect,
  pointerId: number,
  deltaX: number,
  deltaY: number,
  scaleRatio: number,
  anchorX: number,
  anchorY: number,
  commit: boolean,
): RemoteWindowTouchLocalEffect {
  const table: Record<WirePairEffect, { (): RemoteWindowTouchLocalEffect }> = {
    none: function onNone() { return { kind: 'none' }; },
    'local-pan-start': function onPanStart() { return { kind: 'local-pan-start', pointerId, clientX: anchorX, clientY: anchorY }; },
    'local-pan-move': function onPanMove() { return { kind: 'local-pan-move', pointerId, deltaX, deltaY, moved: true }; },
    'local-pan-end': function onPanEnd() { return { kind: 'local-pan-end', pointerId, moved: true }; },
    'two-finger-scroll-start': function onScrollStart() { return { kind: 'two-finger-scroll-start', pointerId }; },
    'two-finger-scroll-move': function onScrollMove() { return { kind: 'two-finger-scroll-move', pointerId, deltaX, deltaY, commit: false }; },
    'two-finger-scroll-end': function onScrollEnd() { return { kind: 'two-finger-scroll-end', pointerId, deltaX: 0, deltaY: 0 }; },
    'pinch-move': function onPinchMove() { return { kind: 'pinch-move', pointerId, scaleRatio, anchorClientX: anchorX, anchorClientY: anchorY, commit }; },
    'pinch-end': function onPinchEnd() { return { kind: 'pinch-end', pointerId, scaleRatio }; },
  };
  return table[kind]();
}

function buildScrollEvents(
  out: WireMoveOut,
  geometry: RemoteWindowTouchSurfaceGeometry,
): Array<RemoteWindowInputEventPayload['event']> {
  return callBool<Array<RemoteWindowInputEventPayload['event']>>(
    out.scrollPhase !== 'none' && (out.deltaX !== 0 || out.deltaY !== 0),
    function emitScroll() {
      const point = resolveRemoteWindowPairPointerGeometry({
        geometry,
        clientX: out.scrollMidX,
        clientY: out.scrollMidY,
      });
      return callBool<Array<RemoteWindowInputEventPayload['event']>>(
        Boolean(point),
        function withPoint() {
          const phase = out.scrollPhase as 'start' | 'update';
          return [{
            kind: 'scroll',
            phase,
            gestureId: scrollGestureIdFor(out.nextState.firstPointerId, out.nextState.startedAtMs),
            unit: 'pixel',
            deltaX: out.deltaX,
            deltaY: out.deltaY,
            x: point!.x,
            y: point!.y,
            normalizedX: point!.normalizedX,
            normalizedY: point!.normalizedY,
            moveCursor: false,
          }];
        },
        function noPoint() { return []; },
      );
    },
    function noScroll() { return []; },
  );
}

export function resolveRemoteWindowTouchPairPointerDownRuntime(options: {
  firstPointer: RemoteWindowTouchPairPointerSample;
  secondPointer: RemoteWindowTouchPairPointerSample;
  timeMs: number;
  pinchEnabled: boolean;
  scrollEnabled: boolean;
  skipObserve?: boolean;
}): RemoteWindowTouchPairRuntimeResult {
  const moveOut = evalTouchGestures({
    op: 'pair-down',
    first: toWireSample(options.firstPointer),
    second: toWireSample(options.secondPointer),
    timeMs: options.timeMs,
    pinchEnabled: options.pinchEnabled,
    scrollEnabled: options.scrollEnabled,
    skipObserve: Boolean(options.skipObserve),
  }).moveOut as WireMoveOut;
  return {
    nextState: decodePairState(moveOut.nextState),
    remoteEvents: [],
    localEffect: { kind: 'none' },
    consumed: moveOut.consumed,
  };
}

function isTwoFingerStateMode(mode: RemoteWindowTouchPointerState['mode']): boolean {
  return mode === 'twoFingerCandidate'
    || mode === 'twoFingerScroll'
    || mode === 'twoFingerPan'
    || mode === 'pinch';
}

export function resolveRemoteWindowTouchPairPointerMoveRuntime(
  options: RemoteWindowTouchPairRuntimeOptions,
): RemoteWindowTouchPairRuntimeResult {
  const { state, pair, geometry } = options;
  return callBool(
    !isTwoFingerStateMode(state.mode),
    function passThrough() {
      return { nextState: state, remoteEvents: [], localEffect: { kind: 'none' as const }, consumed: false };
    },
    function evalMove() {
      const moveOut = evalTouchGestures({
        op: 'pair-move',
        state: encodePairState(state),
        first: toWireSample(pair.first),
        second: toWireSample(pair.second),
        timeMs: options.timeMs,
        surfaceWidth: geometry.surfaceRect.width,
        surfaceHeight: geometry.surfaceRect.height,
        sourceWidth: geometry.sourceRect.width,
        sourceHeight: geometry.sourceRect.height,
        scrollFraction: options.scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
        invertDirection: Boolean(options.invertGestureDirection),
        pinchEnabled: options.pinchEnabled,
        scrollEnabled: options.scrollEnabled,
        panEnabled: Boolean(options.panEnabled),
      }).moveOut as WireMoveOut;
      const remoteEvents = buildScrollEvents(moveOut, geometry);
      const effectiveKind = pickBool<WirePairEffect>(
        moveOut.scrollPhase === 'update' && remoteEvents.length === 0,
        'none',
        moveOut.effectKind,
      );
      return {
        nextState: decodePairState(moveOut.nextState),
        remoteEvents,
        localEffect: decodeLocalEffect(
          effectiveKind,
          moveOut.effectPointerId,
          moveOut.deltaX,
          moveOut.deltaY,
          moveOut.scaleRatio,
          moveOut.anchorX,
          moveOut.anchorY,
          moveOut.commit,
        ),
        consumed: moveOut.consumed,
      };
    },
  );
}

export function resolveRemoteWindowTouchPairPointerUpRuntime(options: {
  state: RemoteWindowTouchPointerState;
  pair: RemoteWindowTouchPairPointerState;
  geometry: RemoteWindowTouchSurfaceGeometry;
  remainingPointer: RemoteWindowTouchPairPointerSample | null;
  timeMs: number;
  scrollFraction?: number;
  invertGestureDirection?: boolean;
  remainingPointerMode?: 'local-pan' | 'remote-action';
  rightClickEnabled?: boolean;
}): RemoteWindowTouchPairRuntimeResult {
  const { state, pair, geometry } = options;
  return callBool(
    !isTwoFingerStateMode(state.mode),
    function notActive() {
      return {
        nextState: createRemoteWindowTouchPointerState(),
        remoteEvents: [],
        localEffect: { kind: 'none' as const },
        consumed: false,
      };
    },
    function evalUp() {
      const remaining = callBool(
        Boolean(options.remainingPointer),
        function encRem() { return toWireSample(options.remainingPointer!); },
        function noRem() { return null; },
      );
      const upOut = evalTouchGestures({
        op: 'pair-up',
        state: encodePairState(state),
        first: toWireSample(pair.first),
        second: toWireSample(pair.second),
        remaining,
        timeMs: options.timeMs,
        remainingLocalPan: options.remainingPointerMode === 'local-pan',
        rightClickEnabled: options.rightClickEnabled !== false,
      }).upOut as WireUpOut;
      const remoteEvents = callBool<Array<RemoteWindowInputEventPayload['event']>>(
        upOut.emitRightClick,
        function buildTap() {
          const point = resolveRemoteWindowPairPointerGeometry({
            geometry,
            clientX: upOut.tapMidX,
            clientY: upOut.tapMidY,
          });
          return callBool<Array<RemoteWindowInputEventPayload['event']>>(
            Boolean(point),
            function withPoint() {
              return [{
                kind: 'click',
                pointerId: upOut.effectPointerId,
                button: 'right',
                clickCount: 1,
                moveCursor: false,
                ...point!,
              }];
            },
            function noPoint() { return []; },
          );
        },
        function noTap() { return []; },
      );
      return {
        nextState: decodePairState(upOut.nextState),
        remoteEvents,
        localEffect: decodeLocalEffect(
          upOut.effectKind,
          upOut.effectPointerId,
          0,
          0,
          upOut.scaleRatio,
          0,
          0,
          false,
        ),
        consumed: upOut.consumed,
      };
    },
  );
}

export { REMOTE_WINDOW_TWO_FINGER_TAP_RIGHT_CLICK_TABLE };
