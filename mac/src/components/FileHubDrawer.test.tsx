// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileHubDrawer } from './FileHubDrawer';

describe('FileHubDrawer', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'ztermMac');
  });

  it('lists items, puts selected files, pulls locally, and removes items', async () => {
    const listMock = vi.fn().mockResolvedValue({
      ok: true,
      backend: 'local-mount',
      rootDir: '/Users/demo/Mounts/t2s-nvme11/zterm-hub',
      manifest: {
        schemaVersion: 'zterm-file-hub/v1',
        updatedAt: '2026-12-17T00:00:00.000Z',
        items: [
          {
            itemId: 'hub-item-1',
            fileName: 'build-log.txt',
            bytes: 2048,
            sha256: 'abc123',
            sourceDevice: 'MacStudio',
            targetDevices: ['*'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'items/hub-item-1/build-log.txt',
            message: 'latest log',
            createdAt: '2026-12-17T00:00:00.000Z',
          },
        ],
      },
    });
    const selectFilesMock = vi.fn().mockResolvedValue({
      ok: true,
      paths: ['/tmp/release-note.md'],
    });
    const putMock = vi.fn().mockResolvedValue({
      ok: true,
      routePlan: { route: 't2s-shared-hub', label: 'T2S 共享中转', usesT2sHub: true },
    });
    const getMock = vi.fn().mockResolvedValue({
      ok: true,
      localPath: '/Users/demo/Downloads/zterm/build-log.txt',
    });
    const rmMock = vi.fn().mockResolvedValue({
      ok: true,
      removedId: 'hub-item-1',
    });

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        fileHub: {
          list: listMock,
          selectFiles: selectFilesMock,
          put: putMock,
          get: getMock,
          rm: rmMock,
        },
      },
    });

    render(<FileHubDrawer open onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('build-log.txt')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('选择文件投放'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: '/tmp/release-note.md',
          route: 'auto',
          targets: ['all'],
        }),
      );
    });

    fireEvent.click(screen.getByText('同步到本地'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith({ itemId: 'hub-item-1' });
    });

    fireEvent.click(screen.getByText('移除'));
    await waitFor(() => {
      expect(rmMock).toHaveBeenCalledWith({ itemId: 'hub-item-1' });
    });
  });
});
