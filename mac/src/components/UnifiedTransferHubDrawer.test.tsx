// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZTERM_TRANSFER_HUB_UPDATED_EVENT, ZTERM_TRANSFER_ITEM_MIME } from '@zterm/shared';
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

    // Switch to file tab, verify storage switcher + drag + deliver
    fireEvent.click(screen.getByTestId('unified-transfer-hub-tab-file'));
    const storageSelect = (await screen.findByTestId('unified-transfer-hub-storage-select')) as HTMLSelectElement;
    expect(storageSelect.value).toBe('t2s');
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
      window.dispatchEvent(new CustomEvent(ZTERM_TRANSFER_HUB_UPDATED_EVENT));
    });
    await waitFor(() => {
      expect(screen.getByText('pushed after event')).toBeTruthy();
    });
  });
});
