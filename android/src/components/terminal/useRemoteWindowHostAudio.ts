// @policy-table
import { useEffect, useRef, useState } from 'react';
import {
  RemoteAudioPlaybackController,
  readAutoRemoteAudioEnabled,
  readRemoteAudioRouteMode,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  type RemoteAudioRouteMode,
} from '@zterm/shared';

export interface UseRemoteWindowHostAudioOptions {
  readonly activeStreamReady: boolean;
  readonly inputAuthorized: boolean;
  readonly activeSessionId?: string | null;
  readonly sendStageControl?: (
    sessionId: string,
    type: 'remote-audio-start' | 'remote-audio-stop',
    payload: Record<string, unknown>,
  ) => void;
}

/**
 * Syncs host desktop audio capture (`remote-audio-start` / `remote-audio-stop`)
 * and the client PCM player with active stream readiness and user preference.
 */
export function useRemoteWindowHostAudio({
  activeStreamReady,
  inputAuthorized,
  activeSessionId,
  sendStageControl,
}: UseRemoteWindowHostAudioOptions): void {
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [routeMode, setRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  const hostRemoteAudioActiveRef = useRef(false);
  const lastRouteModeRef = useRef<RemoteAudioRouteMode | null>(null);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);
  useEffect(() => subscribeRemoteAudioRouteMode(setRouteMode), []);

  useEffect(() => {
    const canStreamAudio = Boolean(activeStreamReady && inputAuthorized && activeSessionId && sendStageControl);
    const desiredEnabled = autoRemoteAudio && routeMode !== 'host-only';
    const routeChangedWhileActive = Boolean(
      canStreamAudio && desiredEnabled && hostRemoteAudioActiveRef.current && lastRouteModeRef.current !== routeMode,
    );
    const cmd = resolveRemoteAudioCommand({
      streaming: canStreamAudio,
      desiredEnabled,
      active: hostRemoteAudioActiveRef.current,
    });
    const startPayload = { routeMode, muteHost: routeMode === 'remote-mute-host' };
    const win = window as unknown as { __ztermRemoteAudioPlayer?: RemoteAudioPlaybackController };
    ((canStreamAudio && !desiredEnabled && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = routeMode;
      sendStageControl(activeSessionId, 'remote-audio-stop', { routeMode });
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : ((cmd === 'start' || routeChangedWhileActive) && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = true;
      lastRouteModeRef.current = routeMode;
      ((!win.__ztermRemoteAudioPlayer) ? (() => {
        win.__ztermRemoteAudioPlayer = new RemoteAudioPlaybackController();
      })() : undefined);
      win.__ztermRemoteAudioPlayer.unlock(24000);
      sendStageControl(activeSessionId, 'remote-audio-start', startPayload);
    })() : (() => { ((cmd === 'stop' && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = null;
      sendStageControl(activeSessionId, 'remote-audio-stop', {});
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : (() => { ((!canStreamAudio && hostRemoteAudioActiveRef.current) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = null;
      ((activeSessionId && sendStageControl) ? (() => {
        sendStageControl(activeSessionId, 'remote-audio-stop', {});
      })() : undefined);
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : undefined); })()); })());
  }, [activeSessionId, activeStreamReady, autoRemoteAudio, inputAuthorized, routeMode, sendStageControl]);

  useEffect(() => () => {
    ((hostRemoteAudioActiveRef.current) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = null;
      const win = window as unknown as { __ztermRemoteAudioPlayer?: RemoteAudioPlaybackController };
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : undefined);
  }, []);
}
