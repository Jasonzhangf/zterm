import { describe, expect, it } from 'vitest';
import {
  computeAtlasFocusUvCrop,
  resolveFocusCanvasBackend,
} from './focus-canvas-uv-crop';

describe('resolveFocusCanvasBackend', () => {
  it('selects webgl2 when available and not lost', () => {
    expect(resolveFocusCanvasBackend({
      webgl2Available: true,
      webgl1Available: true,
      contextLost: false,
    })).toBe('webgl2');
    expect(resolveFocusCanvasBackend({
      webgl2Available: true,
      webgl1Available: false,
      contextLost: false,
    })).toBe('webgl2');
  });

  it('falls back to webgl1 when webgl2 is unavailable', () => {
    expect(resolveFocusCanvasBackend({
      webgl2Available: false,
      webgl1Available: true,
      contextLost: false,
    })).toBe('webgl1');
  });

  it('falls back to 2d when no WebGL context is available', () => {
    expect(resolveFocusCanvasBackend({
      webgl2Available: false,
      webgl1Available: false,
      contextLost: false,
    })).toBe('2d');
  });

  it('forces 2d whenever contextLost is true', () => {
    expect(resolveFocusCanvasBackend({
      webgl2Available: true,
      webgl1Available: true,
      contextLost: true,
    })).toBe('2d');
    expect(resolveFocusCanvasBackend({
      webgl2Available: false,
      webgl1Available: true,
      contextLost: true,
    })).toBe('2d');
    expect(resolveFocusCanvasBackend({
      webgl2Available: false,
      webgl1Available: false,
      contextLost: true,
    })).toBe('2d');
  });
});

describe('computeAtlasFocusUvCrop', () => {
  it('normalizes an interior atlas crop rect to [0, 1]', () => {
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1920,
      videoHeight: 1080,
      cropX: 480,
      cropY: 270,
      cropW: 960,
      cropH: 540,
    })).toEqual({
      u0: 0.25,
      v0: 0.25,
      u1: 0.75,
      v1: 0.75,
    });
  });

  it('clamps overflowing and negative crop edges to [0, 1] with monotonic bounds', () => {
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1000,
      videoHeight: 500,
      cropX: -100,
      cropY: 250,
      cropW: 1500,
      cropH: 400,
    })).toEqual({
      u0: 0,
      v0: 0.5,
      u1: 1,
      v1: 1,
    });

    expect(computeAtlasFocusUvCrop({
      videoWidth: 1000,
      videoHeight: 500,
      cropX: 1200,
      cropY: -200,
      cropW: 100,
      cropH: 50,
    })).toEqual({
      u0: 1,
      v0: 0,
      u1: 1,
      v1: 0,
    });
  });

  it('returns full-frame UV rect for zero, negative, or non-finite dimensions', () => {
    const full = { u0: 0, v0: 0, u1: 1, v1: 1 };
    expect(computeAtlasFocusUvCrop({
      videoWidth: 0, videoHeight: 1080, cropX: 0, cropY: 0, cropW: 100, cropH: 100,
    })).toEqual(full);
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1920, videoHeight: -1, cropX: 0, cropY: 0, cropW: 100, cropH: 100,
    })).toEqual(full);
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1920, videoHeight: 1080, cropX: 0, cropY: 0, cropW: 0, cropH: 100,
    })).toEqual(full);
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1920, videoHeight: 1080, cropX: 0, cropY: 0, cropW: 100, cropH: -5,
    })).toEqual(full);
    expect(computeAtlasFocusUvCrop({
      videoWidth: Number.NaN, videoHeight: 1080, cropX: 0, cropY: 0, cropW: 100, cropH: 100,
    })).toEqual(full);
    expect(computeAtlasFocusUvCrop({
      videoWidth: 1920, videoHeight: 1080, cropX: Number.POSITIVE_INFINITY, cropY: 0, cropW: 100, cropH: 100,
    })).toEqual(full);
  });
});
