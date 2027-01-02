// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WindowsFileHubPopover } from './WindowsFileHubPopover';

describe('WindowsFileHubPopover', () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, 'ztermWindows');
  });

  it('shows recent inbox arrivals, sends direct to online peer, and pulls hub files', async () => {
    const put = vi.fn().mockResolvedValue({ ok: true });
    const get = vi.fn().mockResolvedValue({ ok: true, localPath: 'C:\\Downloads\\spec.pdf' });
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const clearBadge = vi.fn().mockResolvedValue({ ok: true });

    Object.assign(window, {
      ztermWindows: {
        fileHub: {
          clearBadge,
          recentInbox: vi.fn().mockResolvedValue({
            ok: true,
            items: [{ fileName: 'shot.png', localPath: 'C:\\Downloads\\zterm-inbox\\shot.png', bytes: 128, arrivedAtMs: 1 }],
          }),
          list: vi.fn().mockResolvedValue({
            ok: true,
            manifest: {
              items: [{
                itemId: 'item-1',
                fileName: 'spec.pdf',
                bytes: 2048,
                sha256: '',
                sourceDevice: 'MacStudio',
                targetDevices: ['*'],
                route: 't2s-shared-hub',
                storageKind: 't2s-hub',
                createdAt: '2027-01-02T00:00:00.000Z',
              }],
            },
          }),
          selectFiles: vi.fn().mockResolvedValue({ ok: true, paths: ['C:\\temp\\notes.txt'] }),
          put,
          get,
          openPath,
          revealPath: vi.fn().mockResolvedValue({ ok: true }),
          rm: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    });

    render(
      <WindowsFileHubPopover
        peerTargets={[{ id: 'MacStudio', label: 'MacStudio', online: true }]}
      />,
    );

    await waitFor(() => {
      expect(clearBadge).toHaveBeenCalledOnce();
      expect(screen.getByTestId('windows-hub-recent-inbox').textContent).toContain('shot.png');
      expect(screen.getByTestId('windows-hub-item-item-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('windows-hub-select-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('windows-hub-target-MacStudio')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('windows-hub-target-MacStudio'));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith({
        filePath: 'C:\\temp\\notes.txt',
        targets: ['MacStudio'],
        route: 'direct',
      });
    });

    fireEvent.click(screen.getByText('拉取并打开'));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith({ itemId: 'item-1' });
      expect(openPath).toHaveBeenCalledWith('C:\\Downloads\\spec.pdf');
    });
  });
});
