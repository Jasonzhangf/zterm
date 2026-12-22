// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type {
  RemoteWindowInputEventPayload,
} from './types';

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

// @table:decisions module=remote_window_touch_pair_runtime object=RemoteWindowStream
export const REMOTE_WINDOW_TWO_FINGER_TAP_RIGHT_CLICK_TABLE: readonly RemoteWindowTwoFingerTapRow[] =
  Object.freeze([
    { isCandidateMode: false, upgradedFromLocalPan: undefined, rightClickEnabled: undefined, withinDuration: undefined, withinDrift: undefined, action: 'none' },
    { isCandidateMode: true, upgradedFromLocalPan: true, rightClickEnabled: undefined, withinDuration: undefined, withinDrift: undefined, action: 'none' },
    { isCandidateMode: true, upgradedFromLocalPan: false, rightClickEnabled: false, withinDuration: undefined, withinDrift: undefined, action: 'none' },
    { isCandidateMode: true, upgradedFromLocalPan: false, rightClickEnabled: true, withinDuration: false, withinDrift: undefined, action: 'none' },
    { isCandidateMode: true, upgradedFromLocalPan: false, rightClickEnabled: true, withinDuration: true, withinDrift: false, action: 'none' },
    { isCandidateMode: true, upgradedFromLocalPan: false, rightClickEnabled: true, withinDuration: true, withinDrift: true, action: 'emit-right-click' },
  ]);

