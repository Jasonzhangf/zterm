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
 * via the single `RemoteAudioStreamPolicy` PDP and binds the negotiated WebRTC
 * `audio/opus` track to the dedicated `<audio>` element.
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
    const routeChanged = lastRouteModeRef.current !== null && lastRouteModeRef.current !== routeMode;
    const cmd = resolveRemoteAudioCommand({
      streaming: canStreamAudio,
      desiredEnabled,
      active: hostRemoteAudioActiveRef.current,
      routeChanged,
    });
    const emit = (type: 'remote-audio-start' | 'remote-audio-stop', payload: Record<string, unknown>) => {
      if (activeSessionId && sendStageControl) {
        sendStageControl(activeSessionId, type, payload);
      }
    };
    if (cmd === 'start') {
      hostRemoteAudioActiveRef.current = true;
      lastRouteModeRef.current = routeMode;
      emit('remote-audio-start', { routeMode, muteHost: routeMode === 'remote-mute-host' });
      return;
    }
    if (cmd === 'stop') {
      hostRemoteAudioActiveRef.current = false;
      lastRouteModeRef.current = canStreamAudio ? routeMode : null;
      emit('remote-audio-stop', canStreamAudio ? { routeMode } : {});
      return;
    }
    // Emit initial explicit stop when disabled on a fresh ready stream so host stays unmuted.
    if (canStreamAudio && !desiredEnabled && lastRouteModeRef.current !== routeMode) {
      lastRouteModeRef.current = routeMode;
      emit('remote-audio-stop', { routeMode });
    }
  }, [activeSessionId, activeStreamReady, autoRemoteAudio, inputAuthorized, routeMode, sendStageControl]);

  useEffect(() => () => {
    hostRemoteAudioActiveRef.current = false;
    lastRouteModeRef.current = null;
  }, []);
}
