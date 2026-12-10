import {
  createInitialRemoteWindowStreamMemory,
  enabledRemoteWindowStreamOperations,
  projectStreamLifecycleView,
  type RemoteWindowStreamState,
  type StreamLifecycleView,
} from '@zterm/shared';
import type {
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamFailureStage,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from './types';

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

export function projectRemoteWindowOverlayStreamView(
  state: RemoteWindowOverlayState,
): StreamLifecycleView {
  const base = createInitialRemoteWindowStreamMemory(0);
  if (state.phase === 'targetEnumerating') {
    const mem = { ...base, state: 'LOADING_TARGETS' as const };
    return projectStreamLifecycleView(mem, enabledRemoteWindowStreamOperations(mem, { nowMs: 0, hasTarget: false }));
  }
  if (state.phase !== 'targetLocked') {
    return projectStreamLifecycleView(base, enabledRemoteWindowStreamOperations(base, { nowMs: 0, hasTarget: false }));
  }
  const fsmState: RemoteWindowStreamState = state.streamHandoff
    ? 'SWITCHING_TARGET'
    : OVERLAY_STREAM_STATUS_TO_FSM_STATE[state.streamStatus];
  const mem = {
    ...base,
    state: fsmState,
    activeStreamId: state.streamId,
    activeTargetId: state.target.streamTargetId,
    errorMessage: state.streamErrorMessage ?? null,
  };
  return projectStreamLifecycleView(mem, enabledRemoteWindowStreamOperations(mem, { nowMs: 0, hasTarget: true }));
}

export type RemoteWindowOverlayMode = 'floating' | 'fullscreen';

export interface RemoteWindowStreamHandoffState {
  epoch: number;
  previousStreamId: string;
  pendingStreamId: string;
  acceptedStreamIds?: string[];
  targetId: string;
  status: 'starting';
}

export type RemoteWindowOverlayState =
  | { phase: 'closed'; requestEpoch: number }
  | { phase: 'targetEnumerating'; requestEpoch: number; errorMessage?: string | null }
  | {
      phase: 'pickerOpen';
      requestEpoch: number;
      targets: RemoteWindowStreamTargetManifest[];
      errors: RemoteWindowStreamErrorPayload[];
      errorMessage?: string | null;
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
    };

export const initialRemoteWindowOverlayState: RemoteWindowOverlayState = {
  phase: 'closed',
  requestEpoch: 0,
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
    if (item.streamTargetId !== target.streamTargetId) {
      return item;
    }
    found = true;
    return target;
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
  return {
    requestEpoch,
    state: {
      phase: 'targetEnumerating',
      requestEpoch,
      errorMessage: null,
    },
  };
}

export function applyRemoteWindowTargetCatalog(
  state: RemoteWindowOverlayState,
  requestEpoch: number,
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowOverlayState {
  if (state.requestEpoch !== requestEpoch) {
    return state;
  }
  return {
    phase: 'pickerOpen',
    requestEpoch,
    targets: normalizeTargets(payload.targets),
    errors: normalizeErrors(payload.errors),
    errorMessage: null,
  };
}

export function applyRemoteWindowTargetCatalogSnapshot(
  state: RemoteWindowOverlayState,
  payload: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowOverlayState {
  const targets = normalizeTargets(payload.targets);
  const errors = normalizeErrors(payload.errors);
  if (state.phase === 'pickerOpen') {
    return {
      ...state,
      targets,
      errors,
      errorMessage: null,
    };
  }
  if (state.phase !== 'targetLocked') {
    return state;
  }
  const nextTarget = targets.find((item) => (
    item.streamTargetId === state.target.streamTargetId
  )) || state.target;
  return {
    ...state,
    target: nextTarget,
    targets,
    errors,
  };
}

export function failRemoteWindowTargetCatalog(
  state: RemoteWindowOverlayState,
  requestEpoch: number,
  error: unknown,
): RemoteWindowOverlayState {
  if (state.requestEpoch !== requestEpoch) {
    return state;
  }
  return {
    phase: 'pickerOpen',
    requestEpoch,
    targets: [],
    errors: [],
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

export function selectRemoteWindowTarget(
  state: RemoteWindowOverlayState,
  targetId: string,
  mode: RemoteWindowOverlayMode = 'floating',
): RemoteWindowOverlayState {
  if (state.phase !== 'pickerOpen' && state.phase !== 'targetLocked') {
    return state;
  }
  const target = state.targets.find((item) => item.streamTargetId === targetId) || null;
  if (!target) {
    if (state.phase === 'targetLocked') {
      return {
        ...state,
        streamStatus: 'error',
        streamErrorMessage: 'Selected remote window target is no longer in the catalog',
      };
    }
    return {
      ...state,
      errorMessage: 'Selected remote window target is no longer in the catalog',
    };
  }
  const effectiveTarget = shouldAutoCompositeRemoteWindowTarget(target)
    ? attachSameAppCompositeWindows(target, state.targets)
    : target;
  if (state.phase === 'targetLocked') {
    return {
      ...state,
      target: effectiveTarget,
      streamStarted: false,
      streamStatus: 'idle',
      streamId: undefined,
      streamErrorMessage: null,
      streamDegradedMessage: null,
    };
  }
  return {
    phase: 'targetLocked',
    requestEpoch: state.requestEpoch,
    target: effectiveTarget,
    targets: state.targets,
    mode,
    streamStarted: false,
    streamStatus: 'idle',
    errors: state.errors,
  };
}

export function resolveFreshRemoteWindowTarget(
  selectedTarget: RemoteWindowStreamTargetManifest,
  freshTargets: RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest | null {
  const exactTarget = freshTargets.find((target) => (
    target.streamTargetId === selectedTarget.streamTargetId
  ));
  if (exactTarget) {
    return exactTarget;
  }

  const selectedVideoTarget = selectedTarget.videoTarget;
  const exactWindowMatches = freshTargets.filter((target) => (
    target.videoTarget.kind === selectedVideoTarget.kind
    && target.videoTarget.windowId === selectedVideoTarget.windowId
    && target.videoTarget.appBundleId === selectedVideoTarget.appBundleId
    && target.videoTarget.pid === selectedVideoTarget.pid
  ));
  if (exactWindowMatches.length === 1) {
    return exactWindowMatches[0];
  }

  const appBundleId = selectedVideoTarget.appBundleId?.trim() || '';
  const pid = selectedVideoTarget.pid;
  if (selectedVideoTarget.kind !== 'app-window' || !appBundleId || !pid) {
    return null;
  }
  const appMatches = freshTargets.filter((target) => (
    target.videoTarget.kind === 'app-window'
    && target.videoTarget.appBundleId?.trim() === appBundleId
    && target.videoTarget.pid === pid
  ));
  return appMatches.length === 1 ? appMatches[0] : null;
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

/** iTerm2 is a terminal host; resizing its captured window changes the user's shell geometry. */
export function canResizeRemoteWindowTarget(target: RemoteWindowStreamTargetManifest): boolean {
  return target.videoTarget.kind === 'app-window'
    && target.videoTarget.appBundleId?.trim() !== ITERM2_APP_BUNDLE_ID;
}

/** iTerm2 utility windows (such as Profiles) cannot join a terminal composite. */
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
  if (target.videoTarget.kind !== 'app-window') {
    return target;
  }
  const targetAppBundleId = target.videoTarget.appBundleId?.trim();
  const originalTargetOwnerName = target.videoTarget.ownerName?.trim();
  // 归属未知（appBundleId 为空）时禁止盲目聚合，避免把其他 app 的窗口混进组合
  if (!targetAppBundleId) {
    return target;
  }
  const filteredCandidates = targets.filter((item) => {
      if (item.videoTarget.kind !== 'app-window') {
        return false;
      }
      if (item.streamTargetId === target.streamTargetId) {
        return false;
      }
      const itemAppBundleId = item.videoTarget.appBundleId?.trim();
      if (!itemAppBundleId || itemAppBundleId !== targetAppBundleId) {
        return false;
      }
      return true;
    });
  const compositeWindows = filteredCandidates
    .filter((item) => {
      // 双保险：ownerName 存在时必须一致（避免不同 app 共享/缺失 bundle id 时误聚合）
      const itemOwnerName = item.videoTarget.ownerName?.trim();
      if (itemOwnerName && originalTargetOwnerName && itemOwnerName !== originalTargetOwnerName) {
        return false;
      }
      return true;
    })
    .map((item) => ({
      windowId: item.videoTarget.windowId,
      title: item.videoTarget.title,
      ownerName: item.videoTarget.ownerName,
      windowBoundsTopLeftPx: item.videoTarget.windowBoundsTopLeftPx,
      cropRectTopLeftPx: item.videoTarget.cropRectTopLeftPx,
    }));
  // 双流的 overview 是否启动由 app-window target 类型决定；compositeWindows 只描述
  // 主窗口之外的真实兄弟窗口，不能把主窗口自身塞回列表，否则客户端会绘制重复主缩略图。
  if (compositeWindows.length > 0) {
    return { ...target, compositeWindows };
  }
  if (filteredCandidates.length > compositeWindows.length) {
    // 有候选被 ownerName 不一致过滤掉 → 真的跨 app 误报，绝不聚合。
    return target;
  }
  return target;
}

export function beginRemoteWindowStreamSetup(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked') {
    return state;
  }
  const normalizedStreamId = streamId.trim();
  if (!normalizedStreamId) {
    return {
      ...state,
      streamStarted: false,
      streamStatus: 'error',
      streamErrorMessage: 'Remote window stream requires streamId',
    };
  }
  if (state.streamId === normalizedStreamId && state.streamStatus !== 'error') {
    // The request already began this exact stream. Re-running setup after the
    // start response resolves must not erase a stage the daemon already
    // confirmed (capture-started -> awaiting-first-frame); the decoded-frame
    // event is delivered once and would otherwise be dropped forever.
    return state;
  }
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
  };
}

export function beginRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
): RemoteWindowOverlayState {
  if (
    state.phase !== 'targetLocked'
    || !state.streamId
    || state.streamId !== handoff.previousStreamId
  ) {
    return state;
  }
  return {
    ...state,
    streamHandoff: handoff,
    streamHandoffErrorMessage: null,
  };
}

export function attachRemoteWindowStreamReceiver(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== streamId) {
    return state;
  }
  // Receiver attach is a real transport event; before the capture child reports
  // it started, the stage is "connected, waiting for data".
  return {
    ...state,
    streamStarted: true,
    streamStatus: state.streamStatus === 'awaiting-first-frame' ? 'awaiting-first-frame' : 'awaiting-first-data',
    streamErrorMessage: null,
    streamFailureStage: null,
  };
}

/** daemon 采集已起事件：`awaiting-first-data`/`starting` 进 `awaiting-first-frame`。 */
export function applyRemoteWindowCaptureStarted(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== streamId) {
    return state;
  }
  if (state.streamStatus === 'streaming' || state.streamStatus === 'error') {
    return state;
  }
  return {
    ...state,
    streamStarted: true,
    streamStatus: 'awaiting-first-frame',
    streamErrorMessage: null,
    streamFailureStage: null,
  };
}

/** daemon 首帧事件：`awaiting-first-frame` 才允许进入 `streaming`。 */
export function applyRemoteWindowFirstDecodedFrame(
  state: RemoteWindowOverlayState,
  streamId: string,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== streamId) {
    return state;
  }
  if (state.streamStatus !== 'awaiting-first-frame') {
    return state;
  }
  return {
    ...state,
    streamStatus: 'streaming',
  };
}

