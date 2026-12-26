// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  REMOTE_AUDIO_BINARY_MAGIC,
  REMOTE_AUDIO_HEADER_BYTES,
  RemoteAudioPlaybackController,
  VIRTUAL_MIC_BINARY_MAGIC,
  encodeVirtualMicBinaryFrame,
  parseRemoteAudioBinaryFrame,
  readAutoRemoteAudioEnabled,
  readRemoteAudioRouteMode,
  remoteAutoAudioSignalChannel,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  writeAutoRemoteAudioEnabled,
  writeRemoteAudioRouteMode,
} from './remote-audio-playback';
import { attachRemoteAudioBinaryChannel } from './receiver-engine';
import {
  readSavedVirtualDisplayDimensions,
  validateVirtualDisplayDimensions,
  writeSavedVirtualDisplayDimensions,
} from './virtual-display-size';

describe('remote-audio-playback & virtual-display-size', () => {
  it('computes start/stop/none audio commands via RemoteAudioStreamPolicy', () => {
    expect(resolveRemoteAudioCommand({ streaming: false, desiredEnabled: true, active: false })).toBe('none');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: true, active: false })).toBe('start');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: true, active: true })).toBe('none');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: false, active: true })).toBe('stop');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: false, active: false })).toBe('none');
  });

  it('publishes auto-remote-audio setting updates over signal channel and cross-window storage events', () => {
    const received: boolean[] = [];
    const unsub = subscribeAutoRemoteAudioEnabled((next) => received.push(next));
    writeAutoRemoteAudioEnabled(true);
    expect(readAutoRemoteAudioEnabled()).toBe(true);
    writeAutoRemoteAudioEnabled(false);
    expect(readAutoRemoteAudioEnabled()).toBe(false);
    window.localStorage.setItem('zterm:auto-remote-audio:v1', 'true');
    window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'true' }));
    window.localStorage.setItem('zterm:auto-remote-audio:v1', 'false');
    window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'false' }));
    expect(received).toEqual([true, false, true, false]);
    unsub();
  });

  it('defaults remote audio route mode to remote-mute-host and syncs autoRemoteAudio', () => {
    window.localStorage.removeItem('zterm:remote-audio-route-mode:v1');
    window.localStorage.removeItem('zterm:auto-remote-audio:v1');
    expect(readRemoteAudioRouteMode()).toBe('remote-mute-host');
    expect(readAutoRemoteAudioEnabled()).toBe(true);

    const seen: string[] = [];
    const unsub = subscribeRemoteAudioRouteMode((mode) => seen.push(mode));
    writeRemoteAudioRouteMode('both');
    expect(readRemoteAudioRouteMode()).toBe('both');
    expect(readAutoRemoteAudioEnabled()).toBe(true);
    writeRemoteAudioRouteMode('host-only');
    expect(readRemoteAudioRouteMode()).toBe('host-only');
    expect(readAutoRemoteAudioEnabled()).toBe(false);
    writeAutoRemoteAudioEnabled(true);
    expect(readRemoteAudioRouteMode()).toBe('remote-mute-host');
    expect(seen).toEqual(['both', 'host-only', 'remote-mute-host']);
    unsub();
  });

  it('validates and persists manual virtual display dimensions', () => {
    expect(validateVirtualDisplayDimensions(1920, 1080)).toBeNull();
    expect(validateVirtualDisplayDimensions(3840, 2160)).toBeNull();
    expect(validateVirtualDisplayDimensions(333, 800)).toContain('320–4096');
    expect(validateVirtualDisplayDimensions(4096, 2050)).toContain('8388608');
    expect(writeSavedVirtualDisplayDimensions(1920, 1080)).toBe(true);
    expect(readSavedVirtualDisplayDimensions()).toEqual({ width: 1920, height: 1080 });
    expect(writeSavedVirtualDisplayDimensions(333, 800)).toBe(false);
  });

  function buildAudioFrame(sampleRate: number, samples: number[]): ArrayBuffer {
    const buf = new ArrayBuffer(REMOTE_AUDIO_HEADER_BYTES + samples.length * 2);
    const bytes = new Uint8Array(buf);
    bytes.set(REMOTE_AUDIO_BINARY_MAGIC, 0);
    const view = new DataView(buf);
    view.setUint32(4, sampleRate, true);
    for (let i = 0; i < samples.length; i += 1) {
      view.setInt16(REMOTE_AUDIO_HEADER_BYTES + i * 2, samples[i], true);
    }
    return buf;
  }

  it('parses aligned ZAU1 frames zero-copy and handles unaligned views safely', () => {
    const samples = [0, 16384, -16384, -32768, 32767];
    const aligned = buildAudioFrame(48000, samples);
    const parsed = parseRemoteAudioBinaryFrame(aligned);
    expect(parsed).not.toBeNull();
    expect(parsed?.sampleRate).toBe(48000);
    expect(Array.from(parsed!.samples)).toEqual(samples);
    expect(parsed!.samples.buffer).toBe(aligned);
    expect(parsed!.samples.byteOffset).toBe(REMOTE_AUDIO_HEADER_BYTES);

    // Unaligned view (byteOffset = 1) must still decode identical samples safely.
    const padded = new Uint8Array(aligned.byteLength + 1);
    padded.set(new Uint8Array(aligned), 1);
    const unalignedView = padded.subarray(1);
    const parsedUnaligned = parseRemoteAudioBinaryFrame(unalignedView);
    expect(parsedUnaligned?.sampleRate).toBe(48000);
    expect(Array.from(parsedUnaligned!.samples)).toEqual(samples);
  });

  it('rejects malformed ZAU1 frames (magic, length, odd payload, low rate)', () => {
    const badMagic = new Uint8Array(buildAudioFrame(24000, [100]));
    badMagic[0] = 0x00;
    expect(parseRemoteAudioBinaryFrame(badMagic)).toBeNull();
    expect(parseRemoteAudioBinaryFrame(new Uint8Array(7))).toBeNull();
    expect(parseRemoteAudioBinaryFrame(buildAudioFrame(24000, []))).toBeNull();
    expect(parseRemoteAudioBinaryFrame(new Uint8Array(buildAudioFrame(24000, [100])).slice(0, 9))).toBeNull();
    expect(parseRemoteAudioBinaryFrame(buildAudioFrame(4000, [100]))).toBeNull();
  });

  it('schedules binary PCM16 frames directly in RemoteAudioPlaybackController without atob', () => {
    const start = vi.fn();
    const connect = vi.fn();
    let capturedChannel: Float32Array | null = null;
    const createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => {
      capturedChannel = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => capturedChannel!,
      };
    });
    const fakeCtx = {
      state: 'running',
      currentTime: 1.0,
      destination: {},
      createBuffer,
      createBufferSource: () => ({ buffer: null, connect, start }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const prev = (window as unknown as { AudioContext?: unknown }).AudioContext;
    (window as unknown as { AudioContext?: unknown }).AudioContext = class {
      constructor() {
        return fakeCtx;
      }
    };
    const atobSpy = vi.spyOn(globalThis, 'atob');
    try {
      const player = new RemoteAudioPlaybackController();
      expect(player.pushPcm16Binary(new ArrayBuffer(4))).toBe(false);
      expect(createBuffer).not.toHaveBeenCalled();

      const frame = buildAudioFrame(48000, [0, 16384, -32768]);
      expect(player.pushPcm16Binary(frame)).toBe(true);
      expect(atobSpy).not.toHaveBeenCalled();
      expect(createBuffer).toHaveBeenCalledWith(1, 3, 48000);
      expect(Array.from(capturedChannel!)).toEqual([0, 0.5, -1]);
      expect(connect).toHaveBeenCalledWith(fakeCtx.destination);
      expect(start).toHaveBeenCalledTimes(1);
      player.dispose();
      expect(fakeCtx.close).toHaveBeenCalledTimes(1);
    } finally {
      atobSpy.mockRestore();
      (window as unknown as { AudioContext?: unknown }).AudioContext = prev;
    }
  });

  it('attaches and cleanly detaches only the zterm-audio DataChannel', () => {
    const other = { label: 'zterm-input', binaryType: 'blob' as BinaryType, onmessage: null as ((ev: { data: unknown }) => void) | null };
    expect(attachRemoteAudioBinaryChannel(other, () => {})).toBeNull();
    expect(other.onmessage).toBeNull();

    const received: Array<ArrayBuffer | Uint8Array> = [];
    let current = true;
    const audioChannel = { label: 'zterm-audio', binaryType: 'blob' as BinaryType, onmessage: null as ((ev: { data: unknown }) => void) | null };
    const detach = attachRemoteAudioBinaryChannel(audioChannel, (f) => received.push(f), () => current);
    expect(detach).not.toBeNull();
    expect(audioChannel.binaryType).toBe('arraybuffer');

    const frame = buildAudioFrame(24000, [100, -100]);
    audioChannel.onmessage?.({ data: frame });
    expect(received).toHaveLength(1);
    current = false;
    audioChannel.onmessage?.({ data: frame });
    expect(received).toHaveLength(1);
    detach?.();
    expect(audioChannel.onmessage).toBeNull();
  });

  it('encodes ZVM1 binary virtual mic frames with single allocation and zero btoa', () => {
    const btoaSpy = vi.spyOn(globalThis, 'btoa');
    try {
      const samples = new Int16Array([0, 16384, -16384, -32768, 32767]);
      const frame = encodeVirtualMicBinaryFrame(samples, 16000);
      expect(btoaSpy).not.toHaveBeenCalled();
      expect(frame.byteLength).toBe(REMOTE_AUDIO_HEADER_BYTES + samples.byteLength);
      expect(Array.from(frame.subarray(0, 4))).toEqual(Array.from(VIRTUAL_MIC_BINARY_MAGIC));
      expect(new DataView(frame.buffer, frame.byteOffset, 8).getUint32(4, true)).toBe(16000);
      const decoded = new Int16Array(frame.buffer, frame.byteOffset + 8, samples.length);
      expect(Array.from(decoded)).toEqual(Array.from(samples));

      // Uint8Array input trims trailing odd byte and clamps invalid low sampleRate to 8000.
      const rawOdd = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0xff]);
      const frameFromBytes = encodeVirtualMicBinaryFrame(rawOdd, 4000);
      expect(frameFromBytes.byteLength).toBe(REMOTE_AUDIO_HEADER_BYTES + 4);
      expect(new DataView(frameFromBytes.buffer, frameFromBytes.byteOffset, 8).getUint32(4, true)).toBe(8000);
      expect(Array.from(frameFromBytes.subarray(8))).toEqual([0x01, 0x02, 0x03, 0x04]);
    } finally {
      btoaSpy.mockRestore();
    }
  });
});
