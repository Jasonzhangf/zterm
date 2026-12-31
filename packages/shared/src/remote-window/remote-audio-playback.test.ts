// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { bindRemoteAudioElement } from './remote-audio-element';
import {
  REMOTE_AUDIO_HEADER_BYTES,
  VIRTUAL_MIC_BINARY_MAGIC,
  encodeVirtualMicBinaryFrame,
  formatRemoteAudioStatsSummary,
  readAutoRemoteAudioEnabled,
  readRemoteAudioRouteMode,
  resolveRemoteAudioCommand,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  writeAutoRemoteAudioEnabled,
  writeRemoteAudioRouteMode,
} from './remote-audio-playback';
import { isVirtualMicAudioDataChannel } from './receiver-engine';
import {
  readSavedVirtualDisplayDimensions,
  validateVirtualDisplayDimensions,
  writeSavedVirtualDisplayDimensions,
} from './virtual-display-size';

describe('remote-audio-playback & virtual-display-size', () => {
  it('computes start/stop/none audio commands via RemoteAudioStreamPolicy', () => {
    expect(resolveRemoteAudioCommand({ streaming: false, desiredEnabled: true, active: false })).toBe('none');
    expect(resolveRemoteAudioCommand({ streaming: false, desiredEnabled: true, active: true })).toBe('stop');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: true, active: false })).toBe('start');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: true, active: true })).toBe('none');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: true, active: true, routeChanged: true })).toBe('start');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: false, active: true })).toBe('stop');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: false, active: false, needsInitialStop: true })).toBe('stop');
    expect(resolveRemoteAudioCommand({ streaming: true, desiredEnabled: false, active: false, needsInitialStop: false })).toBe('none');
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
    expect(validateVirtualDisplayDimensions(600, 720)).toBeNull();
    expect(validateVirtualDisplayDimensions(1080, 1440)).toBeNull();
    expect(validateVirtualDisplayDimensions(1920, 1080)).toContain('竖屏');
    expect(validateVirtualDisplayDimensions(3840, 2160)).toContain('竖屏');
    expect(validateVirtualDisplayDimensions(600, 600)).toContain('竖屏');
    expect(validateVirtualDisplayDimensions(333, 800)).toContain('320–4096');
    expect(validateVirtualDisplayDimensions(4096, 2050)).toContain('8388608');
    expect(writeSavedVirtualDisplayDimensions(1920, 1080)).toBe(false);
    expect(writeSavedVirtualDisplayDimensions(700, 900)).toBe(true);
    expect(readSavedVirtualDisplayDimensions()).toEqual({ width: 700, height: 900 });
    expect(writeSavedVirtualDisplayDimensions(333, 800)).toBe(false);
  });

  it('binds a WebRTC audio track to <audio> and cleans up srcObject on dispose', () => {
    const fakeStreamCtor = class {
      tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks;
      }
    };
    const prevMediaStream = (globalThis as { MediaStream?: unknown }).MediaStream;
    const prevHarmonyMedia = (globalThis as { ZTermHarmonyMedia?: unknown }).ZTermHarmonyMedia;
    const setAudioMuted = vi.fn();
    (globalThis as { MediaStream?: unknown }).MediaStream = fakeStreamCtor;
    (globalThis as { ZTermHarmonyMedia?: unknown }).ZTermHarmonyMedia = { setAudioMuted };
    try {
      const play = vi.fn().mockResolvedValue(undefined);
      const pause = vi.fn();
      const audioEl = {
        muted: true,
        srcObject: null as unknown,
        play,
        pause,
      } as unknown as HTMLAudioElement;
      const track = { id: 'audio-track-1', kind: 'audio' } as MediaStreamTrack;
      const disposeDisabled = bindRemoteAudioElement(audioEl, track, false);
      expect(audioEl.muted).toBe(true);
      expect(audioEl.srcObject).toBeNull();
      expect(play).not.toHaveBeenCalled();
      expect(pause).toHaveBeenCalledTimes(1);
      expect(setAudioMuted).toHaveBeenLastCalledWith(true);
      disposeDisabled();

      const dispose = bindRemoteAudioElement(audioEl, track, true);
      expect(audioEl.muted).toBe(false);
      expect(play).toHaveBeenCalledTimes(1);
      expect(setAudioMuted).toHaveBeenLastCalledWith(false);
      expect((audioEl.srcObject as { getAudioTracks: () => MediaStreamTrack[] }).getAudioTracks()).toEqual([track]);
      dispose();
      expect(audioEl.muted).toBe(true);
      expect(audioEl.srcObject).toBeNull();
      expect(setAudioMuted).toHaveBeenLastCalledWith(true);

      const disabledPause = vi.fn();
      const disabledPlay = vi.fn().mockResolvedValue(undefined);
      const disabledEl = {
        muted: false,
        srcObject: new fakeStreamCtor([track]) as unknown,
        play: disabledPlay,
        pause: disabledPause,
      } as unknown as HTMLAudioElement;
      bindRemoteAudioElement(disabledEl, track, false);
      expect(disabledEl.muted).toBe(true);
      expect(disabledEl.srcObject).toBeNull();
      expect(disabledPause).toHaveBeenCalledTimes(1);
      expect(disabledPlay).not.toHaveBeenCalled();
      expect(setAudioMuted).toHaveBeenLastCalledWith(true);
    } finally {
      (globalThis as { MediaStream?: unknown }).MediaStream = prevMediaStream;
      (globalThis as { ZTermHarmonyMedia?: unknown }).ZTermHarmonyMedia = prevHarmonyMedia;
    }
  });

  it('formats audio RTP stats summary cleanly', () => {
    expect(formatRemoteAudioStatsSummary(null)).toBe('');
    expect(
      formatRemoteAudioStatsSummary({
        codec: 'audio/opus',
        bitrateKbps: 127.6,
        jitterMs: 3.1,
        jitterBufferDelayMs: 14.4,
        packetsLost: 1,
        packetsReceived: 99,
        concealedRatio: 0.005,
      }),
    ).toBe('opus · 128 kbps · NetEq 14 ms · 丢包 1%');
  });

  it('identifies only zterm-audio DataChannel for upstream virtual mic frames', () => {
    const other = { label: 'zterm-input', binaryType: 'blob' as BinaryType, onmessage: null };
    expect(isVirtualMicAudioDataChannel(other)).toBe(false);
    expect(other.binaryType).toBe('blob');

    const audioChannel = { label: 'zterm-audio', binaryType: 'blob' as BinaryType, onmessage: null };
    expect(isVirtualMicAudioDataChannel(audioChannel)).toBe(true);
    expect(audioChannel.binaryType).toBe('arraybuffer');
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
