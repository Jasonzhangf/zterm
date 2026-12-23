// @policy-table
import {
  applyAtlasViewSwitchEvent,
  applyRemoteWindowStreamEvent,
  applyVideoRenderPipelineEvent,
  applyViewportZoomPanEvent,
  createInitialAtlasViewMemory,
  createInitialRemoteWindowStreamMemory,
  createInitialVideoRenderPipelineMemory,
  createInitialViewportZoomPanMemory,
  enabledRemoteWindowStreamOperations,
  enabledVideoRenderPipelineOperations,
  enabledViewportZoomPanOperations,
  isFsmOpEnabled,
  isWindowOnActiveTransmissionPage,
  projectStreamLifecycleView,
  projectTiledLayoutToCanvasLayout,
  projectViewportZoomView,
  VIDEO_RENDER_VISIBILITY_TABLE,
  type AtlasViewEvent,
  type AtlasViewMemory,
  type EnabledViewportZoomPanOp,
  type RemoteWindowCanvasLayoutV1,
  type RemoteWindowStreamMemory,
  type RemoteWindowStreamEvent,
  type RemoteWindowStreamState,
  type StreamLifecycleView,
  type VideoRenderPipelineMemory,
  type VideoRenderVisibilityProjection,
  type ViewportZoomView,
} from '@zterm/shared';
import type {
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamFailureStage,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from './types';
import {
  REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS,
  REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE,
  REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS,
  REMOTE_WINDOW_STREAM_SETUP_TABLE,
  REMOTE_WINDOW_TARGET_SELECT_CHIPS,
  REMOTE_WINDOW_TARGET_SELECT_TABLE,
  REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS,
  REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE,
} from './remote-window-overlay-chips';

export const OVERLAY_STREAM_STATUS_TO_FSM_STATE: Readonly<
  Record<'idle' | 'starting' | 'awaiting-first-data' | 'awaiting-first-frame' | 'streaming' | 'error', RemoteWindowStreamState>
> = {
  idle: 'IDLE',
  starting: 'CONNECTING',
  'awaiting-first-data': 'AWAITING_FIRST_FRAME',
  'awaiting-first-frame': 'AWAITING_FIRST_FRAME',
  streaming: 'STREAMING',
  error: 'ERROR',
};

function foldOverlayStateIntoStreamFsm(state: RemoteWindowOverlayState): RemoteWindowStreamMemory {
return (state.streamFsm) ? (() => {
    return state.streamFsm;
  })() : (() => {
let mem = createInitialRemoteWindowStreamMemory(0);
return (state.phase === 'targetEnumerating') ? (() => {
    return applyRemoteWindowStreamEvent(mem, { type: 'LOAD_TARGETS' }, { nowMs: 0, hasTarget: false }).memory;
  })() : (state.phase !== 'targetLocked') ? (() => {
    return mem;
  })() : (() => {
const targetId = state.target.streamTargetId;
const streamId = state.streamId || 'pending-stream';
return (state.streamStatus === 'idle' && !state.streamHandoff) ? (() => {
    return { ...mem, activeTargetId: targetId };
  })() : (() => {
mem = applyRemoteWindowStreamEvent(
    mem,
    { type: 'START_STREAM', targetId, streamId },
    { nowMs: 0, hasTarget: true },
  ).memory;
return (state.streamHandoff) ? (() => {
    return applyRemoteWindowStreamEvent(
      mem,
      { type: 'SWITCH_TARGET', targetId: state.streamHandoff.targetId, streamId: state.streamHandoff.pendingStreamId },
      { nowMs: 0, hasTarget: true },
    ).memory;
  })() : (state.streamStatus === 'awaiting-first-data' || state.streamStatus === 'awaiting-first-frame') ? (() => {
    return applyRemoteWindowStreamEvent(mem, { type: 'OFFER_ACCEPTED' }, { nowMs: 0, hasTarget: true }).memory;
  })() : (state.streamStatus === 'streaming') ? (() => {
    mem = applyRemoteWindowStreamEvent(mem, { type: 'OFFER_ACCEPTED' }, { nowMs: 0, hasTarget: true }).memory;
    return applyRemoteWindowStreamEvent(mem, { type: 'FIRST_FRAME_RENDERED' }, { nowMs: 0, hasTarget: true }).memory;
  })() : (state.streamStatus === 'error') ? (() => {
    const errMsg = state.streamErrorMessage || 'remote window stream failed';
    return applyRemoteWindowStreamEvent(
      mem,
      { type: 'STREAM_ERROR', message: errMsg },
      { nowMs: 0, hasTarget: true },
    ).memory;
  })() : (() => {
return mem;
})();
})();
})();
})();
}

export function projectRemoteWindowOverlayStreamView(
  state: RemoteWindowOverlayState,
): StreamLifecycleView {
  const mem = foldOverlayStateIntoStreamFsm(state);
  const hasTarget = state.phase === 'targetLocked';
  return projectStreamLifecycleView(
    mem,
    enabledRemoteWindowStreamOperations(mem, { nowMs: 0, hasTarget }),
  );
}

export function foldRemoteWindowViewportSnapshot(options: {
  displayMode: 'fit' | 'fill';
  scale?: number;
  panX?: number;
  panY?: number;
  imeLiftPx?: number;
  pipActive?: boolean;
}): {
  ops: EnabledViewportZoomPanOp[];
  view: ViewportZoomView;
} {
  let mem = createInitialViewportZoomPanMemory(0, 'fit');
  ((options.displayMode === 'fill') ? (() => {
    mem = applyViewportZoomPanEvent(mem, { type: 'SET_DISPLAY_MODE', mode: 'fill' }, 0).memory;
  })() : undefined);
  const scale = options.scale ?? 1;
  ((scale !== 1 || (options.panX ?? 0) !== 0 || (options.panY ?? 0) !== 0) ? (() => {
    mem = applyViewportZoomPanEvent(
      mem,
      { type: 'ZOOM_TO', scale, panX: options.panX ?? 0, panY: options.panY ?? 0 },
      0,
    ).memory;
  })() : undefined);
  const imeLiftPx = Math.max(0, Math.round(options.imeLiftPx ?? 0));
  ((imeLiftPx > 0) ? (() => {
    mem = applyViewportZoomPanEvent(mem, { type: 'IME_LIFT_CHANGED', imeLiftPx }, 0).memory;
  })() : undefined);
  ((options.pipActive) ? (() => {
    mem = applyViewportZoomPanEvent(mem, { type: 'SET_PIP', active: true }, 0).memory;
  })() : undefined);
  const ops = enabledViewportZoomPanOperations(mem);
  return {
    ops,
    view: projectViewportZoomView(mem, ops),
  };
}

export function foldRemoteWindowVideoRenderSnapshot(
  previous: VideoRenderPipelineMemory | null,
  input: {
    streamStarted: boolean;
    receiverAttached: boolean;
    streamStatus: string;
    overviewCropVisible: boolean;
    hasDecodedFrame: boolean;
    frozenFrameAvailable: boolean;
    streamErrorMessage?: string | null;
  },
): {
  memory: VideoRenderPipelineMemory;
  visibility: VideoRenderVisibilityProjection;
  canPaintLiveFocus: boolean;
  canPaintOverviewCrop: boolean;
} {
  let mem = previous ?? createInitialVideoRenderPipelineMemory(0);
  const modePlan = REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS.run(
    REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE,
    {
      streamStarted: input.streamStarted,
      streamStatus: input.streamStatus,
      overviewCropVisible: input.overviewCropVisible,
      hasDecodedFrame: input.hasDecodedFrame,
      frozenFrameAvailable: input.frozenFrameAvailable,
    },
  );
  ((modePlan.primaryMode === 'detach') ? (() => {
    mem = applyVideoRenderPipelineEvent(mem, { type: 'DETACH_STREAM' }, 0).memory;
  })() : (() => { ((modePlan.primaryMode === 'failed') ? (() => {
    mem = applyVideoRenderPipelineEvent(
      mem,
      { type: 'RENDER_FAILED', message: input.streamErrorMessage || 'remote window stream failed' },
      0,
    ).memory;
  })() : (() => {
    ((mem.state === 'IDLE' || mem.state === 'RENDER_ERROR') ? (() => {
      mem = applyVideoRenderPipelineEvent(
        mem,
        { type: 'ATTACH_STREAM', hasFrozenFrame: input.frozenFrameAvailable },
        0,
      ).memory;
    })() : undefined);
    ((modePlan.activeStep === 'overviewCrop') ? (() => {
      mem = applyVideoRenderPipelineEvent(mem, { type: 'ENTER_OVERVIEW_CROP' }, 0).memory;
    })() : (() => { ((modePlan.activeStep === 'liveDecoded') ? (() => {
      mem = applyVideoRenderPipelineEvent(
        mem,
        { type: 'LIVE_FRAME_DECODED', width: 1920, height: 1080, presentedFrames: mem.presentedFrames + 1 },
        0,
      ).memory;
    })() : (() => { ((modePlan.activeStep === 'frozenReconnecting'
      && mem.state !== 'RENDERING_FROZEN_PLACEHOLDER') ? (() => {
      mem = applyVideoRenderPipelineEvent(
        { ...mem, hasFrozenFrame: true },
        { type: 'STREAM_RECONNECTING' },
        0,
      ).memory;
    })() : (() => { ((modePlan.activeStep === 'awaitingFirstFrame'
      && mem.state !== 'AWAITING_FIRST_FRAME') ? (() => {
      mem = applyVideoRenderPipelineEvent(
        mem,
        { type: 'ATTACH_STREAM', hasFrozenFrame: false },
        0,
      ).memory;
    })() : undefined); })()); })()); })());
  })()); })());
  const ops = enabledVideoRenderPipelineOperations(mem);
  return {
    memory: mem,
    visibility: VIDEO_RENDER_VISIBILITY_TABLE[mem.state],
    canPaintLiveFocus: isFsmOpEnabled(ops, 'paintLiveFocus'),
    canPaintOverviewCrop: isFsmOpEnabled(ops, 'paintOverviewCrop'),
  };
}

export function createRemoteWindowAtlasViewTracker() {
  let memory: AtlasViewMemory = createInitialAtlasViewMemory();
  return {
    getMemory: () => memory,
    dispatch(
      event: AtlasViewEvent,
      atlasBounds?: { w: number; h: number } | null,
      pageScope?: { focusTargetId?: string | null; activePid?: number | null; allowedTargetIds?: ReadonlyArray<string> },
    ): { holdPrimaryFrame: boolean; canvasLayout?: RemoteWindowCanvasLayoutV1 | null } {
      const result = applyAtlasViewSwitchEvent(memory, event);
      memory = result.memory;
      for (const action of result.actions) {
        for (let __policyOnce7 = (action.kind === 'hold-primary-frame') ? 1 : 0; __policyOnce7-- > 0;) {
          return { holdPrimaryFrame: true };
        }
        for (let __policyOnce8 = (action.kind === 'commit-layout-crop') ? 1 : 0; __policyOnce8-- > 0;) {
          return {
            holdPrimaryFrame: false,
            canvasLayout: projectTiledLayoutToCanvasLayout(memory.atlasLayout, {
              layoutGeneration: memory.layoutRev,
              atlasBounds,
              focusTargetId: pageScope?.focusTargetId ?? memory.activeTargetId ?? null,
              activePid: pageScope?.activePid ?? null,
              allowedTargetIds: pageScope?.allowedTargetIds,
            }),
          };
        }
        for (let __policyOnce9 = (action.kind === 'clear-crop-grid') ? 1 : 0; __policyOnce9-- > 0;) {
          return { holdPrimaryFrame: false, canvasLayout: null };
        }
      }
      return { holdPrimaryFrame: false };
    },
  };
}

export type RemoteWindowOverlayMode = 'floating' | 'fullscreen';

export interface RemoteWindowStreamHandoffState {
  epoch: number;
  previousStreamId: string;
  previousStreamFsm?: RemoteWindowStreamMemory;
  pendingStreamId: string;
  acceptedStreamIds?: string[];
  targetId: string;
  status: 'starting';
}

export type RemoteWindowOverlayState =
  | { phase: 'closed'; requestEpoch: number; streamFsm?: RemoteWindowStreamMemory }
  | { phase: 'targetEnumerating'; requestEpoch: number; errorMessage?: string | null; streamFsm?: RemoteWindowStreamMemory }
  | {
      phase: 'pickerOpen';
      requestEpoch: number;
      targets: RemoteWindowStreamTargetManifest[];
      errors: RemoteWindowStreamErrorPayload[];
      errorMessage?: string | null;
      streamFsm?: RemoteWindowStreamMemory;
    }
  | {
      phase: 'targetLocked';
      requestEpoch: number;
      target: RemoteWindowStreamTargetManifest;
      targets: RemoteWindowStreamTargetManifest[];
      mode: RemoteWindowOverlayMode;
      streamStarted: boolean;
      streamStatus: 'idle' | 'starting' | 'awaiting-first-data' | 'awaiting-first-frame' | 'streaming' | 'error';
      streamId?: string;
      streamErrorMessage?: string | null;
      streamFailureStage?: RemoteWindowStreamFailureStage | null;
      streamDegradedMessage?: string | null;
      streamHandoff?: RemoteWindowStreamHandoffState | null;
      streamHandoffErrorMessage?: string | null;
      streamCleanupErrorMessage?: string | null;
      errors: RemoteWindowStreamErrorPayload[];
      streamFsm?: RemoteWindowStreamMemory;
    };

export const initialRemoteWindowOverlayState: RemoteWindowOverlayState = {
  phase: 'closed',
  requestEpoch: 0,
  streamFsm: createInitialRemoteWindowStreamMemory(0),
};

function normalizeErrors(
  errors: RemoteWindowStreamErrorPayload[] | undefined,
): RemoteWindowStreamErrorPayload[] {
  return Array.isArray(errors)
    ? errors.filter((error) => error && typeof error.message === 'string')
    : [];
}

function normalizeTargets(
  targets: RemoteWindowStreamTargetsResponsePayload['targets'] | undefined,
): RemoteWindowStreamTargetManifest[] {
  return Array.isArray(targets) ? targets : [];
}

function upsertRemoteWindowTarget(
  targets: RemoteWindowStreamTargetManifest[],
  target: RemoteWindowStreamTargetManifest,
) {
  let found = false;
  const nextTargets = targets.map((item) => {
return (item.streamTargetId !== target.streamTargetId) ? (() => {
      return item;
    })() : (() => {
found = true;
return target;
})();
});
  return found ? nextTargets : [target, ...nextTargets];
}

export function upsertRemoteWindowCatalogTarget(
  payload: RemoteWindowStreamTargetsResponsePayload,
  target: RemoteWindowStreamTargetManifest,
): RemoteWindowStreamTargetsResponsePayload {
  return {
    requestId: payload.requestId,
    targets: upsertRemoteWindowTarget(normalizeTargets(payload.targets), target),
    ...(payload.errors ? { errors: normalizeErrors(payload.errors) } : {}),
  };
}

export function beginRemoteWindowTargetEnumeration(
  state: RemoteWindowOverlayState,
): { state: RemoteWindowOverlayState; requestEpoch: number } {
  const requestEpoch = state.requestEpoch + 1;
  const baseFsm = foldOverlayStateIntoStreamFsm(state);
  const nextFsm = applyRemoteWindowStreamEvent(
    baseFsm,
    { type: 'LOAD_TARGETS' },
    { nowMs: 0, hasTarget: false },
  ).memory;
  return {
    requestEpoch,
    state: {
      phase: 'targetEnumerating',
      requestEpoch,
      errorMessage: null,
      streamFsm: nextFsm,
    },
  };
}

export function applyRemoteWindowTargetCatalog(
  state: RemoteWindowOverlayState,
  requestEpoch: number,
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowOverlayState {
return (state.requestEpoch !== requestEpoch) ? (() => {
    return state;
  })() : (() => {
const baseFsm = foldOverlayStateIntoStreamFsm(state);
const nextFsm = applyRemoteWindowStreamEvent(
    baseFsm,
    { type: 'TARGETS_LOADED' },
    { nowMs: 0, hasTarget: false },
  ).memory;
return {
    phase: 'pickerOpen',
    requestEpoch,
    targets: normalizeTargets(payload.targets),
    errors: normalizeErrors(payload.errors),
    errorMessage: null,
    streamFsm: nextFsm,
  };
})();
}

export function applyRemoteWindowTargetCatalogSnapshot(
  state: RemoteWindowOverlayState,
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowOverlayState {
const targets = normalizeTargets(payload.targets);
const errors = normalizeErrors(payload.errors);
return (state.phase === 'pickerOpen') ? (() => {
    return {
      ...state,
      targets,
      errors,
      errorMessage: null,
    };
  })() : (state.phase !== 'targetLocked') ? (() => {
    return state;
  })() : (() => {
const nextTarget = targets.find((item) => (
    item.streamTargetId === state.target.streamTargetId
  )) || state.target;
return {
    ...state,
    target: nextTarget,
    targets,
    errors,
  };
})();
}

export function failRemoteWindowTargetCatalog(
  state: RemoteWindowOverlayState,
  requestEpoch: number,
  error: unknown,
): RemoteWindowOverlayState {
return (state.requestEpoch !== requestEpoch) ? (() => {
    return state;
  })() : (() => {
const message = error instanceof Error ? error.message : String(error);
const baseFsm = foldOverlayStateIntoStreamFsm(state);
const nextFsm = applyRemoteWindowStreamEvent(
    baseFsm,
    { type: 'STREAM_ERROR', message },
    { nowMs: 0, hasTarget: false },
  ).memory;
return {
    phase: 'pickerOpen',
    requestEpoch,
    targets: [],
    errors: [],
    errorMessage: message,
    streamFsm: nextFsm,
  };
})();
}

export function selectRemoteWindowTarget(
  state: RemoteWindowOverlayState,
  targetId: string,
  mode: RemoteWindowOverlayMode = 'floating',
): RemoteWindowOverlayState {
const target =
    state.phase === 'pickerOpen' || state.phase === 'targetLocked'
      ? state.targets.find((item) => item.streamTargetId === targetId) || null
      : null;
const selectPlan = REMOTE_WINDOW_TARGET_SELECT_CHIPS.run(
    REMOTE_WINDOW_TARGET_SELECT_TABLE,
    {
      phase: state.phase,
      targetFound: target !== null,
      targetKind: target?.videoTarget.kind,
      targetAppBundleId: target?.videoTarget.appBundleId,
      nonCompositeBundleId: ITERM2_APP_BUNDLE_ID,
    },
  );
return (selectPlan.disposition === 'ignore-unselectable-phase') ? (() => {
    return state;
  })() : (selectPlan.disposition === 'fail-locked-missing-target' && state.phase === 'targetLocked') ? (() => {
    const missingMsg = selectPlan.missingMessage || 'Selected remote window target is no longer in the catalog';
    const nextFsm = applyRemoteWindowStreamEvent(
      foldOverlayStateIntoStreamFsm(state),
      { type: 'STREAM_ERROR', message: missingMsg },
      { nowMs: 0, hasTarget: true },
    ).memory;
    return {
      ...state,
      streamStatus: 'error',
      streamErrorMessage: missingMsg,
      streamFsm: nextFsm,
    };
  })() : (selectPlan.disposition === 'fail-picker-missing-target' && state.phase === 'pickerOpen') ? (() => {
    return {
      ...state,
      errorMessage: selectPlan.missingMessage,
    };
  })() : (!target || (state.phase !== 'pickerOpen' && state.phase !== 'targetLocked')) ? (() => {
    return state;
  })() : (() => {
const effectiveTarget = selectPlan.shouldAutoComposite
    ? attachSameAppCompositeWindows(target, state.targets)
    : target;
const currentFsm = foldOverlayStateIntoStreamFsm(state);
const resetFsm: RemoteWindowStreamMemory = isFsmOpEnabled(
    enabledRemoteWindowStreamOperations(currentFsm, { nowMs: 0, hasTarget: true }), 'confirmCleanup',
  ) ? currentFsm : {
    ...createInitialRemoteWindowStreamMemory(0),
    activeTargetId: effectiveTarget.streamTargetId,
  };
return (selectPlan.disposition === 'rebind-locked-target' && state.phase === 'targetLocked') ? (() => {
    return {
      ...state,
      target: effectiveTarget,
      streamStarted: false,
      streamStatus: 'idle',
      streamId: undefined,
      streamErrorMessage: null,
      streamDegradedMessage: null,
      streamFsm: resetFsm,
    };
  })() : (() => {
return {
    phase: 'targetLocked',
    requestEpoch: state.requestEpoch,
    target: effectiveTarget,
    targets: state.targets,
    mode,
    streamStarted: false,
    streamStatus: 'idle',
    errors: state.errors,
    streamFsm: resetFsm,
  };
})();
})();
}

export function resolveFreshRemoteWindowTarget(
  selectedTarget: RemoteWindowStreamTargetManifest,
  freshTargets: RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest | null {
const exactTarget = freshTargets.find((target) => (
    target.streamTargetId === selectedTarget.streamTargetId
  ));
const selectedVideoTarget = selectedTarget.videoTarget;
const exactWindowMatches = exactTarget
    ? []
    : freshTargets.filter((target) => (
        target.videoTarget.kind === selectedVideoTarget.kind
        && target.videoTarget.windowId === selectedVideoTarget.windowId
        && target.videoTarget.appBundleId === selectedVideoTarget.appBundleId
        && target.videoTarget.pid === selectedVideoTarget.pid
      ));
const appBundleId = selectedVideoTarget.appBundleId?.trim() || '';
const pid = selectedVideoTarget.pid;
const appMatches =
    !exactTarget && exactWindowMatches.length !== 1 && selectedVideoTarget.kind === 'app-window' && appBundleId && pid
      ? freshTargets.filter((target) => (
          target.videoTarget.kind === 'app-window'
          && target.videoTarget.appBundleId?.trim() === appBundleId
          && target.videoTarget.pid === pid
        ))
      : [];
const matchSource = REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS.run(
    REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE,
    {
      hasExactTargetIdMatch: Boolean(exactTarget),
      exactWindowMatchCount: exactWindowMatches.length,
      selectedKind: selectedVideoTarget.kind,
      appBundleId,
      pid,
      appPidMatchCount: appMatches.length,
    },
  );
return (matchSource === 'exact-stream-target-id') ? (() => { return exactTarget || null; })() : (matchSource === 'unique-window-identity') ? (() => { return exactWindowMatches[0] || null; })() : (matchSource === 'unique-app-bundle-pid') ? (() => { return appMatches[0] || null; })() : (() => {
return null;
})();
}

export function selectRemoteWindowTargetFromCatalog(
  state: RemoteWindowOverlayState,
  target: RemoteWindowStreamTargetManifest,
  catalogTargets: RemoteWindowStreamTargetManifest[],
  mode: RemoteWindowOverlayMode,
): RemoteWindowOverlayState {
  const stateWithFreshCatalog = state.phase === 'pickerOpen' || state.phase === 'targetLocked'
    ? { ...state, targets: catalogTargets }
    : state;
  const selected = selectRemoteWindowTarget(stateWithFreshCatalog, target.streamTargetId, mode);
  return selected.phase === 'targetLocked' ? { ...selected, target } : selected;
}

const ITERM2_APP_BUNDLE_ID = 'com.googlecode.iterm2';

export function canResizeRemoteWindowTarget(target: RemoteWindowStreamTargetManifest): boolean {
  return target.videoTarget.kind === 'app-window'
    && target.videoTarget.appBundleId?.trim() !== ITERM2_APP_BUNDLE_ID;
}

export function shouldAutoCompositeRemoteWindowTarget(
  target: RemoteWindowStreamTargetManifest,
): boolean {
  return target.videoTarget.kind !== 'app-window'
    || target.videoTarget.appBundleId?.trim() !== ITERM2_APP_BUNDLE_ID;
}

export function attachSameAppCompositeWindows(
  target: RemoteWindowStreamTargetManifest,
  targets: RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest {
return (target.videoTarget.kind !== 'app-window') ? (() => {
    return target;
  })() : (() => {
const targetAppBundleId = target.videoTarget.appBundleId?.trim();
const originalTargetOwnerName = target.videoTarget.ownerName?.trim();
const targetPid = target.videoTarget.pid;
const activeDisplayBounds = target.capture?.displayBoundsTopLeftPx ?? null;
const activeDisplayId = (target.capture as { displayId?: string | null } | undefined)?.displayId ?? null;
return (!targetAppBundleId) ? (() => {
    return target;
  })() : (() => {
const filteredCandidates = targets.filter((item) => {
return (item.videoTarget.kind !== 'app-window') ? (() => {
      return false;
    })() : (item.streamTargetId === target.streamTargetId) ? (() => {
      return false;
    })() : (() => {
const itemAppBundleId = item.videoTarget.appBundleId?.trim();
return (!itemAppBundleId || itemAppBundleId !== targetAppBundleId) ? (() => {
      return false;
    })() : (targetPid > 0 && item.videoTarget.pid > 0 && item.videoTarget.pid !== targetPid) ? (() => {
      return false;
    })() : (() => {
const b = item.videoTarget.windowBoundsTopLeftPx;
const itemDisplayId = (item.capture as { displayId?: string | null } | undefined)?.displayId ?? null;
return (!isWindowOnActiveTransmissionPage({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      displayId: itemDisplayId,
    }, activeDisplayBounds, activeDisplayId)) ? (() => {
      return false;
    })() : (() => {
return true;
})();
})();
})();
});
const compositeWindows = filteredCandidates
    .filter((item) => {
const itemOwnerName = item.videoTarget.ownerName?.trim();
return (itemOwnerName && originalTargetOwnerName && itemOwnerName !== originalTargetOwnerName) ? (() => {
        return false;
      })() : (() => {
return true;
})();
})
    .map((item) => ({
      windowId: item.videoTarget.windowId,
      title: item.videoTarget.title,
      ownerName: item.videoTarget.ownerName,
      windowBoundsTopLeftPx: item.videoTarget.windowBoundsTopLeftPx,
      cropRectTopLeftPx: item.videoTarget.cropRectTopLeftPx,
    }));
return (compositeWindows.length > 0) ? (() => {
    return { ...target, compositeWindows };
  })() : (() => {
return target;
})();
})();
})();
}

export function admitRemoteWindowStreamStart(
  state: RemoteWindowOverlayState,
  event: Extract<RemoteWindowStreamEvent, { type: 'START_STREAM' | 'SWITCH_TARGET' | 'RETRY' }>,
) {
  return applyRemoteWindowStreamEvent(
    foldOverlayStateIntoStreamFsm(state),
    event,
    { nowMs: 0, hasTarget: state.phase === 'targetLocked' || state.phase === 'pickerOpen' },
  );
}

export function beginRemoteWindowStreamSetup(
  state: RemoteWindowOverlayState,
  streamId: string,
  takeover = false,
  admittedMemory?: RemoteWindowStreamMemory,
): RemoteWindowOverlayState {
const setupPlan = REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS.run(
    REMOTE_WINDOW_STREAM_SETUP_TABLE,
    {
      phase: state.phase,
      rawStreamId: streamId,
      currentStreamId: state.phase === 'targetLocked' ? state.streamId : undefined,
      currentStreamStatus: state.phase === 'targetLocked' ? state.streamStatus : undefined,
    },
  );
return (setupPlan.action === 'ignore-not-locked'
    || setupPlan.action === 'noop-already-active-stream'
    || state.phase !== 'targetLocked') ? (() => {
    return state;
  })() : (setupPlan.action === 'fail-missing-stream-id') ? (() => {
    const errMsg = setupPlan.errorMessage || 'Remote window stream requires streamId';
    const base = foldOverlayStateIntoStreamFsm(state);
    const activeBase = base.state === 'IDLE'
      ? applyRemoteWindowStreamEvent(base, { type: 'LOAD_TARGETS' }, { nowMs: 0, hasTarget: true }).memory
      : base;
    const nextFsm = applyRemoteWindowStreamEvent(
      activeBase,
      { type: 'STREAM_ERROR', message: errMsg },
      { nowMs: 0, hasTarget: true },
    ).memory;
    return {
      ...state,
      streamStarted: false,
      streamStatus: 'error',
      streamErrorMessage: errMsg,
      streamFsm: nextFsm,
    };
  })() : (() => {
const { normalizedStreamId } = setupPlan;
const result = admittedMemory ? { memory: admittedMemory, refusedReason: undefined } : admitRemoteWindowStreamStart(
    state,
    {
      type: 'START_STREAM',
      targetId: state.target.streamTargetId,
      streamId: normalizedStreamId,
      takeover,
    },
  );
return (result.refusedReason) ? (() => { return state; })() : (() => {
const nextFsm = result.memory;
return {
    ...state,
    streamId: normalizedStreamId,
    streamStarted: false,
    streamStatus: 'starting',
    streamErrorMessage: null,
    streamFailureStage: null,
    streamDegradedMessage: null,
    streamHandoff: null,
    streamHandoffErrorMessage: null,
    streamCleanupErrorMessage: null,
    streamFsm: nextFsm,
  };
})();
})();
}

export function beginRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
  admittedMemory?: RemoteWindowStreamMemory,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked'
    || !state.streamId
    || state.streamId !== handoff.previousStreamId) ? (() => {
    return state;
  })() : (() => {
const previousStreamFsm = foldOverlayStateIntoStreamFsm(state);
const result = admittedMemory ? { memory: admittedMemory, refusedReason: undefined } : applyRemoteWindowStreamEvent(
    previousStreamFsm,
    { type: 'SWITCH_TARGET', targetId: handoff.targetId, streamId: handoff.pendingStreamId },
    { nowMs: 0, hasTarget: true },
  );
return (result.refusedReason) ? (() => { return state; })() : (() => {
const nextFsm = result.memory;
return {
    ...state,
    streamHandoff: { ...handoff, previousStreamFsm },
    streamHandoffErrorMessage: null,
    streamFsm: nextFsm,
  };
})();
})();
}

export function attachRemoteWindowStreamReceiver(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== streamId) ? (() => {
    return state;
  })() : (() => {
const nextFsm = applyRemoteWindowStreamEvent(
    foldOverlayStateIntoStreamFsm(state),
    { type: 'OFFER_ACCEPTED' },
    { nowMs: 0, hasTarget: true },
  ).memory;
return {
    ...state,
    streamStarted: true,
    streamStatus: state.streamStatus === 'awaiting-first-frame' ? 'awaiting-first-frame' : 'awaiting-first-data',
    streamErrorMessage: null,
    streamFailureStage: null,
    streamFsm: nextFsm,
  };
})();
}

export function applyRemoteWindowCaptureStarted(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== streamId) ? (() => {
    return state;
  })() : (state.streamStatus === 'streaming' || state.streamStatus === 'error') ? (() => {
    return state;
  })() : (() => {
const nextFsm = applyRemoteWindowStreamEvent(
    foldOverlayStateIntoStreamFsm(state),
    { type: 'OFFER_ACCEPTED' },
    { nowMs: 0, hasTarget: true },
  ).memory;
return {
    ...state,
    streamStarted: true,
    streamStatus: 'awaiting-first-frame',
    streamErrorMessage: null,
    streamFailureStage: null,
    streamFsm: nextFsm,
  };
})();
}

export function applyRemoteWindowFirstDecodedFrame(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== streamId) ? (() => {
    return state;
  })() : (state.streamStatus !== 'awaiting-first-frame' && state.streamStatus !== 'awaiting-first-data') ? (() => {
    return state;
  })() : (() => {
const nextFsm = applyRemoteWindowStreamEvent(
    foldOverlayStateIntoStreamFsm(state),
    { type: 'FIRST_FRAME_RENDERED' },
    { nowMs: 0, hasTarget: true },
  ).memory;
return {
    ...state,
    streamStatus: 'streaming',
    streamFsm: nextFsm,
  };
})();
}

