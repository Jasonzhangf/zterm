// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from 'react';
import {
  ZTERM_PANE_TAB_MIME,
  ZTERM_TRANSFER_ITEM_MIME,
} from '../operators/panel-drop-policy';
import {
  readImageFileAsPngBase64,
  usePanelDropAndPaste,
} from './usePanelDropAndPaste';

function createMockDragEvent(options: {
  types?: string[];
  items?: Array<{ kind: string; type: string; getAsFile?: () => File | null }>;
  files?: File[];
  data?: Record<string, string>;
}): ReactDragEvent<HTMLElement> & {
  preventDefault: ReturnType<typeof vi.fn>;
  stopPropagation: ReturnType<typeof vi.fn>;
  dataTransfer: { dropEffect: string };
} {
  const data = options.data ?? {};
  const dataTransfer = {
    types: options.types ?? [],
    items: options.items ?? [],
    files: options.files ?? [],
    dropEffect: 'none',
    getData: vi.fn((format: string) => data[format] ?? ''),
  };
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer,
  } as unknown as ReactDragEvent<HTMLElement> & {
    preventDefault: ReturnType<typeof vi.fn>;
    stopPropagation: ReturnType<typeof vi.fn>;
    dataTransfer: { dropEffect: string };
  };
}

function createMockPasteEvent(options: {
  target?: EventTarget | null;
  items?: Array<{ kind: string; type: string; getAsFile?: () => File | null }>;
  files?: File[];
  data?: Record<string, string>;
}): ReactClipboardEvent<HTMLElement> & {
  preventDefault: ReturnType<typeof vi.fn>;
} {
  const data = options.data ?? {};
  return {
    target: options.target ?? null,
    preventDefault: vi.fn(),
    clipboardData: {
      items: options.items ?? [],
      files: options.files ?? [],
      getData: vi.fn((format: string) => data[format] ?? ''),
    },
  } as unknown as ReactClipboardEvent<HTMLElement> & {
    preventDefault: ReturnType<typeof vi.fn>;
  };
}

