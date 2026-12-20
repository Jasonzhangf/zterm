import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  RemoteAudioPlaybackController,
  readAutoRemoteAudioEnabled,
  remoteAutoAudioSignalChannel,
  resolveRemoteAudioCommand,
} from '@zterm/shared';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';
import type { MacVirtualMicController, MacVirtualMicSnapshot } from './MacVirtualMicController';

export interface MacRemoteAudioBinaryPort {
  setAudioBinaryHandler?: (handler: ((frame: ArrayBuffer | Uint8Array) => void) | null) => void;
}

export interface UseMacRemoteAudioOptions {
  open: boolean;
  streaming: boolean;
  transport: MacRemoteWindowTransportPort | null;
  clientRef?: MutableRefObject<MacRemoteAudioBinaryPort | null>;
  autoVirtualMic: boolean;
  micSnapshot: MacVirtualMicSnapshot;
  micRef: MutableRefObject<MacVirtualMicController | null>;
}

export function useMacRemoteAudio({
  open,
  streaming,
  transport,
  clientRef,
  autoVirtualMic,
  micSnapshot,
  micRef,
}: UseMacRemoteAudioOptions) {
  const remoteAudioPlayerRef = useRef<RemoteAudioPlaybackController | null>(null);
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);
  const autoMicTriggeredRef = useRef(false);

  useEffect(() => remoteAutoAudioSignalChannel.subscribe(setAutoRemoteAudio), []);

  useEffect(() => {
    if (!open || !streaming || !transport) {
      autoMicTriggeredRef.current = false;
    }
  }, [open, streaming, transport]);

  useEffect(() => {
    if (!autoVirtualMic) {
      autoMicTriggeredRef.current = false;
    }
  }, [autoVirtualMic]);

  useEffect(() => {
    if (!open || !transport) {
      remoteAudioPlayerRef.current?.dispose();
      remoteAudioPlayerRef.current = null;
      setRemoteAudioActive(false);
      return;
    }
    const player = new RemoteAudioPlaybackController();
    remoteAudioPlayerRef.current = player;
    const boundClient = clientRef?.current ?? null;
    boundClient?.setAudioBinaryHandler?.((frame) => {
      player.pushPcm16Binary(frame);
    });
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
      boundClient?.setAudioBinaryHandler?.(null);
      unsub?.();
      player.dispose();
      if (remoteAudioPlayerRef.current === player) {
        remoteAudioPlayerRef.current = null;
      }
    };
  }, [clientRef, open, transport]);

  useEffect(() => {
    if (!open || !transport || !streaming) {
      return;
    }
    if (autoVirtualMic && !autoMicTriggeredRef.current) {
      autoMicTriggeredRef.current = true;
      if (!micSnapshot.active && !micSnapshot.pending) {
        void micRef.current?.start();
      }
    }
    const cmd = resolveRemoteAudioCommand({
      streaming: open && streaming,
      desiredEnabled: autoRemoteAudio,
      active: remoteAudioActive,
    });
    if (cmd === 'start') {
      remoteAudioPlayerRef.current?.unlock(24000);
      transport.sendRawJson({ type: 'remote-audio-start' });
    } else if (cmd === 'stop') {
      transport.sendRawJson({ type: 'remote-audio-stop' });
    }
  }, [autoRemoteAudio, autoVirtualMic, micRef, open, remoteAudioActive, streaming, transport]);

  return {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  };
}