export function degradeRemoteWindowStream(
  state: RemoteWindowOverlayState,
  streamId: string,
  error: unknown,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== streamId) ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    streamDegradedMessage: error instanceof Error ? error.message : String(error),
  };
})();
}

export function commitRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
  committedStreamId: string,
  committedTarget?: RemoteWindowStreamTargetManifest,
  committedTargets?: RemoteWindowStreamTargetManifest[],
  admittedMemory?: RemoteWindowStreamMemory,
): RemoteWindowOverlayState {
const acceptedStreamIds = handoff.acceptedStreamIds && handoff.acceptedStreamIds.length > 0
    ? handoff.acceptedStreamIds
    : [handoff.pendingStreamId];
return (state.phase !== 'targetLocked'
    || !state.streamHandoff
    || state.streamHandoff.epoch !== handoff.epoch
    || state.streamHandoff.pendingStreamId !== handoff.pendingStreamId
    || state.streamHandoff.targetId !== handoff.targetId
    || !acceptedStreamIds.includes(committedStreamId)) ? (() => {
    return state;
  })() : (() => {
const selectedState = committedTarget
    ? selectRemoteWindowTargetFromCatalog(
      state,
      committedTarget,
      committedTargets && committedTargets.length > 0 ? committedTargets : state.targets,
      state.mode,
    )
    : selectRemoteWindowTarget(state, handoff.targetId, state.mode);
const committed = attachRemoteWindowStreamReceiver(
    beginRemoteWindowStreamSetup(
      selectedState,
      committedStreamId,
      false,
      admittedMemory ? { ...admittedMemory, streamId: committedStreamId } : undefined,
    ),
    committedStreamId,
  );
return (committed.phase !== 'targetLocked') ? (() => {
    return committed;
  })() : (() => {
return {
    ...committed,
    streamHandoff: null,
    streamHandoffErrorMessage: null,
  };
})();
})();
}

