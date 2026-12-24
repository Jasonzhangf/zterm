// @policy-table
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  RemoteAudioPlaybackController,
  readAutoRemoteAudioEnabled,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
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
  const autoRemoteAudioRef = useRef<boolean>(autoRemoteAudio);
  autoRemoteAudioRef.current = autoRemoteAudio;
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);
  const autoMicTriggeredRef = useRef(false);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);

  useEffect(() => {
    ((!open || !streaming || !transport) ? (() => {
      autoMicTriggeredRef.current = false;
    })() : undefined);
  }, [open, streaming, transport]);

  useEffect(() => {
    ((!autoVirtualMic) ? (() => {
      autoMicTriggeredRef.current = false;
    })() : undefined);
  }, [autoVirtualMic]);

  useEffect(() => {
    return (!open || !transport) ? (() => {
      setRemoteAudioActive(false);
      return;
    })() : (() => {
      const unsub = transport.onServerMessage?.((msg) => {
        const typed = msg as { type?: string; payload?: { active?: boolean; sampleRate?: number; dataBase64?: string } };
        return (typed.type === 'remote-audio-state') ? (() => {
          const isActive = Boolean(typed.payload?.active);
          const allowed = autoRemoteAudioRef.current && readAutoRemoteAudioEnabled();
          ((isActive && !allowed) ? (() => {
            setRemoteAudioActive(false);
            remoteAudioPlayerRef.current?.dispose();
            remoteAudioPlayerRef.current = null;
            transport.sendRawJson({ type: 'remote-audio-stop' });
          })() : (() => {
            setRemoteAudioActive(isActive);
          })());
          return;
        })() : (() => {
          ((typed.type === 'remote-audio-data' && typed.payload?.dataBase64 && autoRemoteAudioRef.current && readAutoRemoteAudioEnabled()) ? (() => {
            remoteAudioPlayerRef.current?.pushPcm16Base64(typed.payload.dataBase64, typed.payload.sampleRate || 24000);
          })() : undefined);
        })();
      });
      return () => {
        unsub?.();
      };
    })();
  }, [open, transport]);

  useEffect(() => {
    const boundClient = clientRef?.current ?? null;
    return (!open || !transport || !autoRemoteAudio) ? (() => {
      boundClient?.setAudioBinaryHandler?.(null);
      remoteAudioPlayerRef.current?.dispose();
      remoteAudioPlayerRef.current = null;
      return;
    })() : (() => {
      const player = new RemoteAudioPlaybackController();
      remoteAudioPlayerRef.current = player;
      boundClient?.setAudioBinaryHandler?.((frame) => {
        ((autoRemoteAudioRef.current && readAutoRemoteAudioEnabled()) ? (() => {
          player.pushPcm16Binary(frame);
        })() : undefined);
      });
      return () => {
        boundClient?.setAudioBinaryHandler?.(null);
        player.dispose();
        ((remoteAudioPlayerRef.current === player) ? (() => {
          remoteAudioPlayerRef.current = null;
        })() : undefined);
      };
    })();
  }, [autoRemoteAudio, clientRef, open, streaming, transport]);

  useEffect(() => {
    return (!open || !transport || !streaming) ? (() => {
      return;
    })() : (() => {
      ((autoVirtualMic && !autoMicTriggeredRef.current) ? (() => {
        autoMicTriggeredRef.current = true;
        ((!micSnapshot.active && !micSnapshot.pending) ? (() => {
          void micRef.current?.start();
        })() : undefined);
      })() : undefined);
      const cmd = resolveRemoteAudioCommand({
        streaming: open && streaming,
        desiredEnabled: autoRemoteAudio,
        active: remoteAudioActive,
      });
      ((!autoRemoteAudio) ? (() => {
        transport.sendRawJson({ type: 'remote-audio-stop' });
      })() : (cmd === 'start') ? (() => {
        remoteAudioPlayerRef.current?.unlock(24000);
        transport.sendRawJson({ type: 'remote-audio-start' });
      })() : (() => { ((cmd === 'stop') ? (() => {
        transport.sendRawJson({ type: 'remote-audio-stop' });
      })() : undefined); })());
    })();
  }, [autoRemoteAudio, autoVirtualMic, micRef, open, remoteAudioActive, streaming, transport]);

  return {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  };
}
