// @policy-pep
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  bindRemoteAudioElement,
  readAutoRemoteAudioEnabled,
  readRemoteAudioRouteMode,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  type RemoteAudioRouteMode,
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
  const [routeMode, setRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  const autoRemoteAudioRef = useRef<boolean>(autoRemoteAudio);
  autoRemoteAudioRef.current = autoRemoteAudio;
  const routeModeRef = useRef<RemoteAudioRouteMode>(routeMode);
  routeModeRef.current = routeMode;
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);
  const lastSentRouteModeRef = useRef<RemoteAudioRouteMode | null>(null);
  const autoMicTriggeredRef = useRef(false);

  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);
  useEffect(() => subscribeRemoteAudioRouteMode(setRouteMode), []);

  useEffect(() => {
    if (!open || !streaming || !transport) {
      autoMicTriggeredRef.current = false;
      lastSentRouteModeRef.current = null;
    }
  }, [open, streaming, transport]);

  useEffect(() => {
    if (!autoVirtualMic) autoMicTriggeredRef.current = false;
  }, [autoVirtualMic]);

  useEffect(() => (!open || !transport) ? (() => {
    setRemoteAudioActive(false);
    return;
  })() : (() => {
    const unsub = transport.onServerMessage?.((msg) => {
      const typed = msg as { type?: string; payload?: { active?: boolean } };
      if (typed.type !== 'remote-audio-state') return;
      const isActive = Boolean(typed.payload?.active);
      const allowed = autoRemoteAudioRef.current
        && readAutoRemoteAudioEnabled()
        && routeModeRef.current !== 'host-only';
      if (isActive && !allowed) {
        setRemoteAudioActive(false);
        transport.sendRawJson({ type: 'remote-audio-stop', payload: { routeMode: routeModeRef.current } });
      } else {
        setRemoteAudioActive(isActive);
      }
    });
    return () => {
      unsub?.();
    };
  })(), [open, transport]);

  useEffect(() => {
    const el = audioElRef?.current ?? null;
    const enabled = Boolean(open && streaming && autoRemoteAudio && routeMode !== 'host-only');
    return bindRemoteAudioElement(el, enabled ? (audioTrack ?? null) : null, enabled);
  }, [audioElRef, audioTrack, autoRemoteAudio, open, routeMode, streaming]);

  useEffect(() => {
    const canStreamAudio = Boolean(open && transport && streaming);
    if (canStreamAudio && autoVirtualMic && !autoMicTriggeredRef.current) {
      autoMicTriggeredRef.current = true;
      if (!micSnapshot.active && !micSnapshot.pending) void micRef.current?.start();
    }
    const desiredEnabled = autoRemoteAudio && routeMode !== 'host-only';
    const routeChanged = lastSentRouteModeRef.current !== null && lastSentRouteModeRef.current !== routeMode;
    const needsInitialStop = lastSentRouteModeRef.current !== routeMode;
    const cmd = resolveRemoteAudioCommand({
      streaming: canStreamAudio,
      desiredEnabled,
      active: remoteAudioActive,
      routeChanged,
      needsInitialStop,
    });
    if (cmd === 'start' && transport) {
      lastSentRouteModeRef.current = routeMode;
      transport.sendRawJson({
        type: 'remote-audio-start',
        payload: { routeMode, muteHost: routeMode === 'remote-mute-host' },
      });
      return;
    }
    if (cmd === 'stop') {
      lastSentRouteModeRef.current = canStreamAudio ? routeMode : null;
      if (transport) {
        transport.sendRawJson({
          type: 'remote-audio-stop',
          payload: canStreamAudio ? { routeMode } : {},
        });
      }
      if (!canStreamAudio) {
        setRemoteAudioActive(false);
      }
    }
  }, [autoRemoteAudio, autoVirtualMic, micRef, micSnapshot.active, micSnapshot.pending, open, remoteAudioActive, routeMode, streaming, transport]);

  return {
    autoRemoteAudio,
    setAutoRemoteAudio,
    routeMode,
    setRouteMode,
    remoteAudioActive,
    setRemoteAudioActive,
  };
}
