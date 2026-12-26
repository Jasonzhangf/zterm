// @policy-table
import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';
import { evalNetworkWasm } from './zterm-network-wasm';

export const AUTO_VIRTUAL_MIC_STORAGE_KEY = 'zterm:auto-virtual-mic:v1';
export const AUTO_REMOTE_AUDIO_STORAGE_KEY = 'zterm:auto-remote-audio:v1';
export const REMOTE_AUDIO_ROUTE_MODE_STORAGE_KEY = 'zterm:remote-audio-route-mode:v1';
export const NETWORK_HUD_OPEN_STORAGE_KEY = 'zterm:remote-window:network-hud-v1';
export type RemoteAudioRouteMode = 'remote-mute-host' | 'both' | 'host-only';
const VALID_REMOTE_AUDIO_ROUTE_MODES = new Set<string>(['remote-mute-host', 'both', 'host-only']);
export const REMOTE_AUDIO_DATA_CHANNEL_LABEL = 'zterm-audio';
/** 4-byte ASCII magic header (`"ZAU1"`) prefixing every binary audio frame. */
export const REMOTE_AUDIO_BINARY_MAGIC = new Uint8Array([0x5a, 0x41, 0x55, 0x31]);
/** 4-byte ASCII magic header (`"ZVM1"`) prefixing every upstream binary virtual mic frame. */
export const VIRTUAL_MIC_BINARY_MAGIC = new Uint8Array([0x5a, 0x56, 0x4d, 0x31]);
/** Fixed byte size of `[magic: 4][sample_rate_le: 4]`. */
export const REMOTE_AUDIO_HEADER_BYTES = 8;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02;

/**
 * Encodes mono PCM16 samples into an upstream `"ZVM1"` binary frame with a single allocation:
 * `[0x5A,0x56,0x4D,0x31][sampleRate:u32 LE][i16 LE...]`.
 * Zero `btoa` or intermediate string allocations.
 */
export function encodeVirtualMicBinaryFrame(
  pcm16: Int16Array | Uint8Array,
  sampleRate: number,
): Uint8Array {
  const rate = Number.isFinite(sampleRate) ? Math.max(8000, Math.trunc(sampleRate)) : 16000;
  const pcmByteLen = pcm16.byteLength & ~1;
  const frame = new Uint8Array(REMOTE_AUDIO_HEADER_BYTES + pcmByteLen);
  frame.set(VIRTUAL_MIC_BINARY_MAGIC, 0);
  new DataView(frame.buffer, frame.byteOffset, REMOTE_AUDIO_HEADER_BYTES).setUint32(4, rate, true);
  return pcm16 instanceof Uint8Array
    ? (() => {
      frame.set(
        pcmByteLen === pcm16.byteLength ? pcm16 : pcm16.subarray(0, pcmByteLen),
        REMOTE_AUDIO_HEADER_BYTES,
      );
      return frame;
    })()
    : IS_LITTLE_ENDIAN
      ? (() => {
        frame.set(
          new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcmByteLen),
          REMOTE_AUDIO_HEADER_BYTES,
        );
        return frame;
      })()
      : (() => {
        const pcmView = new DataView(frame.buffer, frame.byteOffset + REMOTE_AUDIO_HEADER_BYTES, pcmByteLen);
        for (let i = 0; i < pcm16.length; i += 1) {
          pcmView.setInt16(i * 2, pcm16[i]!, true);
        }
        return frame;
      })();
}

export interface ParsedRemoteAudioBinaryFrame {
  readonly sampleRate: number;
  readonly samples: Int16Array;
}

/**
 * Parses a `"ZAU1"` binary audio frame (`[0x5A,0x41,0x55,0x31][sampleRate:u32 LE][i16 LE...]`).
 * Returns a zero-copy `Int16Array` view when `byteOffset` is 2-byte aligned.
 */