export function decideRemoteWindowTwoFingerTapAction(facts: {
  readonly isCandidateMode: boolean;
  readonly upgradedFromLocalPan: boolean;
  readonly rightClickEnabled: boolean;
  readonly withinDuration: boolean;
  readonly withinDrift: boolean;
}): RemoteWindowTwoFingerTapAction {
  return decideWorkspaceExact(REMOTE_WINDOW_TWO_FINGER_TAP_RIGHT_CLICK_TABLE, facts).action;
}
import {
  REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
  REMOTE_WINDOW_TWO_FINGER_OBSERVE_MOVES,
  REMOTE_WINDOW_TWO_FINGER_OBSERVE_MS,
  REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_DIFFERENTIAL_TO_COMMON_RATIO,
  REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO,
  REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX,
  REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX,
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

export function resolveRemoteWindowPairPointerGeometry(options: {
  geometry: RemoteWindowTouchSurfaceGeometry;
  clientX: number;
  clientY: number;
}) {
const point = resolveRemoteWindowTouchSurfacePointRuntime(
    options.geometry,
    options.clientX,
    options.clientY,
  );
return (!point) ? (() => {
    return null;
  })() : (() => {
return point;
})();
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

function buildRemoteWindowTwoFingerScrollEventsRuntime(options: {
  geometry: RemoteWindowTouchSurfaceGeometry;
  midClientX: number;
  midClientY: number;
  rawDeltaX: number;
  rawDeltaY: number;
  scrollFraction: number;
  inverted: boolean;
  phase?: 'start' | 'update' | 'end';
  gestureId?: string;
}): Array<RemoteWindowInputEventPayload['event']> {
const { deltaX, deltaY } = resolveRemoteWindowPairScrollDeltaRuntime({
    rawDeltaX: options.rawDeltaX,
    rawDeltaY: options.rawDeltaY,
    surfaceRect: {
      width: options.geometry.surfaceRect.width,
      height: options.geometry.surfaceRect.height,
    },
    sourceRect: {
      width: options.geometry.sourceRect.width,
      height: options.geometry.sourceRect.height,
    },
    scrollFraction: options.scrollFraction,
    inverted: options.inverted,
  });
return (deltaX === 0 && deltaY === 0) ? (() => {
    return [];
  })() : (() => {
const point = resolveRemoteWindowPairPointerGeometry({
    geometry: options.geometry,
    clientX: options.midClientX,
    clientY: options.midClientY,
  });
return (!point) ? (() => {
    return [];
  })() : (() => {
return [{
    kind: 'scroll',
    ...(options.phase ? { phase: options.phase } : {}),
    ...(options.gestureId ? { gestureId: options.gestureId } : {}),
    unit: 'pixel',
    deltaX,
    deltaY,
    x: point.x,
    y: point.y,
    normalizedX: point.normalizedX,
    normalizedY: point.normalizedY,
    moveCursor: false,
  }];
})();
})();
}

function resolvePointerProjectionRatio(options: {
  start: { clientX: number; clientY: number };
  current: { clientX: number; clientY: number };
  axisStart: { clientX: number; clientY: number };
  axisEnd: { clientX: number; clientY: number };
}) {
  const axisX = options.axisEnd.clientX - options.axisStart.clientX;
  const axisY = options.axisEnd.clientY - options.axisStart.clientY;
  const axisLength = Math.max(1, Math.hypot(axisX, axisY));
  const deltaX = options.current.clientX - options.start.clientX;
  const deltaY = options.current.clientY - options.start.clientY;
  return (deltaX * axisX + deltaY * axisY) / axisLength;
}

function isPinchIntentPair(options: {
  firstStart: { clientX: number; clientY: number };
  firstCurrent: { clientX: number; clientY: number };
  secondStart: { clientX: number; clientY: number };
  secondCurrent: { clientX: number; clientY: number };
  scaleRatio: number;
}) {
return (Math.abs(options.scaleRatio - 1) < REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO) ? (() => {
    return false;
  })() : (() => {
const firstProjection = resolvePointerProjectionRatio({
    start: options.firstStart,
    current: options.firstCurrent,
    axisStart: options.firstStart,
    axisEnd: options.secondStart,
  });
const secondProjection = resolvePointerProjectionRatio({
    start: options.secondStart,
    current: options.secondCurrent,
    axisStart: options.firstStart,
    axisEnd: options.secondStart,
  });
return (Math.abs(firstProjection) < REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX
    || Math.abs(secondProjection) < REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX) ? (() => {
    return false;
  })() : (() => {
return Math.sign(firstProjection) !== Math.sign(secondProjection);
})();
})();
}

function hasCoherentTwoFingerMotionIntent(options: {
  firstStart: { clientX: number; clientY: number };
  firstCurrent: { clientX: number; clientY: number };
  secondStart: { clientX: number; clientY: number };
  secondCurrent: { clientX: number; clientY: number };
}) {
const firstDeltaX = options.firstCurrent.clientX - options.firstStart.clientX;
const firstDeltaY = options.firstCurrent.clientY - options.firstStart.clientY;
const secondDeltaX = options.secondCurrent.clientX - options.secondStart.clientX;
const secondDeltaY = options.secondCurrent.clientY - options.secondStart.clientY;
const firstDistance = Math.hypot(firstDeltaX, firstDeltaY);
const secondDistance = Math.hypot(secondDeltaX, secondDeltaY);
return (firstDistance < REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX
    || secondDistance < REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX) ? (() => {
    return false;
  })() : (() => {
return firstDeltaX * secondDeltaX + firstDeltaY * secondDeltaY > 0;
})();
}

function hasDominantPinchDifferentialMotion(options: {
  startMidX: number;
  startMidY: number;
  currentMidX: number;
  currentMidY: number;
  startDistance: number;
  currentDistance: number;
}) {
  const commonModeMagnitude = Math.hypot(
    options.currentMidX - options.startMidX,
    options.currentMidY - options.startMidY,
  );
  const differentialModeMagnitude = Math.abs(options.currentDistance - options.startDistance);
  return differentialModeMagnitude
    >= commonModeMagnitude * REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_DIFFERENTIAL_TO_COMMON_RATIO;
}

export function resolveRemoteWindowTouchPairPointerDownRuntime(options: {
  firstPointer: RemoteWindowTouchPairPointerSample;
  secondPointer: RemoteWindowTouchPairPointerSample;
  timeMs: number;
  pinchEnabled: boolean;
  scrollEnabled: boolean;
  skipObserve?: boolean;
}): RemoteWindowTouchPairRuntimeResult {
return (!options.pinchEnabled && !options.scrollEnabled) ? (() => {
    return {
      nextState: createRemoteWindowTouchPointerState(),
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: false,
    };
  })() : (() => {
const distance = Math.max(1, Math.hypot(
    options.firstPointer.clientX - options.secondPointer.clientX,
    options.firstPointer.clientY - options.secondPointer.clientY,
  ));
const midpoint = {
    clientX: (options.firstPointer.clientX + options.secondPointer.clientX) / 2,
    clientY: (options.firstPointer.clientY + options.secondPointer.clientY) / 2,
  };
const nextState: RemoteWindowTouchPointerState = {
    mode: 'twoFingerCandidate',
    firstPointerId: options.firstPointer.pointerId,
    secondPointerId: options.secondPointer.pointerId,
    firstStart: { clientX: options.firstPointer.clientX, clientY: options.firstPointer.clientY },
    secondStart: { clientX: options.secondPointer.clientX, clientY: options.secondPointer.clientY },
    startDistance: distance,
    startMidX: midpoint.clientX,
    startMidY: midpoint.clientY,
    lastMidX: midpoint.clientX,
    lastMidY: midpoint.clientY,
    startedAtMs: options.timeMs,
    moveCount: options.skipObserve ? REMOTE_WINDOW_TWO_FINGER_OBSERVE_MOVES : 0,
    ...(options.skipObserve ? { upgradedFromLocalPan: true as const } : {}),
    committed: false,
  };
return {
    nextState,
    remoteEvents: [],
    localEffect: { kind: 'none' },
    consumed: true,
  };
})();
}

export function resolveRemoteWindowTouchPairPointerMoveRuntime(options: RemoteWindowTouchPairRuntimeOptions): RemoteWindowTouchPairRuntimeResult {
const { state, pair, geometry, scrollFraction, invertGestureDirection } = options;
const idle = createRemoteWindowTouchPointerState();
return (state.mode !== 'twoFingerCandidate'
    && state.mode !== 'twoFingerScroll'
    && state.mode !== 'twoFingerPan'
    && state.mode !== 'pinch') ? (() => {
    return {
      nextState: state,
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: false,
    };
  })() : (pair.first.pointerId !== state.firstPointerId
    || pair.second.pointerId !== state.secondPointerId) ? (() => {
    return {
      nextState: idle,
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: true,
    };
  })() : (() => {
const firstCurrent = { clientX: pair.first.clientX, clientY: pair.first.clientY };
const secondCurrent = { clientX: pair.second.clientX, clientY: pair.second.clientY };
const distance = Math.max(1, Math.hypot(
    firstCurrent.clientX - secondCurrent.clientX,
    firstCurrent.clientY - secondCurrent.clientY,
  ));
const midpoint = {
    clientX: (firstCurrent.clientX + secondCurrent.clientX) / 2,
    clientY: (firstCurrent.clientY + secondCurrent.clientY) / 2,
  };
const scaleRatio = distance / Math.max(1, state.startDistance);
const midpointDeltaX = midpoint.clientX - state.lastMidX;
const midpointDeltaY = midpoint.clientY - state.lastMidY;
const midpointShift = Math.hypot(midpointDeltaX, midpointDeltaY);
const cumulativeMidpointShift = Math.hypot(
    midpoint.clientX - state.startMidX,
    midpoint.clientY - state.startMidY,
  );
return (state.mode === 'twoFingerCandidate'
    && !state.upgradedFromLocalPan
    && options.timeMs - state.startedAtMs < REMOTE_WINDOW_TWO_FINGER_OBSERVE_MS
    && state.moveCount < REMOTE_WINDOW_TWO_FINGER_OBSERVE_MOVES) ? (() => {
    // 观察期：只累计样本，不做最终判定（消除抖动/方向误判）；时间或 move 数任一满足即结束
    return {
      nextState: {
        ...state,
        lastMidX: midpoint.clientX,
        lastMidY: midpoint.clientY,
        moveCount: state.moveCount + 1,
      },
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: true,
    };
  })() : (() => {
for (let __policyOnce1 = (state.mode === 'twoFingerCandidate' && state.upgradedFromLocalPan) ? 1 : 0; __policyOnce1-- > 0;) {
    const firstTravel = Math.hypot(
      firstCurrent.clientX - state.firstStart.clientX,
      firstCurrent.clientY - state.firstStart.clientY,
    );
    const secondTravel = Math.hypot(
      secondCurrent.clientX - state.secondStart.clientX,
      secondCurrent.clientY - state.secondStart.clientY,
    );
    const firstMoved = firstTravel >= REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX;
    const secondMoved = secondTravel >= REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX;
    for (let __policyOnce1 = (firstMoved !== secondMoved
      && cumulativeMidpointShift >= REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX) ? 1 : 0; __policyOnce1-- > 0;) {
      const movedStart = firstMoved ? state.firstStart : state.secondStart;
      const movedCurrent = firstMoved ? firstCurrent : secondCurrent;
      const axisX = state.secondStart.clientX - state.firstStart.clientX;
      const axisY = state.secondStart.clientY - state.firstStart.clientY;
      const axisLength = Math.max(1, Math.hypot(axisX, axisY));
      const movedDeltaX = movedCurrent.clientX - movedStart.clientX;
      const movedDeltaY = movedCurrent.clientY - movedStart.clientY;
      const parallelTravel = Math.abs(movedDeltaX * axisX + movedDeltaY * axisY) / axisLength;
      const perpendicularTravel = Math.abs(movedDeltaX * axisY - movedDeltaY * axisX) / axisLength;
      for (let __policyOnce1 = (perpendicularTravel > parallelTravel) ? 1 : 0; __policyOnce1-- > 0;) {
        const scrollGestureId = `scroll-${state.firstPointerId}-${state.startedAtMs}`;
        const events = buildRemoteWindowTwoFingerScrollEventsRuntime({
          geometry,
          midClientX: midpoint.clientX,
          midClientY: midpoint.clientY,
          rawDeltaX: midpoint.clientX - state.startMidX,
          rawDeltaY: midpoint.clientY - state.startMidY,
          scrollFraction: scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
          inverted: invertGestureDirection ?? false,
          phase: 'start',
          gestureId: scrollGestureId,
        });
        for (let __policyOnce1 = (events.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
          return {
            nextState: {
              mode: 'twoFingerScroll',
              firstPointerId: state.firstPointerId,
              secondPointerId: state.secondPointerId,
              firstStart: state.firstStart,
              secondStart: state.secondStart,
              startDistance: state.startDistance,
              startMidX: state.startMidX,
              startMidY: state.startMidY,
              lastMidX: midpoint.clientX,
              lastMidY: midpoint.clientY,
              startedAtMs: state.startedAtMs,
              scrollGestureId,
              committed: true,
            },
            remoteEvents: events,
            localEffect: {
              kind: 'two-finger-scroll-start',
              pointerId: state.firstPointerId,
            },
            consumed: true,
          };
        }
      }
    }
  }
return (state.mode === 'twoFingerScroll') ? (() => {
return (midpointShift < REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX
      && Math.abs(scaleRatio - 1) < REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO) ? (() => {
      // Neither scroll nor pinch yet. `lastMidX/Y` is the anchor of the last emitted
      // scroll frame, so it must NOT advance here: the suppressed travel has to
      // accumulate until it clears the deadzone. Advancing it per sample would compare
      // against the previous sample (half a finger step under interleaved delivery, so
      // it never clears the deadzone), and comparing against gesture start instead would
      // swallow direction reversals.
      return {
        nextState: state,
        remoteEvents: [],
        localEffect: { kind: 'none' },
        consumed: true,
      };
    })() : (() => {
const events = buildRemoteWindowTwoFingerScrollEventsRuntime({
      geometry,
      midClientX: midpoint.clientX,
      midClientY: midpoint.clientY,
      rawDeltaX: midpointDeltaX,
      rawDeltaY: midpointDeltaY,
      scrollFraction: scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
      inverted: invertGestureDirection ?? false,
      phase: 'update',
      gestureId: state.scrollGestureId,
    });
const scrollEffect: RemoteWindowTouchLocalEffect = events.length > 0
      ? {
          kind: 'two-finger-scroll-move',
          pointerId: state.firstPointerId,
          deltaX: events[0].kind === 'scroll' ? events[0].deltaX : 0,
          deltaY: events[0].kind === 'scroll' ? events[0].deltaY : 0,
          commit: false,
        }
      : { kind: 'none' };
return {
      nextState: {
        ...state,
        lastMidX: midpoint.clientX,
        lastMidY: midpoint.clientY,
      },
      remoteEvents: events,
      localEffect: scrollEffect,
      consumed: true,
    };
})();
})() : (state.mode === 'twoFingerPan') ? (() => {
    return {
      nextState: { ...state, lastMidX: midpoint.clientX, lastMidY: midpoint.clientY },
      remoteEvents: [],
      localEffect: {
        kind: 'local-pan-move',
        pointerId: state.firstPointerId,
        deltaX: midpoint.clientX - state.startMidX,
        deltaY: midpoint.clientY - state.startMidY,
        moved: true,
      },
      consumed: true,
    };
  })() : (state.mode === 'pinch') ? (() => {
    const pinchMoveEffect: RemoteWindowTouchLocalEffect = {
      kind: 'pinch-move',
      pointerId: state.firstPointerId,
      scaleRatio,
      anchorClientX: midpoint.clientX,
      anchorClientY: midpoint.clientY,
      commit: false,
    };
    return {
      nextState: {
        ...state,
        lastScaleRatio: scaleRatio,
      },
      remoteEvents: [],
      localEffect: pinchMoveEffect,
      consumed: true,
    };
  })() : (options.pinchEnabled
    && hasDominantPinchDifferentialMotion({
      startMidX: state.startMidX,
      startMidY: state.startMidY,
      currentMidX: midpoint.clientX,
      currentMidY: midpoint.clientY,
      startDistance: state.startDistance,
      currentDistance: distance,
    })
    && isPinchIntentPair({
      firstStart: state.firstStart,
      firstCurrent,
      secondStart: state.secondStart,
      secondCurrent,
      scaleRatio,
    })
    && Math.abs(scaleRatio - 1) >= REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO) ? (() => {
    const pinchMoveEffect: RemoteWindowTouchLocalEffect = {
      kind: 'pinch-move',
      pointerId: state.firstPointerId,
      scaleRatio,
      anchorClientX: midpoint.clientX,
      anchorClientY: midpoint.clientY,
      commit: true,
    };
    return {
      nextState: {
        mode: 'pinch',
        firstPointerId: state.firstPointerId,
        secondPointerId: state.secondPointerId,
        firstStart: state.firstStart,
        secondStart: state.secondStart,
        startDistance: state.startDistance,
        startMidX: state.startMidX,
        startMidY: state.startMidY,
        startedAtMs: state.startedAtMs,
        lastMidX: midpoint.clientX,
        lastMidY: midpoint.clientY,
        lastScaleRatio: scaleRatio,
        committed: true,
      },
      remoteEvents: [],
      localEffect: pinchMoveEffect,
      consumed: true,
    };
  })() : (() => {
const coherentPanIntent = options.panEnabled && hasCoherentTwoFingerMotionIntent({
    firstStart: state.firstStart,
    firstCurrent,
    secondStart: state.secondStart,
    secondCurrent,
  });
const coherentScrollIntent = options.scrollEnabled
    && !options.panEnabled
    && hasCoherentTwoFingerMotionIntent({
      firstStart: state.firstStart,
      firstCurrent,
      secondStart: state.secondStart,
      secondCurrent,
    });
return (cumulativeMidpointShift >= REMOTE_WINDOW_TWO_FINGER_SCROLL_MIN_MIDPOINT_PX
    && (coherentPanIntent || coherentScrollIntent)) ? (() => {
return (coherentPanIntent) ? (() => {
      return {
        nextState: {
          mode: 'twoFingerPan',
          firstPointerId: state.firstPointerId,
          secondPointerId: state.secondPointerId,
          firstStart: state.firstStart,
          secondStart: state.secondStart,
          startDistance: state.startDistance,
          startMidX: state.startMidX,
          startMidY: state.startMidY,
          lastMidX: midpoint.clientX,
          lastMidY: midpoint.clientY,
          startedAtMs: state.startedAtMs,
          committed: true,
        },
        remoteEvents: [],
        localEffect: {
          kind: 'local-pan-start',
          pointerId: state.firstPointerId,
          clientX: midpoint.clientX,
          clientY: midpoint.clientY,
        },
        consumed: true,
      };
    })() : (() => {
const events = buildRemoteWindowTwoFingerScrollEventsRuntime({
      geometry,
      midClientX: midpoint.clientX,
      midClientY: midpoint.clientY,
      // Observe-window travel was accepted but never emitted; the commit event
      // must carry the accumulated travel since gesture start, not just the
      // per-sample delta, so a slow two-finger swipe does not lose its pre-commit
      // displacement to the remote target.
      rawDeltaX: midpoint.clientX - state.startMidX,
      rawDeltaY: midpoint.clientY - state.startMidY,
      scrollFraction: scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
      inverted: invertGestureDirection ?? false,
      phase: 'start',
      gestureId: `scroll-${state.firstPointerId}-${state.startedAtMs}`,
    });
return {
      nextState: {
        mode: 'twoFingerScroll',
        firstPointerId: state.firstPointerId,
        secondPointerId: state.secondPointerId,
        firstStart: state.firstStart,
        secondStart: state.secondStart,
        startDistance: state.startDistance,
        startMidX: state.startMidX,
        startMidY: state.startMidY,
        lastMidX: midpoint.clientX,
        lastMidY: midpoint.clientY,
        startedAtMs: state.startedAtMs,
        scrollGestureId: `scroll-${state.firstPointerId}-${state.startedAtMs}`,
        committed: true,
      },
      remoteEvents: events,
      localEffect: {
        kind: 'two-finger-scroll-start',
        pointerId: state.firstPointerId,
      },
      consumed: true,
    };
})();
})() : (midpointShift < REMOTE_WINDOW_TWO_FINGER_SCROLL_DEADZONE_PX
    && Math.abs(scaleRatio - 1) < REMOTE_WINDOW_TWO_FINGER_PINCH_MIN_SCALE_RATIO) ? (() => {
    return {
      nextState: {
        ...state,
        lastMidX: midpoint.clientX,
        lastMidY: midpoint.clientY,
      },
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: true,
    };
  })() : (() => {
return {
    nextState: { ...state, lastMidX: midpoint.clientX, lastMidY: midpoint.clientY },
    remoteEvents: [],
    localEffect: { kind: 'none' },
    consumed: true,
  };
})();
})();
})();
})();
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
const { state, pair, geometry, remainingPointer, scrollFraction, invertGestureDirection } = options;
const idle = createRemoteWindowTouchPointerState();
return (state.mode !== 'twoFingerCandidate'
    && state.mode !== 'twoFingerScroll'
    && state.mode !== 'twoFingerPan'
    && state.mode !== 'pinch') ? (() => {
    return {
      nextState: idle,
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: false,
    };
  })() : (() => {
const liftedId = pair.first.pointerId === state.firstPointerId
    ? pair.first.pointerId
    : pair.second.pointerId === state.secondPointerId
      ? pair.second.pointerId
      : null;
return (liftedId === null) ? (() => {
    return {
      nextState: idle,
      remoteEvents: [],
      localEffect: { kind: 'none' },
      consumed: true,
    };
  })() : (() => {
void scrollFraction;
void invertGestureDirection;
const events: Array<RemoteWindowInputEventPayload['event']> = [];
((state.mode === 'twoFingerCandidate') ? (() => {
    const elapsedMs = Math.max(0, options.timeMs - state.startedAtMs);
    const firstDrift = Math.hypot(
      pair.first.clientX - state.firstStart.clientX,
      pair.first.clientY - state.firstStart.clientY,
    );
    const secondDrift = Math.hypot(
      pair.second.clientX - state.secondStart.clientX,
      pair.second.clientY - state.secondStart.clientY,
    );
    const midX = (pair.first.clientX + pair.second.clientX) / 2;
    const midY = (pair.first.clientY + pair.second.clientY) / 2;
    const midDrift = Math.hypot(midX - state.startMidX, midY - state.startMidY);
    const currentDist = Math.max(1, Math.hypot(
      pair.first.clientX - pair.second.clientX,
      pair.first.clientY - pair.second.clientY,
    ));
    const scaleDelta = Math.abs(currentDist / Math.max(1, state.startDistance) - 1);
    const withinDrift = firstDrift <= REMOTE_WINDOW_TWO_FINGER_TAP_MAX_DRIFT_PX
      && secondDrift <= REMOTE_WINDOW_TWO_FINGER_TAP_MAX_DRIFT_PX
      && midDrift <= REMOTE_WINDOW_TWO_FINGER_TAP_MAX_DRIFT_PX
      && scaleDelta <= REMOTE_WINDOW_TWO_FINGER_TAP_MAX_SCALE_DELTA;
    const tapAction = decideRemoteWindowTwoFingerTapAction({
      isCandidateMode: true,
      upgradedFromLocalPan: Boolean(state.upgradedFromLocalPan),
      rightClickEnabled: options.rightClickEnabled !== false,
      withinDuration: elapsedMs <= REMOTE_WINDOW_TWO_FINGER_TAP_MAX_MS,
      withinDrift,
    });
    ((tapAction === 'emit-right-click') ? (() => {
      const point = resolveRemoteWindowPairPointerGeometry({
        geometry,
        clientX: state.startMidX,
        clientY: state.startMidY,
      });
      ((point) ? (() => {
        events.push({
          kind: 'click',
          pointerId: state.firstPointerId,
          button: 'right',
          clickCount: 1,
          moveCursor: false,
          ...point,
        });
      })() : undefined);
    })() : undefined);
  })() : undefined);
const localEffect: RemoteWindowTouchLocalEffect = state.mode === 'twoFingerScroll'
    ? {
        kind: 'two-finger-scroll-end',
        pointerId: state.firstPointerId,
        deltaX: events[0]?.kind === 'scroll' ? events[0].deltaX : 0,
        deltaY: events[0]?.kind === 'scroll' ? events[0].deltaY : 0,
      }
    : state.mode === 'twoFingerPan'
      ? {
          kind: 'local-pan-end',
          pointerId: state.firstPointerId,
          moved: true,
        }
    : state.mode === 'pinch'
      ? {
          kind: 'pinch-end',
          pointerId: state.firstPointerId,
          scaleRatio: state.lastScaleRatio,
        }
      : { kind: 'none' };
return (remainingPointer) ? (() => {
    const remainingGesture: RemoteWindowTouchPointerState = remainingPointer.pointerType === 'touch'
      && options.remainingPointerMode === 'local-pan'
      ? {
          mode: 'localPan',
          pointerId: remainingPointer.pointerId,
          startClientX: remainingPointer.clientX,
          startClientY: remainingPointer.clientY,
          startAtMs: options.timeMs,
          lastClientX: remainingPointer.clientX,
          lastClientY: remainingPointer.clientY,
          moved: true,
        }
      : remainingPointer.pointerType === 'touch'
        ? {
            mode: 'actionPending',
            pointerId: remainingPointer.pointerId,
            button: 'left',
            startClientX: remainingPointer.clientX,
            startClientY: remainingPointer.clientY,
            lastClientX: remainingPointer.clientX,
            lastClientY: remainingPointer.clientY,
            startAtMs: options.timeMs,
            suppressTap: true,
          }
        : idle;
    return {
      nextState: remainingGesture,
      remoteEvents: events,
      localEffect,
      consumed: true,
    };
  })() : (() => {
return {
    nextState: idle,
    remoteEvents: events,
    localEffect,
    consumed: true,
  };
})();
})();
})();
}

