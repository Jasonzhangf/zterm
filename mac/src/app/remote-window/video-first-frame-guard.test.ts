import { describe, expect, it } from 'vitest';
import { isYuvZeroGreenRgbaSample } from './video-first-frame-guard';

function makeRgbaGrid(pixels: Array<[number, number, number, number]>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i += 1) {
    const [r, g, b, a] = pixels[i]!;
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

describe('isYuvZeroGreenRgbaSample', () => {
  it('detects solid YUV-zero green frames (0, ~135, 0, 255)', () => {
    expect(isYuvZeroGreenRgbaSample(makeRgbaGrid([
      [0, 135, 0, 255],
      [0, 136, 0, 255],
      [1, 134, 1, 255],
      [0, 135, 0, 255],
    ]))).toBe(true);
  });

  it('rejects solid black frames, normal desktop mixes, and empty/transparent buffers', () => {
    expect(isYuvZeroGreenRgbaSample(makeRgbaGrid([
      [0, 0, 0, 255],
      [0, 0, 0, 255],
    ]))).toBe(false);

    expect(isYuvZeroGreenRgbaSample(makeRgbaGrid([
      [0, 135, 0, 255],
      [240, 240, 240, 255],
    ]))).toBe(false);

    expect(isYuvZeroGreenRgbaSample(makeRgbaGrid([
      [0, 135, 0, 0],
      [0, 135, 0, 50],
    ]))).toBe(false);

    expect(isYuvZeroGreenRgbaSample(new Uint8ClampedArray(0))).toBe(false);
  });
});