describe('usePanelDropAndPaste', () => {
  it('tracks nested dragEnter/dragLeave depth without flickering', () => {
    const { result } = renderHook(() =>
      usePanelDropAndPaste({ targetTitle: 'WeChat' }),
    );

    const enterParent = createMockDragEvent({
      types: ['Files'],
      items: [{ kind: 'file', type: 'image/png' }],
    });
    const enterChild = createMockDragEvent({
      types: ['Files'],
      items: [{ kind: 'file', type: 'image/png' }],
    });
    const dragOver = createMockDragEvent({
      types: ['Files'],
      items: [{ kind: 'file', type: 'image/png' }],
    });
    const leaveChild = createMockDragEvent({});
    const leaveParent = createMockDragEvent({});

    act(() => {
      result.current.dropHandlers.onDragEnter(enterParent);
    });
    expect(result.current.dragActive).toBe(true);
    expect(result.current.dragAction).toBe('paste-image');
    expect(result.current.dropLabel).toBe('松开粘贴图片到 WeChat');
    expect(enterParent.preventDefault).toHaveBeenCalledOnce();

    act(() => {
      result.current.dropHandlers.onDragEnter(enterChild);
      result.current.dropHandlers.onDragOver(dragOver);
    });
    expect(dragOver.preventDefault).toHaveBeenCalledOnce();
    expect(dragOver.dataTransfer.dropEffect).toBe('copy');

    act(() => {
      result.current.dropHandlers.onDragLeave(leaveChild);
    });
    expect(result.current.dragActive).toBe(true);

    act(() => {
      result.current.dropHandlers.onDragLeave(leaveParent);
    });
    expect(result.current.dragActive).toBe(false);
    expect(result.current.dragAction).toBe('ignore');
    expect(result.current.dropLabel).toBe('');
  });

  it('ignores pane tab reordering drag and drop completely', () => {
    const onFocusTarget = vi.fn();
    const onDeliverText = vi.fn();
    const { result } = renderHook(() =>
      usePanelDropAndPaste({ targetTitle: 'Terminal', onFocusTarget, onDeliverText }),
    );

    const event = createMockDragEvent({
      types: [ZTERM_PANE_TAB_MIME, 'text/plain'],
      data: { 'text/plain': 'should-not-paste' },
    });

    act(() => {
      result.current.dropHandlers.onDragEnter(event);
      result.current.dropHandlers.onDragOver(event);
      result.current.dropHandlers.onDrop(event);
    });

    expect(result.current.dragActive).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onFocusTarget).not.toHaveBeenCalled();
    expect(onDeliverText).not.toHaveBeenCalled();
  });

  it('dispatches transfer hub text, image, and file payloads on drop', () => {
    const onFocusTarget = vi.fn();
    const onDeliverText = vi.fn();
    const onDeliverImage = vi.fn();
    const onDeliverHubFile = vi.fn();
    const { result } = renderHook(() =>
      usePanelDropAndPaste({
        targetTitle: 'Claude',
        onFocusTarget,
        onDeliverText,
        onDeliverImage,
        onDeliverHubFile,
      }),
    );

    act(() => {
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: [ZTERM_TRANSFER_ITEM_MIME],
          data: {
            [ZTERM_TRANSFER_ITEM_MIME]: JSON.stringify({ kind: 'text', text: 'hello hub' }),
          },
        }),
      );
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: [ZTERM_TRANSFER_ITEM_MIME],
          data: {
            [ZTERM_TRANSFER_ITEM_MIME]: JSON.stringify({
              kind: 'image',
              imagePngBase64: 'iVBORw0KGgo=',
            }),
          },
        }),
      );
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: [ZTERM_TRANSFER_ITEM_MIME],
          data: {
            [ZTERM_TRANSFER_ITEM_MIME]: JSON.stringify({
              kind: 'file',
              itemId: 'item-7',
              fileName: 'archive.tar.gz',
            }),
          },
        }),
      );
    });

    expect(onFocusTarget).toHaveBeenCalledTimes(3);
    expect(onDeliverText).toHaveBeenCalledWith('hello hub');
    expect(onDeliverImage).toHaveBeenCalledWith('iVBORw0KGgo=');
    expect(onDeliverHubFile).toHaveBeenCalledWith('item-7', 'archive.tar.gz');
  });

  it('reads external image file as base64, guards empty files, and handles non-image files and text', async () => {
    const onFocusTarget = vi.fn();
    const onDeliverImage = vi.fn();
    const onDeliverExternalFile = vi.fn();
    const onDeliverText = vi.fn();

    const emptyFile = new File([], 'empty.png', { type: 'image/png' });
    expect(await readImageFileAsPngBase64(emptyFile)).toBe('');

    const imageBytes = new Uint8Array([137, 80, 78, 71]);
    const imageFile = new File([imageBytes], 'shot.png', { type: 'image/png' });
    const docFile = new File(['pdf-data'], 'spec.pdf', { type: 'application/pdf' });

    const { result } = renderHook(() =>
      usePanelDropAndPaste({
        onFocusTarget,
        onDeliverImage,
        onDeliverExternalFile,
        onDeliverText,
      }),
    );

    act(() => {
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: ['Files'],
          files: [imageFile],
        }),
      );
    });

    await waitFor(() => {
      expect(onDeliverImage).toHaveBeenCalledWith(btoa(String.fromCharCode(...imageBytes)));
    });

    act(() => {
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: ['Files'],
          files: [emptyFile],
        }),
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onDeliverImage).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: ['Files'],
          files: [docFile],
        }),
      );
      result.current.dropHandlers.onDrop(
        createMockDragEvent({
          types: ['text/plain'],
          data: { 'text/plain': 'external text' },
        }),
      );
    });

    expect(onDeliverExternalFile).toHaveBeenCalledWith(docFile);
    expect(onDeliverText).toHaveBeenCalledWith('external text');
    expect(onFocusTarget).toHaveBeenCalledTimes(4);
  });

  it('handles onPaste priority: image first, then non-image file, then text, and skips local editable inputs', async () => {
    const onFocusTarget = vi.fn();
    const onDeliverImage = vi.fn();
    const onDeliverExternalFile = vi.fn();
    const onDeliverText = vi.fn();

    const imageBytes = new Uint8Array([1, 2, 3, 4]);
    const imageFile = new File([imageBytes], 'clip.png', { type: 'image/png' });
    const pdfFile = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });

    const localInput = document.createElement('input');
    const localTextarea = document.createElement('textarea');
    const remoteImeTextarea = document.createElement('textarea');
    remoteImeTextarea.dataset.remoteImeInput = 'true';

    const { result } = renderHook(() =>
      usePanelDropAndPaste({
        onFocusTarget,
        onDeliverImage,
        onDeliverExternalFile,
        onDeliverText,
      }),
    );

    const localInputEvent = createMockPasteEvent({
      target: localInput,
      data: { 'text/plain': 'local search' },
    });
    const localTextareaEvent = createMockPasteEvent({
      target: localTextarea,
      data: { 'text/plain': 'local note' },
    });
    const emptyEvent = createMockPasteEvent({ target: remoteImeTextarea });
    const imgAndTextEvent = createMockPasteEvent({
      target: remoteImeTextarea,
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }],
      data: { 'text/plain': 'fallback text' },
    });
    const docAndTextEvent = createMockPasteEvent({
      target: remoteImeTextarea,
      items: [{ kind: 'file', type: 'application/pdf', getAsFile: () => pdfFile }],
      data: { 'text/plain': 'ignored text' },
    });
    const textOnlyEvent = createMockPasteEvent({
      target: remoteImeTextarea,
      data: { 'text/plain': 'pasted text' },
    });

    act(() => {
      result.current.pasteHandler.onPaste(localInputEvent);
      result.current.pasteHandler.onPaste(localTextareaEvent);
      result.current.pasteHandler.onPaste(emptyEvent);
      result.current.pasteHandler.onPaste(imgAndTextEvent);
    });

    expect(localInputEvent.preventDefault).not.toHaveBeenCalled();
    expect(localTextareaEvent.preventDefault).not.toHaveBeenCalled();
    expect(emptyEvent.preventDefault).not.toHaveBeenCalled();
    expect(imgAndTextEvent.preventDefault).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(onDeliverImage).toHaveBeenCalledWith(btoa(String.fromCharCode(...imageBytes)));
    });
    expect(onDeliverText).not.toHaveBeenCalled();

    act(() => {
      result.current.pasteHandler.onPaste(docAndTextEvent);
      result.current.pasteHandler.onPaste(textOnlyEvent);
    });

    expect(docAndTextEvent.preventDefault).toHaveBeenCalledOnce();
    expect(onDeliverExternalFile).toHaveBeenCalledWith(pdfFile);
    expect(textOnlyEvent.preventDefault).toHaveBeenCalledOnce();
    expect(onDeliverText).toHaveBeenCalledWith('pasted text');
    expect(onFocusTarget).toHaveBeenCalledTimes(3);
  });

  it('skips onPaste when event.defaultPrevented is already true', () => {
    const onFocusTarget = vi.fn();
    const onDeliverText = vi.fn();
    const onDeliverImage = vi.fn();
    const { result } = renderHook(() =>
      usePanelDropAndPaste({
        onFocusTarget,
        onDeliverText,
        onDeliverImage,
      }),
    );

    const preventedEvent = {
      ...createMockPasteEvent({
        data: { 'text/plain': 'already handled' },
      }),
      defaultPrevented: true,
    } as unknown as ReactClipboardEvent<HTMLElement> & {
      preventDefault: ReturnType<typeof vi.fn>;
    };

    act(() => {
      result.current.pasteHandler.onPaste(preventedEvent);
    });

    expect(preventedEvent.preventDefault).not.toHaveBeenCalled();
    expect(onFocusTarget).not.toHaveBeenCalled();
    expect(onDeliverText).not.toHaveBeenCalled();
    expect(onDeliverImage).not.toHaveBeenCalled();
  });

  it('suppresses image drag overlay and ignores image drop/paste when allowImage is false', () => {
    const onFocusTarget = vi.fn();
    const onDeliverImage = vi.fn();
    const onDeliverText = vi.fn();
    const imageFile = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', {
      type: 'image/png',
    });

    const { result } = renderHook(() =>
      usePanelDropAndPaste({
        targetTitle: 'Terminal',
        allowImage: false,
        onFocusTarget,
        onDeliverImage,
        onDeliverText,
      }),
    );

    const dragEnter = createMockDragEvent({
      types: ['Files'],
      items: [{ kind: 'file', type: 'image/png' }],
    });
    const dragOver = createMockDragEvent({
      types: ['Files'],
      items: [{ kind: 'file', type: 'image/png' }],
    });
    const externalImageDrop = createMockDragEvent({
      types: ['Files'],
      files: [imageFile],
    });
    const hubImageDrop = createMockDragEvent({
      types: [ZTERM_TRANSFER_ITEM_MIME],
      data: {
        [ZTERM_TRANSFER_ITEM_MIME]: JSON.stringify({
          kind: 'image',
          imagePngBase64: 'iVBORw0KGgo=',
        }),
      },
    });
    const imagePaste = createMockPasteEvent({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }],
      data: { 'text/plain': 'should not fall through to text' },
    });

    act(() => {
      result.current.dropHandlers.onDragEnter(dragEnter);
      result.current.dropHandlers.onDragOver(dragOver);
      result.current.dropHandlers.onDrop(externalImageDrop);
      result.current.dropHandlers.onDrop(hubImageDrop);
      result.current.pasteHandler.onPaste(imagePaste);
    });

    expect(result.current.dragActive).toBe(false);
    expect(dragEnter.preventDefault).not.toHaveBeenCalled();
    expect(dragOver.preventDefault).not.toHaveBeenCalled();
    expect(externalImageDrop.preventDefault).not.toHaveBeenCalled();
    expect(hubImageDrop.preventDefault).not.toHaveBeenCalled();
    expect(imagePaste.preventDefault).not.toHaveBeenCalled();
    expect(onFocusTarget).not.toHaveBeenCalled();
    expect(onDeliverImage).not.toHaveBeenCalled();
    expect(onDeliverText).not.toHaveBeenCalled();
  });
});
