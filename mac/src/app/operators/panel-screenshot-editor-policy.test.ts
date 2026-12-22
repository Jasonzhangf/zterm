import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SCREENSHOT_ANNOTATION_TOOL_RULES,
  SCREENSHOT_STATUS_MESSAGE_RULES,
  buildSharedScreenshotItem,
  clampPointToRect,
  clampRectToBounds,
  compositeScreenshotAnnotations,
  normalizeRectBetween,
  resolveScreenshotStatusMessage,
  resolveScreenshotToolRule,
  type ScreenshotAnnotation,
} from './panel-screenshot-editor-policy';

describe('panel-screenshot-editor-policy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('freezes SCREENSHOT_ANNOTATION_TOOL_RULES with all 5 tools and resolves each via table lookup', () => {
    expect(Object.isFrozen(SCREENSHOT_ANNOTATION_TOOL_RULES)).toBe(true);
    expect(SCREENSHOT_ANNOTATION_TOOL_RULES.map((r) => r.id)).toEqual([
      'crop',
      'arrow',
      'redact-brush',
      'redact-block',
      'box',
    ]);
    for (const rule of SCREENSHOT_ANNOTATION_TOOL_RULES) {
      expect(rule.label.length).toBeGreaterThan(0);
      expect(rule.tooltip.length).toBeGreaterThan(0);
      expect(['move', 'crosshair']).toContain(rule.cursor);
      expect(['crop', 'vector', 'polyline', 'rect']).toContain(rule.geometryKind);
      expect(resolveScreenshotToolRule(rule.id)).toEqual(rule);
    }
    expect(resolveScreenshotToolRule('crop').label).toBe('裁切');
    expect(resolveScreenshotToolRule('arrow').label).toBe('箭头');
    expect(resolveScreenshotToolRule('redact-brush').label).toBe('涂抹遮挡');
    expect(resolveScreenshotToolRule('redact-block').label).toBe('遮挡块');
    expect(resolveScreenshotToolRule('box').label).toBe('矩形框');
  });

  it('covers all hub/local/remote status combinations in SCREENSHOT_STATUS_MESSAGE_RULES', () => {
    expect(Object.isFrozen(SCREENSHOT_STATUS_MESSAGE_RULES)).toBe(true);
    expect(SCREENSHOT_STATUS_MESSAGE_RULES).toHaveLength(18);
    expect(
      resolveScreenshotStatusMessage({ hubStatus: 'shared', localCopied: true, remoteStatus: 'none' }),
    ).toBe('已入全局中转站并复制');
    expect(
      resolveScreenshotStatusMessage({ hubStatus: 'shared', localCopied: true, remoteStatus: 'synced' }),
    ).toContain('已入全局中转站并复制');
    expect(
      resolveScreenshotStatusMessage({ hubStatus: 'unavailable', localCopied: true, remoteStatus: 'none' }),
    ).toContain('全局中转站不可用');
    expect(
      resolveScreenshotStatusMessage({ hubStatus: 'failed', localCopied: true, remoteStatus: 'failed' }),
    ).toContain('失败');
  });

  it('clamps points and rectangles strictly inside container bounds', () => {
    const bounds = { left: 10, top: 20, width: 300, height: 200 };
    expect(clampPointToRect({ x: -50, y: 999 }, bounds)).toEqual({ x: 10, y: 220 });
    expect(clampPointToRect({ x: 120, y: 80 }, bounds)).toEqual({ x: 120, y: 80 });

    expect(clampRectToBounds({ left: -20, top: 10, width: 500, height: 400 }, bounds)).toEqual({
      left: 10,
      top: 20,
      width: 300,
      height: 200,
    });
    expect(normalizeRectBetween({ x: 350, y: 250 }, { x: 20, y: 10 }, bounds)).toEqual({
      left: 20,
      top: 20,
      width: 290,
      height: 200,
    });
  });

  it('builds a valid ClipboardHistoryItem-shaped shared screenshot item', () => {
    const item = buildSharedScreenshotItem('data:image/png;base64,QUJDREVGRw==', {
      sourceDevice: 'mac-studio',
      label: 'Editor 窗口',
      nowMs: 1730000000000,
    });
    expect(item.kind).toBe('image');
    expect(item.imagePngBase64).toBe('QUJDREVGRw==');
    expect(item.shared).toBe(true);
    expect(item.sourceDevice).toBe('mac-studio');
    expect(item.label).toBe('Editor 窗口');
    expect(item.updatedAtMs).toBe(1730000000000);
    expect(item.signature).toBe('img:12:QUJDREVGRw==');
    expect(item.contentHash).toBeTruthy();
    expect(item.entryId).toContain('shot-');
    expect(item.createdAt).toBe(new Date(1730000000000).toISOString());
  });

  it('crops strictly to cropRect and draws arrow, redact-brush, redact-block, and box onto offscreen canvas', async () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const strokeRect = vi.fn();
    const beginPath = vi.fn();
    const moveTo = vi.fn();
    const lineTo = vi.fn();
    const stroke = vi.fn();
    const fill = vi.fn();
    const arc = vi.fn();
    const closePath = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const getImageData = vi.fn(() => ({
      data: new Uint8ClampedArray(4 * 40 * 40).fill(128),
    }));

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        canvas: fakeCanvas,
        drawImage,
        fillRect,
        strokeRect,
        beginPath,
        moveTo,
        lineTo,
        stroke,
        fill,
        arc,
        closePath,
        save,
        restore,
        getImageData,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
      }),
      toDataURL: vi.fn(() => 'data:image/png;base64,Q09NUE9TSVRFRA=='),
    };

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName.toLowerCase() === 'canvas') {
        return fakeCanvas as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });

    class MockImage {
      naturalWidth = 800; // 2x Retina for 400 CSS px container
      naturalHeight = 600; // 2x Retina for 300 CSS px container
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    const annotations: ScreenshotAnnotation[] = [
      { id: 'a1', kind: 'redact-block', rect: { left: 60, top: 70, width: 20, height: 20 } },
      {
        id: 'a2',
        kind: 'redact-brush',
        points: [
          { x: 80, y: 80 },
          { x: 110, y: 95 },
          { x: 140, y: 110 },
        ],
      },
      { id: 'a3', kind: 'box', rect: { left: 120, top: 60, width: 50, height: 40 } },
      { id: 'a4', kind: 'arrow', start: { x: 60, y: 120 }, end: { x: 180, y: 160 } },
    ];

    const out = await compositeScreenshotAnnotations(
      'data:image/png;base64,UkFX',
      { width: 400, height: 300 },
      { left: 50, top: 50, width: 200, height: 150 },
      annotations,
    );

    expect(out).toBe('Q09NUE9TSVRFRA==');
    // Cropped at 2x Retina scale: (50,50,200,150) -> (100,100,400,300)
    expect(fakeCanvas.width).toBe(400);
    expect(fakeCanvas.height).toBe(300);
    expect(drawImage).toHaveBeenCalledWith(expect.any(MockImage), 100, 100, 400, 300, 0, 0, 400, 300);
    expect(fillRect).toHaveBeenCalled();
    expect(strokeRect).toHaveBeenCalled();
    expect(stroke).toHaveBeenCalled();
    expect(fill).toHaveBeenCalled();
    expect(closePath).toHaveBeenCalled();

    await expect(
      compositeScreenshotAnnotations(
        'UkFX',
        { width: 400, height: 300 },
        { left: 500, top: 500, width: 100, height: 100 },
        [],
      ),
    ).rejects.toThrow();
  });
});
