import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface VirtualMicAudioFrameEvent {
  seq: number;
  dataBase64: string;
}

export interface VirtualMicAudioPluginInterface {
  checkPermission(): Promise<{ granted: boolean }>;
  ensurePermission(): Promise<{ granted: boolean }>;
  startCapture(options?: { sampleRate?: number }): Promise<{ started: boolean; sampleRate?: number }>;
  stopCapture(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'audioFrame',
    listenerFunc: (event: VirtualMicAudioFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeVirtualMicAudio = registerPlugin<VirtualMicAudioPluginInterface>('VirtualMicAudio');

// Lightweight Web fallback so browser/Electron preview can also exercise virtual mic toggle.
let webStream: MediaStream | null = null;
let webAudioContext: AudioContext | null = null;
let webProcessor: ScriptProcessorNode | null = null;
let webSeq = 0;
const webListeners = new Set<(event: VirtualMicAudioFrameEvent) => void>();

function encodeInt16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function stopWebCapture(): void {
  if (webProcessor) {
    webProcessor.disconnect();
    webProcessor.onaudioprocess = null;
    webProcessor = null;
  }
  if (webAudioContext) {
    void webAudioContext.close().catch(() => {});
    webAudioContext = null;
  }
  if (webStream) {
    for (const track of webStream.getTracks()) {
      track.stop();
    }
    webStream = null;
  }
}

export const VirtualMicAudioPlugin: VirtualMicAudioPluginInterface = {
  async checkPermission(): Promise<{ granted: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return NativeVirtualMicAudio.checkPermission();
    }
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        return { granted: result.state === 'granted' };
      } catch {
        return { granted: false };
      }
    }
    return { granted: false };
  },

  async ensurePermission(): Promise<{ granted: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return NativeVirtualMicAudio.ensurePermission();
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return { granted: false };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return { granted: true };
    } catch {
      return { granted: false };
    }
  },

  async startCapture(options?: { sampleRate?: number }): Promise<{ started: boolean; sampleRate?: number }> {
    if (Capacitor.isNativePlatform()) {
      return NativeVirtualMicAudio.startCapture(options);
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone capture is not available in this browser');
    }
    stopWebCapture();
    const targetRate = options?.sampleRate ?? 16000;
    webStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    webAudioContext = new AudioCtx({ sampleRate: targetRate });
    const source = webAudioContext.createMediaStreamSource(webStream);
    webProcessor = webAudioContext.createScriptProcessor(512, 1, 1);
    webSeq = 0;
    webProcessor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i += 1) {
        const clamped = Math.max(-1, Math.min(1, input[i]));
        pcm[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      }
      webSeq += 1;
      const frame: VirtualMicAudioFrameEvent = {
        seq: webSeq,
        dataBase64: encodeInt16ToBase64(pcm),
      };
      for (const listener of webListeners) {
        listener(frame);
      }
    };
    source.connect(webProcessor);
    webProcessor.connect(webAudioContext.destination);
    return { started: true, sampleRate: webAudioContext.sampleRate };
  },

  async stopCapture(): Promise<{ stopped: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return NativeVirtualMicAudio.stopCapture();
    }
    stopWebCapture();
    return { stopped: true };
  },

  async addListener(
    eventName: 'audioFrame',
    listenerFunc: (event: VirtualMicAudioFrameEvent) => void,
  ): Promise<PluginListenerHandle> {
    if (Capacitor.isNativePlatform()) {
      return NativeVirtualMicAudio.addListener(eventName, listenerFunc);
    }
    webListeners.add(listenerFunc);
    return {
      remove: async () => {
        webListeners.delete(listenerFunc);
      },
    };
  },
};
