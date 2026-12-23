// @policy-table
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { decideStreamIntentRecovery } from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload } from '../../lib/types';
import { applyRemoteWindowTargetCatalog, beginRemoteWindowTargetEnumeration, resolveFreshRemoteWindowTarget, type RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';

interface RemoteWindowSelectionAdmissionOptions {
  resolveLaunchTarget?: typeof resolveFreshRemoteWindowTarget;
  onStreamPlaying?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  pendingStreamLaunchIntent?: { sessionId: string; nonce: number; target: RemoteWindowStreamTargetManifest } | null;
  onStreamLaunchIntentConsumed?: (nonce: number) => void;
  activeSessionId: string | null | undefined;
  state: RemoteWindowOverlayState;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  requestFreshTargets: (sessionId: string) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  streamEnabled: boolean;
  streamRequestEpochRef: MutableRefObject<number>;
  onAdmitted: (
    target: RemoteWindowStreamTargetManifest,
    catalogTargets: RemoteWindowStreamTargetManifest[],
    streamRequestEpoch: number,
    intent?: 'direct-launch',
  ) => void;
}

export function useRemoteWindowSelectionAdmission({
  resolveLaunchTarget = resolveFreshRemoteWindowTarget,
  pendingStreamLaunchIntent, onStreamLaunchIntentConsumed, onStreamPlaying,
  activeSessionId,
  state,
  setState,
  requestFreshTargets,
  streamEnabled,
  streamRequestEpochRef,
  onAdmitted,
}: RemoteWindowSelectionAdmissionOptions) {
  const onAdmittedRef = useRef(onAdmitted);
  onAdmittedRef.current = onAdmitted;
  const selectionEpochRef = useRef(0);
  const handleSelectTarget = useCallback((selectedTarget: RemoteWindowStreamTargetManifest, intent?: 'direct-launch') => {
const selectionEpoch = ++selectionEpochRef.current;
for (let __policyOnce1 = (state.phase === 'targetLocked' && state.streamStatus === 'starting'
      && state.target.streamTargetId === selectedTarget.streamTargetId && !state.streamHandoff
      && intent !== 'direct-launch') ? 1 : 0; __policyOnce1-- > 0;) {
      const recovery = decideStreamIntentRecovery({
        op: 'reselect-same-app',
        hostReachable: true,
        layoutPartialMissing: false,
        connectionState: 'valid',
        recoveryState: 'in-progress',
        streamHealth: 'stalled-or-muted',
        windowMatch: 'exact',
      });
      for (let __policyOnce1 = (recovery.action === 'focus-existing') ? 1 : 0; __policyOnce1-- > 0;) { return; }
    }
const streamRequestEpoch = streamRequestEpochRef.current;
const catalogTargets = 'targets' in state ? state.targets : [];
const targetSessionId = activeSessionId?.trim() || '';
return (!streamEnabled || !targetSessionId) ? (() => {
      onAdmittedRef.current(selectedTarget, catalogTargets, streamRequestEpoch + 1);
      return;
    })() : (() => {
void requestFreshTargets(targetSessionId).then((payload) => {
return (selectionEpochRef.current !== selectionEpoch || streamRequestEpochRef.current !== streamRequestEpoch) ? (() => {
        return;
      })() : (() => {
const freshTarget = resolveLaunchTarget(selectedTarget, payload.targets);
return (freshTarget) ? (() => {
        ((intent === 'direct-launch') ? (() => { onAdmittedRef.current(freshTarget, payload.targets, streamRequestEpoch + 1, intent); })() : (() => { onAdmittedRef.current(freshTarget, payload.targets, streamRequestEpoch + 1); })());
        return;
      })() : (() => {
const appIdentity = [
        selectedTarget.videoTarget.appBundleId?.trim(),
        selectedTarget.videoTarget.pid ? `pid ${selectedTarget.videoTarget.pid}` : null,
      ].filter(Boolean).join(', ');
const mismatchMsg = `远程窗口已变化，刷新后未找到唯一匹配窗口${appIdentity ? `（${appIdentity}）` : ''}，请重新选择`;
setState((current) => {
return (current.phase === 'pickerOpen') ? (() => {
          return {
            ...current,
            targets: payload.targets,
            errors: payload.errors ?? [],
            errorMessage: mismatchMsg,
          };
        })() : (current.phase === 'targetLocked') ? (() => {
          return {
            ...current,
            targets: payload.targets,
            errors: payload.errors ?? [],
            streamErrorMessage: mismatchMsg,
          };
        })() : (() => {
return current;
})();
});
})();
})();
}).catch((error: unknown) => {
return (selectionEpochRef.current !== selectionEpoch || streamRequestEpochRef.current !== streamRequestEpoch) ? (() => {
        return;
      })() : (() => {
const errMsg = `远程窗口刷新失败：${error instanceof Error ? error.message : String(error)}`;
setState((current) => {
return (current.phase === 'pickerOpen') ? (() => {
          return { ...current, errorMessage: errMsg };
        })() : (current.phase === 'targetLocked') ? (() => {
          return { ...current, streamErrorMessage: errMsg };
        })() : (() => {
return current;
})();
});
})();
});
})();
}, [activeSessionId, onAdmitted, requestFreshTargets, resolveLaunchTarget, setState, state, streamEnabled, streamRequestEpochRef]);

  const lastDirectLaunch = useRef<{ sessionId: string; nonce: number } | null>(null);
  useEffect(() => {
return (!pendingStreamLaunchIntent || pendingStreamLaunchIntent.sessionId !== activeSessionId) ? (() => { return; })() : (() => {
const { sessionId, nonce, target } = pendingStreamLaunchIntent;
return (lastDirectLaunch.current?.sessionId === sessionId && lastDirectLaunch.current.nonce === nonce) ? (() => { return; })() : (() => {
lastDirectLaunch.current = { sessionId, nonce };
setState(current => {
return (current.phase !== 'closed') ? (() => { return current; })() : (() => {
const picker = beginRemoteWindowTargetEnumeration(current);
return applyRemoteWindowTargetCatalog(picker.state, picker.requestEpoch, { requestId: `direct-launch-${nonce}`, targets: [target] });
})();
});
handleSelectTarget(target, 'direct-launch');
onStreamLaunchIntentConsumed?.(nonce);
})();
})();
}, [activeSessionId, handleSelectTarget, onStreamLaunchIntentConsumed, pendingStreamLaunchIntent, setState]);
  const lastPlayback = useRef<{ session: string; stream: string; target: string } | null>(null);
  useEffect(() => {
return (!activeSessionId || !onStreamPlaying || state.phase !== 'targetLocked'
      || state.streamStatus !== 'streaming' || !state.streamId || state.streamHandoff) ? (() => { return; })() : (() => {
const last = lastPlayback.current;
return (last?.session === activeSessionId && last.stream === state.streamId
      && last.target === state.target.streamTargetId) ? (() => { return; })() : (() => {
lastPlayback.current = { session: activeSessionId, stream: state.streamId, target: state.target.streamTargetId };
onStreamPlaying(activeSessionId, state.target);
})();
})();
}, [activeSessionId, onStreamPlaying, state]);
  return handleSelectTarget;
}
