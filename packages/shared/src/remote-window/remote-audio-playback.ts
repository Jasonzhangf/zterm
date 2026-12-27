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
function writePcm16BigEndianToLittleEndian(
  frame: Uint8Array,
  pcm16: Int16Array,
  pcmByteLen: number,
): Uint8Array {
  const pcmView = new DataView(frame.buffer, frame.byteOffset + REMOTE_AUDIO_HEADER_BYTES, pcmByteLen);
  pcm16.forEach((sample, i) => pcmView.setInt16(i * 2, sample, true));
  return frame;
}

export function encodeVirtualMicBinaryFrame(
  pcm16: Int16Array | Uint8Array,
  sampleRate: number,
): Uint8Array {
  const rate = Number.isFinite(sampleRate) ? Math.max(8000, Math.trunc(sampleRate)) : 16000;
  const pcmByteLen = pcm16.byteLength & ~1;
  const frame = new Uint8Array(REMOTE_AUDIO_HEADER_BYTES + pcmByteLen);
  frame.set(VIRTUAL_MIC_BINARY_MAGIC, 0);
  new DataView(frame.buffer, frame.byteOffset, REMOTE_AUDIO_HEADER_BYTES).setUint32(4, rate, true);
  const copyDirect = (bytes: Uint8Array): Uint8Array => {
    frame.set(bytes, REMOTE_AUDIO_HEADER_BYTES);
    return frame;
  };
  return pcm16 instanceof Uint8Array
    ? copyDirect(pcmByteLen === pcm16.byteLength ? pcm16 : pcm16.subarray(0, pcmByteLen))
    : IS_LITTLE_ENDIAN
      ? copyDirect(new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcmByteLen))
      : writePcm16BigEndianToLittleEndian(frame, pcm16, pcmByteLen);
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
  routeChanged?: boolean;
  needsInitialStop?: boolean;
}): 'start' | 'stop' | 'none' {
  const input = {
    streaming: facts.streaming,
    desiredEnabled: facts.desiredEnabled,
    active: facts.active,
    routeChanged: Boolean(facts.routeChanged),
    needsInitialStop: Boolean(facts.needsInitialStop),
  };
  return evalNetworkWasm<{ input: typeof input }, { command: 'start' | 'stop' | 'none' }>(
    'shared_remote_window_remote_audio_command',
    { input },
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

export interface RemoteAudioRtpSummary {
  readonly codec: string | null;
  readonly bitrateKbps: number | null;
  readonly jitterMs: number | null;
  readonly jitterBufferDelayMs: number | null;
  readonly packetsLost: number;
  readonly packetsReceived: number;
  readonly concealedRatio: number | null;
}

function formatAudioLossSegment(audio: RemoteAudioRtpSummary): string {
  const totalPkts = audio.packetsReceived + Math.max(0, audio.packetsLost);
  const lossPct = totalPkts > 0 ? (Math.max(0, audio.packetsLost) / totalPkts) * 100 : 0;
  return totalPkts > 0 ? '丢包 ' + lossPct.toFixed(lossPct < 1 ? 1 : 0) + '%' : '';
}

export const formatRemoteAudioStatsSummary = (
  audio: RemoteAudioRtpSummary | null | undefined,
): string => (
  !audio || audio.packetsReceived <= 0
    ? ''
    : [
      (audio.codec || 'opus').replace(/^audio\//i, ''),
      audio.bitrateKbps !== null && Number.isFinite(audio.bitrateKbps) && audio.bitrateKbps > 0
        ? String(Math.round(audio.bitrateKbps)) + ' kbps'
        : '',
      audio.jitterBufferDelayMs !== null && Number.isFinite(audio.jitterBufferDelayMs)
        ? 'NetEq ' + String(Math.round(audio.jitterBufferDelayMs)) + ' ms'
        : '',
      formatAudioLossSegment(audio),
    ].filter(Boolean).join(' · ')
);
