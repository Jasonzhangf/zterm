import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload } from '../../lib/types';
import { resolveFreshRemoteWindowTarget, type RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';

interface RemoteWindowSelectionAdmissionOptions {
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
  return useCallback((selectedTarget: RemoteWindowStreamTargetManifest) => {
    // Catalog freshness does not supersede an already admitted stream operation.
    const selectionEpoch = ++selectionEpochRef.current;
    const streamRequestEpoch = streamRequestEpochRef.current;
    const catalogTargets = 'targets' in state ? state.targets : [];
    const targetSessionId = activeSessionId?.trim() || '';
    if (!streamEnabled || !targetSessionId) {
      onAdmittedRef.current(selectedTarget, catalogTargets, streamRequestEpoch + 1);
      return;
    }

    // Admission re-reads the daemon-owned snapshot to confirm the selected
    // identity; it never asks the daemon to enumerate on the client's behalf.
    void requestFreshTargets(targetSessionId).then((payload) => {
      if (selectionEpochRef.current !== selectionEpoch || streamRequestEpochRef.current !== streamRequestEpoch) {
        return;
      }
      const freshTarget = resolveFreshRemoteWindowTarget(selectedTarget, payload.targets);
      if (freshTarget) {
        onAdmittedRef.current(freshTarget, payload.targets, streamRequestEpoch + 1);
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
      if (selectionEpochRef.current !== selectionEpoch || streamRequestEpochRef.current !== streamRequestEpoch) {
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
}
