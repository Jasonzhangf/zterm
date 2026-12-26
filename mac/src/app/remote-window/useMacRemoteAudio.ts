// @policy-pep
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  bindRemoteAudioElement,
  readAutoRemoteAudioEnabled,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
} from '@zterm/shared';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';
import type { MacVirtualMicController, MacVirtualMicSnapshot } from './MacVirtualMicController';

export interface UseMacRemoteAudioOptions {
  open: boolean;
  streaming: boolean;
  transport: MacRemoteWindowTransportPort | null;
  audioTrack?: MediaStreamTrack | null;
  audioElRef?: MutableRefObject<HTMLAudioElement | null>;
  autoVirtualMic: boolean;
  micSnapshot: MacVirtualMicSnapshot;
  micRef: MutableRefObject<MacVirtualMicController | null>;
}

export function useMacRemoteAudio({
  open,
  streaming,
  transport,
  audioTrack,
  audioElRef,
  autoVirtualMic,
  micSnapshot,
  micRef,
}: UseMacRemoteAudioOptions) {
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const autoRemoteAudioRef = useRef<boolean>(autoRemoteAudio);
  autoRemoteAudioRef.current = autoRemoteAudio;
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);
  const autoMicTriggeredRef = useRef(false);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);

  useEffect(() => {
    if ((!open || !streaming || !transport)) autoMicTriggeredRef.current = false;
  }, [open, streaming, transport]);

  useEffect(() => {
    if ((!autoVirtualMic)) autoMicTriggeredRef.current = false;
  }, [autoVirtualMic]);

  useEffect(() => (!open || !transport) ? (() => {
    setRemoteAudioActive(false);
    return;
  })() : (() => {
    const unsub = transport.onServerMessage?.((msg) => {
      const typed = msg as { type?: string; payload?: { active?: boolean } };
      if ((typed.type === 'remote-audio-state')) {
        const isActive = Boolean(typed.payload?.active);
        const allowed = autoRemoteAudioRef.current && readAutoRemoteAudioEnabled();
        if ((isActive && !allowed)) {
          setRemoteAudioActive(false);
          transport.sendRawJson({ type: 'remote-audio-stop' });
        } else {
          setRemoteAudioActive(isActive);
        }
      }
    });
    return () => {
      unsub?.();
    };
  })(), [open, transport]);

  useEffect(() => {
    const el = audioElRef?.current ?? null;
    const enabled = Boolean(open && streaming && autoRemoteAudio);
    return bindRemoteAudioElement(el, enabled ? (audioTrack ?? null) : null, enabled);
  }, [audioElRef, audioTrack, autoRemoteAudio, open, streaming]);

  useEffect(() => (!open || !transport || !streaming) ? undefined : (() => {
    if ((autoVirtualMic && !autoMicTriggeredRef.current)) {
      autoMicTriggeredRef.current = true;
      if ((!micSnapshot.active && !micSnapshot.pending)) void micRef.current?.start();
    }
    const cmd = resolveRemoteAudioCommand({
      streaming: open && streaming,
      desiredEnabled: autoRemoteAudio,
      active: remoteAudioActive,
    });
    ((!autoRemoteAudio) ? (() => {
      transport.sendRawJson({ type: 'remote-audio-stop' });
    })() : (cmd === 'start') ? (() => {
      transport.sendRawJson({ type: 'remote-audio-start' });
    })() : (() => { if ((cmd === 'stop')) transport.sendRawJson({ type: 'remote-audio-stop' }); })());
  })(), [autoRemoteAudio, autoVirtualMic, micRef, open, remoteAudioActive, streaming, transport]);

  return {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  };
}