export function failRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
  error: unknown,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked'
    || !state.streamHandoff
    || state.streamHandoff.epoch !== handoff.epoch
    || state.streamHandoff.pendingStreamId !== handoff.pendingStreamId) ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    streamHandoff: null,
    streamFsm: state.streamHandoff.previousStreamFsm,
    streamHandoffErrorMessage: error instanceof Error ? error.message : String(error),
  };
})();
}

export function failRemoteWindowStreamCleanup(
  state: RemoteWindowOverlayState,
  previousStreamId: string,
  nextStreamId: string,
  error: unknown,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== nextStreamId) ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    streamCleanupErrorMessage: `旧远程窗口流 ${previousStreamId} 清理失败: ${error instanceof Error ? error.message : String(error)}`,
  };
})();
}

export function applyRemoteWindowInputResultTarget(
  state: RemoteWindowOverlayState,
  streamId: string,
  targetId: string,
  target: RemoteWindowStreamTargetManifest,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked'
    || state.streamId !== streamId
    || state.target.streamTargetId !== targetId
    || target.streamTargetId !== targetId) ? (() => {
    return state;
  })() : (() => {
const curBounds = state.target.videoTarget.windowBoundsTopLeftPx;
const nextBounds = target.videoTarget.windowBoundsTopLeftPx;
const sameGeometry = curBounds.x === nextBounds.x
    && curBounds.y === nextBounds.y
    && curBounds.width === nextBounds.width
    && curBounds.height === nextBounds.height
    && state.target.videoTarget.title === target.videoTarget.title;
return (sameGeometry) ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    target,
    targets: upsertRemoteWindowTarget(state.targets, target),
  };
})();
})();
}

