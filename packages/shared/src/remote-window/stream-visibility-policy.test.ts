import { describe, expect, it } from 'vitest';
import { resolveStreamVisibilityPolicy } from './stream-visibility-policy';

describe('resolveStreamVisibilityPolicy', () => {
  it('pauses delivery when app is backgrounded or preview pane is scrolled off-screen', () => {
    expect(
      resolveStreamVisibilityPolicy({
        appForeground: false,
        isFocused: true,
        isVisibleInPreview: true,
        isAtlas: false,
      }),
    ).toEqual({
      deliveryMode: 'background-paused',
      videoPaused: true,
      maxFrameRateCap: 1,
      maxBitrateCapBps: 150_000,
    });

    expect(
      resolveStreamVisibilityPolicy({
        appForeground: true,
        isFocused: false,
        isVisibleInPreview: false,
        isAtlas: false,
      }),
    ).toEqual({
      deliveryMode: 'background-paused',
      videoPaused: true,
      maxFrameRateCap: 1,
      maxBitrateCapBps: 150_000,
    });
  });

  it('caps independent visible preview panes to low preview bandwidth while keeping focused or atlas streams active', () => {
    expect(
      resolveStreamVisibilityPolicy({
        appForeground: true,
        isFocused: false,
        isVisibleInPreview: true,
        isAtlas: false,
      }),
    ).toEqual({
      deliveryMode: 'preview-visible',
      videoPaused: false,
      maxFrameRateCap: 8,
      maxBitrateCapBps: 800_000,
    });

    expect(
      resolveStreamVisibilityPolicy({
        appForeground: true,
        isFocused: true,
        isVisibleInPreview: false,
        isAtlas: false,
      }),
    ).toEqual({
      deliveryMode: 'active',
      videoPaused: false,
      maxFrameRateCap: null,
      maxBitrateCapBps: null,
    });

    expect(
      resolveStreamVisibilityPolicy({
        appForeground: true,
        isFocused: false,
        isVisibleInPreview: false,
        isAtlas: true,
      }),
    ).toEqual({
      deliveryMode: 'active',
      videoPaused: false,
      maxFrameRateCap: null,
      maxBitrateCapBps: null,
    });
  });
});
