import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { transferHubUpdatedSignalChannel } from '@zterm/shared';
import { MacPanelScreenshot, type PanelScreenshotStream } from './MacPanelScreenshot';
import * as editorPolicy from './operators/panel-screenshot-editor-policy';

function renderHarness(stream?: PanelScreenshotStream | null) {
  const surfaceRef = createRef<HTMLDivElement>();
  const utils = render(
    <div
      ref={surfaceRef}
      className="mac-terminal-surface"
      data-testid="pane-surface"
      style={{ position: 'relative', width: 400, height: 300 }}
    >
      <MacPanelScreenshot paneId="p1" surface={surfaceRef} stream={stream} />
    </div>,
  );
  const surface = utils.getByTestId('pane-surface');
  surface.getBoundingClientRect = () => ({
    left: 20,
    top: 30,
    right: 420,
    bottom: 330,
    width: 400,
    height: 300,
    x: 20,
    y: 30,
    toJSON: () => ({}),
  });
  return { ...utils, surface };
}

describe('MacPanelScreenshot', () => {
  const origZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
  const origRaf = window.requestAnimationFrame;

  beforeEach(() => {
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof window.requestAnimationFrame;
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { ztermMac?: unknown }).ztermMac = origZtermMac;
    window.requestAnimationFrame = origRaf;
    vi.restoreAllMocks();
  });

  it('opens directly to container-clamped crop editor with full annotation toolbar', () => {
    const { getByTestId, queryByTestId } = renderHarness();
    fireEvent.click(getByTestId('mac-pane-shot-trigger-p1'));

    const rect = getByTestId('mac-pane-shot-rect-p1');
    expect(rect.style.left).toBe('0px');
    expect(rect.style.top).toBe('0px');
    expect(rect.style.width).toBe('400px');
    expect(rect.style.height).toBe('300px');

    expect(getByTestId('mac-pane-shot-tool-crop-p1').getAttribute('aria-pressed')).toBe('true');
    expect(getByTestId('mac-pane-shot-tool-arrow-p1').textContent).toBe('箭头');
    expect(getByTestId('mac-pane-shot-tool-redact-brush-p1').textContent).toBe('涂抹遮挡');
    expect(getByTestId('mac-pane-shot-tool-redact-block-p1').textContent).toBe('遮挡块');
    expect(getByTestId('mac-pane-shot-tool-box-p1').textContent).toBe('矩形框');
    expect(getByTestId('mac-pane-shot-undo-p1')).toBeDisabled();
    expect(queryByTestId('mac-pane-shot-app-p1')).toBeNull();

    // Dragging northwest handle outside container clamps strictly to (0, 0).
    const nw = getByTestId('mac-pane-shot-handle-nw-p1');
    const overlay = getByTestId('mac-pane-shot-confirm-overlay-p1');
    fireEvent.pointerDown(nw, { pointerId: 1, clientX: 20, clientY: 30, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: -100, clientY: -100 });
    expect(rect.style.left).toBe('0px');
    expect(rect.style.top).toBe('0px');

    // Dragging southeast handle shrinks crop; moving past right/bottom clamps to container bounds.
    const se = getByTestId('mac-pane-shot-handle-se-p1');
    fireEvent.pointerDown(se, { pointerId: 1, clientX: 420, clientY: 330, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 220, clientY: 180 });
    expect(rect.style.width).toBe('200px');
    expect(rect.style.height).toBe('150px');

    fireEvent.pointerDown(rect, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 900, clientY: 900 });
    expect(rect.style.left).toBe('200px');
    expect(rect.style.top).toBe('150px');
  });

  it('draws arrow, smear brush, redact block, and box clamped to container and supports undo', () => {
    const { getByTestId, container } = renderHarness();
    fireEvent.click(getByTestId('mac-pane-shot-trigger-p1'));
    const overlay = getByTestId('mac-pane-shot-confirm-overlay-p1');
    const rect = getByTestId('mac-pane-shot-rect-p1');

    // 1. Arrow (dragging past container edge clamps endpoint to 400x300)
    fireEvent.click(getByTestId('mac-pane-shot-tool-arrow-p1'));
    fireEvent.pointerDown(rect, { pointerId: 1, clientX: 40, clientY: 50, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 900, clientY: 900 });
    const arrow = container.querySelector('.mac-shot-annot-arrow')!;
    expect(arrow).toBeTruthy();
    expect(arrow.getAttribute('x2')).toBe('400');
    expect(arrow.getAttribute('y2')).toBe('300');
    expect(arrow.getAttribute('marker-end')).toMatch(/^url\(#mac-shot-arrow-/);

    // 2. Redact brush smear
    fireEvent.click(getByTestId('mac-pane-shot-tool-redact-brush-p1'));
    fireEvent.pointerDown(rect, { pointerId: 2, clientX: 60, clientY: 70, button: 0 });
    fireEvent.pointerMove(overlay, { pointerId: 2, clientX: 120, clientY: 90 });
    fireEvent.pointerUp(overlay, { pointerId: 2, clientX: 180, clientY: 120 });
    expect(container.querySelector('.mac-shot-annot-brush polyline')).toBeTruthy();

    // 3. Redact block
    fireEvent.click(getByTestId('mac-pane-shot-tool-redact-block-p1'));
    fireEvent.pointerDown(rect, { pointerId: 3, clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 3, clientX: 200, clientY: 160 });
    expect(container.querySelector('.mac-shot-annot-redact-block')).toBeTruthy();

    // 4. Box outline
    fireEvent.click(getByTestId('mac-pane-shot-tool-box-p1'));
    fireEvent.pointerDown(rect, { pointerId: 4, clientX: 140, clientY: 140, button: 0 });
    fireEvent.pointerUp(overlay, { pointerId: 4, clientX: 260, clientY: 220 });
    expect(container.querySelector('.mac-shot-annot-box')).toBeTruthy();
    expect(container.querySelectorAll('.mac-shot-annot')).toHaveLength(4);

    // Undo pops last annotation of any type in LIFO order
    fireEvent.click(getByTestId('mac-pane-shot-undo-p1'));
    expect(container.querySelector('.mac-shot-annot-box')).toBeNull();
    expect(container.querySelectorAll('.mac-shot-annot')).toHaveLength(3);

    // Ctrl+Z also pops
    fireEvent.keyDown(overlay, { key: 'z', ctrlKey: true });
    expect(container.querySelector('.mac-shot-annot-redact-block')).toBeNull();
    expect(container.querySelectorAll('.mac-shot-annot')).toHaveLength(2);
  });

  it('captures container rect after hiding toolbar, composites, copies, shares to hub, dispatches event, and syncs remote', async () => {
    const captureRect = vi.fn().mockResolvedValue({ ok: true, pngBase64: 'UkFX', width: 400, height: 300 });
    const saveToDownloads = vi.fn().mockResolvedValue({ ok: true, filePath: '/Users/test/Downloads/ZTerm/shot.png' });
    const writeImagePngBase64 = vi.fn().mockResolvedValue(undefined);
    const share = vi.fn().mockResolvedValue({ ok: true, sharedItems: [] });
    const syncImageToRemoteClipboard = vi.fn().mockReturnValue(true);
    const compositeSpy = vi.spyOn(editorPolicy, 'compositeScreenshotAnnotations').mockResolvedValue('RklOQUw=');
    const hubEventSpy = vi.fn();
    const unsubscribeHub = transferHubUpdatedSignalChannel.subscribe(hubEventSpy);

    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      panelScreenshot: { captureRect, saveToDownloads },
      clipboard: { writeImagePngBase64 },
      clipboardHub: { share },
    };

    const stream: PanelScreenshotStream = {
      isDesktop: false,
      getAppRegions: () => [{ id: 'editor', label: 'Editor', rect: { left: 40, top: 50, width: 160, height: 90 } }],
      openAppStreamPicker: vi.fn(),
      syncImageToRemoteClipboard,
    };

    try {
      const { getByTestId, queryByTestId } = renderHarness(stream);
      fireEvent.click(getByTestId('mac-pane-shot-trigger-p1'));

      // Resize crop inside container and add an arrow annotation
      const se = getByTestId('mac-pane-shot-handle-se-p1');
      const overlay = getByTestId('mac-pane-shot-confirm-overlay-p1');
      fireEvent.pointerDown(se, { pointerId: 1, clientX: 420, clientY: 330, button: 0 });
      fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 320, clientY: 230 });

      fireEvent.click(getByTestId('mac-pane-shot-tool-arrow-p1'));
      const rect = getByTestId('mac-pane-shot-rect-p1');
      fireEvent.pointerDown(rect, { pointerId: 2, clientX: 40, clientY: 50, button: 0 });
      fireEvent.pointerUp(overlay, { pointerId: 2, clientX: 160, clientY: 140 });

      let toolbarHiddenDuringCapture = false;
      captureRect.mockImplementation(async () => {
        toolbarHiddenDuringCapture = queryByTestId('mac-pane-shot-toolbar-p1') === null;
        return { ok: true, pngBase64: 'UkFX', width: 400, height: 300 };
      });

      fireEvent.click(getByTestId('mac-pane-shot-confirm-p1'));

      await waitFor(() => {
        expect(getByTestId('mac-pane-shot-save-prompt-p1')).toBeTruthy();
      });

      expect(toolbarHiddenDuringCapture).toBe(true);
      expect(captureRect).toHaveBeenCalledWith({ x: 20, y: 30, width: 400, height: 300 });
      expect(compositeSpy).toHaveBeenCalledWith(
        'UkFX',
        { width: 400, height: 300 },
        { left: 0, top: 0, width: 300, height: 200 },
        [expect.objectContaining({ kind: 'arrow' })],
      );
      expect(writeImagePngBase64).toHaveBeenCalledWith('RklOQUw=');
      expect(share).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'image',
          imagePngBase64: 'RklOQUw=',
          shared: true,
          label: '面板截图',
        }),
      );
      expect(hubEventSpy).toHaveBeenCalledTimes(1);
      expect(syncImageToRemoteClipboard).toHaveBeenCalledWith('RklOQUw=');
      expect(getByTestId('mac-pane-shot-save-prompt-p1').textContent).toContain('已入全局中转站并复制');

      // Keep save-to-downloads flow intact
      fireEvent.click(getByTestId('mac-pane-shot-save-p1'));
      await waitFor(() => {
        expect(saveToDownloads).toHaveBeenCalledWith('RklOQUw=');
        expect(queryByTestId('mac-pane-shot-save-prompt-p1')).toBeNull();
      });
    } finally {
      unsubscribeHub();
    }
  });

  it('supports picking an app sub-region clamped to container and reports partial status when hub bridge is absent', async () => {
    const captureRect = vi.fn().mockResolvedValue({ ok: true, pngBase64: 'UkFX', width: 400, height: 300 });
    const compositeSpy = vi.spyOn(editorPolicy, 'compositeScreenshotAnnotations').mockResolvedValue('QVBQ');
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      panelScreenshot: { captureRect, saveToDownloads: vi.fn() },
    };
    const stream: PanelScreenshotStream = {
      isDesktop: false,
      getAppRegions: () => [{ id: 'ed', label: 'Editor', rect: { left: 300, top: 200, width: 250, height: 200 } }],
      openAppStreamPicker: vi.fn(),
      syncImageToRemoteClipboard: () => false,
    };

    const { getByTestId } = renderHarness(stream);
    fireEvent.click(getByTestId('mac-pane-shot-trigger-p1'));
    fireEvent.click(getByTestId('mac-pane-shot-app-p1'));
    fireEvent.click(getByTestId('mac-pane-shot-app-item-ed'));

    const rect = getByTestId('mac-pane-shot-rect-p1');
    expect(rect.style.left).toBe('300px');
    expect(rect.style.top).toBe('200px');
    expect(rect.style.width).toBe('100px');
    expect(rect.style.height).toBe('100px');

    fireEvent.click(getByTestId('mac-pane-shot-confirm-p1'));
    await waitFor(() => {
      expect(getByTestId('mac-pane-shot-save-prompt-p1').textContent).toContain('全局中转站不可用');
    });
    expect(compositeSpy).toHaveBeenCalledWith(
      'UkFX',
      { width: 400, height: 300 },
      { left: 300, top: 200, width: 100, height: 100 },
      [],
    );
  });
});
