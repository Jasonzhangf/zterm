import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload } from '../../lib/types';
import { resolveFreshRemoteWindowTarget, type RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';

interface RemoteWindowSelectionAdmissionOptions {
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
  ) => void;
}

export function useRemoteWindowSelectionAdmission({
  pendingStreamLaunchIntent, onStreamLaunchIntentConsumed, onStreamPlaying,
  activeSessionId,
  state,
  setState,
  requestFreshTargets,
  streamEnabled,
  streamRequestEpochRef,
  onAdmitted,
}: RemoteWindowSelectionAdmissionOptions) {
  const handleSelectTarget = useCallback((selectedTarget: RemoteWindowStreamTargetManifest) => {
    // A repeated selection must not invalidate the offer still owned by this target.
    if (state.phase === 'targetLocked' && state.streamStatus === 'starting'
      && state.target.streamTargetId === selectedTarget.streamTargetId && !state.streamHandoff) return;
    const streamRequestEpoch = ++streamRequestEpochRef.current;
    const catalogTargets = 'targets' in state ? state.targets : [];
    const targetSessionId = activeSessionId?.trim() || '';
    if (!streamEnabled || !targetSessionId) {
      onAdmitted(selectedTarget, catalogTargets, streamRequestEpoch);
      return;
    }

    // Admission re-reads the daemon-owned snapshot to confirm the selected
    // identity; it never asks the daemon to enumerate on the client's behalf.
    void requestFreshTargets(targetSessionId).then((payload) => {
      if (streamRequestEpochRef.current !== streamRequestEpoch) {
        return;
      }
      const freshTarget = resolveFreshRemoteWindowTarget(selectedTarget, payload.targets);
      if (freshTarget) {
        onAdmitted(freshTarget, payload.targets, streamRequestEpoch);
        return;
      }
      const appIdentity = [
        selectedTarget.videoTarget.appBundleId?.trim(),
        selectedTarget.videoTarget.pid ? `pid ${selectedTarget.videoTarget.pid}` : null,
      ].filter(Boolean).join(', ');
      const mismatchMsg = `远程窗口已变化，刷新后未找到唯一匹配窗口${appIdentity ? `（${appIdentity}）` : ''}，请重新选择`;
      setState((current) => {
        if (current.phase === 'pickerOpen') {
          return {
            ...current,
            targets: payload.targets,
            errors: payload.errors ?? [],
            errorMessage: mismatchMsg,
          };
        }
        if (current.phase === 'targetLocked') {
          return {
            ...current,
            targets: payload.targets,
            errors: payload.errors ?? [],
            streamErrorMessage: mismatchMsg,
          };
        }
        return current;
      });
    }).catch((error: unknown) => {
      if (streamRequestEpochRef.current !== streamRequestEpoch) {
        return;
      }
      const errMsg = `远程窗口刷新失败：${error instanceof Error ? error.message : String(error)}`;
      setState((current) => {
        if (current.phase === 'pickerOpen') {
          return { ...current, errorMessage: errMsg };
        }
        if (current.phase === 'targetLocked') {
          return { ...current, streamErrorMessage: errMsg };
        }
        return current;
      });
    });
  }, [activeSessionId, onAdmitted, requestFreshTargets, setState, state, streamEnabled, streamRequestEpochRef]);

  const lastDirectLaunch = useRef<{ sessionId: string; nonce: number } | null>(null);
  useEffect(() => {
    if (!pendingStreamLaunchIntent || pendingStreamLaunchIntent.sessionId !== activeSessionId) return;
    const { sessionId, nonce, target } = pendingStreamLaunchIntent;
    if (lastDirectLaunch.current?.sessionId === sessionId && lastDirectLaunch.current.nonce === nonce) return;
    lastDirectLaunch.current = { sessionId, nonce };
    setState(current => current.phase === 'closed'
      ? { phase: 'pickerOpen', requestEpoch: current.requestEpoch + 1, targets: [target], errors: [] }
      : current);
    handleSelectTarget(target);
    onStreamLaunchIntentConsumed?.(nonce);
  }, [activeSessionId, handleSelectTarget, onStreamLaunchIntentConsumed, pendingStreamLaunchIntent, setState]);
  const lastPlayback = useRef<{ session: string; stream: string; target: string } | null>(null);
  useEffect(() => {
    if (!activeSessionId || !onStreamPlaying || state.phase !== 'targetLocked'
      || state.streamStatus !== 'streaming' || !state.streamId || state.streamHandoff) return;
    const last = lastPlayback.current;
    if (last?.session === activeSessionId && last.stream === state.streamId
      && last.target === state.target.streamTargetId) return;
    lastPlayback.current = { session: activeSessionId, stream: state.streamId, target: state.target.streamTargetId };
    onStreamPlaying(activeSessionId, state.target);
  }, [activeSessionId, onStreamPlaying, state]);
  return handleSelectTarget;
}
