import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { RemoteAudioPlaybackController, readAutoRemoteAudioEnabled } from '@zterm/shared';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';
import type { MacVirtualMicController, MacVirtualMicSnapshot } from './MacVirtualMicController';

export interface UseMacRemoteAudioOptions {
  open: boolean;
  streaming: boolean;
  transport: MacRemoteWindowTransportPort | null;
  autoVirtualMic: boolean;
  micSnapshot: MacVirtualMicSnapshot;
  micRef: MutableRefObject<MacVirtualMicController | null>;
}

export function useMacRemoteAudio({
  open,
  streaming,
  transport,
  autoVirtualMic,
  micSnapshot,
  micRef,
}: UseMacRemoteAudioOptions) {
  const remoteAudioPlayerRef = useRef<RemoteAudioPlaybackController | null>(null);
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);

  useEffect(() => {
    if (!open || !transport) {
      remoteAudioPlayerRef.current?.dispose();
      remoteAudioPlayerRef.current = null;
      setRemoteAudioActive(false);
      return;
    }
    const player = new RemoteAudioPlaybackController();
    remoteAudioPlayerRef.current = player;
    const unsub = transport.onServerMessage?.((msg) => {
      const typed = msg as { type?: string; payload?: { active?: boolean; sampleRate?: number; dataBase64?: string } };
      if (typed.type === 'remote-audio-state') {
        setRemoteAudioActive(Boolean(typed.payload?.active));
        return;
      }
      if (typed.type === 'remote-audio-data' && typed.payload?.dataBase64) {
        player.pushPcm16Base64(typed.payload.dataBase64, typed.payload.sampleRate || 24000);
      }
    });
    return () => {
      unsub?.();
      player.dispose();
      if (remoteAudioPlayerRef.current === player) {
        remoteAudioPlayerRef.current = null;
      }
    };
  }, [open, transport]);

  useEffect(() => {
    if (!open || !transport || !streaming) {
      return;
    }
    if (autoVirtualMic && !micSnapshot.active && !micSnapshot.pending) {
      void micRef.current?.start();
    }
    if (autoRemoteAudio && !remoteAudioActive) {
      transport.sendRawJson({ type: 'remote-audio-start' });
    }
  }, [autoRemoteAudio, autoVirtualMic, micRef, micSnapshot.active, micSnapshot.pending, open, remoteAudioActive, streaming, transport]);

  return {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  };
}
