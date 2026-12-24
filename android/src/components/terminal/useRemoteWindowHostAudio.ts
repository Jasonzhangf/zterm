// @policy-table
import { useEffect, useRef, useState } from 'react';
import {
  RemoteAudioPlaybackController,
  readAutoRemoteAudioEnabled,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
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
  const hostRemoteAudioActiveRef = useRef(false);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);

  useEffect(() => {
    const canStreamAudio = Boolean(activeStreamReady && inputAuthorized && activeSessionId && sendStageControl);
    const cmd = resolveRemoteAudioCommand({
      streaming: canStreamAudio,
      desiredEnabled: autoRemoteAudio,
      active: hostRemoteAudioActiveRef.current,
    });
    const win = window as unknown as { __ztermRemoteAudioPlayer?: RemoteAudioPlaybackController };
    ((canStreamAudio && !autoRemoteAudio && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      sendStageControl(activeSessionId, 'remote-audio-stop', {});
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : (cmd === 'start' && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = true;
      ((!win.__ztermRemoteAudioPlayer) ? (() => {
        win.__ztermRemoteAudioPlayer = new RemoteAudioPlaybackController();
      })() : undefined);
      win.__ztermRemoteAudioPlayer.unlock(24000);
      sendStageControl(activeSessionId, 'remote-audio-start', {});
    })() : (() => { ((cmd === 'stop' && activeSessionId && sendStageControl) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      sendStageControl(activeSessionId, 'remote-audio-stop', {});
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : (() => { ((!canStreamAudio && hostRemoteAudioActiveRef.current) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      ((activeSessionId && sendStageControl) ? (() => {
        sendStageControl(activeSessionId, 'remote-audio-stop', {});
      })() : undefined);
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : undefined); })()); })());
  }, [activeSessionId, activeStreamReady, autoRemoteAudio, inputAuthorized, sendStageControl]);

  useEffect(() => () => {
    ((hostRemoteAudioActiveRef.current) ? (() => {
      hostRemoteAudioActiveRef.current = false;
      const win = window as unknown as { __ztermRemoteAudioPlayer?: RemoteAudioPlaybackController };
      win.__ztermRemoteAudioPlayer?.dispose();
      win.__ztermRemoteAudioPlayer = undefined;
    })() : undefined);
  }, []);
}
