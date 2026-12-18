// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureWorkspaceTabThumbnailFromRoot,
  readWorkspaceTabThumbnails,
  removeWorkspaceTabThumbnail,
  subscribeWorkspaceTabThumbnails,
  writeWorkspaceTabThumbnail,
} from './workspace-tab-thumbnails';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('workspace-tab-thumbnails', () => {
  it('persists, caps LRU count, notifies subscribers, and removes thumbnails', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkspaceTabThumbnails(listener);

    for (let index = 1; index <= 18; index += 1) {
      writeWorkspaceTabThumbnail(`ws-${index}`, `data:image/jpeg;base64,thumb${index}`, index * 100);
    }

    const stored = readWorkspaceTabThumbnails();
    expect(Object.keys(stored)).toHaveLength(16);
    expect(stored['ws-1']).toBeUndefined();
    expect(stored['ws-2']).toBeUndefined();
    expect(stored['ws-18']?.dataUrl).toBe('data:image/jpeg;base64,thumb18');
    expect(listener).toHaveBeenCalled();

    removeWorkspaceTabThumbnail('ws-18');
    expect(readWorkspaceTabThumbnails()['ws-18']).toBeUndefined();
    unsubscribe();
  });

  it('captures a scaled jpeg snapshot from the active video or canvas source', () => {
    const host = document.createElement('div');
    const activePane = document.createElement('div');
    activePane.setAttribute('data-pane-active', 'true');
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    activePane.appendChild(sourceCanvas);
    host.appendChild(activePane);

    const drawImage = vi.fn();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const element = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        const canvas = element as HTMLCanvasElement;
        vi.spyOn(canvas, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
        vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/jpeg;base64,capturedFrame');
      }
      return element;
    });

    const url = captureWorkspaceTabThumbnailFromRoot(host, 'ws-live', 5000);
    expect(url).toBe('data:image/jpeg;base64,capturedFrame');
    expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 320, 180);
    expect(readWorkspaceTabThumbnails()['ws-live']?.dataUrl).toBe('data:image/jpeg;base64,capturedFrame');
  });
});
