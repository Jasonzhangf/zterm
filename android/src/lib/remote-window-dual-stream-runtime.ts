import {
  runRemoteWindowDualStreamTransitionChip,
  type RemoteWindowDualStreamEvent,
  type WorkspaceStreamAcceptance,
} from './remote-window-dual-stream-chips';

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

type DualStreamEvent = RemoteWindowDualStreamEvent;

function runDualStreamEvent(
  state: RemoteWindowDualStreamState,
  event: DualStreamEvent,
): RemoteWindowDualStreamState {
  // Invalid targets and stale results take precedence over the normal switch;
  // the transition table and ordering live in the Rust workspace chip.
  return runRemoteWindowDualStreamTransitionChip(state, event);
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
