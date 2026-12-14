import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE,
  IMAGE_VIEWER_TOUCH_MOVE_TABLE,
  IMAGE_VIEWER_TOUCH_START_TABLE,
  resolveAttachmentBatchDownloadAction,
  resolveImageViewerTouchMove,
  resolveImageViewerTouchStart,
} from './image-viewer-touch-table';

describe('image-viewer-touch-table', () => {
  it('resolves pinch and single-finger pan sessions via IMAGE_VIEWER_TOUCH_START_TABLE & MOVE_TABLE', () => {
    expect(IMAGE_VIEWER_TOUCH_START_TABLE).toHaveLength(2);
    expect(IMAGE_VIEWER_TOUCH_MOVE_TABLE).toHaveLength(2);
    const pinch = resolveImageViewerTouchStart([{ clientX: 0, clientY: 0 }, { clientX: 0, clientY: 100 }], 1, { x: 0, y: 0 });
    expect(pinch?.mode).toBe('pinch');
    expect(resolveImageViewerTouchMove(pinch, [{ clientX: 0, clientY: 0 }, { clientX: 0, clientY: 200 }], true)).toEqual({
      kind: 'zoom',
      rawScale: 2,
    });
    const pan = resolveImageViewerTouchStart([{ clientX: 10, clientY: 20 }], 2, { x: 5, y: 6 }, true);
    expect(resolveImageViewerTouchMove(pan, [{ clientX: 30, clientY: 50 }], true)).toEqual({
      kind: 'pan',
      scale: 2,
      nextPan: { x: 25, y: 36 },
    });
  });

  it('classifies attachment batch download action via ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE', () => {
    expect(ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE.map(row => row.op)).toEqual(['saveReady', 'fetchOriginal', 'skip']);
    expect(resolveAttachmentBatchDownloadAction({ hasOriginalUrl: true, canFetch: false })).toBe('saveReady');
    expect(resolveAttachmentBatchDownloadAction({ hasOriginalUrl: true, canFetch: true })).toBe('saveReady');
    expect(resolveAttachmentBatchDownloadAction({ hasOriginalUrl: false, canFetch: true })).toBe('fetchOriginal');
    expect(resolveAttachmentBatchDownloadAction({ hasOriginalUrl: false, canFetch: false })).toBe('skip');
  });
});
