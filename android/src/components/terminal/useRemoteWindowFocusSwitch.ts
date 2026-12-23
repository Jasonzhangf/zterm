// @policy-table
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS } from './remote-window-overlay-constants';
import {
  beginRemoteWindowDualStreamSwitch,
  failRemoteWindowDualStreamSwitch,
  resetRemoteWindowDualStreamSwitch,
  showRemoteWindowOverviewCrop,
  type RemoteWindowDualStreamState,
} from '../../lib/remote-window-dual-stream-runtime';

export interface UseRemoteWindowFocusSwitchOptions {
  activeSessionId: string | null | undefined;
  activeStreamIdRef: RefObject<string | null>;
  activeFocusStreamIdRef: RefObject<string | null>;
  dualStreamState: RemoteWindowDualStreamState;
  setDualStreamState: Dispatch<SetStateAction<RemoteWindowDualStreamState>>;
  setFocusedWindowId: Dispatch<SetStateAction<string | null>>;
  updateFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
  ) => void;
}

export function useRemoteWindowFocusSwitch({
  activeSessionId,
  activeStreamIdRef,
  activeFocusStreamIdRef,
  dualStreamState,
  setDualStreamState,
  setFocusedWindowId,
  updateFocus,
}: UseRemoteWindowFocusSwitchOptions) {
  useEffect(() => {
return (dualStreamState.phase !== 'overview-crop-visible') ? (() => {
      return;
    })() : (() => {
const timer = window.setTimeout(() => {
      setDualStreamState((current) => {
return (current.revision !== dualStreamState.revision || current.phase !== dualStreamState.phase) ? (() => {
          return current;
        })() : (() => {
return resetRemoteWindowDualStreamSwitch(current);
})();
});
    }, REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS);
return () => window.clearTimeout(timer);
})();
}, [dualStreamState.phase, dualStreamState.revision, setDualStreamState]);

  return useCallback((options: {
    target: RemoteWindowStreamTargetManifest | null;
    targetId: string;
    windowId: string;
  }) => {
const focusStreamId = activeFocusStreamIdRef.current || activeStreamIdRef.current;
setFocusedWindowId(options.windowId);
const switchState = showRemoteWindowOverviewCrop(
      beginRemoteWindowDualStreamSwitch(dualStreamState, options.targetId),
      options.targetId,
      options.windowId,
    );
setDualStreamState({ ...switchState, focusStreamId });
return (focusStreamId && options.target && updateFocus && activeSessionId) ? (() => {
      updateFocus(activeSessionId, focusStreamId, options.target, switchState.revision);
      return;
    })() : (() => {
setDualStreamState((current) => failRemoteWindowDualStreamSwitch(
      current,
      !focusStreamId
        ? 'Remote window focus switch requires an active focus stream'
        : !options.target
          ? 'Remote window focus switch target is missing from the catalog'
          : !updateFocus
            ? 'Remote window focus switch transport is unavailable'
            : 'Remote window focus switch requires an active session',
    ));
})();
}, [
    activeFocusStreamIdRef,
    activeSessionId,
    activeStreamIdRef,
    dualStreamState,
    setDualStreamState,
    setFocusedWindowId,
    updateFocus,
  ]);
}
