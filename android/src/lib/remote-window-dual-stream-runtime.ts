import {
  evaluateFsmTable,
  type FsmTransitionRow,
} from '@zterm/shared';

export type RemoteWindowDualStreamPhase =
  | 'idle'
  | 'switch-requested'
  | 'overview-crop-visible'
  | 'focus-updating'
  | 'focus-ready'
  | 'focus-committed'
  | 'error';

export interface RemoteWindowDualStreamError {
  code: 'stale-focus-result' | 'invalid-focus-result' | 'focus-update-error' | 'workspace-stream-mismatch';
  message: string;
}

export interface RemoteWindowDualStreamState {
  phase: RemoteWindowDualStreamPhase;
  revision: number;
  activeTargetId: string | null;
  pendingTargetId: string | null;
  /** A superseded request was accepted, so the old input target is no longer known. */
  unresolvedAcceptance?: boolean;
  focusStreamId: string | null;
  /** Only a matching stream acceptance or focus-ready reply advances this revision. */
  workspaceReceipt?: { slotId: string; sessionId: string; streamId: string; revision: number };
  overviewCropTargetId: string | null;
  error: RemoteWindowDualStreamError | null;
}

export interface RemoteWindowFocusReadyResult {
  revision: number;
  targetId: string;
  streamId: string;
}

interface DualStreamMemory extends RemoteWindowDualStreamState {
  state: RemoteWindowDualStreamPhase;
}

interface WorkspaceStreamAcceptance {
  slotId: string; sessionId: string; streamId: string; targetId: string;
  returnedStreamId: string; returnedTargetId?: string; returnedOfferStreamId?: string;
  atlas: boolean; receiverAttached: boolean;
}

type DualStreamEvent =
  | { type: 'WORKSPACE_STREAM_ACCEPTED'; result: WorkspaceStreamAcceptance }
  | { type: 'BEGIN_SWITCH'; targetId: string }
  | { type: 'SHOW_OVERVIEW_CROP'; targetId: string; cropTargetId: string }
  | { type: 'MARK_FOCUS_UPDATING' }
  | { type: 'ACCEPT_FOCUS_READY'; result: RemoteWindowFocusReadyResult }
  | { type: 'COMMIT_FOCUS_PROJECTION' }
  | { type: 'FAIL_SWITCH'; message: string }
  | { type: 'RESET_SWITCH' };

export const REMOTE_WINDOW_DUAL_STREAM_TRANSITION_TABLE: readonly FsmTransitionRow<
  RemoteWindowDualStreamPhase,
  DualStreamMemory,
  DualStreamEvent