export function parseRemoteAudioBinaryFrame(
  buffer: ArrayBuffer | Uint8Array,
): ParsedRemoteAudioBinaryFrame | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const hasMagic = bytes[0] === REMOTE_AUDIO_BINARY_MAGIC[0]
    && bytes[1] === REMOTE_AUDIO_BINARY_MAGIC[1]
    && bytes[2] === REMOTE_AUDIO_BINARY_MAGIC[2]
    && bytes[3] === REMOTE_AUDIO_BINARY_MAGIC[3];
  return bytes.byteLength <= REMOTE_AUDIO_HEADER_BYTES || !hasMagic ? null : (() => {
    const pcmByteLen = bytes.byteLength - REMOTE_AUDIO_HEADER_BYTES;
    return pcmByteLen % 2 !== 0 ? null : (() => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, REMOTE_AUDIO_HEADER_BYTES);
      const sampleRate = view.getUint32(4, true);
      return !Number.isFinite(sampleRate) || sampleRate < 8000 ? null : (() => {
        const pcmOffset = bytes.byteOffset + REMOTE_AUDIO_HEADER_BYTES;
        const sampleCount = pcmByteLen / 2;
        const samples = pcmOffset % 2 === 0
          ? new Int16Array(bytes.buffer, pcmOffset, sampleCount)
          : new Int16Array(bytes.slice(REMOTE_AUDIO_HEADER_BYTES).buffer);
        return { sampleRate, samples };
      })();
    })();
  })();
}

export const remoteAutoAudioSignalChannel = createTypedSignalChannel<boolean>();
export const remoteAudioRouteModeSignalChannel = createTypedSignalChannel<RemoteAudioRouteMode>();
export const remoteNetworkHudSignalChannel = createTypedSignalChannel<boolean>();

export const REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE = createStorageSchemaTable({
  autoVirtualMic: {
    kind: 'boolean',
    key: AUTO_VIRTUAL_MIC_STORAGE_KEY,
    fallback: false,
  },
  autoRemoteAudio: {
    kind: 'boolean',
    key: AUTO_REMOTE_AUDIO_STORAGE_KEY,
    fallback: true,
  },
  remoteAudioRouteMode: {
    kind: 'custom',
    key: REMOTE_AUDIO_ROUTE_MODE_STORAGE_KEY,
    fallback: 'remote-mute-host' as RemoteAudioRouteMode,
    parse: (raw) => {
      const value = raw?.trim() ?? '';
      return VALID_REMOTE_AUDIO_ROUTE_MODES.has(value)
        ? (value as RemoteAudioRouteMode)
        : 'remote-mute-host';
    },
    serialize: (val) => val,
  },
  networkHudOpen: {
    kind: 'boolean',
    key: NETWORK_HUD_OPEN_STORAGE_KEY,
    fallback: false,
  },
});

export function resolveRemoteAudioCommand(facts: {
  streaming: boolean;
  desiredEnabled: boolean;
  active: boolean;
}): 'start' | 'stop' | 'none' {
  return evalNetworkWasm<{ input: typeof facts }, { command: 'start' | 'stop' | 'none' }>(
    'shared_remote_window_remote_audio_command',
    { input: facts },
  ).command;
}

export const readAutoVirtualMicEnabled = (): boolean =>
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoVirtualMic.read();

export const writeAutoVirtualMicEnabled = (enabled: boolean): void => {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoVirtualMic.write(enabled);
};

export const readRemoteAudioRouteMode = (): RemoteAudioRouteMode => {
  const autoEnabled = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.read();
  const mode = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.read();
  return !autoEnabled
    ? 'host-only'
    : (mode === 'host-only' ? 'remote-mute-host' : mode);
};

export const writeRemoteAudioRouteMode = (mode: RemoteAudioRouteMode): void => {
  const next: RemoteAudioRouteMode = VALID_REMOTE_AUDIO_ROUTE_MODES.has(mode)
    ? mode
    : 'remote-mute-host';
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.write(next);
  const autoEnabled = next !== 'host-only';
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.write(autoEnabled);
  remoteAudioRouteModeSignalChannel.publish(next);
  remoteAutoAudioSignalChannel.publish(autoEnabled);
};

export const subscribeRemoteAudioRouteMode = (listener: (mode: RemoteAudioRouteMode) => void): (() => void) => {
  const unsubChannel = remoteAudioRouteModeSignalChannel.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    event.key === REMOTE_AUDIO_ROUTE_MODE_STORAGE_KEY || event.key === AUTO_REMOTE_AUDIO_STORAGE_KEY
      ? listener(readRemoteAudioRouteMode())
      : undefined;
  };
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  hasWindow ? window.addEventListener('storage', onStorage) : undefined;
  return () => {
    unsubChannel();
    hasWindow ? window.removeEventListener('storage', onStorage) : undefined;
  };
};

