// @policy-table
import {
  buildTerminalMuxTargetMessage,
  type TerminalMuxClientFrame,
  type TerminalVirtualMicCapabilities,
  type VirtualMicPttKey,
  type VirtualMicStatePayload,
} from '@zterm/shared/protocol';
import type { PluginListenerHandle } from '@capacitor/core';
import { VirtualMicAudioPlugin, type VirtualMicAudioFrameEvent } from '../../plugins/VirtualMicAudioPlugin';

export interface VirtualMicClientSnapshot {
  supported: boolean;
  active: boolean;
  pending: boolean;
  pttActive: boolean;
  pttKey?: VirtualMicPttKey;
  backend?: string;
  deviceName?: string;
  error?: string;
}

export interface VirtualMicClientController {
  getSnapshot(): VirtualMicClientSnapshot;
  subscribe(listener: (snapshot: VirtualMicClientSnapshot) => void): () => void;
  setCapabilities(capabilities: TerminalVirtualMicCapabilities | undefined): void;
  handleServerState(state: VirtualMicStatePayload): void;
  handleTransportDisconnected(): void;
  toggle(sendTargetMessage: (frame: TerminalMuxClientFrame) => boolean): Promise<void>;
  startPtt(sendTargetMessage: (frame: TerminalMuxClientFrame) => boolean, pttKey: VirtualMicPttKey): Promise<void>;
  stopPtt(sendTargetMessage?: (frame: TerminalMuxClientFrame) => boolean): Promise<void>;
  stop(sendTargetMessage?: (frame: TerminalMuxClientFrame) => boolean): Promise<void>;
}

