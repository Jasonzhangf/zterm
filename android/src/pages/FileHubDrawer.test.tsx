// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FILE_HUB_MANIFEST_NAME, type FileHubManifest } from '@zterm/shared';
import { FileHubDrawer, type FileHubTransportPort } from './FileHubDrawer';
import { LAST_HUB_TARGET_STORAGE_KEY } from '../lib/quick-hub-client';
import { Capacitor } from '@capacitor/core';
import type { Host } from '../lib/types';

const mockDownloadUrlToFile = vi.fn();
const mockOpenFile = vi.fn();
vi.mock('../plugins/StoragePermissionPlugin', () => ({
  isAndroidNativeDownloadSupported: () =>
    Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android',
  StoragePermissionPlugin: {
    downloadUrlToFile: (...args: unknown[]) => mockDownloadUrlToFile(...args),
    openFile: (...args: unknown[]) => mockOpenFile(...args),
    saveToDownloads: vi.fn(),
  },
}));

function makeHost(id: string, name: string, bridgeHost: string): Host {
  return {
    id,
    name,
    bridgeHost,
    bridgePort: 3333,
    sessionName: 'main',
    authToken: 'tok',
    lastConnected: 0,
    createdAt: 0,
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

describe('FileHubDrawer (Quick File Hub)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline in test')));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    delete (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge;
  });

  it('strips config clutter, sends dropped items in 1 tap via target capsule bar, and remembers last target', async () => {
    const manifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-17T00:00:00.000Z',
      items: [
        {
          itemId: 'hub-for-all',
          fileName: 'report.pdf',
          bytes: 2048,
          sha256: 'abc',
          sourceDevice: 'MacStudio',
          targetDevices: ['*'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/report.pdf',
          createdAt: '2026-12-17T00:00:00.000Z',
        },
        {
          itemId: 'hub-for-other',
          fileName: 'mac-only.dmg',
          bytes: 4096,
          sha256: 'def',
          sourceDevice: 'OfficeNAS',
          targetDevices: ['MacStudio'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/mac-only.dmg',
          createdAt: '2026-12-17T00:00:00.000Z',
        },
      ],
    };

    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const sentMessages: Array<{ sessionId: string; msg: Record<string, unknown> }> = [];
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-t2s'),
      subscribeFileTransferMessages: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      sendMessage: vi.fn((sessionId, msg) => {
        sentMessages.push({ sessionId, msg });
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-download-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-chunk',
                payload: {
                  requestId: reqId,
                  chunkIndex: 0,
                  totalChunks: 1,
                  fileName: FILE_HUB_MANIFEST_NAME,
                  dataBase64: encodeBase64(JSON.stringify(manifest)),
                },
              });
              h({
                type: 'file-download-complete',
                payload: { requestId: reqId, fileName: FILE_HUB_MANIFEST_NAME, totalBytes: 128 },
              });
            }
          });
        } else if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-list-response',
                payload: { requestId: reqId, path: String(payload.path ?? ''), entries: [] },
              });
            }
          });
        } else if (msgType === 'file-upload-end') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-upload-complete',
                payload: {
                  requestId: reqId,
                  filePath: `/srv/zterm-hub/uploaded-${reqId}`,
                  bytes: 9,
                },
              });
            }
          });
        }
        return true;
      }),
    };

    const t2s = makeHost('t2s', 't2s', '100.77.11.8');
    const mac = makeHost('mac-1', 'MacStudio', '100.77.11.2');
    render(
      <FileHubDrawer
        open
        hosts={[t2s, mac]}
        transport={transport}
        initialDroppedItems={[
          {
            id: 'drop-txt',
            kind: 'text',
            label: 'hello hub',
            text: 'hello hub',
            mimeType: 'text/plain',
            size: 9,
          },
        ]}
        onClose={() => undefined}
      />,
    );

    // Config clutter must be stripped from the quick view.
    expect(screen.queryByText('链路策略')).toBeNull();
    expect(screen.queryByText('附言（可选）')).toBeNull();
    expect(screen.queryByTestId('android-file-hub-host-select')).toBeNull();

    // Defaults to full File Hub file list (both items visible), with optional「只看本机」toggle.
    await waitFor(() => {
      expect(screen.getByText('report.pdf')).toBeTruthy();
      expect(screen.getByText('mac-only.dmg')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('android-file-hub-audience-toggle'));
    expect(screen.queryByText('mac-only.dmg')).toBeNull();
    fireEvent.click(screen.getByTestId('android-file-hub-audience-toggle'));
    expect(screen.getByText('mac-only.dmg')).toBeTruthy();

    // 1-tap target capsule bar uploads immediately and remembers last target.
    expect(screen.getByTestId('hub-target-capsule-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('hub-target-capsule-MacStudio'));

    await waitFor(() => {
      expect(screen.getByTestId('android-file-hub-status').textContent).toContain('MacStudio');
    });
    expect(window.localStorage.getItem(LAST_HUB_TARGET_STORAGE_KEY)).toBe('MacStudio');

    const uploadStarts = sentMessages.filter((entry) => entry.msg.type === 'file-upload-start');
    expect(uploadStarts.length).toBeGreaterThanOrEqual(2);
    expect((uploadStarts[0].msg.payload as Record<string, unknown>).targetDir).toBe(
      '/srv/zterm-hub/share',
    );
    expect((uploadStarts[1].msg.payload as Record<string, unknown>).fileName).toBe(FILE_HUB_MANIFEST_NAME);
  });

  it('downloads and immediately invokes HarmonyOS save + open/share bridge on item tap', async () => {
    const manifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-17T00:00:00.000Z',
      items: [
        {
          itemId: 'hub-doc',
          fileName: 'notes.pdf',
          bytes: 5,
          sha256: 'abc',
          sourceDevice: 'MacStudio',
          targetDevices: ['*'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/notes.pdf',
          createdAt: '2026-12-17T00:00:00.000Z',
        },
      ],
    };

    const saveFileBase64 = vi.fn(() => JSON.stringify({
      ok: true,
      path: '/files/downloads/notes.pdf',
      fileName: 'notes.pdf',
    }));
    const openOrShareFile = vi.fn(() => JSON.stringify({ ok: true }));
    (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge = {
      saveFileBase64,
      openOrShareFile,
    };

    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-t2s'),
      subscribeFileTransferMessages: (h) => {
        listeners.add(h);
        return () => listeners.delete(h);
      },
      sendMessage: vi.fn((_sessionId, msg) => {
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-download-request') {
          const isManifest = String(payload.fileName ?? '') === FILE_HUB_MANIFEST_NAME;
          const body = isManifest ? JSON.stringify(manifest) : 'hello';
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-chunk',
                payload: {
                  requestId: reqId,
                  chunkIndex: 0,
                  totalChunks: 1,
                  fileName: String(payload.fileName ?? ''),
                  dataBase64: encodeBase64(body),
                },
              });
              h({
                type: 'file-download-complete',
                payload: { requestId: reqId, fileName: String(payload.fileName ?? ''), totalBytes: body.length },
              });
            }
          });
        } else if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({ type: 'file-list-response', payload: { requestId: reqId, path: '', entries: [] } });
            }
          });
        }
        return true;
      }),
    };

    render(
      <FileHubDrawer
        open
        hosts={[makeHost('t2s', 't2s', '100.77.11.8')]}
        transport={transport}
        onClose={() => undefined}
      />,
    );

    const row = await screen.findByTestId('file-hub-item-hub-doc');
    fireEvent.click(row);
    await waitFor(() => {
      expect(saveFileBase64).toHaveBeenCalledTimes(1);
      expect(openOrShareFile).toHaveBeenCalledWith('/files/downloads/notes.pdf', 'application/pdf', 'open');
    });

    fireEvent.click(screen.getByTestId('file-hub-share-hub-doc'));
    await waitFor(() => {
      expect(openOrShareFile).toHaveBeenCalledWith('/files/downloads/notes.pdf', 'application/pdf', 'share');
    });
  });

  it('shows setup prompt when unconfigured and hands off via compact gear icon', async () => {
    const onClose = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <FileHubDrawer
        open
        hosts={[makeHost('dev-1', 'coder2', '10.0.136.3')]}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('android-file-hub-setup-prompt')).toBeTruthy();
    fireEvent.click(screen.getByTestId('android-file-hub-open-settings'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('sorts by time and name (asc/desc) and batch-deletes manifest and share:* items in edit mode', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline in test')));
    const manifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-22T00:00:00.000Z',
      items: [
        {
          itemId: 'item-old',
          fileName: 'z-old.txt',
          bytes: 10,
          sha256: '1',
          sourceDevice: 'MacStudio',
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
          sourceDevice: 'MacStudio',
          targetDevices: ['MacBook'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/a-new.txt',
          createdAt: '2026-12-22T12:00:00.000Z',
        },
      ],
    };

    const deleteRequests: string[] = [];
    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-t2s'),
      subscribeFileTransferMessages: (h) => {
        listeners.add(h);
        return () => listeners.delete(h);
      },
      sendMessage: vi.fn((_sessionId, msg) => {
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-download-request') {
          const body = JSON.stringify(manifest);
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-chunk',
                payload: {
                  requestId: reqId,
                  chunkIndex: 0,
                  totalChunks: 1,
                  fileName: FILE_HUB_MANIFEST_NAME,
                  dataBase64: encodeBase64(body),
                },
              });
              h({
                type: 'file-download-complete',
                payload: { requestId: reqId, fileName: FILE_HUB_MANIFEST_NAME, totalBytes: body.length },
              });
            }
          });
        } else if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-list-response',
                payload: {
                  requestId: reqId,
                  path: '',
                  entries: [
                    { name: 'b-loose.bin', type: 'file', size: 30, modified: Date.parse('2026-12-18T10:00:00.000Z') },
                  ],
                },
              });
            }
          });
        } else if (msgType === 'file-hub-delete-request') {
          const itemId = String(payload.itemId ?? '');
          deleteRequests.push(itemId);
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-hub-delete-response',
                payload: { requestId: reqId, ok: true, removedId: itemId, fileName: itemId },
              });
            }
          });
        }
        return true;
      }),
    };

    render(
      <FileHubDrawer
        open
        hosts={[makeHost('t2s', 't2s', '100.77.11.8')]}
        transport={transport}
        onClose={() => undefined}
      />,
    );

    const rowTestIds = () =>
      screen
        .getAllByTestId(/^file-hub-item-/)
        .map((el) => el.getAttribute('data-testid'));

    await waitFor(() => {
      expect(rowTestIds()).toHaveLength(3);
    });
    // Default: time desc (a-new -> b-loose -> z-old)
    expect(rowTestIds()).toEqual([
      'file-hub-item-item-new',
      'file-hub-item-share:b-loose.bin',
      'file-hub-item-item-old',
    ]);

    // Toggle direction -> time asc
    fireEvent.click(screen.getByTestId('android-file-hub-sort-dir'));
    expect(rowTestIds()).toEqual([
      'file-hub-item-item-old',
      'file-hub-item-share:b-loose.bin',
      'file-hub-item-item-new',
    ]);

    // Sort by name asc -> a-new, b-loose, z-old
    fireEvent.click(screen.getByTestId('android-file-hub-sort-name'));
    expect(rowTestIds()).toEqual([
      'file-hub-item-item-new',
      'file-hub-item-share:b-loose.bin',
      'file-hub-item-item-old',
    ]);

    // Sort by name desc -> z-old, b-loose, a-new
    fireEvent.click(screen.getByTestId('android-file-hub-sort-name'));
    expect(rowTestIds()).toEqual([
      'file-hub-item-item-old',
      'file-hub-item-share:b-loose.bin',
      'file-hub-item-item-new',
    ]);

    // Edit mode: select manifest item + raw share:* item and batch delete
    fireEvent.click(screen.getByTestId('android-file-hub-edit-btn'));
    expect(screen.getByTestId('android-file-hub-edit-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('file-hub-select-item-old'));
    fireEvent.click(screen.getByTestId('file-hub-select-share:b-loose.bin'));
    fireEvent.click(screen.getByTestId('android-file-hub-delete-selected'));

    await waitFor(() => {
      expect(deleteRequests).toEqual(['item-old', 'share:b-loose.bin']);
    });
  });

  it('decouples pulling path, auto-pasting, and copy-path fallback across same-host, cross-host, and paste failure', async () => {
    const t2sHost = makeHost('t2s', 't2s', '100.77.11.8');
    const studioHost = makeHost('studio', 'Mac Studio', '100.77.11.20');
    const manifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-20T09:00:00.000Z',
      items: [
        {
          itemId: 'item-doc',
          fileName: 'report.pdf',
          bytes: 4,
          sha256: '',
          sourceDevice: 'Android',
          targetDevices: ['all'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          storageDeviceId: 't2s',
          storageRoot: '/mnt/t2s',
          hubRelPath: 'zterm-share/report.pdf',
          createdAt: '2026-12-20T09:00:00.000Z',
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      ],
    };
    const manifestJson = JSON.stringify(manifest);
    const fileBytes = new Uint8Array([1, 2, 3, 4]);
    const writeTextSpy = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const uploadedTargets: Array<{ sessionId: string; targetDir: string; fileName: string }> = [];
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async (host) => `sess-${host.id}`),
      subscribeFileTransferMessages: vi.fn((h) => {
        listeners.add(h);
        return () => listeners.delete(h);
      }),
      sendMessage: vi.fn((sessionId, msg) => {
        const type = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (type === 'file-download-request') {
          const remotePath = String(payload.remotePath ?? '');
          const bytes = remotePath.endsWith(FILE_HUB_MANIFEST_NAME)
            ? new TextEncoder().encode(manifestJson)
            : fileBytes;
          const payloadText = remotePath.endsWith(FILE_HUB_MANIFEST_NAME)
            ? manifestJson
            : 'ABCD';
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-chunk',
                payload: { requestId: reqId, chunkIndex: 0, totalChunks: 1, fileName: 'f', dataBase64: encodeBase64(payloadText) },
              });
              h({
                type: 'file-download-complete',
                payload: { requestId: reqId, fileName: 'f', totalBytes: bytes.length },
              });
            }
          });
        } else if (type === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({ type: 'file-list-response', payload: { requestId: reqId, path: '', entries: [] } });
            }
          });
        } else if (type === 'file-upload-start') {
          uploadedTargets.push({
            sessionId,
            targetDir: String(payload.targetDir ?? ''),
            fileName: String(payload.fileName ?? ''),
          });
          queueMicrotask(() => {
            for (const h of listeners) {
              h({ type: 'file-upload-ack', payload: { requestId: reqId, acknowledgedChunks: 0 } });
            }
          });
        } else if (type === 'file-upload-chunk') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({ type: 'file-upload-ack', payload: { requestId: reqId, acknowledgedChunks: 1 } });
            }
          });
        } else if (type === 'file-upload-end') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-upload-complete',
                payload: { requestId: reqId, filePath: '/Users/demo/Downloads/zterm-inbox/report.pdf', fileName: 'report.pdf' },
              });
            }
          });
        }
        return true;
      }),
    };

    // 1. Same-machine fast path: pulls path directly without re-uploading and copies to clipboard.
    const onCloseSame = vi.fn();
    const view = render(
      <FileHubDrawer
        open
        hosts={[t2sHost, studioHost]}
        transport={transport}
        activeTarget={{ label: 'Shell · t2s', targetHost: t2sHost }}
        onClose={onCloseSame}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('file-hub-copy-path-item-doc')).toBeTruthy());
    expect(screen.getByTestId('file-hub-active-target-banner').textContent).toContain('Shell · t2s');
    fireEvent.click(screen.getByTestId('file-hub-copy-path-item-doc'));
    await waitFor(() => {
      expect(screen.getByTestId('file-hub-item-path-item-doc').textContent).toBe('/mnt/t2s/zterm-share/report.pdf');
    });
    expect(writeTextSpy).toHaveBeenCalledWith('/mnt/t2s/zterm-share/report.pdf');
    expect(uploadedTargets).toHaveLength(0);
    expect(onCloseSame).not.toHaveBeenCalled();

    // 2. Cross-machine pull + failed auto-paste keeps drawer open with visible path + clipboard copy.
    writeTextSpy.mockClear();
    const failingPaste = vi.fn(async () => ({ ok: false, error: '窗口失焦' }));
    const onCloseCross = vi.fn();
    view.rerender(
      <FileHubDrawer
        open
        hosts={[t2sHost, studioHost]}
        transport={transport}
        activeTarget={{ label: 'Antigravity · Mac Studio', targetHost: studioHost, pastePathText: failingPaste }}
        onClose={onCloseCross}
      />,
    );
    fireEvent.click(screen.getByTestId('file-hub-pull-paste-item-doc'));
    await waitFor(() => {
      expect(failingPaste).toHaveBeenCalledWith('/Users/demo/Downloads/zterm-inbox/report.pdf');
    });
    expect(uploadedTargets).toEqual([
      { sessionId: 'sess-studio', targetDir: '~/Downloads/zterm-inbox', fileName: 'report.pdf' },
    ]);
    expect(writeTextSpy).toHaveBeenCalledWith('/Users/demo/Downloads/zterm-inbox/report.pdf');
    expect(screen.getByTestId('file-hub-item-path-item-doc').textContent).toBe('/Users/demo/Downloads/zterm-inbox/report.pdf');
    expect(onCloseCross).not.toHaveBeenCalled();
    expect(screen.getByText(/自动粘贴失败（窗口失焦）/)).toBeTruthy();

    // 3. Subsequent manual 复制路径 re-copies without re-uploading.
    writeTextSpy.mockClear();
    expect(screen.getByTestId('file-hub-copy-path-item-doc').textContent).toBe('复制路径');
    fireEvent.click(screen.getByTestId('file-hub-copy-path-item-doc'));
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith('/Users/demo/Downloads/zterm-inbox/report.pdf');
    });
    expect(uploadedTargets).toHaveLength(1);
  });

  it('fails fast on file-list-error and surfaces error text when both manifest and share listing fail', async () => {
    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-t2s'),
      subscribeFileTransferMessages: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      sendMessage: vi.fn((_sessionId, msg) => {
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-list-error',
                payload: { requestId: reqId, error: 'permission denied' },
              });
            }
          });
        } else if (msgType === 'file-download-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-error',
                payload: { requestId: reqId, error: 'manifest missing' },
              });
            }
          });
        }
        return true;
      }),
    };

    render(
      <FileHubDrawer
        open
        hosts={[makeHost('t2s', 't2s', '100.77.11.8')]}
        transport={transport}
        onClose={() => undefined}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/permission denied/)).toBeTruthy();
    }, { timeout: 2000 });
  });

  it('shows primary 拉到本地 and secondary 贴到远端 on Android, passes APK MIME/mode, and does not fallback to WS on openFile failure', async () => {
    const isNativeSpy = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const getPlatformSpy = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    mockDownloadUrlToFile.mockReset().mockResolvedValue({
      path: 'content://media/external_primary/downloads/1000100514',
      uri: 'content://media/external_primary/downloads/1000100514',
      bytes: 1260207,
      fileName: 'zterm-v3-3.0.0-beta.4-vc7.apk',
    });
    mockOpenFile.mockReset().mockResolvedValue(undefined);
    const downloadSpy = mockDownloadUrlToFile;
    const openSpy = mockOpenFile;

    const apkManifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2027-01-01T07:13:17.225Z',
      items: [
        {
          itemId: 'hub-apk',
          fileName: 'zterm-v3-3.0.0-beta.4-vc7.apk',
          bytes: 1260207,
          sha256: 'abc',
          sourceDevice: 'Macstudio-2.local',
          targetDevices: ['*'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/zterm-v3-3.0.0-beta.4-vc7.apk',
          createdAt: '2027-01-01T07:13:17.225Z',
        },
      ],
    };

    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    let wsDownloadCount = 0;
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-t2s'),
      subscribeFileTransferMessages: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      sendMessage: vi.fn((_sessionId, msg) => {
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-download-request') {
          if (String(payload.fileName ?? '') === FILE_HUB_MANIFEST_NAME) {
            queueMicrotask(() => {
              for (const h of listeners) {
                h({
                  type: 'file-download-chunk',
                  payload: {
                    requestId: reqId,
                    chunkIndex: 0,
                    totalChunks: 1,
                    fileName: FILE_HUB_MANIFEST_NAME,
                    dataBase64: encodeBase64(JSON.stringify(apkManifest)),
                  },
                });
                h({
                  type: 'file-download-complete',
                  payload: { requestId: reqId, fileName: FILE_HUB_MANIFEST_NAME, totalBytes: 128 },
                });
              }
            });
          } else {
            wsDownloadCount += 1;
          }
        } else if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({ type: 'file-list-response', payload: { requestId: reqId, path: '', entries: [] } });
            }
          });
        }
        return true;
      }),
    };

    try {
      render(
        <FileHubDrawer
          open
          hosts={[makeHost('t2s', 't2s', '100.77.11.8')]}
          transport={transport}
          activeTarget={{ label: 'Antigravity · 100.66.1.82', targetHost: makeHost('studio', 'Mac Studio', '100.66.1.82'), pastePathText: vi.fn(async () => ({ ok: true })) }}
          onClose={() => undefined}
        />,
      );

      const pullLocalBtn = await screen.findByTestId('file-hub-pull-local-hub-apk');
      expect(pullLocalBtn.textContent).toBe('拉到本地');
      expect(screen.getByTestId('file-hub-pull-paste-hub-apk').textContent).toBe('贴到远端');
      expect(screen.queryByTestId('file-hub-copy-path-hub-apk')).toBeNull();

      // 1. Pull locally passes APK MIME and mode='open', and hides raw content:// URI.
      fireEvent.click(pullLocalBtn);
      await waitFor(() => {
        expect(downloadSpy).toHaveBeenCalledWith(expect.objectContaining({
          fileName: 'zterm-v3-3.0.0-beta.4-vc7.apk',
          mimeType: 'application/vnd.android.package-archive',
          destination: 'downloads',
        }));
        expect(openSpy).toHaveBeenCalledWith({
          path: 'content://media/external_primary/downloads/1000100514',
          mimeType: 'application/vnd.android.package-archive',
          mode: 'open',
        });
      });
      expect(screen.queryByTestId('file-hub-item-path-hub-apk')).toBeNull();

      // 2. Share passes mode='share'.
      fireEvent.click(screen.getByTestId('file-hub-share-hub-apk'));
      await waitFor(() => {
        expect(openSpy).toHaveBeenCalledWith({
          path: 'content://media/external_primary/downloads/1000100514',
          mimeType: 'application/vnd.android.package-archive',
          mode: 'share',
        });
      });

      // 3. openFile error surfaces directly without triggering a duplicate WS download.
      openSpy.mockRejectedValueOnce(new Error('No app can open APK'));
      fireEvent.click(pullLocalBtn);
      await waitFor(() => {
        expect(screen.getByText(/No app can open APK/)).toBeTruthy();
      });
      expect(wsDownloadCount).toBe(0);
    } finally {
      isNativeSpy.mockRestore();
      getPlatformSpy.mockRestore();
    }
  });
});
