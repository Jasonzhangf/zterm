// @policy-table
import type {
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
} from './types';
export * from './remote-window-touch-action-types';
export {
  resolveRemoteWindowTouchPairPointerDownRuntime,
  resolveRemoteWindowTouchPairPointerMoveRuntime,
  resolveRemoteWindowTouchPairPointerUpRuntime,
} from './remote-window-touch-pair-runtime';
import {
  resolveRemoteWindowPairPointerGeometry,
  resolveRemoteWindowPairScrollDeltaRuntime,
} from './remote-window-touch-pair-runtime';
import {
  REMOTE_WINDOW_LOCAL_PAN_TAP_THRESHOLD_PX,
  createRemoteWindowTouchPointerState,
  emptyResult,
  isRemoteWindowInputSupportedTarget,
  mapMouseButton,
  resolveRemoteWindowTouchScrollDeltaRuntime,
  resolveRemoteWindowTouchSurfacePointRuntime,
  resolveRemoteWindowTouchWheelDeltaRuntime,
  withLocalEffect,
  withRemoteEvents,
  REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS,
  REMOTE_WINDOW_TOUCH_DRAG_THRESHOLD_PX,
  REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
  type RemoteWindowTouchActionSource,
  type RemoteWindowTouchInputAction,
  type RemoteWindowTouchInputDebugEvent,
  type RemoteWindowTouchInputDispatchResult,
  type RemoteWindowTouchPointerRuntimeResult,
  type RemoteWindowTouchPointerSample,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from './remote-window-touch-action-types';

export function buildRemoteWindowPointerInputEventRuntime(options: {
  pointer: RemoteWindowTouchPointerSample;
  geometry: RemoteWindowTouchSurfaceGeometry;
  phase: 'move' | 'down' | 'up';
  button?: 'left' | 'middle' | 'right' | 'none';
  buttons?: number;
}): RemoteWindowInputEventPayload['event'] | null {
const { pointer, geometry, phase } = options;
const point = resolveRemoteWindowTouchSurfacePointRuntime(
    geometry,
    pointer.clientX,
    pointer.clientY,
  );
return (!point) ? (() => {
    return null;
  })() : (() => {
return {
    kind: 'pointer',
    phase,
    pointerId: pointer.pointerId,
    button: options.button ?? mapMouseButton(pointer.button),
    buttons: options.buttons ?? pointer.buttons,
    ...point,
  };
})();
}

export function buildRemoteWindowClickInputEventRuntime(options: {
  pointerId: number;
  clientX: number;
  clientY: number;
  geometry: RemoteWindowTouchSurfaceGeometry;
  button?: 'left' | 'middle' | 'right';
  clickCount?: number;
}): RemoteWindowInputEventPayload['event'] | null {
const point = resolveRemoteWindowTouchSurfacePointRuntime(
    options.geometry,
    options.clientX,
    options.clientY,
  );
return (!point) ? (() => {
    return null;
  })() : (() => {
return {
    kind: 'click',
    pointerId: options.pointerId,
    button: options.button ?? 'left',
    clickCount: options.clickCount ?? 1,
    moveCursor: false,
    ...point,
  };
})();
}

function buildClickAtPointEvents(options: {
  pointerId: number;
  clientX: number;
  clientY: number;
  geometry: RemoteWindowTouchSurfaceGeometry;
  button?: 'left' | 'middle' | 'right';
}): Array<RemoteWindowInputEventPayload['event']> {
  const clickEvent = buildRemoteWindowClickInputEventRuntime(options);
  return clickEvent ? [clickEvent] : [];
}

export function buildRemoteWindowTouchGestureSwipeEventRuntime(options: {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  endClientX: number;
  endClientY: number;
  startTimeMs: number;
  endTimeMs: number;
  geometry: RemoteWindowTouchSurfaceGeometry;
  scrollFraction?: number;
  invertGestureDirection?: boolean;
  deltaMode?: 'fraction' | 'proportional';
}): RemoteWindowInputEventPayload['event'] | null {
const startPoint = resolveRemoteWindowTouchSurfacePointRuntime(
    options.geometry,
    options.startClientX,
    options.startClientY,
  );
const endPoint = resolveRemoteWindowTouchSurfacePointRuntime(
    options.geometry,
    options.endClientX,
    options.endClientY,
  );
return (!startPoint || !endPoint) ? (() => {
    return null;
  })() : (() => {
const rawDeltaX = options.endClientX - options.startClientX;
const rawDeltaY = options.endClientY - options.startClientY;
return (rawDeltaX === 0 && rawDeltaY === 0) ? (() => {
    return null;
  })() : (() => {
const tuning = {
    fraction: options.scrollFraction,
    inverted: options.invertGestureDirection,
  };
const deltaX = options.deltaMode === 'proportional'
    ? resolveRemoteWindowTouchWheelDeltaRuntime(
        rawDeltaX,
        options.geometry.surfaceRect.width,
        options.geometry.sourceRect.width,
        tuning,
      )
    : resolveRemoteWindowTouchScrollDeltaRuntime(rawDeltaX, options.geometry.sourceRect.width, tuning);
const deltaY = options.deltaMode === 'proportional'
    ? resolveRemoteWindowTouchWheelDeltaRuntime(
        rawDeltaY,
        options.geometry.surfaceRect.height,
        options.geometry.sourceRect.height,
        tuning,
      )
    : resolveRemoteWindowTouchScrollDeltaRuntime(rawDeltaY, options.geometry.sourceRect.height, tuning);
const durationMs = Math.max(1, options.endTimeMs - options.startTimeMs);
return {
    kind: 'gesture',
    gesture: 'swipe',
    phase: 'end',
    unit: 'pixel',
    pointerId: options.pointerId,
    startX: startPoint.x,
    startY: startPoint.y,
    x: endPoint.x,
    y: endPoint.y,
    startNormalizedX: startPoint.normalizedX,
    startNormalizedY: startPoint.normalizedY,
    normalizedX: endPoint.normalizedX,
    normalizedY: endPoint.normalizedY,
    deltaX,
    deltaY,
    durationMs,
    velocityX: deltaX / durationMs,
    velocityY: deltaY / durationMs,
  };
})();
})();
}

export function resolveRemoteWindowTouchPointerDownRuntime(options: {
  state: RemoteWindowTouchPointerState;
  pointer: RemoteWindowTouchPointerSample;
  geometry: RemoteWindowTouchSurfaceGeometry;
  zoomedProjection: boolean;
  touchMode?: boolean;
}): RemoteWindowTouchPointerRuntimeResult {
const { pointer } = options;
return (pointer.pointerType === 'mouse' && pointer.button > 2) ? (() => {
    return emptyResult(options.state, false);
  })() : (() => {
const button = pointer.pointerType === 'touch' ? 'left' : mapMouseButton(pointer.button);
return (button === 'none') ? (() => {
    return emptyResult(options.state, false);
  })() : (options.zoomedProjection) ? (() => {
    return withLocalEffect(
      {
        mode: 'localPan',
        pointerId: pointer.pointerId,
        startClientX: pointer.clientX,
        startClientY: pointer.clientY,
        startAtMs: pointer.timeMs,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
        moved: false,
      },
      {
        kind: 'local-pan-start',
        pointerId: pointer.pointerId,
        clientX: pointer.clientX,
        clientY: pointer.clientY,
      },
    );
  })() : (() => {
return emptyResult({
    mode: 'actionPending',
    pointerId: pointer.pointerId,
    button,
    startClientX: pointer.clientX,
    startClientY: pointer.clientY,
    lastClientX: pointer.clientX,
    lastClientY: pointer.clientY,
    startAtMs: pointer.timeMs,
  }, true);
})();
})();
}

export function resolveRemoteWindowTouchPointerMoveRuntime(options: {
  state: RemoteWindowTouchPointerState;
  pointer: RemoteWindowTouchPointerSample;
  geometry: RemoteWindowTouchSurfaceGeometry;
  touchMode?: boolean;
  scrollFraction?: number;
  invertGestureDirection?: boolean;
}): RemoteWindowTouchPointerRuntimeResult {
const { state, pointer } = options;
return (state.mode === 'actionPending' && state.pointerId === pointer.pointerId) ? (() => {
return (state.suppressTap) ? (() => {
      return emptyResult({
        ...state,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
      }, true);
    })() : (() => {
const totalDeltaX = pointer.clientX - state.startClientX;
const totalDeltaY = pointer.clientY - state.startClientY;
return (Math.hypot(totalDeltaX, totalDeltaY) < REMOTE_WINDOW_TOUCH_DRAG_THRESHOLD_PX) ? (() => {
      return emptyResult({
        ...state,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
      }, true);
    })() : (options.touchMode && pointer.pointerType === 'touch') ? (() => {
return (pointer.timeMs - state.startAtMs >= REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS) ? (() => {
        const downEvent = buildRemoteWindowPointerInputEventRuntime({
          pointer: {
            ...pointer,
            clientX: state.startClientX,
            clientY: state.startClientY,
            buttons: 1,
          },
          geometry: options.geometry,
          phase: 'down',
          button: 'left',
          buttons: 1,
        });
        const moveEvent = buildRemoteWindowPointerInputEventRuntime({
          pointer: { ...pointer, buttons: 1 },
          geometry: options.geometry,
          phase: 'move',
          button: 'none',
          buttons: 1,
        });
        return withRemoteEvents({
          mode: 'actionDrag',
          pointerId: state.pointerId,
          button: 'left',
          startClientX: state.startClientX,
          startClientY: state.startClientY,
          lastClientX: pointer.clientX,
          lastClientY: pointer.clientY,
          startAtMs: state.startAtMs,
        }, [downEvent, moveEvent].filter((event): event is RemoteWindowInputEventPayload['event'] => Boolean(event)));
      })() : (() => {
const rawDeltaX = pointer.clientX - state.lastClientX;
const rawDeltaY = pointer.clientY - state.lastClientY;
const { deltaX, deltaY } = resolveRemoteWindowPairScrollDeltaRuntime({
        rawDeltaX,
        rawDeltaY,
        surfaceRect: options.geometry.surfaceRect,
        sourceRect: options.geometry.sourceRect,
        scrollFraction: options.scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
        inverted: options.invertGestureDirection ?? false,
      });
const nextState: RemoteWindowTouchPointerState = {
        mode: 'actionScroll',
        pointerId: state.pointerId,
        startClientX: state.startClientX,
        startClientY: state.startClientY,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
        startAtMs: state.startAtMs,
        scrollGestureId: `scroll-${state.pointerId}-${state.startAtMs}`,
      };
const point = resolveRemoteWindowTouchSurfacePointRuntime(options.geometry, pointer.clientX, pointer.clientY);
return withRemoteEvents(nextState, point && (deltaX !== 0 || deltaY !== 0) ? [{
        kind: 'scroll',
        phase: 'start',
        gestureId: nextState.scrollGestureId,
        unit: 'pixel',
        deltaX,
        deltaY,
        ...point,
        moveCursor: false,
      }] : []);
})();
})() : (() => {
const downEvent = buildRemoteWindowPointerInputEventRuntime({
      pointer: {
        ...pointer,
        clientX: state.startClientX,
        clientY: state.startClientY,
        buttons: 1,
      },
      geometry: options.geometry,
      phase: 'down',
      button: state.button,
      buttons: 1,
    });
const moveEvent = buildRemoteWindowPointerInputEventRuntime({
      pointer: { ...pointer, buttons: 1 },
      geometry: options.geometry,
      phase: 'move',
      button: 'none',
      buttons: 1,
    });
return withRemoteEvents(
      {
        mode: 'actionDrag',
        pointerId: state.pointerId,
        button: state.button,
        startClientX: state.startClientX,
        startClientY: state.startClientY,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
        startAtMs: state.startAtMs,
      },
      [downEvent, moveEvent].filter((event): event is RemoteWindowInputEventPayload['event'] => Boolean(event)),
    );
})();
})();
})() : (state.mode === 'actionScroll' && state.pointerId === pointer.pointerId) ? (() => {
return (pointer.clientX === state.lastClientX && pointer.clientY === state.lastClientY) ? (() => {
      return emptyResult(state, true);
    })() : (() => {
const rawDeltaX = pointer.clientX - state.lastClientX;
const rawDeltaY = pointer.clientY - state.lastClientY;
const { deltaX, deltaY } = resolveRemoteWindowPairScrollDeltaRuntime({
      rawDeltaX,
      rawDeltaY,
      surfaceRect: {
        width: options.geometry.surfaceRect.width,
        height: options.geometry.surfaceRect.height,
      },
      sourceRect: {
        width: options.geometry.sourceRect.width,
        height: options.geometry.sourceRect.height,
      },
      scrollFraction: options.scrollFraction ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION,
      inverted: options.invertGestureDirection ?? false,
    });
const nextState = {
      ...state,
      lastClientX: pointer.clientX,
      lastClientY: pointer.clientY,
    };
return (deltaX === 0 && deltaY === 0) ? (() => {
      return emptyResult(nextState, true);
    })() : (() => {
const point = resolveRemoteWindowPairPointerGeometry({
      geometry: options.geometry,
      clientX: pointer.clientX,
      clientY: pointer.clientY,
    });
return (!point) ? (() => {
      return emptyResult(nextState, true);
    })() : (() => {
return withRemoteEvents(
      nextState,
      [{
        kind: 'scroll',
        phase: 'update',
        ...(state.scrollGestureId ? { gestureId: state.scrollGestureId } : {}),
        unit: 'pixel',
        deltaX,
        deltaY,
        x: point.x,
        y: point.y,
        normalizedX: point.normalizedX,
        normalizedY: point.normalizedY,
        moveCursor: false,
      }],
    );
})();
})();
})();
})() : (state.mode === 'actionLongPress' && state.pointerId === pointer.pointerId) ? (() => {
    return emptyResult(state, true);
  })() : (state.mode === 'actionDrag' && state.pointerId === pointer.pointerId) ? (() => {
return (pointer.clientX === state.lastClientX && pointer.clientY === state.lastClientY) ? (() => {
      return emptyResult(state, true);
    })() : (() => {
const moveEvent = buildRemoteWindowPointerInputEventRuntime({
      pointer: { ...pointer, buttons: 1 },
      geometry: options.geometry,
      phase: 'move',
      button: 'none',
      buttons: 1,
    });
return withRemoteEvents(
      {
        ...state,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
      },
      moveEvent ? [moveEvent] : [],
    );
})();
})() : (state.mode === 'localPan' && state.pointerId === pointer.pointerId) ? (() => {
    const deltaX = pointer.clientX - state.startClientX;
    const deltaY = pointer.clientY - state.startClientY;
    const moved = state.moved || Math.hypot(deltaX, deltaY) > REMOTE_WINDOW_LOCAL_PAN_TAP_THRESHOLD_PX;
    return withLocalEffect(
      {
        ...state,
        lastClientX: pointer.clientX,
        lastClientY: pointer.clientY,
        moved,
      },
      {
        kind: 'local-pan-move',
        pointerId: state.pointerId,
        deltaX,
        deltaY,
        moved,
      },
    );
  })() : (() => {
return emptyResult(state, false);
})();
}

export function resolveRemoteWindowTouchLongPressRuntime(options: {
  state: RemoteWindowTouchPointerState;
  geometry: RemoteWindowTouchSurfaceGeometry;
}): RemoteWindowTouchPointerRuntimeResult {
const { state } = options;
const eligiblePending = state.mode === 'actionPending' && !state.suppressTap;
const eligiblePan = state.mode === 'localPan' && !state.moved;
return (!eligiblePending && !eligiblePan) ? (() => {
    return emptyResult(state, true);
  })() : (() => {
const downEvent = buildRemoteWindowPointerInputEventRuntime({
    pointer: {
      pointerId: state.pointerId,
      pointerType: 'touch',
      clientX: state.startClientX,
      clientY: state.startClientY,
      button: 0,
      buttons: 1,
      timeMs: state.startAtMs,
    },
    geometry: options.geometry,
    phase: 'down',
    button: 'left',
    buttons: 1,
  });
return withRemoteEvents({
    mode: 'actionDrag',
    pointerId: state.pointerId,
    button: 'left',
    startClientX: state.startClientX,
    startClientY: state.startClientY,
    lastClientX: state.lastClientX,
    lastClientY: state.lastClientY,
    startAtMs: state.startAtMs,
  }, downEvent ? [downEvent] : []);
})();
}

export function resolveRemoteWindowTouchPointerUpRuntime(options: {
  state: RemoteWindowTouchPointerState;
  pointer: RemoteWindowTouchPointerSample;
  geometry: RemoteWindowTouchSurfaceGeometry;
  scrollFraction?: number;
  invertGestureDirection?: boolean;
  touchMode?: boolean;
}): RemoteWindowTouchPointerRuntimeResult {
const { state, pointer, geometry } = options;
const idle = createRemoteWindowTouchPointerState();
return (state.mode === 'actionPending' && state.pointerId === pointer.pointerId) ? (() => {
return (state.suppressTap) ? (() => {
      return emptyResult(idle, true);
    })() : (() => {
return withRemoteEvents(
      idle,
      buildClickAtPointEvents({
        pointerId: state.pointerId,
        clientX: pointer.clientX,
        clientY: pointer.clientY,
        geometry,
        button: state.button,
      }),
    );
})();
})() : (state.mode === 'actionLongPress' && state.pointerId === pointer.pointerId) ? (() => {
    // 长按已发右键，抬起不重复注入
    return emptyResult(idle, true);
  })() : (state.mode === 'actionScroll' && state.pointerId === pointer.pointerId) ? (() => {
    return emptyResult(idle, true);
  })() : (state.mode === 'actionDrag' && state.pointerId === pointer.pointerId) ? (() => {
    const event = buildRemoteWindowPointerInputEventRuntime({
      pointer: { ...pointer, buttons: 0 },
      geometry,
      phase: 'up',
      button: state.button,
      buttons: 0,
    });
    return withRemoteEvents(
      idle,
      event ? [event] : [],
    );
  })() : (state.mode === 'localPan' && state.pointerId === pointer.pointerId) ? (() => {
return (!state.moved) ? (() => {
      return {
        nextState: idle,
        remoteEvents: buildClickAtPointEvents({
          pointerId: state.pointerId,
          clientX: pointer.clientX,
          clientY: pointer.clientY,
          geometry,
          button: 'left',
        }),
        localEffect: {
          kind: 'local-pan-end',
          pointerId: state.pointerId,
          moved: false,
        },
        consumed: true,
      };
    })() : (() => {
return withLocalEffect(
      idle,
      {
        kind: 'local-pan-end',
        pointerId: state.pointerId,
        moved: state.moved,
      },
    );
})();
})() : (() => {
return emptyResult(state, false);
})();
}


export function resolveRemoteWindowTouchPointerCancelRuntime(options: {
  state: RemoteWindowTouchPointerState;
  pointer: RemoteWindowTouchPointerSample;
  geometry: RemoteWindowTouchSurfaceGeometry;
}): RemoteWindowTouchPointerRuntimeResult {
const { state, pointer } = options;
const idle = createRemoteWindowTouchPointerState();
const statePointerId = 'pointerId' in state ? (state as any).pointerId : undefined;
return (state.mode === 'actionDrag' && statePointerId === pointer.pointerId) ? (() => {
    const event = buildRemoteWindowPointerInputEventRuntime({
      pointer: { ...pointer, buttons: 0 },
      geometry: options.geometry,
      phase: 'up',
      button: state.button,
      buttons: 0,
    });
    return withRemoteEvents(idle, event ? [event] : []);
  })() : (state.mode !== 'idle'
    && statePointerId === pointer.pointerId) ? (() => {
    return emptyResult(idle, true);
  })() : (() => {
return emptyResult(state, false);
})();
}

export function buildRemoteWindowTouchInputDebugEvent(
  action: RemoteWindowTouchInputAction,
  sent: boolean,
): RemoteWindowTouchInputDebugEvent {
  return {
    source: action.source,
    sent,
    sessionId: action.sessionId,
    streamId: action.streamId,
    targetId: action.target?.streamTargetId || null,
    targetTitle: action.target?.videoTarget.title || action.target?.videoTarget.appBundleId || null,
    event: action.event,
  };
}

export function dispatchRemoteWindowTouchInputActionRuntime(options: {
  action: RemoteWindowTouchInputAction;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => void;
  onDebug?: (event: RemoteWindowTouchInputDebugEvent) => void;
}): RemoteWindowTouchInputDispatchResult {
const { action, sendInput, onDebug } = options;
const fail = (reason: RemoteWindowTouchInputDispatchResult['reason']) => {
    onDebug?.(buildRemoteWindowTouchInputDebugEvent(action, false));
    return { sent: false, reason };
  };
return (!action.sessionId || !action.streamId || !action.target) ? (() => {
    return fail('missing-context');
  })() : (!isRemoteWindowInputSupportedTarget(action.target)) ? (() => {
    return fail('unsupported-target');
  })() : (!sendInput) ? (() => {
    return fail('missing-dispatcher');
  })() : (() => {
sendInput(action.sessionId, {
    streamId: action.streamId,
    targetId: action.target.streamTargetId,
    ...(Number.isSafeInteger(action.layoutGeneration) ? { layoutGeneration: action.layoutGeneration } : {}),
    event: action.event,
  });
onDebug?.(buildRemoteWindowTouchInputDebugEvent(action, true));
return { sent: true };
})();
}

export function dispatchRemoteWindowTouchInputActionsRuntime(options: {
  source: RemoteWindowTouchActionSource;
  sessionId: string | null;
  streamId: string | null;
  target: RemoteWindowStreamTargetManifest | null;
  layoutGeneration?: number;
  events: Array<RemoteWindowInputEventPayload['event']>;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => void;
  onDebug?: (event: RemoteWindowTouchInputDebugEvent) => void;
}): { sentCount: number; failedCount: number; firstFailureReason?: RemoteWindowTouchInputDispatchResult['reason'] } {
  let sentCount = 0;
  let failedCount = 0;
  let firstFailureReason: RemoteWindowTouchInputDispatchResult['reason'];
  for (const event of options.events) {
    const result = dispatchRemoteWindowTouchInputActionRuntime({
      action: {
        source: options.source,
        sessionId: options.sessionId,
        streamId: options.streamId,
        target: options.target,
        layoutGeneration: options.layoutGeneration,
        event,
      },
      sendInput: options.sendInput,
      onDebug: options.onDebug,
    });
    ((result.sent) ? (() => {
      sentCount += 1;
    })() : (() => {
      failedCount += 1;
      firstFailureReason = firstFailureReason ?? result.reason;
    })());
  }
  return { sentCount, failedCount, firstFailureReason };
}

