// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZTERM_TRANSFER_ITEM_MIME, transferHubUpdatedSignalChannel } from '@zterm/shared';
import { UnifiedTransferHubDrawer } from './UnifiedTransferHubDrawer';

function makeDataTransferMock() {
  const store = new Map<string, string>();
  return {
    setData: vi.fn((type: string, value: string) => {
      store.set(type, value);
    }),
    getData: (type: string) => store.get(type) ?? '',
    effectAllowed: '',
    store,
  };
}

describe('UnifiedTransferHubDrawer', () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, 'ztermMac');
  });

  it('renders non-modal docked panel with 3 tabs, draggable payloads, delivery callbacks, and refresh event handling', async () => {
    const clipboardListMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        localItems: [
          {
            entryId: 'txt-local-1',
            kind: 'text',
            text: 'echo from local',
            sourceDevice: 'MacStudio',
            createdAt: '2026-12-21T00:00:00.000Z',
            updatedAtMs: 1000,
          },
        ],
        sharedItems: [
          {
            entryId: 'txt-shared-1',
            kind: 'text',
            text: 'echo from nas',
            sourceDevice: 'MacBookAir',
            createdAt: '2026-12-21T00:01:00.000Z',
            updatedAtMs: 2000,
            shared: true,
          },
          {
            entryId: 'img-shared-1',
            kind: 'image',
            imagePngBase64: 'iVBORw0KGgoAAAANSUhEUg==',
            sourceDevice: 'MacStudio',
            createdAt: '2026-12-21T00:02:00.000Z',
            updatedAtMs: 3000,
            shared: true,
          },
        ],
        quickPhrases: [],
        syncedToStorage: true,
      })
      .mockResolvedValue({
        ok: true,
        localItems: [],
        sharedItems: [
          {
            entryId: 'txt-shared-2',
            kind: 'text',
            text: 'pushed after event',
            sourceDevice: 'MacStudio',
            createdAt: '2026-12-21T00:03:00.000Z',
            updatedAtMs: 4000,
            shared: true,
          },
        ],
        quickPhrases: [],
        syncedToStorage: true,
      });

    const fileListMock = vi.fn().mockResolvedValue({
      ok: true,
      manifest: {
        schemaVersion: 'zterm-file-hub/v1',
        updatedAt: '2026-12-21T00:00:00.000Z',
        items: [
          {
            itemId: 'file-1',
            fileName: 'deploy.tar.gz',
            bytes: 4096,
            sha256: 'abc',
            sourceDevice: 'MacStudio',
            targetDevices: ['*'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'share/deploy.tar.gz',
            createdAt: '2026-12-21T00:00:00.000Z',
          },
        ],
      },
    });

    const storageListMock = vi.fn().mockResolvedValue({
      ok: true,
      defaultStorageDeviceId: 't2s',
      devices: [
        {
          deviceId: 't2s',
          displayName: 'T2S NAS',
          storageKind: 'nas',
          defaultRootPath: '/data/zterm-hub',
          shareDirName: 'share',
          source: 'daemon-registered',
        },
        {
          deviceId: 'z4pro',
          displayName: 'Z4Pro NAS',
          storageKind: 'nas',
          defaultRootPath: '/mnt/z4/zterm-hub',
          shareDirName: 'share',
          source: 'account-configured',
        },
      ],
    });

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        clipboardHub: { list: clipboardListMock },
        fileHub: {
          list: fileListMock,
          storageList: storageListMock,
          selectFiles: vi.fn().mockResolvedValue({ ok: false, canceled: true, paths: [] }),
          put: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    });

    const onDeliverText = vi.fn();
    const onDeliverImage = vi.fn();
    const onDeliverFile = vi.fn();

    render(
      <UnifiedTransferHubDrawer
        open
        onClose={vi.fn()}
        onDeliverText={onDeliverText}
        onDeliverImage={onDeliverImage}
        onDeliverFile={onDeliverFile}
      />,
    );

    // Non-modal outer wrapper allows dragging onto underlying panes
    const outer = screen.getByTestId('unified-transfer-hub-drawer');
    expect(outer.style.pointerEvents).toBe('none');
    expect(screen.getByTestId('unified-transfer-hub-panel').style.pointerEvents).toBe('auto');

    await waitFor(() => {
      expect(screen.getByText('echo from nas')).toBeTruthy();
      expect(screen.getByText('echo from local')).toBeTruthy();
    });

    // Drag & deliver text item
    const textDt = makeDataTransferMock();
    fireEvent.dragStart(screen.getByTestId('unified-transfer-hub-item-txt-shared-1'), { dataTransfer: textDt });
    expect(JSON.parse(textDt.getData(ZTERM_TRANSFER_ITEM_MIME))).toMatchObject({
      kind: 'text',
      text: 'echo from nas',
    });
    expect(textDt.getData('text/plain')).toBe('echo from nas');
    fireEvent.click(screen.getByTestId('unified-transfer-hub-deliver-txt-shared-1'));
    expect(onDeliverText).toHaveBeenCalledWith('echo from nas');

    // Switch to image tab, verify preview + drag + deliver
    fireEvent.click(screen.getByTestId('unified-transfer-hub-tab-image'));
    const imgEl = await screen.findByAltText('全局图片 img-shared-1');
    expect(imgEl.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');
    const imgDt = makeDataTransferMock();
    fireEvent.dragStart(screen.getByTestId('unified-transfer-hub-item-img-shared-1'), { dataTransfer: imgDt });
    expect(JSON.parse(imgDt.getData(ZTERM_TRANSFER_ITEM_MIME))).toMatchObject({
      kind: 'image',
      imagePngBase64: 'iVBORw0KGgoAAAANSUhEUg==',
    });
    fireEvent.click(screen.getByTestId('unified-transfer-hub-deliver-img-shared-1'));
    expect(onDeliverImage).toHaveBeenCalledWith('iVBORw0KGgoAAAANSUhEUg==');

    // Switch to file tab, verify stripped config + drag + deliver
    fireEvent.click(screen.getByTestId('unified-transfer-hub-tab-file'));
    expect(screen.queryByTestId('unified-transfer-hub-storage-select')).toBeNull();
    const fileDt = makeDataTransferMock();
    fireEvent.dragStart(screen.getByTestId('unified-transfer-hub-item-file-1'), { dataTransfer: fileDt });
    expect(JSON.parse(fileDt.getData(ZTERM_TRANSFER_ITEM_MIME))).toMatchObject({
      kind: 'file',
      itemId: 'file-1',
      fileName: 'deploy.tar.gz',
    });
    expect(fileDt.getData('text/plain')).toBe('deploy.tar.gz');
    fireEvent.click(screen.getByTestId('unified-transfer-hub-deliver-file-1'));
    expect(onDeliverFile).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'file-1', fileName: 'deploy.tar.gz' }));

    // Dispatch refresh event and verify immediate reload
    fireEvent.click(screen.getByTestId('unified-transfer-hub-tab-text'));
    await act(async () => {
      transferHubUpdatedSignalChannel.publish();
    });
    await waitFor(() => {
      expect(screen.getByText('pushed after event')).toBeTruthy();
    });
  });

  it('downloads files to local Mac, reveals in Finder, and falls back to remote storage host when zterm CLI is missing', async () => {
    const fileItem = {
      itemId: 'hub-dl-1',
      fileName: 'build.zip',
      bytes: 12,
      sha256: '',
      sourceDevice: 'HarmonyOS',
      targetDevices: ['*'],
      route: 't2s-shared-hub',
      storageKind: 't2s-hub',
      hubRelPath: 'share/build.zip',
      createdAt: '2026-12-23T00:00:00.000Z',
    };
    const manifestB64 = btoa(JSON.stringify({
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-23T00:00:00.000Z',
      items: [fileItem],
    }));
    const payloadB64 = btoa('zip-contents');
    const listeners = new Set<(msg: unknown) => void>();
    const emit = (reply: Record<string, unknown>) => listeners.forEach((cb) => cb(reply));
    const fakeRuntime = {
      getState: () => ({ connection: { status: 'connected' } }),
      sendRawJson: (raw: unknown) => {
        const msg = raw as { type: string; payload: Record<string, unknown> };
        const requestId = String(msg.payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          const isManifest = String(msg.payload.remotePath).endsWith('hub-manifest.json');
          queueMicrotask(() => {
            emit({ type: 'file-download-chunk', payload: { requestId, chunkIndex: 0, dataBase64: isManifest ? manifestB64 : payloadB64 } });
            emit({ type: 'file-download-complete', payload: { requestId } });
          });
          return true;
        }
        if (msg.type === 'file-list-request') {
          queueMicrotask(() => {
            emit({ type: 'file-list-response', payload: { requestId, entries: [{ name: 'build.zip', type: 'file', size: 12, modified: 100 }] } });
          });
          return true;
        }
        if (msg.type === 'file-upload-start' || msg.type === 'file-upload-chunk') return true;
        if (msg.type === 'file-upload-end') {
          queueMicrotask(() => emit({ type: 'file-upload-complete', payload: { requestId } }));
          return true;
        }
        return false;
      },
      onFileTransferMessage: (cb: (msg: unknown) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
    const runtimeRegistry = {
      ensureRuntime: vi.fn(() => fakeRuntime),
      subscribeRuntime: vi.fn(() => () => {}),
    } as any;
    const revealPath = vi.fn().mockResolvedValue({ ok: true });
    const saveFile = vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/build.zip' });
    const readFile = vi.fn().mockResolvedValue({ ok: true, dataBase64: payloadB64, size: 12 });
    const enoent = { ok: false, error: 'spawn zterm ENOENT' };

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        fileHub: {
          list: vi.fn().mockResolvedValue(enoent),
          put: vi.fn().mockResolvedValue(enoent),
          get: vi.fn().mockResolvedValue(enoent),
          rm: vi.fn().mockResolvedValue(enoent),
          selectFiles: vi.fn().mockResolvedValue({ ok: true, paths: ['/tmp/build.zip'] }),
          revealPath,
        },
        fs: {
          getDownloadDir: vi.fn().mockResolvedValue('/Users/jason/Downloads'),
          mkdir: vi.fn().mockResolvedValue({ ok: true }),
          saveFile,
          readFile,
        },
      },
    });

    render(
      <UnifiedTransferHubDrawer
        open
        requestedTab={{ tab: 'file', seq: 1 }}
        hosts={[{
          id: 't2s',
          name: 'T2S',
          bridgeHost: '192.168.0.13',
          bridgePort: 3333,
          sessionName: 'main',
          authType: 'token',
          authToken: 'tok',
          createdAt: 1,
        } as any]}
        runtimeRegistry={runtimeRegistry}
        onClose={vi.fn()}
      />,
    );

    const downloadBtn = await screen.findByTestId('unified-transfer-hub-download-hub-dl-1');
    fireEvent.click(downloadBtn);
    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledWith('/Users/jason/Downloads/zterm', 'build.zip', payloadB64, { avoidOverwrite: true });
      expect(screen.getByText(/已下载到本机：\/Users\/jason\/Downloads\/zterm\/build\.zip/)).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('unified-transfer-hub-reveal-btn'));
    expect(revealPath).toHaveBeenCalledWith('/Users/jason/Downloads/zterm/build.zip');

    fireEvent.click(screen.getByTestId('unified-transfer-hub-upload-btn'));
    const targetCapsule = await screen.findByTestId('unified-transfer-hub-target-option-all');
    fireEvent.click(targetCapsule);
    await waitFor(() => {
      expect(readFile).toHaveBeenCalledWith('/tmp/build.zip');
      expect(screen.getByText(/已上传到中转站：build\.zip/)).toBeTruthy();
    });
  });

  it('filters file hub items by audience via shared policy, toggles all, and calls openPath when clicking an item row', async () => {
    const fileListMock = vi.fn().mockResolvedValue({
      ok: true,
      manifest: {
        schemaVersion: 'zterm-file-hub/v1',
        updatedAt: '2026-12-25T00:00:00.000Z',
        items: [
          {
            itemId: 'item-mac',
            fileName: 'mac-doc.pdf',
            bytes: 1024,
            sha256: 'aaa',
            sourceDevice: 'coder2',
            targetDevices: ['macOS'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'share/mac-doc.pdf',
            createdAt: '2026-12-25T00:00:00.000Z',
          },
          {
            itemId: 'item-phone',
            fileName: 'phone-only.apk',
            bytes: 2048,
            sha256: 'bbb',
            sourceDevice: 'coder2',
            targetDevices: ['pixel-9'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'share/phone-only.apk',
            createdAt: '2026-12-25T00:00:00.000Z',
          },
        ],
      },
    });
    const getMock = vi.fn().mockResolvedValue({
      ok: true,
      localPath: '/Users/jason/Downloads/zterm/mac-doc.pdf',
    });
    const openPathMock = vi.fn().mockResolvedValue({ ok: true });

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        fileHub: {
          list: fileListMock,
          get: getMock,
          openPath: openPathMock,
          revealPath: vi.fn().mockResolvedValue({ ok: true }),
          rm: vi.fn().mockResolvedValue({ ok: true }),
          selectFiles: vi.fn().mockResolvedValue({ ok: false, canceled: true, paths: [] }),
        },
      },
    });

    render(<UnifiedTransferHubDrawer open requestedTab={{ tab: 'file', seq: 1 }} onClose={vi.fn()} />);

    // Defaults to showing all File Hub items; toggle filters to current device.
    await waitFor(() => {
      expect(screen.getByText('mac-doc.pdf')).toBeTruthy();
      expect(screen.getByText('phone-only.apk')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('unified-transfer-hub-audience-toggle'));
    expect(screen.queryByText('phone-only.apk')).toBeNull();
    fireEvent.click(screen.getByTestId('unified-transfer-hub-audience-toggle'));
    expect(screen.getByText('phone-only.apk')).toBeTruthy();

    fireEvent.click(screen.getByTestId('unified-transfer-hub-item-item-mac'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith({ itemId: 'item-mac' });
      expect(openPathMock).toHaveBeenCalledWith('/Users/jason/Downloads/zterm/mac-doc.pdf');
    });
  });

  it('sorts file hub list by time and name (asc/desc) and batch-deletes in edit mode', async () => {
    const fileListMock = vi.fn().mockResolvedValue({
      ok: true,
      manifest: {
        schemaVersion: 'zterm-file-hub/v1',
        updatedAt: '2026-12-25T00:00:00.000Z',
        items: [
          {
            itemId: 'item-old',
            fileName: 'z-old.txt',
            bytes: 10,
            sha256: '1',
            sourceDevice: 'coder2',
            targetDevices: ['*'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'share/z-old.txt',
            createdAt: '2026-12-10T08:00:00.000Z',
          },
          {
            itemId: 'item-new',
            fileName: 'a-new.txt',
            bytes: 20,
            sha256: '2',
            sourceDevice: 'coder2',
            targetDevices: ['pixel-9'],
            route: 't2s-shared-hub',
            storageKind: 't2s-hub',
            hubRelPath: 'share/a-new.txt',
            createdAt: '2026-12-22T12:00:00.000Z',
          },
        ],
      },
    });
    const rmMock = vi.fn().mockResolvedValue({ ok: true });

    Object.defineProperty(window, 'ztermMac', {
      configurable: true,
      writable: true,
      value: {
        platform: 'mac',
        fileHub: {
          list: fileListMock,
          rm: rmMock,
          selectFiles: vi.fn().mockResolvedValue({ ok: false, canceled: true, paths: [] }),
        },
      },
    });

    render(<UnifiedTransferHubDrawer open requestedTab={{ tab: 'file', seq: 1 }} onClose={vi.fn()} />);

    const rowTestIds = () =>
      screen
        .getAllByTestId(/^unified-transfer-hub-item-/)
        .map((el) => el.getAttribute('data-testid'));

    await waitFor(() => {
      expect(rowTestIds()).toHaveLength(2);
    });
    expect(rowTestIds()).toEqual([
      'unified-transfer-hub-item-item-new',
      'unified-transfer-hub-item-item-old',
    ]);

    fireEvent.click(screen.getByTestId('unified-transfer-hub-sort-dir'));
    expect(rowTestIds()).toEqual([
      'unified-transfer-hub-item-item-old',
      'unified-transfer-hub-item-item-new',
    ]);

    fireEvent.click(screen.getByTestId('unified-transfer-hub-sort-name'));
    expect(rowTestIds()).toEqual([
      'unified-transfer-hub-item-item-new',
      'unified-transfer-hub-item-item-old',
    ]);

    fireEvent.click(screen.getByTestId('unified-transfer-hub-sort-name'));
    expect(rowTestIds()).toEqual([
      'unified-transfer-hub-item-item-old',
      'unified-transfer-hub-item-item-new',
    ]);

    fireEvent.click(screen.getByTestId('unified-transfer-hub-edit-btn'));
    expect(screen.getByTestId('unified-transfer-hub-edit-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('unified-transfer-hub-select-all'));
    fireEvent.click(screen.getByTestId('unified-transfer-hub-delete-selected'));

    await waitFor(() => {
      expect(rmMock).toHaveBeenCalledWith({ itemId: 'item-old' });
      expect(rmMock).toHaveBeenCalledWith({ itemId: 'item-new' });
    });
  });
});
