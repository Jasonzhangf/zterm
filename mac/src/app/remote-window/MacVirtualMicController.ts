// @policy-table
import type { BridgeServerMessage, VirtualMicStatePayload } from '@zterm/shared';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

export interface MacVirtualMicSnapshot {
  active: boolean;
  pending: boolean;
  deviceName: string;
  error: string;
}

const TARGET_SAMPLE_RATE = 16000;

function downsampleFloat32ToInt16(input: Float32Array, inputSampleRate: number, targetSampleRate: number): Int16Array {
return (inputSampleRate === targetSampleRate) ? (() => {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]!));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  })() : (() => {
const ratio = inputSampleRate / targetSampleRate;
const outLength = Math.max(1, Math.floor(input.length / ratio));
const out = new Int16Array(outLength);
for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j]!;
      count += 1;
    }
    const sample = count > 0 ? sum / count : input[start] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
return out;
})();
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export class MacVirtualMicController {
  private transport: MacRemoteWindowTransportPort;
  private unsubscribeTransport: (() => void) | null = null;
  private listeners = new Set<(snap: MacVirtualMicSnapshot) => void>();
  private mediaStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private seq = 0;
  private snapshot: MacVirtualMicSnapshot = {
    active: false,
    pending: false,
    deviceName: '',
    error: '',
  };

  constructor(
    transport: MacRemoteWindowTransportPort,
    private readonly sendVirtualMicPcm?: (pcm16: Int16Array, sampleRate: number) => boolean,
  ) {
    this.transport = transport;
    this.unsubscribeTransport = transport.onServerMessage?.((msg: BridgeServerMessage) => {
const typed = msg as { type: string; payload?: VirtualMicStatePayload };
return (typed.type !== 'virtual-mic-state' || !typed.payload) ? (() => { return; })() : (() => {
const state = typed.payload;
return (state.error) ? (() => {
        this.teardownCaptureOnly();
        this.setSnapshot({
          active: false,
          pending: false,
          deviceName: state.deviceName || '',
          error: state.error,
        });
        return;
      })() : (() => {
this.setSnapshot({
        active: Boolean(state.active && state.ownerSelf),
        pending: false,
        deviceName: state.deviceName || this.snapshot.deviceName,
        error: '',
      });
})();
})();
}) ?? null;
  }

  getSnapshot(): MacVirtualMicSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: MacVirtualMicSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => { this.listeners.delete(listener); };
  }

  private setSnapshot(patch: Partial<MacVirtualMicSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn(this.snapshot);
  }

  async toggle(): Promise<void> {
return (this.snapshot.active || this.snapshot.pending) ? (() => {
      this.stop();
      return;
    })() : (async () => {
await this.start();
})();
}

  async start(): Promise<void> {
return (this.snapshot.active || this.snapshot.pending) ? (() => { return; })() : (async () => {
this.setSnapshot({ pending: true, error: '' });
try {
      const askMic = (window as unknown as { ztermMac?: { media?: { askMicrophoneAccess?: () => Promise<boolean> } } })
        .ztermMac?.media?.askMicrophoneAccess;
      for (let __policyOnce1 = (askMic) ? 1 : 0; __policyOnce1-- > 0;) {
        const granted = await askMic!();
        for (let __policyOnce1 = (!granted) ? 1 : 0; __policyOnce1-- > 0;) {
          this.setSnapshot({ pending: false, active: false, error: '未获得系统麦克风权限，请在系统设置中允许 ZTerm 访问麦克风' });
          return;
        }
      }
      for (let __policyOnce2 = (!navigator.mediaDevices?.getUserMedia) ? 1 : 0; __policyOnce2-- > 0;) {
        this.setSnapshot({ pending: false, active: false, error: '当前环境不支持麦克风采集' });
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      this.mediaStream = stream;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      this.audioCtx = audioCtx;
      const sourceNode = audioCtx.createMediaStreamSource(stream);
      this.sourceNode = sourceNode;
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      this.processor = processor;
      this.seq = 0;

      const sent = this.transport.sendRawJson({
        type: 'virtual-mic-start',
        payload: {
          codec: 'pcm_s16le',
          sampleRate: TARGET_SAMPLE_RATE,
          channels: 1,
        },
      });
      for (let __policyOnce3 = (!sent) ? 1 : 0; __policyOnce3-- > 0;) {
        this.teardownCaptureOnly();
        this.setSnapshot({ pending: false, active: false, error: '连接未就绪，无法启动麦克风透传' });
        return;
      }

      processor.onaudioprocess = (ev) => {
return (!this.mediaStream) ? (() => { return; })() : (() => {
const inputData = ev.inputBuffer.getChannelData(0);
const pcm = downsampleFloat32ToInt16(inputData, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
const binarySent = this.sendVirtualMicPcm?.(pcm, TARGET_SAMPLE_RATE)
          ?? this.transport.sendVirtualMicPcm?.(pcm, TARGET_SAMPLE_RATE)
          ?? false;
return (binarySent) ? (() => {
          this.seq += 1;
          return;
        })() : (() => {
this.transport.sendRawJson({
          type: 'virtual-mic-audio',
          payload: {
            seq: this.seq++,
            dataBase64: int16ToBase64(pcm),
          },
        });
})();
})();
};
      sourceNode.connect(processor);
      processor.connect(audioCtx.destination);
      this.setSnapshot({ active: true, pending: false, error: '' });
    } catch (err) {
      this.teardownCaptureOnly();
      const msg = err instanceof Error ? err.message : String(err);
      this.setSnapshot({ pending: false, active: false, error: `麦克风启动失败：${msg}` });
    }
})();
}

  stop(): void {
    this.teardownCaptureOnly();
    this.transport.sendRawJson({ type: 'virtual-mic-stop' });
    this.setSnapshot({ active: false, pending: false, error: '' });
  }

  private teardownCaptureOnly(): void {
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    try { this.sourceNode?.disconnect(); } catch { /* ignore */ }
    ((this.processor) ? (() => { this.processor.onaudioprocess = null; })() : undefined);
    this.processor = null;
    this.sourceNode = null;
    ((this.audioCtx) ? (() => {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    })() : undefined);
    ((this.mediaStream) ? (() => {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    })() : undefined);
  }

  dispose(): void {
    ((this.snapshot.active || this.snapshot.pending) ? (() => {
      this.stop();
    })() : (() => {
      this.teardownCaptureOnly();
    })());
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    this.listeners.clear();
  }
}
