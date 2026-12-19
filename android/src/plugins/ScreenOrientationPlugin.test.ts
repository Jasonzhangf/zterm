// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDisplayOrientation, isDisplayOrientationControlSupported } from './ScreenOrientationPlugin';

describe('ScreenOrientationPlugin display orientation dispatch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses ZTermHarmonyOrientation native bridge for landscape, portrait, and follow-device', async () => {
    const setOrientation = vi.fn();
    vi.stubGlobal('ZTermHarmonyOrientation', { setOrientation });

    expect(isDisplayOrientationControlSupported()).toBe(true);
    await expect(applyDisplayOrientation('landscape')).resolves.toBe(true);
    await expect(applyDisplayOrientation('portrait')).resolves.toBe(true);
    await expect(applyDisplayOrientation('follow-device')).resolves.toBe(true);

    expect(setOrientation.mock.calls).toEqual([
      ['landscape'],
      ['portrait'],
      ['follow-device'],
    ]);
  });
});
