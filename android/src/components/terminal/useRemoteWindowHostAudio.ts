// @policy-pep
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  bindRemoteAudioElement,
  readAutoRemoteAudioEnabled,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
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
  const hostRemoteAudioActiveRef = useRef(false);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);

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
    const enabled = Boolean(activeStreamReady && autoRemoteAudio);
    return bindRemoteAudioElement(el, enabled ? audioTrack : null, enabled);
  }, [activeStreamReady, audioElementRef, audioTrack, autoRemoteAudio]);

  useEffect(() => {
    const canStreamAudio = Boolean(activeStreamReady && inputAuthorized && activeSessionId && sendStageControl);
    const cmd = resolveRemoteAudioCommand({
      streaming: canStreamAudio,
      desiredEnabled: autoRemoteAudio,
      active: hostRemoteAudioActiveRef.current,
    });
    ((canStreamAudio && !autoRemoteAudio && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      sendStageControl(activeSessionId, 'remote-audio-stop', {});
    })() : (cmd === 'start' && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = true;
      sendStageControl(activeSessionId, 'remote-audio-start', {});
    })() : (() => {
      if ((cmd === 'stop' && activeSessionId && sendStageControl)) {
        hostRemoteAudioActiveRef.current = false;
        sendStageControl(activeSessionId, 'remote-audio-stop', {});
      } else if ((!canStreamAudio && hostRemoteAudioActiveRef.current)) {
        hostRemoteAudioActiveRef.current = false;
        if ((activeSessionId && sendStageControl)) sendStageControl(activeSessionId, 'remote-audio-stop', {});
      }
    })());
  }, [activeSessionId, activeStreamReady, autoRemoteAudio, inputAuthorized, sendStageControl]);

  useEffect(() => () => {
    hostRemoteAudioActiveRef.current = false;
  }, []);
}