export function failRemoteWindowStream(
  state: RemoteWindowOverlayState,
  streamId: string,
  error: unknown,
): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked' || state.streamId !== streamId) ? (() => {
    return state;
  })() : (() => {
const message = error instanceof Error ? error.message : String(error);
const base = foldOverlayStateIntoStreamFsm(state);
const activeBase = base.state === 'IDLE'
    ? applyRemoteWindowStreamEvent(
      base,
      { type: 'START_STREAM', targetId: state.target.streamTargetId, streamId },
      { nowMs: 0, hasTarget: true },
    ).memory
    : base;
const isOccupied = error instanceof Error && error.name === 'remote_window_stream_occupied';
const nextFsm = applyRemoteWindowStreamEvent(
    activeBase,
    isOccupied ? { type: 'STREAM_OCCUPIED', message } : { type: 'STREAM_ERROR', message },
    { nowMs: 0, hasTarget: true },
  ).memory;
return {
    ...state,
    streamStarted: false,
    streamStatus: 'error',
    streamErrorMessage: message,
    streamFailureStage: error && typeof error === 'object' && 'failureStage' in error
      ? (error.failureStage as RemoteWindowStreamFailureStage | null | undefined) ?? null
      : null,
    streamFsm: nextFsm,
  };
})();
}