export const readAutoRemoteAudioEnabled = (): boolean =>
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.read();

export const writeAutoRemoteAudioEnabled = (enabled: boolean): void => {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.write(enabled);
  const currentMode = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.read();
  const nextMode: RemoteAudioRouteMode = enabled
    ? (currentMode === 'host-only' ? 'remote-mute-host' : currentMode)
    : 'host-only';
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.write(nextMode);
  remoteAutoAudioSignalChannel.publish(enabled);
  remoteAudioRouteModeSignalChannel.publish(nextMode);
};

export const subscribeAutoRemoteAudioEnabled = (listener: (enabled: boolean) => void): (() => void) => {
  const unsubChannel = remoteAutoAudioSignalChannel.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    event.key === AUTO_REMOTE_AUDIO_STORAGE_KEY
      ? listener(readAutoRemoteAudioEnabled())
      : undefined;
  };
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  hasWindow ? window.addEventListener('storage', onStorage) : undefined;
  return () => {
    unsubChannel();
    hasWindow ? window.removeEventListener('storage', onStorage) : undefined;
  };
};

export const readSharedNetworkHudOpen = (): boolean =>
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.networkHudOpen.read();

export const writeSharedNetworkHudOpen = (open: boolean): void => {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.networkHudOpen.write(open);
  remoteNetworkHudSignalChannel.publish(open);
};

export class RemoteAudioPlaybackController {
  private ctx: AudioContext | null = null;
  private nextPlayTime = 0;

  private ensureContext(sampleRate: number): AudioContext | null {
    return typeof window === 'undefined' ? null : (() => {
      const AudioCtx = window.AudioContext
        || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      return !AudioCtx ? null : (() => {
        !this.ctx
          ? (() => {
            this.ctx = new AudioCtx({ sampleRate });
            this.nextPlayTime = this.ctx.currentTime;
          })()
          : undefined;
        this.ctx!.state === 'suspended'
          ? void this.ctx!.resume().catch(() => {})
          : undefined;
        return this.ctx;
      })();
    })();
  }

  private scheduleBuffer(ctx: AudioContext, buffer: AudioBuffer): void {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const now = ctx.currentTime;
    this.nextPlayTime < now || this.nextPlayTime > now + 0.35
      ? (this.nextPlayTime = now + 0.02)
      : undefined;
    source.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
  }

  unlock(sampleRate = 24000): void {
    this.ensureContext(sampleRate);
  }

  pushPcm16Binary(buffer: ArrayBuffer | Uint8Array): boolean {
    const parsed = parseRemoteAudioBinaryFrame(buffer);
    const ctx = parsed ? this.ensureContext(parsed.sampleRate) : null;
    return parsed && ctx ? (() => {
      const audioBuffer = ctx.createBuffer(1, parsed.samples.length, parsed.sampleRate);
      const channel = audioBuffer.getChannelData(0);
      for (let i = 0; i < parsed.samples.length; i += 1) {
        channel[i] = parsed.samples[i] / 32768;
      }
      this.scheduleBuffer(ctx, audioBuffer);
      return true;
    })() : false;
  }

  pushPcm16Base64(dataBase64: string, sampleRate = 24000): void {
    const ctx = dataBase64 ? this.ensureContext(sampleRate) : null;
    const bin = ctx ? atob(dataBase64) : '';
    const sampleCount = Math.floor(bin.length / 2);
    ctx && sampleCount > 0 ? (() => {
      const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i += 1) {
        const lo = bin.charCodeAt(i * 2);
        const hi = bin.charCodeAt(i * 2 + 1);
        const raw = (hi << 8) | lo;
        channel[i] = (raw >= 0x8000 ? raw - 0x10000 : raw) / 32768;
      }
      this.scheduleBuffer(ctx, buffer);
    })() : undefined;
  }

  dispose(): void {
    const ctx = this.ctx;
    ctx ? (() => {
      void ctx.close().catch(() => {});
      this.ctx = null;
    })() : undefined;
    this.nextPlayTime = 0;
  }
}