export function degradeRemoteWindowStream(
  state: RemoteWindowOverlayState,
  streamId: string,
  error: unknown,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== streamId) {
    return state;
  }
  return {
    ...state,
    streamDegradedMessage: error instanceof Error ? error.message : String(error),
  };
}

export function commitRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
  committedStreamId: string,
  committedTarget?: RemoteWindowStreamTargetManifest,
  committedTargets?: RemoteWindowStreamTargetManifest[],
): RemoteWindowOverlayState {
  const acceptedStreamIds = handoff.acceptedStreamIds && handoff.acceptedStreamIds.length > 0
    ? handoff.acceptedStreamIds
    : [handoff.pendingStreamId];
  if (
    state.phase !== 'targetLocked'
    || !state.streamHandoff
    || state.streamHandoff.epoch !== handoff.epoch
    || state.streamHandoff.pendingStreamId !== handoff.pendingStreamId
    || state.streamHandoff.targetId !== handoff.targetId
    || !acceptedStreamIds.includes(committedStreamId)
  ) {
    return state;
  }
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
    ),
    committedStreamId,
  );
  if (committed.phase !== 'targetLocked') {
    return committed;
  }
  return {
    ...committed,
    streamHandoff: null,
    streamHandoffErrorMessage: null,
  };
}