export function enterRemoteWindowFullscreen(state: RemoteWindowOverlayState): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked') ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    mode: 'fullscreen',
  };
})();
}

export function shrinkRemoteWindowOverlay(state: RemoteWindowOverlayState): RemoteWindowOverlayState {
return (state.phase !== 'targetLocked') ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    mode: 'floating',
  };
})();
}

export function closeRemoteWindowOverlay(state: RemoteWindowOverlayState, awaitCleanup = false): RemoteWindowOverlayState {
  const base = foldOverlayStateIntoStreamFsm(state);
  const nextFsm = base.state === 'IDLE'
    ? base
    : applyRemoteWindowStreamEvent(base, { type: 'STOP_REQUESTED', awaitCleanup }, { nowMs: 0, hasTarget: false }).memory;
  return {
    phase: 'closed',
    requestEpoch: state.requestEpoch + 1,
    streamFsm: nextFsm,
  };
}

export function settleRemoteWindowOverlayStop(
  state: RemoteWindowOverlayState,
  stoppingMemory: RemoteWindowStreamMemory,
  confirmed: boolean,
): RemoteWindowOverlayState {
return (state.streamFsm !== stoppingMemory) ? (() => { return state; })() : (() => {
const result = applyRemoteWindowStreamEvent(stoppingMemory, {
    type: confirmed ? 'CLEANUP_CONFIRMED' : 'CLEANUP_TIMEOUT',
  }, { nowMs: 0, hasTarget: state.phase === 'targetLocked' });
return result.plan ? { ...state, streamFsm: result.memory } : state;
})();
}
