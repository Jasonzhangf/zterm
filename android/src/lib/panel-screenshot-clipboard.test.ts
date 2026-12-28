// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PANEL_CAPTURE_STRATEGY_TABLE,
  SHARED_CLIPBOARD_STORAGE_KEY,
  buildAtlasStreamPrimaryTargetIds,
  capturePanelScreenshotToGlobalClipboard,
  clipboardImageBase64ToFile,
  isPasteImageShortcutEvent,
  resolveGlobalClipboardPastePlan,
  resolveLatestGlobalClipboardImage,
  selectPanelCaptureStrategy,
} from './panel-screenshot-clipboard';
import {
  appendLocalClipboardStack,
  readLocalClipboardStack,
  resetClipboardHubSyncStateForTests,
} from './clipboard-hub-sync-client';
import type { Host } from './types';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeHost(): Host {
  return {
    id: 'host-mac-1',
    name: 'Mac Studio',
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    authToken: 'tok-test',
  } as Host;
}

describe('panel-screenshot-clipboard', () => {
  const originalFetch = globalThis.fetch;
  const originalClipboard = navigator.clipboard;
  const originalClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;

  beforeEach(() => {
    localStorage.clear();
    resetClipboardHubSyncStateForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
    if (originalClipboardItem !== undefined) {
      (globalThis as { ClipboardItem?: unknown }).ClipboardItem = originalClipboardItem;
    } else {
      delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    }
  });

  it('orders stream capture as live video -> live canvas -> host screencapture and tui as canvas -> dom -> host', () => {
    expect(selectPanelCaptureStrategy('stream').map((s) => s.id)).toEqual([
      'live-video',
      'live-canvas',
      'host-screencapture',
    ]);
    expect(selectPanelCaptureStrategy('tui').map((s) => s.id)).toEqual([
      'tui-canvas',
      'tui-dom',
      'host-screencapture',
    ]);
    expect(PANEL_CAPTURE_STRATEGY_TABLE.stream.length).toBe(3);
  });

  it('captures stream live canvas, writes local + hub clipboard, and returns non-blocking toast message', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    canvas.dataset.previewCanvas = 'true';
    vi.spyOn(canvas, 'toDataURL').mockReturnValue(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);

    const container = document.createElement('div');
    container.appendChild(canvas);

    const writeMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: writeMock },
      configurable: true,
    });
    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob>) {}
    }
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        items: [
          {
            entryId: 'hub-1',
            kind: 'image',
            imagePngBase64: SAMPLE_PNG_BASE64,
            contentHash: 'hash-1',
            sourceDevice: 'Android',
            createdAt: new Date().toISOString(),
            updatedAtMs: Date.now(),
          },
        ],
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const hostFallback = vi.fn().mockResolvedValue('should-not-be-called');
    const result = await capturePanelScreenshotToGlobalClipboard({
      panelKind: 'stream',
      paneElement: container,
      hubHost: makeHost(),
      sourceDevice: 'Tab S9 Ultra',
      requestHostScreenshot: hostFallback,
    });

    expect(result.ok).toBe(true);
    expect(result.source).toBe('live-canvas');
    expect(result.localClipboardWritten).toBe(true);
    expect(result.hubPublished).toBe(true);
    expect(result.toastMessage).toBe('已截屏并复制到全局剪贴板');
    expect(hostFallback).not.toHaveBeenCalled();
    expect(writeMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readLocalClipboardStack()[0]?.kind).toBe('image');
    expect(readLocalClipboardStack()[0]?.imagePngBase64).toBe(SAMPLE_PNG_BASE64);
  });

  it('falls back to host screencapture when live stream frame is unavailable and degrades gracefully without ClipboardItem', async () => {
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    const hostFallback = vi.fn().mockResolvedValue(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
    const result = await capturePanelScreenshotToGlobalClipboard({
      panelKind: 'stream',
      paneElement: document.createElement('div'),
      requestHostScreenshot: hostFallback,
    });

    expect(result.ok).toBe(true);
    expect(result.source).toBe('host-screencapture');
    expect(result.localClipboardWritten).toBe(false);
    expect(result.hubPublished).toBe(false);
    expect(hostFallback).toHaveBeenCalledTimes(1);
    expect(readLocalClipboardStack()[0]?.imagePngBase64).toBe(SAMPLE_PNG_BASE64);
  });

  it('captures TUI canvas and reports failure cleanly when no surface exists', async () => {
    const emptyResult = await capturePanelScreenshotToGlobalClipboard({
      panelKind: 'tui',
      paneElement: document.createElement('div'),
    });
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.source).toBeNull();
    expect(emptyResult.toastMessage).toContain('截屏失败');

    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 80;
    vi.spyOn(canvas, 'toDataURL').mockReturnValue(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
    const wrapper = document.createElement('div');
    wrapper.appendChild(canvas);

    const okResult = await capturePanelScreenshotToGlobalClipboard({
      panelKind: 'tui',
      paneElement: wrapper,
    });
    expect(okResult.ok).toBe(true);
    expect(okResult.source).toBe('tui-canvas');
    expect(okResult.imagePngBase64).toBe(SAMPLE_PNG_BASE64);
  });

  it('resolves latest global clipboard image across local and shared caches and builds paste plan', () => {
    appendLocalClipboardStack({
      kind: 'image',
      imagePngBase64: SAMPLE_PNG_BASE64,
      sourceDevice: '本机',
    });
    const newerSharedTs = Date.now() + 5000;
    localStorage.setItem(
      SHARED_CLIPBOARD_STORAGE_KEY,
      JSON.stringify([
        {
          entryId: 'shared-text-new',
          kind: 'text',
          text: 'hello newer text',
          contentHash: 'txt-hash',
          sourceDevice: 'Mac',
          createdAt: new Date(newerSharedTs).toISOString(),
          updatedAtMs: newerSharedTs,
        },
      ]),
    );

    // Unconstrained image lookup still finds the most recent image.
    expect(resolveLatestGlobalClipboardImage()?.imagePngBase64).toBe(SAMPLE_PNG_BASE64);
    // Strict newest-overall lookup respects newer text so Ctrl+V won't override text.
    expect(resolveLatestGlobalClipboardImage({ requireNewestOverall: true })).toBeNull();
    expect(resolveGlobalClipboardPastePlan('tui')).toEqual({ kind: 'passthrough' });

    const newestImgTs = newerSharedTs + 5000;
    localStorage.setItem(
      SHARED_CLIPBOARD_STORAGE_KEY,
      JSON.stringify([
        {
          entryId: 'shared-img-newest',
          kind: 'image',
          imagePngBase64: SAMPLE_PNG_BASE64,
          contentHash: 'abcdef123456',
          sourceDevice: 'Mac',
          createdAt: new Date(newestImgTs).toISOString(),
          updatedAtMs: newestImgTs,
        },
      ]),
    );

    const plan = resolveGlobalClipboardPastePlan('remote-window');
    expect(plan.kind).toBe('paste-image');
    if (plan.kind === 'paste-image') {
      expect(plan.targetKind).toBe('remote-window');
      expect(plan.file.type).toBe('image/png');
      expect(plan.file.name).toBe('screenshot-abcdef12.png');
    }

    const file = clipboardImageBase64ToFile(SAMPLE_PNG_BASE64, 'test-shot');
    expect(file.name).toBe('test-shot.png');
    expect(file.size).toBeGreaterThan(0);
  });

  it('builds ordered unique primaryTargetIds and filters paste shortcut events cleanly', () => {
    expect(
      buildAtlasStreamPrimaryTargetIds(
        [
          { paneId: 'p1', targetRef: 't1' },
          { paneId: 'p2', targetRef: 't2' },
          { paneId: 'p3', targetRef: 't3' },
        ],
        ['p2', 'p1'],
        't2',
      ),
    ).toEqual(['t2', 't1']);

    expect(buildAtlasStreamPrimaryTargetIds(undefined, ['p2'], 't-solo')).toEqual(['t-solo']);

    const terminalTarget = document.createElement('textarea');
    terminalTarget.className = 'xterm-helper-textarea';
    const inputTarget = document.createElement('input');
    const makeEvt = (target: Element, init: KeyboardEventInit) => {
      const evt = new KeyboardEvent('keydown', init);
      Object.defineProperty(evt, 'target', { value: target });
      return evt;
    };

    expect(isPasteImageShortcutEvent(makeEvt(terminalTarget, { key: 'v', ctrlKey: true }))).toBe(true);
    expect(isPasteImageShortcutEvent(makeEvt(terminalTarget, { key: 'V', metaKey: true }))).toBe(true);
    expect(isPasteImageShortcutEvent(makeEvt(inputTarget, { key: 'v', ctrlKey: true }))).toBe(false);
    expect(isPasteImageShortcutEvent(makeEvt(terminalTarget, { key: 'v', ctrlKey: true, shiftKey: true }))).toBe(false);
  });
});
