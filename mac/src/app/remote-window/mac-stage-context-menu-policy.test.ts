import { describe, expect, it } from 'vitest';
import {
  isPointInsideRect,
  MAC_STAGE_CONTEXT_MENU_RULES,
  resolveMacStageContextMenuAction,
  resolveStageRenderedMediaRect,
} from './mac-stage-context-menu-policy';

describe('mac-stage-context-menu-policy', () => {
  it('passes right-click to remote host inside rendered media and opens split menu outside', () => {
    expect(MAC_STAGE_CONTEXT_MENU_RULES.length).toBeGreaterThanOrEqual(4);
    expect(resolveMacStageContextMenuAction({
      isOverlayTarget: true,
      isShiftKey: false,
      hasRenderedMediaRect: true,
      isInsideRenderedMedia: false,
    })).toBe('ignore');
    expect(resolveMacStageContextMenuAction({
      isOverlayTarget: false,
      isShiftKey: true,
      hasRenderedMediaRect: true,
      isInsideRenderedMedia: false,
    })).toBe('ignore');
    expect(resolveMacStageContextMenuAction({
      isOverlayTarget: false,
      isShiftKey: false,
      hasRenderedMediaRect: true,
      isInsideRenderedMedia: true,
    })).toBe('remote-passthrough');
    expect(resolveMacStageContextMenuAction({
      isOverlayTarget: false,
      isShiftKey: false,
      hasRenderedMediaRect: true,
      isInsideRenderedMedia: false,
    })).toBe('open-local-split-menu');
    expect(resolveMacStageContextMenuAction({
      isOverlayTarget: false,
      isShiftKey: false,
      hasRenderedMediaRect: false,
      isInsideRenderedMedia: false,
    })).toBe('open-local-split-menu');
  });

  it('uses clipped cropped-aspect-box bounds instead of overflowing video bounds', () => {
    const cropped = resolveStageRenderedMediaRect({
      stageMode: 'cropped-aspect-box',
      surfaceRect: { left: 0, top: 0, width: 800, height: 600 },
      croppedBoxRect: { left: 100, top: 50, width: 600, height: 500 },
      videoRect: { left: -200, top: -100, width: 1600, height: 1000 },
      videoWidth: 1920,
      videoHeight: 1080,
    });
    expect(cropped).toEqual({ left: 100, top: 50, width: 600, height: 500 });
    expect(isPointInsideRect(40, 200, cropped!)).toBe(false);
    expect(isPointInsideRect(300, 300, cropped!)).toBe(true);
  });

  it('deduces painted contain letterbox rect for non-cropped video', () => {
    const rendered = resolveStageRenderedMediaRect({
      stageMode: 'uncropped',
      surfaceRect: { left: 10, top: 20, width: 800, height: 600 },
      croppedBoxRect: null,
      videoRect: { left: 10, top: 20, width: 800, height: 600 },
      videoWidth: 1600,
      videoHeight: 800,
    });
    expect(rendered).toEqual({ left: 10, top: 120, width: 800, height: 400 });
    expect(isPointInsideRect(200, 60, rendered!)).toBe(false);
    expect(isPointInsideRect(200, 300, rendered!)).toBe(true);
  });
});