>[] = [
  // Older single-focus transports bind the receiver to the requested target and
  // return only the receiver and stream ID. An atlas needs the explicit offer.
  {
    from: '*',
    on: 'WORKSPACE_STREAM_ACCEPTED',
    guard: (_m, e) => {
      if (e.type !== 'WORKSPACE_STREAM_ACCEPTED') return false;
      const r = e.result;
      return Boolean(r.slotId && r.sessionId && r.targetId && r.streamId && r.streamId === r.returnedStreamId
        && ((r.returnedTargetId === r.targetId && r.returnedOfferStreamId === r.streamId)
          || (!r.atlas && r.receiverAttached && r.returnedTargetId === undefined && r.returnedOfferStreamId === undefined)));
    },
    to: 'focus-committed',
    reduce: (m, e) => {
      if (e.type !== 'WORKSPACE_STREAM_ACCEPTED') return m;
      const { slotId, sessionId, streamId, targetId } = e.result;
      const revision = m.revision + 1;
      return {
        ...m, state: 'focus-committed', phase: 'focus-committed', revision,
        activeTargetId: targetId, focusStreamId: streamId, workspaceReceipt: { slotId, sessionId, streamId, revision },
        unresolvedAcceptance: false, pendingTargetId: null, overviewCropTargetId: null, error: null,
      };
    },
  },
  {
    from: '*',
    on: 'WORKSPACE_STREAM_ACCEPTED',
    to: 'error',
    reduce: m => ({
      ...m, state: 'error', phase: 'error', revision: m.revision + 1,
      activeTargetId: null, pendingTargetId: null, focusStreamId: null, workspaceReceipt: undefined,
      overviewCropTargetId: null, error: { code: 'workspace-stream-mismatch', message: '串流确认与工作区目标不一致' },
    }),
  },
  // BEGIN_SWITCH: empty targetId -> error
  {
    from: '*',
    on: 'BEGIN_SWITCH',
    guard: (_m, e) => !(e as Extract<DualStreamEvent, { type: 'BEGIN_SWITCH' }>).targetId,
    to: 'error',
    reduce: (m) => ({
      ...m,
      state: 'error',
      phase: 'error',
      error: { code: 'invalid-focus-result', message: 'remote window switch target is empty' },
    }),
  },
  // BEGIN_SWITCH: valid targetId -> switch-requested
  {
    from: '*',
    on: 'BEGIN_SWITCH',
    to: 'switch-requested',
    reduce: (m, e) => {
      const ev = e as Extract<DualStreamEvent, { type: 'BEGIN_SWITCH' }>;
      return {
        ...m,
        state: 'switch-requested',
        phase: 'switch-requested',
        revision: m.revision + 1,
        unresolvedAcceptance: m.phase === 'focus-updating' || m.unresolvedAcceptance === true,
        pendingTargetId: ev.targetId,
        overviewCropTargetId: null,
        error: null,
      };
    },
  },
  // SHOW_OVERVIEW_CROP: matching pendingTargetId -> overview-crop-visible
  {
    from: '*',
    on: 'SHOW_OVERVIEW_CROP',
    guard: (m, e) => m.pendingTargetId === (e as Extract<DualStreamEvent, { type: 'SHOW_OVERVIEW_CROP' }>).targetId,
    to: 'overview-crop-visible',
    reduce: (m, e) => {
      const ev = e as Extract<DualStreamEvent, { type: 'SHOW_OVERVIEW_CROP' }>;
      return {
        ...m,
        state: 'overview-crop-visible',
        phase: 'overview-crop-visible',
        overviewCropTargetId: ev.cropTargetId,
      };
    },
  },
  // MARK_FOCUS_UPDATING: only from switch-requested or overview-crop-visible
  {
    from: ['switch-requested', 'overview-crop-visible'],
    on: 'MARK_FOCUS_UPDATING',
    to: 'focus-updating',
    reduce: (m) => ({
      ...m,
      state: 'focus-updating',
      phase: 'focus-updating',
    }),
  },
  // ACCEPT_FOCUS_READY: stale/mismatched result -> record stale error without advancing phase
  {
    from: '*',
    on: 'ACCEPT_FOCUS_READY',
    guard: (m, e) => {
      const r = (e as Extract<DualStreamEvent, { type: 'ACCEPT_FOCUS_READY' }>).result;
      return r.revision !== m.revision || r.targetId !== m.pendingTargetId || r.streamId !== m.focusStreamId;
    },
    reduce: (m, e) => {
      const r = (e as Extract<DualStreamEvent, { type: 'ACCEPT_FOCUS_READY' }>).result;
      return {
        ...m,
        error: {
          code: 'stale-focus-result',
          message: `ignored focus-ready revision=${r.revision} target=${r.targetId} stream=${r.streamId}`,
        },
      };
    },
  },
  // ACCEPT_FOCUS_READY: valid result -> focus-ready
  {
    from: '*',
    on: 'ACCEPT_FOCUS_READY',
    to: 'focus-ready',
    reduce: (m) => ({
      ...m,
      state: 'focus-ready',
      phase: 'focus-ready',
      error: null,
    }),
  },
  // COMMIT_FOCUS_PROJECTION: only from focus-ready with non-empty pendingTargetId
  {
    from: 'focus-ready',
    on: 'COMMIT_FOCUS_PROJECTION',
    guard: (m) => Boolean(m.pendingTargetId),
    to: 'focus-committed',
    reduce: (m) => ({
      ...m,
      state: 'focus-committed',
      phase: 'focus-committed',
      activeTargetId: m.pendingTargetId,
      ...(m.workspaceReceipt ? { workspaceReceipt: { ...m.workspaceReceipt, revision: m.revision } } : {}),
      unresolvedAcceptance: false,
      pendingTargetId: null,
      overviewCropTargetId: null,
    }),
  },
  // FAIL_SWITCH -> error
  {
    from: '*',
    on: 'FAIL_SWITCH',
    to: 'error',
    reduce: (m, e) => ({
      ...m,
      state: 'error',
      phase: 'error',
      error: {
        code: 'focus-update-error',
        message: (e as Extract<DualStreamEvent, { type: 'FAIL_SWITCH' }>).message,
      },
    }),
  },
  // RESET_SWITCH: recover any in-flight/error phase back to focus-committed (idle & focus-committed untouched)
  {
    from: ['switch-requested', 'overview-crop-visible', 'focus-updating', 'focus-ready', 'error'],
    on: 'RESET_SWITCH',
    guard: (m) => !m.unresolvedAcceptance,
    to: 'focus-committed',
    reduce: (m) => ({
      ...m,
      state: 'focus-committed',
      phase: 'focus-committed',
      pendingTargetId: null,
      overviewCropTargetId: null,
      error: null,
    }),
  },
];

