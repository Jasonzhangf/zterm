// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    });
    const uploadBtn = await screen.findByRole('button', { name: '一键投放到中转站 (1)' });
    fireEvent.click(uploadBtn);

    await waitFor(() => {
      expect(screen.getByText(/投放 1 个文件至中转站/)).toBeTruthy();
    });

    const uploadStarts = sentMessages.filter((entry) => entry.msg.type === 'file-upload-start');
    expect(uploadStarts.length).toBeGreaterThanOrEqual(2);
    expect((uploadStarts[0].msg.payload as Record<string, unknown>).targetDir).toContain('/items/');
    expect((uploadStarts[1].msg.payload as Record<string, unknown>).fileName).toBe(FILE_HUB_MANIFEST_NAME);
  });
});
