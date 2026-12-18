// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  readAutoRemoteAudioEnabled,
  remoteAutoAudioSignalChannel,
  resolveRemoteAudioCommand,
  writeAutoRemoteAudioEnabled,
} from './remote-audio-playback';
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

  it('publishes auto-remote-audio setting updates over signal channel', () => {
    const received: boolean[] = [];
    const unsub = remoteAutoAudioSignalChannel.subscribe((next) => received.push(next));
    writeAutoRemoteAudioEnabled(true);
    expect(readAutoRemoteAudioEnabled()).toBe(true);
    writeAutoRemoteAudioEnabled(false);
    expect(readAutoRemoteAudioEnabled()).toBe(false);
    expect(received).toEqual([true, false]);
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
});
