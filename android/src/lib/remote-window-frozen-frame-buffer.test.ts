// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { RemoteWindowFrozenFrameBuffer } from './remote-window-frozen-frame-buffer';

describe('RemoteWindowFrozenFrameBuffer', () => {
  it('captures, reports size, and clears only on explicit clear', () => {
    const buffer = new RemoteWindowFrozenFrameBuffer();
    const src = document.createElement('canvas');
    src.width = 720;
    src.height = 1280;
    const dst = document.createElement('canvas');
    const drawImage = vi.fn();
    vi.spyOn(dst, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);

    expect(buffer.hasFrame('app-1')).toBe(false);
    expect(buffer.captureFromCanvas('app-1', src, 720, 1280, 1000)).toBe(true);
    expect(buffer.hasFrame('app-1')).toBe(true);
    expect(buffer.getFrameSize('app-1')).toEqual({ width: 720, height: 1280 });
    expect(buffer.paintToCanvas('app-1', dst)).toBe(true);
    expect(dst.width).toBe(720);
    expect(dst.height).toBe(1280);
    expect(drawImage).toHaveBeenCalledTimes(1);

    buffer.clear('app-1');
    expect(buffer.hasFrame('app-1')).toBe(false);
    expect(buffer.getFrameSize('app-1')).toBeNull();
  });
});
