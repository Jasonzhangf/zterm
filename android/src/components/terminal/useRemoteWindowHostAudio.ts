// @policy-pep
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  bindRemoteAudioElement,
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
  readonly mediaStream?: MediaStream | null;
  readonly audioElementRef?: RefObject<HTMLAudioElement | null>;
  readonly sendStageControl?: (
    sessionId: string,
    type: 'remote-audio-start' | 'remote-audio-stop',
    payload: Record<string, unknown>,
  ) => void;
}

/**
 * Syncs host desktop audio capture (`remote-audio-start` / `remote-audio-stop`)
 * and binds the negotiated WebRTC `audio/opus` track to the dedicated `<audio>` element.
 */
export function useRemoteWindowHostAudio({
  activeStreamReady,
  inputAuthorized,
  activeSessionId,
  mediaStream,
  audioElementRef,
  sendStageControl,
}: UseRemoteWindowHostAudioOptions): void {
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [audioTrack, setAudioTrack] = useState<MediaStreamTrack | null>(null);
  const [routeMode, setRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  const hostRemoteAudioActiveRef = useRef(false);
  const lastRouteModeRef = useRef<RemoteAudioRouteMode | null>(null);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);
  useEffect(() => subscribeRemoteAudioRouteMode(setRouteMode), []);

  useEffect(() => {
    const syncTrack = () => {
      const tracks = typeof mediaStream?.getAudioTracks === 'function' ? mediaStream.getAudioTracks() : [];
      setAudioTrack(tracks[0] ?? null);
    };
    syncTrack();
    if (!mediaStream || typeof mediaStream.addEventListener !== 'function') {
      return undefined;
    }
    mediaStream.addEventListener('addtrack', syncTrack);
    mediaStream.addEventListener('removetrack', syncTrack);
    return () => {
      mediaStream.removeEventListener('addtrack', syncTrack);
      mediaStream.removeEventListener('removetrack', syncTrack);
    };
  }, [mediaStream]);

  useEffect(() => {
    const el = audioElementRef?.current ?? null;
    const enabled = Boolean(activeStreamReady && autoRemoteAudio && routeMode !== 'host-only');
    return bindRemoteAudioElement(el, enabled ? audioTrack : null, enabled);
  }, [activeStreamReady, audioElementRef, audioTrack, autoRemoteAudio, routeMode]);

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
    ((canStreamAudio && !desiredEnabled && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = routeMode;
      sendStageControl(activeSessionId, 'remote-audio-stop', { routeMode });
    })() : ((cmd === 'start' || routeChangedWhileActive) && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = true;
      lastRouteModeRef.current = routeMode;
      sendStageControl(activeSessionId, 'remote-audio-start', startPayload);
    })() : (() => {
      if (cmd === 'stop' && activeSessionId && sendStageControl) {
        hostRemoteAudioActiveRef.current = false;
        lastRouteModeRef.current = null;
        sendStageControl(activeSessionId, 'remote-audio-stop', {});
      } else if (!canStreamAudio && hostRemoteAudioActiveRef.current) {
        hostRemoteAudioActiveRef.current = false;
        lastRouteModeRef.current = null;
        if (activeSessionId && sendStageControl) sendStageControl(activeSessionId, 'remote-audio-stop', {});
      }
    })());
  }, [activeSessionId, activeStreamReady, autoRemoteAudio, inputAuthorized, routeMode, sendStageControl]);

  useEffect(() => () => {
    hostRemoteAudioActiveRef.current = false;
    lastRouteModeRef.current = null;
  }, []);
}
