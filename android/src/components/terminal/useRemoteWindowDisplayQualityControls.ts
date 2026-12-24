// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readAutoRemoteAudioEnabled,
  subscribeAutoRemoteAudioEnabled,
  writeAutoRemoteAudioEnabled,
} from '@zterm/shared';
import {
  resolveRemoteWindowVideoCapBps,
  resolveRemoteWindowVideoTargetKey,
  type RemoteWindowVideoQualitySettings,
} from '../../lib/remote-window-video-quality';
import {
  readRemoteWindowDisplayOrientation,
  readRemoteWindowResizePolicy,
  readRemoteWindowVideoQualitySettings,
  writeRemoteWindowAudioEnabled,
  writeRemoteWindowDisplayOrientation,
  writeRemoteWindowResizePolicy,
  writeRemoteWindowVideoQualitySettings,
} from './remote-window-overlay-storage';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { RemoteWindowOrientationPolicy, RemoteWindowResizePolicy } from './remote-window-overlay-helpers';

const DEFAULT_QUALITY_SETTINGS: RemoteWindowVideoQualitySettings = {
  preference: 'quality',
  maxBitrateCapMbps: null,
  maxFrameRateFps: 60,
};

export interface RemoteWindowDisplayQualityControls {
  displayOrientation: RemoteWindowOrientationPolicy;
  displayOrientationRef: { readonly current: RemoteWindowOrientationPolicy };
  resizePolicy: RemoteWindowResizePolicy;
  setResizePolicy: (policy: RemoteWindowResizePolicy) => void;
  audioEnabled: boolean;
  setAudioEnabled: (enabled: boolean) => void;
  qualitySettings: RemoteWindowVideoQualitySettings;
  maxBitrateCapBps: number | null;
  setDisplayOrientation: (orientation: RemoteWindowOrientationPolicy) => void;
  commitQualitySettings: (
    settings: RemoteWindowVideoQualitySettings,
  ) => boolean;
}

export interface UseRemoteWindowDisplayQualityControlsOptions {
  target: RemoteWindowStreamTargetManifest | null;
}

export function useRemoteWindowDisplayQualityControls(
  options: UseRemoteWindowDisplayQualityControlsOptions = { target: null },
): RemoteWindowDisplayQualityControls {
  const { target } = options;
  const [displayOrientation, setDisplayOrientationState] = useState<RemoteWindowOrientationPolicy>(
    () => readRemoteWindowDisplayOrientation(),
  );
  const [resizePolicy, setResizePolicyState] = useState<RemoteWindowResizePolicy>(
    () => readRemoteWindowResizePolicy(),
  );
  const [audioEnabled, setAudioEnabledState] = useState<boolean>(
    () => readAutoRemoteAudioEnabled(),
  );
  useEffect(() => subscribeAutoRemoteAudioEnabled(setAudioEnabledState), []);
  const [qualitySettings, setQualitySettings] = useState<RemoteWindowVideoQualitySettings>(
    () => target ? readRemoteWindowVideoQualitySettings(target) : DEFAULT_QUALITY_SETTINGS,
  );
  const targetKey = target ? resolveRemoteWindowVideoTargetKey(target) : null;
  const loadedTargetKeyRef = useRef<string | null>(targetKey);
  const displayOrientationRef = useRef(displayOrientation);

  // Reload the committed settings when the selected remote target changes.
  useEffect(() => {
return (!targetKey || targetKey === loadedTargetKeyRef.current) ? (() => {
      return;
    })() : (() => {
loadedTargetKeyRef.current = targetKey;
setQualitySettings(readRemoteWindowVideoQualitySettings(target as RemoteWindowStreamTargetManifest));
})();
}, [target, targetKey]);

  useEffect(() => {
    displayOrientationRef.current = displayOrientation;
  }, [displayOrientation]);

  // The cap is a render-path derivation of the committed Mbps setting, so a
  // commit is never read one render late through a synced ref.
  const maxBitrateCapBps = qualitySettings.maxBitrateCapMbps === null
    ? null
    : resolveRemoteWindowVideoCapBps(qualitySettings.maxBitrateCapMbps);

  const setResizePolicy = useCallback((policy: RemoteWindowResizePolicy) => {
    setResizePolicyState(policy);
    writeRemoteWindowResizePolicy(policy);
  }, []);

  const setAudioEnabled = useCallback((enabled: boolean) => {
    setAudioEnabledState(enabled);
    writeAutoRemoteAudioEnabled(enabled);
    writeRemoteWindowAudioEnabled(enabled);
  }, []);

  const setDisplayOrientation = useCallback((orientation: RemoteWindowOrientationPolicy) => {
    displayOrientationRef.current = orientation;
    setDisplayOrientationState(orientation);
    writeRemoteWindowDisplayOrientation(orientation);
  }, []);

  // Apply persists the desired truth and updates the single committed state in
  // one action. Drafts and Cancel never reach this entry point.
  const commitQualitySettings = useCallback((settings: RemoteWindowVideoQualitySettings) => {
return (!writeRemoteWindowVideoQualitySettings(target as RemoteWindowStreamTargetManifest, settings)) ? (() => {
      return false;
    })() : (() => {
setQualitySettings(settings);
return true;
})();
}, [target]);

  return {
    displayOrientation,
    displayOrientationRef,
    resizePolicy,
    setResizePolicy,
    audioEnabled,
    setAudioEnabled,
    qualitySettings,
    maxBitrateCapBps,
    setDisplayOrientation,
    commitQualitySettings,
  };
}
