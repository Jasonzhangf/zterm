// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileHubDrawer } from './FileHubDrawer';

describe('FileHubDrawer', () => {
  afterEach(() => {
    cleanup();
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

  it('auto-populates registered storage devices, registers a storage device, saves default share dir, and puts via hub route', async () => {
    const t2sOption = {
      deviceId: 't2s',
      displayName: 'T2S NAS',
      storageKind: 'nas' as const,
      defaultRootPath: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      shareDirName: 'share',
      localMountPath: '~/Mounts/t2s-nvme11/zterm-hub',
      source: 'daemon-registered' as const,
    };
    const initialConfig = {
      schemaVersion: 1 as const,
      defaultStorageDeviceId: 't2s',
      defaultStorageRoot: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      shareDirName: 'share',
      localMountRoot: '~/Mounts/t2s-nvme11/zterm-hub',
      registeredStorageDevices: [t2sOption],
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const listMock = vi.fn().mockResolvedValue({
      ok: true,
      backend: 't2s-daemon',
      rootDir: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      manifest: { schemaVersion: 'zterm-file-hub/v1', updatedAt: '2026-12-18T00:00:00.000Z', items: [] },
    });
    const storageListMock = vi.fn().mockResolvedValue({
      ok: true,
      defaultStorageDeviceId: 't2s',
      defaultStorageRoot: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      shareDirName: 'share',
      devices: [t2sOption],
    });
    const configGetMock = vi.fn().mockResolvedValue({
      ok: true,
      config: initialConfig,
      storageDevices: [t2sOption],
    });
    const storageRegisterMock = vi.fn().mockResolvedValue({
      ok: true,
      syncedToRelay: true,
      device: {
        deviceId: 'office-nas',
        displayName: 'office-nas',
        storageKind: 'nas',
        defaultRootPath: '/volume1/zterm-hub',
        shareDirName: 'share',
        source: 'account-configured',
      },
      config: {
        ...initialConfig,
        defaultStorageDeviceId: 'office-nas',
        defaultStorageRoot: '/volume1/zterm-hub',
        registeredStorageDevices: [
          t2sOption,
          {
            deviceId: 'office-nas',
            displayName: 'office-nas',
            storageKind: 'nas',
            defaultRootPath: '/volume1/zterm-hub',
            shareDirName: 'share',
            source: 'account-configured',
          },
        ],
      },
    });
    const configSetMock = vi.fn().mockResolvedValue({
      ok: true,
      syncedToRelay: true,
      config: {
        ...initialConfig,
        defaultStorageDeviceId: 'office-nas',
        defaultStorageRoot: '/volume1/zterm-hub',
        shareDirName: 'shared-files',
        registeredStorageDevices: [
          t2sOption,
          {
            deviceId: 'office-nas',
            displayName: 'office-nas',
            storageKind: 'nas',
            defaultRootPath: '/volume1/zterm-hub',
            shareDirName: 'shared-files',
            source: 'account-configured',
          },
        ],
      },
    });
    const selectFilesMock = vi.fn().mockResolvedValue({
      ok: true,
      paths: ['/tmp/spec.tar.gz'],
    });
    const putMock = vi.fn().mockResolvedValue({
      ok: true,
      routePlan: { route: 't2s-shared-hub', label: '共享存储中转 (Hub share)', usesT2sHub: true },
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
          get: vi.fn(),
          rm: vi.fn(),
          storageList: storageListMock,
          storageRegister: storageRegisterMock,
          configGet: configGetMock,
          configSet: configSetMock,
        },
      },
    });

    render(<FileHubDrawer open onClose={vi.fn()} />);

    const storageSelect = screen.getByTestId('mac-file-hub-storage-select') as HTMLSelectElement;
    await waitFor(() => {
      expect(storageSelect.value).toBe('t2s');
      expect(screen.getByText(/\[存储设备 · NAS\] T2S NAS/)).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('mac-file-hub-storage-toggle'));
    fireEvent.change(screen.getByTestId('mac-file-hub-storage-device-input'), { target: { value: 'office-nas' } });
    fireEvent.change(screen.getByTestId('mac-file-hub-storage-root-input'), { target: { value: '/volume1/zterm-hub' } });
    fireEvent.click(screen.getByTestId('mac-file-hub-storage-register'));

    await waitFor(() => {
      expect(storageRegisterMock).toHaveBeenCalledWith(
        expect.objectContaining({
          device: 'office-nas',
          rootPath: '/volume1/zterm-hub',
          storageKind: 'nas',
          shareDirName: 'share',
          setDefault: true,
        }),
      );
      expect(storageSelect.value).toBe('office-nas');
    });

    fireEvent.click(screen.getByTestId('mac-file-hub-storage-toggle'));
    fireEvent.change(screen.getByTestId('mac-file-hub-share-dir-input'), { target: { value: 'shared-files' } });
    fireEvent.click(screen.getByTestId('mac-file-hub-storage-save'));

    await waitFor(() => {
      expect(configSetMock).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceId: 'office-nas',
          rootPath: '/volume1/zterm-hub',
          shareDirName: 'shared-files',
        }),
      );
    });

    fireEvent.change(screen.getByTestId('mac-file-hub-route-select'), { target: { value: 'hub' } });
    fireEvent.click(screen.getByText('选择文件投放'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: '/tmp/spec.tar.gz',
          route: 'hub',
          device: 'office-nas',
          targets: ['all'],
        }),
      );
    });
  });
});
