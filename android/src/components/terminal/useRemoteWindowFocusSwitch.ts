import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { AtlasPolicyOverride } from '@zterm/shared';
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
  atlasPrimaryTargetIds?: readonly string[];
  atlasPolicyOverride?: AtlasPolicyOverride;
  updateFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
    confirmWorkspaceFocus?: boolean,
    atlasOptions?: { primaryTargetIds?: string[]; atlasPolicyOverride?: AtlasPolicyOverride },
  ) => void;
}

export function useRemoteWindowFocusSwitch({
  activeSessionId,
  activeStreamIdRef,
  activeFocusStreamIdRef,
  dualStreamState,
  setDualStreamState,
  setFocusedWindowId,
  atlasPrimaryTargetIds,
  atlasPolicyOverride,
  updateFocus,
}: UseRemoteWindowFocusSwitchOptions) {
  useEffect(() => {
if ((dualStreamState.phase !== 'overview-crop-visible')) return undefined;
const timer = window.setTimeout(() => {
      setDualStreamState((current) => (current.revision !== dualStreamState.revision || current.phase !== dualStreamState.phase) ? (current) : (resetRemoteWindowDualStreamSwitch(current)));
    }, REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS);
return () => window.clearTimeout(timer);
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
if ((focusStreamId && options.target && updateFocus && activeSessionId)) {
const hasAtlasOpts = Boolean(atlasPrimaryTargetIds?.length || atlasPolicyOverride);
if (hasAtlasOpts) {
  const mergedPrimaryTargetIds = atlasPrimaryTargetIds?.length
    ? Array.from(new Set([...atlasPrimaryTargetIds, options.targetId]))
    : undefined;
  updateFocus(activeSessionId, focusStreamId, options.target, switchState.revision, undefined, {
    ...(mergedPrimaryTargetIds?.length ? { primaryTargetIds: mergedPrimaryTargetIds } : {}),
    ...(atlasPolicyOverride ? { atlasPolicyOverride } : {}),
  });
} else {
  updateFocus(activeSessionId, focusStreamId, options.target, switchState.revision);
}
return;
}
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
return undefined;
}, [
    activeFocusStreamIdRef,
    activeSessionId,
    activeStreamIdRef,
    atlasPolicyOverride,
    atlasPrimaryTargetIds,
    dualStreamState,
    setDualStreamState,
    setFocusedWindowId,
    updateFocus,
  ]);
}
