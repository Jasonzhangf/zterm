// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardHubDrawer } from './ClipboardHubDrawer';

describe('Android ClipboardHubDrawer', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      'zterm:android:clipboard-history:v1',
      JSON.stringify([
        {
          entryId: 't1',
          kind: 'text',
          text: 'pnpm test',
          sourceDevice: 'Android',
          createdAt: '2026-12-17T00:00:00.000Z',
          updatedAtMs: 2000,
        },
        {
          entryId: 'i1',
          kind: 'image',
          imagePngBase64: 'iVBORw0KGgo=',
          sourceDevice: 'Android',
          createdAt: '2026-12-17T00:00:00.000Z',
          updatedAtMs: 1000,
        },
      ]),
    );
  });

  it('filters in 3 modes, saves quick phrase from clipboard, and sends to remote', () => {
    const sendRemoteMock = vi.fn();
    render(<ClipboardHubDrawer open onClose={vi.fn()} onSendTextToRemote={sendRemoteMock} hasActiveRemoteTarget />);

    expect(screen.getByText('pnpm test')).toBeTruthy();
    expect(screen.getByAltText('剪贴板图片')).toBeTruthy();

    fireEvent.click(screen.getByTestId('android-clipboard-filter-images-only'));
    expect(screen.queryByText('pnpm test')).toBeNull();
    expect(screen.getByAltText('剪贴板图片')).toBeTruthy();

    fireEvent.click(screen.getByTestId('android-clipboard-filter-text-only'));
    expect(screen.getByText('pnpm test')).toBeTruthy();
    expect(screen.queryByAltText('剪贴板图片')).toBeNull();

    fireEvent.click(screen.getByText('存短语'));
    fireEvent.click(screen.getByText('保存短语'));
    fireEvent.click(screen.getByText('发送'));
    expect(sendRemoteMock).toHaveBeenCalledWith('pnpm test');
  });
});
