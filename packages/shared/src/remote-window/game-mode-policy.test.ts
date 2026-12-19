import { describe, expect, it } from 'vitest';
import {
  areGamepadEventsEqual,
  buildGamepadDisconnectEvent,
  normalizeGamepadAxis,
  projectWebGamepadToInputEvent,
  resolveGameModeCaptureBounds,
  resolveGameModeCapturePolicy,
  resolveGameModePolicy,
} from './game-mode-policy';
import {
  applyVideoReceiverPlayoutBuffer,
  resolveRemoteWindowVideoProfile,
} from './remote-window-semantics';

describe('game-mode-policy', () => {
  it('resolves unique playout, fps, bitrate, and hardware keyboard policy rows', () => {
    const lan = resolveGameModePolicy(true, 'lan');
    expect(lan.playoutDelaySec).toBe(0);
    expect(lan.jitterBufferTargetMs).toBe(0);
    expect(lan.defaultFps).toBe(120);
    expect(lan.maxFpsCap).toBe(144);
    expect(lan.keyframeIntervalSec).toBe(12);
    expect(lan.maxBitrateCapBps).toBe(80_000_000);
    expect(lan.minLanBitrateBps).toBe(25_000_000);
    expect(lan.forceHardwareKeyboard).toBe(true);

    const p2p = resolveGameModePolicy(true, 'p2p');
    expect(p2p.defaultFps).toBe(60);
    expect(p2p.maxFpsCap).toBe(144);
    expect(p2p.jitterBufferTargetMs).toBe(8);
    expect(p2p.minLanBitrateBps).toBe(12_000_000);

    const relay = resolveGameModePolicy(true, 'relay');
    expect(relay.defaultFps).toBe(30);
    expect(relay.maxFpsCap).toBe(144);
    expect(relay.jitterBufferTargetMs).toBe(16);
    expect(relay.minLanBitrateBps).toBe(6_000_000);

    const off = resolveGameModePolicy(false, 'lan');
    expect(off.defaultFps).toBe(60);
    expect(off.maxFpsCap).toBe(144);
    expect(off.maxBitrateCapBps).toBe(80_000_000);
    expect(off.minLanBitrateBps).toBe(0);
    expect(off.forceHardwareKeyboard).toBe(false);
  });

  it('projects W3C gamepad state into Xbox 360 XUSB input events with inverted Y axes and deadzone', () => {
    const event = projectWebGamepadToInputEvent({
      index: 0,
      connected: true,
      axes: [0.02, -1, 1, 1],
      buttons: [
        { pressed: true }, // 0: A (0x1000)
        { pressed: false },
        { pressed: true }, // 2: X (0x4000)
        ...Array.from({ length: 3 }, () => ({ pressed: false })),
        { pressed: false, value: 0.5 }, // 6: LT
        { pressed: true, value: 1 }, // 7: RT
        { pressed: false },
        { pressed: true }, // 9: Start (0x0010)
      ],
    });
    expect(event).toEqual({
      kind: 'gamepad',
      padIndex: 0,
      connected: true,
      buttons: 0x1000 | 0x4000 | 0x0010,
      leftTrigger: 128,
      rightTrigger: 255,
      thumbLx: 0,
      thumbLy: 32767,
      thumbRx: 32767,
      thumbRy: -32768,
    });
    expect(normalizeGamepadAxis(0.05, false)).toBe(0);
    expect(areGamepadEventsEqual(event, { ...event })).toBe(true);
    expect(areGamepadEventsEqual(event, buildGamepadDisconnectEvent(0))).toBe(false);
    expect(buildGamepadDisconnectEvent(2)).toMatchObject({ padIndex: 2, connected: false, buttons: 0 });
  });

  it('applies zero playout delay and up to 144 FPS smooth-GOP profile when gameMode is active', () => {
    const profile = resolveRemoteWindowVideoProfile('sharp', { width: 1920, height: 1080 }, {
      gameMode: true,
      maxFrameRateFps: 144,
    });
    expect(profile.gameMode).toBe(true);
    expect(profile.maxFrameRateFps).toBe(144);
    expect(profile.maxFrameAgeMs).toBe(24);
    expect(profile.keyframeIntervalSec).toBe(12);
    expect(profile.maxBitrateBps).toBeGreaterThan(22_000_000);

    const defaultGame = resolveRemoteWindowVideoProfile('sharp', { width: 1920, height: 1080 }, {
      gameMode: true,
    });
    expect(defaultGame.maxFrameRateFps).toBe(120);

    const profile4k = resolveRemoteWindowVideoProfile('sharp', { width: 3840, height: 2160 }, {
      gameMode: true,
      maxFrameRateFps: 144,
    });
    expect(profile4k.maxBitrateBps).toBe(80_000_000);

    const receiver = { playoutDelayHint: null as number | null, jitterBufferTarget: null as number | null };
    const delay = applyVideoReceiverPlayoutBuffer(receiver, 'sharp', 'lan', true);
    expect(delay).toBe(0);
    expect(receiver.playoutDelayHint).toBe(0);
    expect(receiver.jitterBufferTarget).toBe(0);
  });

  it('caps game mode capture resolution to target display and disables zoom amplification', () => {
    expect(resolveGameModeCapturePolicy(true)).toEqual({
      capToTargetDisplay: true,
      allowZoomAmplification: false,
      lockFullscreenViewport: true,
    });
    expect(resolveGameModeCapturePolicy(false)).toEqual({
      capToTargetDisplay: false,
      allowZoomAmplification: true,
      lockFullscreenViewport: false,
    });

    // 4K -> tablet 2560x1600 caps preserving 16:9
    expect(resolveGameModeCaptureBounds({
      gameMode: true,
      requestedWidth: 3840,
      requestedHeight: 2160,
      targetDisplayWidthPx: 2560,
      targetDisplayHeightPx: 1600,
    })).toEqual({ width: 2560, height: 1440 });

    // 4K -> tablet 1920x1200 in portrait orientation still matches long/short edges
    expect(resolveGameModeCaptureBounds({
      gameMode: true,
      requestedWidth: 3840,
      requestedHeight: 2160,
      targetDisplayWidthPx: 1200,
      targetDisplayHeightPx: 1920,
    })).toEqual({ width: 1920, height: 1080 });

    // Never upscales smaller source in game mode
    expect(resolveGameModeCaptureBounds({
      gameMode: true,
      requestedWidth: 1280,
      requestedHeight: 720,
      targetDisplayWidthPx: 2560,
      targetDisplayHeightPx: 1600,
    })).toEqual({ width: 1280, height: 720 });

    // Non-game mode leaves 4K untouched
    expect(resolveGameModeCaptureBounds({
      gameMode: false,
      requestedWidth: 3840,
      requestedHeight: 2160,
      targetDisplayWidthPx: 1920,
      targetDisplayHeightPx: 1080,
    })).toEqual({ width: 3840, height: 2160 });
  });
});
