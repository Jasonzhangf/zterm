// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FILE_HUB_MANIFEST_NAME, type FileHubManifest } from '@zterm/shared';
import { FileHubDrawer, type FileHubTransportPort } from './FileHubDrawer';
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

describe('FileHubDrawer', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });
  it('stages dropped items, uploads to T2S Hub using real daemon wire protocol, and renders remote items', async () => {
    const manifest: FileHubManifest = {
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-17T00:00:00.000Z',
      items: [
        {
          itemId: 'hub-existing',
          fileName: 'report.pdf',
          bytes: 2048,
          sha256: 'abc',
          sourceDevice: 'MacStudio',
          targetDevices: ['*'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'items/hub-existing/report.pdf',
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
                payload: {
                  requestId: reqId,
                  fileName: FILE_HUB_MANIFEST_NAME,
                  totalBytes: 128,
                },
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
                  path: String(payload.path ?? ''),
                  entries: [
                    { name: 'history-archive.zip', type: 'file', size: 4096, modified: Date.parse('2026-12-18T02:00:00.000Z') },
                  ],
                },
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
                  filePath: `/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub/uploaded-${reqId}`,
                  bytes: 5,
                },
              });
            }
          });
        }
        return true;
      }),
    };

    const t2s = makeHost('t2s', 't2s', '100.77.11.8');
    render(
      <FileHubDrawer
        open
        hosts={[t2s]}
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

    await waitFor(() => {
      expect(screen.getByText('report.pdf')).toBeTruthy();
      expect(screen.getByText('history-archive.zip')).toBeTruthy();
    });
    expect(screen.getByTestId('android-file-hub-storage-pill')).toBeTruthy();
    expect(screen.queryByTestId('android-file-hub-host-select')).toBeNull();

    const uploadBtn = await screen.findByRole('button', { name: '一键投放到中转站 (1)' });
    fireEvent.click(uploadBtn);

    await waitFor(() => {
      expect(screen.getByText(/\/tmp\/zfsv3\/nvme11\/18675515367a\/data\/zterm-hub\/share/)).toBeTruthy();
    });

    const uploadStarts = sentMessages.filter((entry) => entry.msg.type === 'file-upload-start');
    expect(uploadStarts.length).toBeGreaterThanOrEqual(2);
    expect((uploadStarts[0].msg.payload as Record<string, unknown>).targetDir).toBe(
      '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub/share',
    );
    expect((uploadStarts[1].msg.payload as Record<string, unknown>).fileName).toBe(FILE_HUB_MANIFEST_NAME);
  });

  it('filters out non-storage servers, avoids refresh storm across rerenders, and hands off to Settings', async () => {
    window.localStorage.setItem(
      'zterm:traversal-relay-account',
      JSON.stringify({
        relayBaseUrl: 'https://relay.example.com',
        accessToken: 'tok-123',
        user: { id: 'u1', username: 'jason' },
        directory: {
          schemaVersion: 1,
          user: { id: 'u1', username: 'jason' },
          updatedAt: '2026-12-18T00:00:00.000Z',
          devices: [
            {
              deviceId: 'nas-box',
              deviceName: 'Office NAS',
              platform: 'linux',
              appVersion: '0.1.6',
              client: { connected: false, lastSeenAt: '2026-12-18T00:00:00.000Z' },
              daemon: {
                hostId: 'nas-box',
                version: '0.1.6',
                presence: { connected: true, lastSeenAt: '2026-12-18T00:00:00.000Z' },
                endpoints: [],
                sessions: [],
                apps: [
                  {
                    appId: 'zterm-storage',
                    instanceId: 'storage-node',
                    version: '0.1.6',
                    protocolVersion: 1,
                    status: 'online',
                    capabilities: ['file-hub-storage'],
                    metadata: {
                      role: 'storage',
                      storageKind: 'nas',
                      defaultStorageRoot: '/volume1/zterm-hub',
                      shareSubdir: 'share',
                      label: 'Office NAS',
                    },
                    updatedAt: '2026-12-18T00:00:00.000Z',
                  },
                ],
              },
            },
          ],
        },
      }),
    );

    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const transport: FileHubTransportPort = {
      prepareHostSession: vi.fn(async () => 'stream-nas'),
      subscribeFileTransferMessages: (h) => {
        listeners.add(h);
        return () => listeners.delete(h);
      },
      sendMessage: vi.fn((_sessionId, msg) => {
        const msgType = String(msg.type);
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const reqId = String(payload.requestId ?? '');
        if (msgType === 'file-download-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-download-error',
                payload: { requestId: reqId, error: 'missing manifest' },
              });
            }
          });
        } else if (msgType === 'file-list-request') {
          queueMicrotask(() => {
            for (const h of listeners) {
              h({
                type: 'file-list-response',
                payload: { requestId: reqId, path: '/volume1/zterm-hub/share', entries: [] },
              });
            }
          });
        }
        return true;
      }),
    };

    const devHost = makeHost('dev-1', 'coder2', '10.0.136.3');
    const nasHost: Host = { ...makeHost('nas-1', 'Office NAS', '100.77.11.9'), relayDeviceId: 'nas-box' };
    const onClose = vi.fn();
    const onOpenSettings = vi.fn();

    try {
      const view = render(
        <FileHubDrawer
          open
          hosts={[devHost, nasHost]}
          transport={transport}
          onOpenSettings={onOpenSettings}
          onClose={onClose}
        />,
      );

      await waitFor(() => {
        expect(transport.prepareHostSession).toHaveBeenCalledTimes(1);
      });

      expect(screen.getByTestId('android-file-hub-storage-pill').textContent).toContain('Office NAS');
      expect(screen.queryByText(/coder2/)).toBeNull();
      expect(screen.getByText(/\/volume1\/zterm-hub\/share/)).toBeTruthy();

      // Re-rendering with fresh host array refs must NOT trigger another refresh storm.
      view.rerender(
        <FileHubDrawer
          open
          hosts={[{ ...devHost }, { ...nasHost }]}
          transport={transport}
          onOpenSettings={onOpenSettings}
          onClose={onClose}
        />,
      );
      await waitFor(() => {
        expect(transport.prepareHostSession).toHaveBeenCalledTimes(1);
      });

      fireEvent.click(screen.getByTestId('android-file-hub-open-settings'));
      expect(onClose).toHaveBeenCalledOnce();
      expect(onOpenSettings).toHaveBeenCalledOnce();
    } finally {
      window.localStorage.clear();
    }
  });
});
