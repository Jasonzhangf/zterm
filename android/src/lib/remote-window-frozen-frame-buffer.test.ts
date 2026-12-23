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

  it('releases backing canvas dimensions on clear, clearAll, and capacity eviction', () => {
    const buffer = new RemoteWindowFrozenFrameBuffer(2);
    const created: HTMLCanvasElement[] = [];
    const origCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName === 'canvas') {
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
        created.push(el as HTMLCanvasElement);
      }
      return el;
    });

    try {
      const src = origCreate('canvas');
      src.width = 640;
      src.height = 480;
      expect(buffer.captureFromCanvas('a', src, 640, 480, 1)).toBe(true);
      expect(buffer.captureFromCanvas('b', src, 640, 480, 2)).toBe(true);
      expect(created[0]?.width).toBe(640);
      expect(buffer.captureFromCanvas('c', src, 640, 480, 3)).toBe(true);
      expect(buffer.hasFrame('a')).toBe(false);
      expect(created[0]?.width).toBe(0);
      expect(created[0]?.height).toBe(0);
      expect(buffer.hasFrame('b')).toBe(true);
      expect(buffer.hasFrame('c')).toBe(true);

      buffer.clearAll();
      expect(created[1]?.width).toBe(0);
      expect(created[1]?.height).toBe(0);
      expect(created[2]?.width).toBe(0);
      expect(created[2]?.height).toBe(0);
    } finally {
      createSpy.mockRestore();
    }
  });

  it('captures cropped sourceRect region and reports false when painting onto a WebGL-bound canvas', () => {
    const buffer = new RemoteWindowFrozenFrameBuffer();
    const video = document.createElement('video');
    const dst = document.createElement('canvas');
    const origCreate = document.createElement.bind(document);
    const backingDrawImage = vi.fn();
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName === 'canvas') {
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue({
          drawImage: backingDrawImage,
        } as unknown as CanvasRenderingContext2D);
      }
      return el;
    });
    vi.spyOn(dst, 'getContext').mockReturnValue(null);
    try {
      expect(buffer.captureFromCanvas('atlas-slot', video, 640, 360, 1234, {
        sx: 100,
        sy: 50,
        sw: 640,
        sh: 360,
      })).toBe(true);
      expect(backingDrawImage).toHaveBeenCalledWith(video, 100, 50, 640, 360, 0, 0, 640, 360);
      expect(buffer.paintToCanvas('atlas-slot', dst)).toBe(false);
    } finally {
      createSpy.mockRestore();
    }
  });
});
