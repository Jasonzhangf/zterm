import { evalNetworkWasm } from '@zterm/shared';
import type {
  RemoteWindowDualStreamState,
  RemoteWindowFocusReadyResult,
} from './remote-window-dual-stream-runtime';

export interface WorkspaceStreamAcceptance {
  slotId: string; sessionId: string; streamId: string; targetId: string;
  returnedStreamId: string; returnedTargetId?: string; returnedOfferStreamId?: string;
  atlas: boolean; receiverAttached: boolean;
}

export type RemoteWindowDualStreamEvent =
  | { type: 'WORKSPACE_STREAM_ACCEPTED'; result: WorkspaceStreamAcceptance }
  | { type: 'BEGIN_SWITCH'; targetId: string }
  | { type: 'SHOW_OVERVIEW_CROP'; targetId: string; cropTargetId: string }
  | { type: 'MARK_FOCUS_UPDATING' }
  | { type: 'ACCEPT_FOCUS_READY'; result: RemoteWindowFocusReadyResult }
  | { type: 'COMMIT_FOCUS_PROJECTION' }
  | { type: 'FAIL_SWITCH'; message: string }
  | { type: 'RESET_SWITCH' };

export interface RemoteWindowDualStreamTransitionOutput {
  matched: boolean;
  next: RemoteWindowDualStreamState;
}

export function runRemoteWindowDualStreamTransitionChip(
  state: RemoteWindowDualStreamState,
  event: RemoteWindowDualStreamEvent,
): RemoteWindowDualStreamState {
  const out = evalNetworkWasm<
    { state: RemoteWindowDualStreamState; event: RemoteWindowDualStreamEvent },
    RemoteWindowDualStreamTransitionOutput
  >('android_remote_window_dual_stream_transition', { state, event });
  return out.matched ? out.next : state;
}
