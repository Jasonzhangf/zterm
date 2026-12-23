// @policy-table
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  closeRemoteWindowOverlay,
  settleRemoteWindowOverlayStop,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import type {
  RemoteWindowStopOutcome,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import {
  resolveRemoteWindowCloseResult,
  type RemoteWindowClosePhase,
} from './remote-window-overlay-helpers';

export function stopRemoteWindowOverlayStreams(
  state: RemoteWindowOverlayState,
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>,
  sessionId: string | null | undefined,
  streamIds: ReadonlySet<string>,
  stopStream?: (sessionId: string, streamId: string) => unknown,
) {
const closed = closeRemoteWindowOverlay(state, Boolean(sessionId && stopStream && streamIds.size));
setState(closed);
return (!sessionId || !stopStream || !streamIds.size) ? (() => { return; })() : (() => {
const stoppingMemory = closed.streamFsm!;
void Promise.allSettled(Array.from(streamIds, async (streamId) => {
    const result = await stopStream(sessionId, streamId) as RemoteWindowStopOutcome | undefined;
    return result?.cleanup?.status === 'released';
  })).then((outcomes) => {
    for (const outcome of outcomes) {
      ((outcome.status === 'rejected') ? (() => {
        console.error('[RemoteWindowOverlay] remote stream stop failed:', outcome.reason);
      })() : undefined);
    }
    setState((current) => settleRemoteWindowOverlayStop(
      current, stoppingMemory, outcomes.every((outcome) => outcome.status === 'fulfilled' && outcome.value),
    ));
  });
})();
}

export interface UseRemoteWindowCloseFlowOptions {
  phase: string;
  activeSessionId?: string | null;
  currentLockedStreamId: string | null;
  currentLockedTarget: RemoteWindowStreamTargetManifest | null;
  closeRemoteWindowStream?: (
    sessionId: string,
    streamId: string,
    targetId: string,
  ) => unknown;
  onExplicitClose: () => void;
}

export function useRemoteWindowCloseFlow({
  phase,
  activeSessionId,
  currentLockedStreamId,
  currentLockedTarget,
  closeRemoteWindowStream,
  onExplicitClose,
}: UseRemoteWindowCloseFlowOptions) {
  const [remoteCloseState, setRemoteCloseState] = useState<RemoteWindowClosePhase>({
    phase: 'idle',
  });
  const remoteCloseBusyRef = useRef(false);

  const resetRemoteCloseState = useCallback(() => {
    setRemoteCloseState({ phase: 'idle' });
  }, []);

  const openRemoteCloseConfirm = useCallback(() => {
return (phase !== 'targetLocked' || !currentLockedTarget) ? (() => {
      return;
    })() : (() => {
setRemoteCloseState({ phase: 'confirming' });
})();
}, [currentLockedTarget, phase]);

  const cancelRemoteClose = useCallback(() => {
    setRemoteCloseState((current) =>
      current.phase === 'closing' ? current : { phase: 'idle' },
    );
  }, []);

  const exitFromRemoteCloseOutcome = useCallback(() => {
    setRemoteCloseState({ phase: 'idle' });
    onExplicitClose();
  }, [onExplicitClose]);

  const confirmRemoteClose = useCallback(() => {
return (remoteCloseBusyRef.current) ? (() => {
      return;
    })() : (phase !== 'targetLocked' ||
      !currentLockedTarget ||
      !currentLockedStreamId ||
      !activeSessionId) ? (() => {
      return;
    })() : (!closeRemoteWindowStream) ? (() => {
      setRemoteCloseState({
        phase: 'unsupported',
        message: '当前客户端未接通远端关闭通道，请使用本地退出。',
      });
      return;
    })() : (() => {
remoteCloseBusyRef.current = true;
setRemoteCloseState({ phase: 'closing' });
const targetId = currentLockedTarget.streamTargetId;
void Promise.resolve(
      closeRemoteWindowStream(activeSessionId, currentLockedStreamId, targetId),
    )
      .then((result) => {
const resolution = resolveRemoteWindowCloseResult(result);
return (resolution.kind === 'closed') ? (() => {
          setRemoteCloseState({ phase: 'idle' });
          onExplicitClose();
          return;
        })() : (() => {
setRemoteCloseState({ phase: resolution.phase, message: resolution.message });
})();
})
      .catch((error) => {
        setRemoteCloseState({
          phase: 'failed',
          message: error instanceof Error ? error.message : '远端关闭请求失败。',
        });
      })
      .finally(() => {
        remoteCloseBusyRef.current = false;
      });
})();
}, [
    activeSessionId,
    closeRemoteWindowStream,
    currentLockedStreamId,
    currentLockedTarget,
    onExplicitClose,
    phase,
  ]);

  return {
    remoteCloseState,
    resetRemoteCloseState,
    openRemoteCloseConfirm,
    cancelRemoteClose,
    exitFromRemoteCloseOutcome,
    confirmRemoteClose,
  };
}
