// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';

export const AUTO_VIRTUAL_MIC_STORAGE_KEY = 'zterm:auto-virtual-mic:v1';
export const AUTO_REMOTE_AUDIO_STORAGE_KEY = 'zterm:auto-remote-audio:v1';
export const REMOTE_AUDIO_ROUTE_MODE_STORAGE_KEY = 'zterm:remote-audio-route-mode:v1';
export const NETWORK_HUD_OPEN_STORAGE_KEY = 'zterm:remote-window:network-hud-v1';
export type RemoteAudioRouteMode = 'remote-mute-host' | 'both' | 'host-only';
export const REMOTE_AUDIO_DATA_CHANNEL_LABEL = 'zterm-audio';
/** 4-byte ASCII magic header (`"ZVM1"`) prefixing every upstream binary virtual mic frame. */
export const VIRTUAL_MIC_BINARY_MAGIC = new Uint8Array([0x5a, 0x56, 0x4d, 0x31]);
/** Fixed byte size of `[magic: 4][sample_rate_le: 4]`. */
export const REMOTE_AUDIO_HEADER_BYTES = 8;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02;

const evalRemoteAudioChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('remote_audio_eval');

function writePcm16BigEndianToLittleEndian(
  frame: Uint8Array,
  pcm16: Int16Array,
  pcmByteLen: number,
): Uint8Array {
  const pcmView = new DataView(frame.buffer, frame.byteOffset + REMOTE_AUDIO_HEADER_BYTES, pcmByteLen);
  function writeSample(sample: number, i: number): void {
    pcmView.setInt16(i * 2, sample, true);
  }
  pcm16.forEach(writeSample);
  return frame;
}

function copyBytesIntoFrame(frame: Uint8Array, bytes: Uint8Array): Uint8Array {
  frame.set(bytes, REMOTE_AUDIO_HEADER_BYTES);
  return frame;
}

export function encodeVirtualMicBinaryFrame(
  pcm16: Int16Array | Uint8Array,
  sampleRate: number,
): Uint8Array {
  const rate = (Number.isFinite(sampleRate) && Math.max(8000, Math.trunc(sampleRate))) || 16000;
  const pcmByteLen = pcm16.byteLength & ~1;
  const frame = new Uint8Array(REMOTE_AUDIO_HEADER_BYTES + pcmByteLen);
  frame.set(VIRTUAL_MIC_BINARY_MAGIC, 0);
  new DataView(frame.buffer, frame.byteOffset, REMOTE_AUDIO_HEADER_BYTES).setUint32(4, rate, true);
  const isU8 = pcm16 instanceof Uint8Array;
  const u8Slice = (isU8 && (pcm16 as Uint8Array).subarray(0, pcmByteLen)) || null;
  const i16Bytes = (!isU8 && IS_LITTLE_ENDIAN && new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcmByteLen)) || null;
  return (u8Slice && copyBytesIntoFrame(frame, u8Slice))
    || (i16Bytes && copyBytesIntoFrame(frame, i16Bytes))
    || writePcm16BigEndianToLittleEndian(frame, pcm16 as Int16Array, pcmByteLen);
}

export const remoteAutoAudioSignalChannel = createTypedSignalChannel<boolean>();
export const remoteAudioRouteModeSignalChannel = createTypedSignalChannel<RemoteAudioRouteMode>();
export const remoteNetworkHudSignalChannel = createTypedSignalChannel<boolean>();

function normalizeRouteMode(rawMode?: string | null, autoEnabled?: boolean): RemoteAudioRouteMode {
  const out = evalRemoteAudioChip({
    op: 'normalize-route-mode',
    rawMode: rawMode ?? null,
    autoEnabled: autoEnabled ?? null,
  }) as { mode: RemoteAudioRouteMode };
  return out.mode;
}

function parseStoredRouteMode(raw: string | null): RemoteAudioRouteMode {
  const trimmed = raw?.trim() ?? '';
  return normalizeRouteMode(trimmed, trimmed !== 'host-only');
}

