// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipboardDrawer } from './ClipboardDrawer';

describe('Mac ClipboardDrawer', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'ztermMac');
  });

  it('filters in 3 modes, promotes clipboard text to quick phrases, and sends to remote', async () => {
    const savePhraseMock = vi.fn().mockResolvedValue({
      ok: true,
      quickPhrases: [
        {
          phraseId: 'p1',
          title: '查看日志',
          content: 'tail -f ~/.zterm/logs/transfer.jsonl',
          createdAt: '2026-12-17T00:00:00.000Z',
          updatedAt: '2026-12-17T00:00:00.000Z',
        },
      ],
    });
    const sendRemoteMock = vi.fn();

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        clipboardHub: {
          list: vi.fn().mockResolvedValue({
            ok: true,
            localItems: [
              {
                entryId: 'txt-1',
                kind: 'text',
                text: 'tail -f ~/.zterm/logs/transfer.jsonl',
                sourceDevice: 'MacStudio',
                createdAt: '2026-12-17T00:00:00.000Z',
                updatedAtMs: 2000,
              },
              {
                entryId: 'img-1',
                kind: 'image',
                imagePngBase64: 'iVBORw0KGgo=',
                sourceDevice: 'MacStudio',
                createdAt: '2026-12-17T00:00:00.000Z',
                updatedAtMs: 1000,
              },
            ],
            sharedItems: [],
            quickPhrases: [],
          }),
          share: vi.fn().mockResolvedValue({ ok: true, sharedItems: [] }),
          savePhrase: savePhraseMock,
          deletePhrase: vi.fn().mockResolvedValue({ ok: true, quickPhrases: [] }),
          clearLocal: vi.fn().mockResolvedValue({ ok: true, localItems: [] }),
        },
      },
    });

    render(<ClipboardDrawer open onClose={vi.fn()} onSendTextToRemote={sendRemoteMock} hasActiveRemoteTarget />);

    await waitFor(() => {
      expect(screen.getByText('tail -f ~/.zterm/logs/transfer.jsonl')).toBeTruthy();
      expect(screen.getByAltText('剪贴板图片')).toBeTruthy();
    });

    // Filter to images only -> text disappears
    fireEvent.click(screen.getByTestId('mac-clipboard-filter-images-only'));
    expect(screen.queryByText('tail -f ~/.zterm/logs/transfer.jsonl')).toBeNull();
    expect(screen.getByAltText('剪贴板图片')).toBeTruthy();

    // Filter to text only -> image disappears
    fireEvent.click(screen.getByTestId('mac-clipboard-filter-text-only'));
    expect(screen.getByText('tail -f ~/.zterm/logs/transfer.jsonl')).toBeTruthy();
    expect(screen.queryByAltText('剪贴板图片')).toBeNull();

    // Promote clipboard text to quick phrase and save
    fireEvent.click(screen.getByText('加入快捷短语'));
    fireEvent.change(screen.getByPlaceholderText('短语标题（如：查看日志）'), { target: { value: '查看日志' } });
    fireEvent.click(screen.getByText('保存短语'));

    await waitFor(() => {
      expect(savePhraseMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '查看日志',
          content: 'tail -f ~/.zterm/logs/transfer.jsonl',
        }),
      );
    });

    // Send saved phrase to remote
    fireEvent.click(screen.getByText('发送到远端'));
    expect(sendRemoteMock).toHaveBeenCalledWith('tail -f ~/.zterm/logs/transfer.jsonl');
  });
});