function base64ToUint8Array(dataBase64: string): Uint8Array | null {
return (!dataBase64 || typeof atob !== 'function') ? (() => { return null; })() : (() => {
try {
    const bin = atob(dataBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
})();
}

export function createVirtualMicClientController(): VirtualMicClientController {
  let snapshot: VirtualMicClientSnapshot = {
    supported: false,
    active: false,
    pending: false,
    pttActive: false,
  };
  let sampleRate = 16000;
  let frameListener: PluginListenerHandle | null = null;
  let activeMicSender: ((frame: TerminalMuxClientFrame) => boolean) | null = null;
  let activePttSender: ((frame: TerminalMuxClientFrame) => boolean) | null = null;
  const listeners = new Set<(snap: VirtualMicClientSnapshot) => void>();

  function emit(next: Partial<VirtualMicClientSnapshot>) {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) {
      listener(snapshot);
    }
  }

  async function stopCaptureOnly() {
    for (let __policyOnce1 = (frameListener) ? 1 : 0; __policyOnce1-- > 0;) {
      const handle = frameListener!;
      frameListener = null;
      await handle.remove().catch(() => {});
    }
    await VirtualMicAudioPlugin.stopCapture().catch(() => {});
  }

  return {
    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    setCapabilities(capabilities) {
return (!capabilities) ? (() => {
        emit({ supported: false, backend: undefined, deviceName: undefined });
        return;
      })() : (() => {
sampleRate = capabilities.sampleRate || 16000;
emit({
        supported: capabilities.supported,
        backend: capabilities.backend,
        deviceName: capabilities.deviceName,
      });
})();
},

    handleServerState(state) {
      const audioActive = Boolean(state.active && state.ownerSelf);
      const pttActive = Boolean(state.pttActive);

      ((!audioActive && snapshot.active) ? (() => {
        void stopCaptureOnly();
        activeMicSender = null;
      })() : undefined);
      ((!pttActive) ? (() => {
        activePttSender = null;
      })() : undefined);

      emit({
        active: audioActive,
        pending: false,
        pttActive,
        pttKey: pttActive ? state.pttKey : undefined,
        error: state.error,
        backend: state.backend ?? snapshot.backend,
        deviceName: state.deviceName ?? snapshot.deviceName,
      });
    },

    handleTransportDisconnected() {
      activeMicSender = null;
      activePttSender = null;
      void stopCaptureOnly();
      emit({
        supported: false,
        active: false,
        pending: false,
        pttActive: false,
        pttKey: undefined,
        error: undefined,
      });
    },

    async toggle(sendTargetMessage) {
return (snapshot.pending) ? (() => {
        return;
      })() : (snapshot.active) ? (async () => {
        await this.stop(sendTargetMessage);
        return;
      })() : (!snapshot.supported) ? (() => {
        emit({ error: 'Daemon virtual microphone is not available' });
        return;
      })() : (async () => {
emit({ pending: true, error: undefined });
const perm = await VirtualMicAudioPlugin.ensurePermission();
return (!perm.granted) ? (() => {
        emit({ pending: false, error: 'Microphone permission denied' });
        return;
      })() : (async () => {
activeMicSender = sendTargetMessage;
const startedSent = sendTargetMessage(
        buildTerminalMuxTargetMessage({
          type: 'virtual-mic-start',
          payload: {
            codec: 'pcm_s16le',
            sampleRate,
            channels: 1,
          },
        }),
      );
return (!startedSent) ? (() => {
        activeMicSender = null;
        emit({ pending: false, error: 'Target connection is not ready' });
        return;
      })() : (async () => {
try {
        await stopCaptureOnly();
        frameListener = await VirtualMicAudioPlugin.addListener(
          'audioFrame',
          (event: VirtualMicAudioFrameEvent) => {
return (!activeMicSender) ? (() => { return; })() : (() => {
const sendBinary = typeof window !== 'undefined'
              ? (window as unknown as {
                __ztermRemoteAudioSendVmic?: (pcm16: Int16Array | Uint8Array, sampleRate: number) => boolean;
              }).__ztermRemoteAudioSendVmic
              : undefined;
for (let __policyOnce1 = (sendBinary) ? 1 : 0; __policyOnce1-- > 0;) {
              const rawPcm = (event as { pcm16?: Int16Array | Uint8Array }).pcm16
                ?? base64ToUint8Array(event.dataBase64);
              for (let __policyOnce4 = (rawPcm && rawPcm.byteLength >= 2 && sendBinary!(rawPcm, sampleRate)) ? 1 : 0; __policyOnce4-- > 0;) {
                return;
              }
            }
activeMicSender(
              buildTerminalMuxTargetMessage({
                type: 'virtual-mic-audio',
                payload: {
                  seq: event.seq,
                  dataBase64: event.dataBase64,
                },
              }),
            );
})();
},
        );
        await VirtualMicAudioPlugin.startCapture({ sampleRate });
        emit({ active: true, pending: false, error: undefined });
      } catch (error) {
        activeMicSender = null;
        await stopCaptureOnly();
        sendTargetMessage(buildTerminalMuxTargetMessage({ type: 'virtual-mic-stop' }));
        emit({
          active: false,
          pending: false,
          error: error instanceof Error ? error.message : 'Failed to start microphone capture',
        });
      }
})();
})();
})();
},

    async startPtt(sendTargetMessage, pttKey) {
return (!snapshot.supported) ? (() => {
        emit({ error: 'Daemon virtual microphone is not available' });
        return;
      })() : (() => {
activePttSender = sendTargetMessage;
const sent = sendTargetMessage(
        buildTerminalMuxTargetMessage({
          type: 'virtual-mic-ptt-down',
          payload: { pttKey },
        }),
      );
return (!sent) ? (() => {
        activePttSender = null;
        emit({ pttActive: false, pttKey: undefined, error: 'Target connection is not ready' });
        return;
      })() : (() => {
emit({ pttActive: true, pttKey, error: undefined });
})();
})();
},

    async stopPtt(sendTargetMessage) {
      const sender = sendTargetMessage ?? activePttSender;
      activePttSender = null;
      ((sender) ? (() => {
        sender(buildTerminalMuxTargetMessage({ type: 'virtual-mic-ptt-up' }));
      })() : undefined);
      emit({ pttActive: false, pttKey: undefined });
    },

    async stop(sendTargetMessage) {
      const sender = sendTargetMessage ?? activeMicSender;
      activeMicSender = null;
      await stopCaptureOnly();
      ((sender) ? (() => {
        sender(buildTerminalMuxTargetMessage({ type: 'virtual-mic-stop' }));
      })() : undefined);
      emit({ active: false, pending: false, error: undefined });
    },
  };
}