function runDualStreamEvent(
  state: RemoteWindowDualStreamState,
  event: DualStreamEvent,
): RemoteWindowDualStreamState {
  const mem: DualStreamMemory = { ...state, state: state.phase };
  // Invalid targets and stale results take precedence over the normal switch.
  const result = evaluateFsmTable(REMOTE_WINDOW_DUAL_STREAM_TRANSITION_TABLE, mem, event, undefined, undefined, 'ordered');
  if (!result.matched || result.refusedReason !== undefined) {
    return state;
  }
  const { state: _ignored, ...next } = result.memory;
  return next;
}

export function acceptWorkspaceStreamFocus(state: RemoteWindowDualStreamState, result: WorkspaceStreamAcceptance) {
  return runDualStreamEvent(state, { type: 'WORKSPACE_STREAM_ACCEPTED', result });
}

export function beginRemoteWindowDualStreamSwitch(
  state: RemoteWindowDualStreamState,
  targetId: string,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'BEGIN_SWITCH', targetId });
}

export function showRemoteWindowOverviewCrop(
  state: RemoteWindowDualStreamState,
  targetId: string,
  cropTargetId = targetId,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'SHOW_OVERVIEW_CROP', targetId, cropTargetId });
}

export function markRemoteWindowFocusUpdating(
  state: RemoteWindowDualStreamState,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'MARK_FOCUS_UPDATING' });
}

export function acceptRemoteWindowFocusReady(
  state: RemoteWindowDualStreamState,
  result: RemoteWindowFocusReadyResult,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'ACCEPT_FOCUS_READY', result });
}

export function commitRemoteWindowFocusProjection(
  state: RemoteWindowDualStreamState,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'COMMIT_FOCUS_PROJECTION' });
}

export function failRemoteWindowDualStreamSwitch(
  state: RemoteWindowDualStreamState,
  message: string,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'FAIL_SWITCH', message });
}

/**
 * 切流超时/缩回浮窗的兜底重置：把进行中的切流（switch-requested /
 * overview-crop-visible / focus-updating / focus-ready / error）强制拉回
 * focus-committed，保留 activeTargetId（focus 仍指向原窗口），清空
 * pendingTargetId / overviewCropTargetId。idle 或已 committed 时不动。
 */
export function resetRemoteWindowDualStreamSwitch(
  state: RemoteWindowDualStreamState,
): RemoteWindowDualStreamState {
  return runDualStreamEvent(state, { type: 'RESET_SWITCH' });
}