export function failRemoteWindowStreamHandoff(
  state: RemoteWindowOverlayState,
  handoff: RemoteWindowStreamHandoffState,
  error: unknown,
): RemoteWindowOverlayState {
  if (
    state.phase !== 'targetLocked'
    || !state.streamHandoff
    || state.streamHandoff.epoch !== handoff.epoch
    || state.streamHandoff.pendingStreamId !== handoff.pendingStreamId
  ) {
    return state;
  }
  return {
    ...state,
    streamHandoff: null,
    streamHandoffErrorMessage: error instanceof Error ? error.message : String(error),
  };
}

export function failRemoteWindowStreamCleanup(
  state: RemoteWindowOverlayState,
  previousStreamId: string,
  nextStreamId: string,
  error: unknown,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== nextStreamId) {
    return state;
  }
  return {
    ...state,
    streamCleanupErrorMessage: `旧远程窗口流 ${previousStreamId} 清理失败: ${error instanceof Error ? error.message : String(error)}`,
  };
}

export function applyRemoteWindowInputResultTarget(
  state: RemoteWindowOverlayState,
  streamId: string,
  targetId: string,
  target: RemoteWindowStreamTargetManifest,
): RemoteWindowOverlayState {
  if (
    state.phase !== 'targetLocked'
    || state.streamId !== streamId
    || state.target.streamTargetId !== targetId
    || target.streamTargetId !== targetId
  ) {
    return state;
  }
  const curBounds = state.target.videoTarget.windowBoundsTopLeftPx;
  const nextBounds = target.videoTarget.windowBoundsTopLeftPx;
  const sameGeometry = curBounds.x === nextBounds.x
    && curBounds.y === nextBounds.y
    && curBounds.width === nextBounds.width
    && curBounds.height === nextBounds.height
    && state.target.videoTarget.title === target.videoTarget.title;
  if (sameGeometry) {
    return state;
  }
  return {
    ...state,
    target,
    targets: upsertRemoteWindowTarget(state.targets, target),
  };
}

export function failRemoteWindowStream(
  state: RemoteWindowOverlayState,
  streamId: string,
  error: unknown,
): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked' || state.streamId !== streamId) {
    return state;
  }
  return {
    ...state,
    streamStarted: false,
    streamStatus: 'error',
    streamErrorMessage: error instanceof Error ? error.message : String(error),
    streamFailureStage: error && typeof error === 'object' && 'failureStage' in error
      ? (error.failureStage as RemoteWindowStreamFailureStage | null | undefined) ?? null
      : null,
  };
}

export function enterRemoteWindowFullscreen(state: RemoteWindowOverlayState): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked') {
    return state;
  }
  return {
    ...state,
    mode: 'fullscreen',
  };
}

export function shrinkRemoteWindowOverlay(state: RemoteWindowOverlayState): RemoteWindowOverlayState {
  if (state.phase !== 'targetLocked') {
    return state;
  }
  return {
    ...state,
    mode: 'floating',
  };
}

export function closeRemoteWindowOverlay(state: RemoteWindowOverlayState): RemoteWindowOverlayState {
  return {
    phase: 'closed',
    requestEpoch: state.requestEpoch + 1,
  };
}
