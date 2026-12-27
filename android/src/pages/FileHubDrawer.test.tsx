// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FILE_HUB_MANIFEST_NAME, type FileHubManifest } from '@zterm/shared';
import { FileHubDrawer, type FileHubTransportPort } from './FileHubDrawer';
import { LAST_HUB_TARGET_STORAGE_KEY } from '../lib/quick-hub-client';
import type { Host } from '../lib/types';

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
});
