// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetClipboardHubSyncStateForTests } from '../lib/clipboard-hub-sync-client';
import type { Host } from '../lib/types';
import { ClipboardHubDrawer } from './ClipboardHubDrawer';

describe('Android ClipboardHubDrawer', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    resetClipboardHubSyncStateForTests();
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

  it('copies remote hub clipboard item locally without echoing it back to the hub', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    let currentLocalClip = '';
    const readTextMock = vi.fn(async () => currentLocalClip);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock, readText: readTextMock },
    });

    const remoteItem = {
      entryId: 'remote-1',
      kind: 'text' as const,
      text: 'from-mac-studio',
      sourceDevice: 'MacStudio',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAtMs: 5000,
      shared: true,
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, items: [remoteItem] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, items: [remoteItem] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const host = {
      id: 'mac-studio',
      name: 'MacStudio',
      tailscaleHost: '100.66.1.50',
      bridgePort: 3333,
    } as Host;

    render(
      <ClipboardHubDrawer
        open
        defaultTab="shared"
        hubHost={host}
        onClose={vi.fn()}
        onSendTextToRemote={vi.fn()}
        hasActiveRemoteTarget
      />,
    );

    await waitFor(() => expect(screen.getByTestId('android-clipboard-use-latest')).toBeTruthy());
    fireEvent.click(screen.getByTestId('android-clipboard-use-latest'));
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('from-mac-studio'));

    // Now switch to local tab and simulate local clipboard read returning the exact item just copied from Hub -> must NOT POST back!
    fireEvent.click(screen.getByTestId('android-clipboard-tab-local'));
    currentLocalClip = 'from-mac-studio';
    fireEvent.click(screen.getByTestId('android-clipboard-capture-local'));
    await new Promise((r) => setTimeout(r, 20));
    const postCallsAfterEcho = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(postCallsAfterEcho).toHaveLength(0);

    // A genuinely new local copy MUST publish to the Hub and remain in the local stack.
    currentLocalClip = 'brand-new-phone-copy';
    fireEvent.click(screen.getByTestId('android-clipboard-capture-local'));
    await waitFor(() => {
      const postCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(postCalls).toHaveLength(1);
    });
    expect(screen.getByText('brand-new-phone-copy')).toBeTruthy();
    expect(screen.getByText('pnpm test')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('shows local clipboard stack and all 3 tabs in Hub mode (onOpenFiles)', async () => {
    let currentLocalClip = 'second-local-entry';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
        readText: vi.fn(async () => currentLocalClip),
      },
    });

    render(
      <ClipboardHubDrawer
        open
        defaultTab="shared"
        onOpenFiles={vi.fn()}
        onClose={vi.fn()}
        onSendTextToRemote={vi.fn()}
        hasActiveRemoteTarget
      />,
    );

    expect(screen.getByTestId('android-clipboard-tab-local').textContent).toContain('本机 (2)');
    expect(screen.getByTestId('android-clipboard-tab-shared').textContent).toContain('远端共享 (0)');
    expect(screen.getByTestId('android-clipboard-tab-phrases').textContent).toContain('快捷短语 (4)');

    fireEvent.click(screen.getByTestId('android-clipboard-tab-local'));
    expect(screen.getByText('pnpm test')).toBeTruthy();
    expect(screen.getByAltText('剪贴板图片')).toBeTruthy();

    fireEvent.click(screen.getByTestId('android-clipboard-capture-local'));
    await waitFor(() => {
      expect(screen.getByText('second-local-entry')).toBeTruthy();
    });
    expect(screen.getByText('pnpm test')).toBeTruthy();
    expect(screen.getByTestId('android-clipboard-tab-local').textContent).toContain('本机 (3)');
  });
});