function serializeStoredRouteMode(val: RemoteAudioRouteMode): string {
  return val;
}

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
    parse: parseStoredRouteMode,
    serialize: serializeStoredRouteMode,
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
  const out = evalRemoteAudioChip({
    op: 'command',
    streaming: Boolean(facts.streaming),
    desiredEnabled: Boolean(facts.desiredEnabled),
    active: Boolean(facts.active),
    routeChanged: Boolean(facts.routeChanged),
    needsInitialStop: Boolean(facts.needsInitialStop),
  }) as { command: 'start' | 'stop' | 'none' };
  return out.command;
}

export function readAutoVirtualMicEnabled(): boolean {
  return REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoVirtualMic.read();
}

export function writeAutoVirtualMicEnabled(enabled: boolean): void {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoVirtualMic.write(enabled);
}

export function readRemoteAudioRouteMode(): RemoteAudioRouteMode {
  const autoEnabled = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.read();
  const mode = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.read();
  return normalizeRouteMode(mode, autoEnabled);
}

export function writeRemoteAudioRouteMode(mode: RemoteAudioRouteMode): void {
  const next = normalizeRouteMode(mode, mode !== 'host-only');
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.write(next);
  const autoEnabled = next !== 'host-only';
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.write(autoEnabled);
  remoteAudioRouteModeSignalChannel.publish(next);
  remoteAutoAudioSignalChannel.publish(autoEnabled);
}

interface UnsubscribeFn {
  (): void;
}

interface RouteModeListener {
  (mode: RemoteAudioRouteMode): void;
}

interface BooleanListener {
  (enabled: boolean): void;
}

export function subscribeRemoteAudioRouteMode(listener: RouteModeListener): UnsubscribeFn {
  const unsubChannel = remoteAudioRouteModeSignalChannel.subscribe(listener);
  function onStorage(event: StorageEvent): void {
    const relevant = event.key === REMOTE_AUDIO_ROUTE_MODE_STORAGE_KEY || event.key === AUTO_REMOTE_AUDIO_STORAGE_KEY;
    relevant && listener(readRemoteAudioRouteMode());
  }
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  hasWindow && window.addEventListener('storage', onStorage);
  function cleanup(): void {
    unsubChannel();
    hasWindow && window.removeEventListener('storage', onStorage);
  }
  return cleanup;
}

export function readAutoRemoteAudioEnabled(): boolean {
  return REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.read();
}

export function writeAutoRemoteAudioEnabled(enabled: boolean): void {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.autoRemoteAudio.write(enabled);
  const currentMode = REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.read();
  const nextMode = normalizeRouteMode(currentMode, enabled);
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.remoteAudioRouteMode.write(nextMode);
  remoteAutoAudioSignalChannel.publish(enabled);
  remoteAudioRouteModeSignalChannel.publish(nextMode);
}

export function subscribeAutoRemoteAudioEnabled(listener: BooleanListener): UnsubscribeFn {
  const unsubChannel = remoteAutoAudioSignalChannel.subscribe(listener);
  function onStorage(event: StorageEvent): void {
    (event.key === AUTO_REMOTE_AUDIO_STORAGE_KEY) && listener(readAutoRemoteAudioEnabled());
  }
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  hasWindow && window.addEventListener('storage', onStorage);
  function cleanup(): void {
    unsubChannel();
    hasWindow && window.removeEventListener('storage', onStorage);
  }
  return cleanup;
}

export function readSharedNetworkHudOpen(): boolean {
  return REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.networkHudOpen.read();
}

export function writeSharedNetworkHudOpen(open: boolean): void {
  REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE.networkHudOpen.write(open);
  remoteNetworkHudSignalChannel.publish(open);
}

export interface RemoteAudioRtpSummary {
  readonly codec: string | null;
  readonly bitrateKbps: number | null;
  readonly jitterMs: number | null;
  readonly jitterBufferDelayMs: number | null;
  readonly packetsLost: number;
  readonly packetsReceived: number;
  readonly concealedRatio: number | null;
}

export function formatRemoteAudioStatsSummary(
  audio: RemoteAudioRtpSummary | null | undefined,
): string {
  const out = evalRemoteAudioChip({
    op: 'format-stats',
    audio: (audio && {
      codec: audio.codec ?? null,
      bitrateKbps: audio.bitrateKbps ?? null,
      jitterBufferDelayMs: audio.jitterBufferDelayMs ?? null,
      packetsLost: audio.packetsLost,
      packetsReceived: audio.packetsReceived,
    }) || null,
  }) as { summary: string };
  return out.summary;
}
