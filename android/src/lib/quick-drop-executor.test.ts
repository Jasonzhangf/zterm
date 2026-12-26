// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_HUB_MANIFEST_NAME } from '@zterm/shared';
import type { FileHubTransportPort } from '../pages/FileHubDrawer';
import type { Host } from './types';
import {
  REMOTE_DROP_INBOX_DIR,
  uploadItemsToFileHubTarget,
  uploadItemsToRemoteInboxAndGetPaths,
  uploadItemsToRemoteInboxAndOpen,
} from './quick-drop-executor';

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

function createMockTransport(options?: { openMode?: 'opened' | 'revealed' }) {
  const listeners = new Set<(msg: Record<string, unknown>) => void>();
  const sent: Array<{ sessionId: string; msg: Record<string, unknown> }> = [];
  const transport: FileHubTransportPort = {
    prepareHostSession: vi.fn(async () => 'sess-1'),
    subscribeFileTransferMessages: (h) => {
      listeners.add(h);
      return () => listeners.delete(h);
    },
    sendMessage: vi.fn((sessionId, msg) => {
      sent.push({ sessionId, msg });
      const type = String(msg.type);
      const payload = (msg.payload ?? {}) as Record<string, unknown>;
      const reqId = String(payload.requestId ?? '');
      if (type === 'file-upload-end') {
        const startMsg = sent.find(
          (entry) => entry.msg.type === 'file-upload-start' && (entry.msg.payload as Record<string, unknown>).requestId === reqId,
        );
        const startPayload = (startMsg?.msg.payload ?? {}) as Record<string, unknown>;
        const name = String(startPayload.fileName ?? 'file.bin');
        queueMicrotask(() => {
          for (const h of listeners) {
            h({
              type: 'file-upload-complete',
              payload: {
                requestId: reqId,
                filePath: `/Users/dev/Downloads/zterm-inbox/${name}`,
                fileName: name,
              },
            });
          }
        });
      } else if (type === 'file-open-request') {
        queueMicrotask(() => {
          for (const h of listeners) {
            h({
              type: 'file-open-response',
              payload: {
                requestId: reqId,
                ok: true,
                mode: options?.openMode ?? 'opened',
                path: String(payload.path ?? ''),
              },
            });
          }
        });
      } else if (type === 'file-download-request') {
        queueMicrotask(() => {
          for (const h of listeners) {
            h({
              type: 'file-download-error',
              payload: { requestId: reqId, error: 'missing' },
            });
          }
        });
      }
      return true;
    }),
  };
  return { transport, sent };
}

describe('quick-drop-executor', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('uploads to remote inbox with avoidOverwrite and sends file-open-request', async () => {
    const { transport, sent } = createMockTransport({ openMode: 'revealed' });
    const file = new File(['echo hi'], 'run.sh', { type: 'text/x-shellscript' });
    const res = await uploadItemsToRemoteInboxAndOpen({
      transport,
      sessionId: 'sess-1',
      items: [{ id: '1', kind: 'file', label: 'run.sh', file, mimeType: file.type, size: file.size }],
    });

    expect(res).toEqual({ opened: 0, revealed: 1, errors: [] });
    const start = sent.find((s) => s.msg.type === 'file-upload-start')!.msg.payload as Record<string, unknown>;
    expect(start.targetDir).toBe(REMOTE_DROP_INBOX_DIR);
    expect(start.avoidOverwrite).toBe(true);

    const openReq = sent.find((s) => s.msg.type === 'file-open-request')!.msg.payload as Record<string, unknown>;
    expect(openReq.path).toBe('/Users/dev/Downloads/zterm-inbox/run.sh');
  });

  it('uploads images and regular files uniformly and returns absolute remote paths', async () => {
    const { transport, sent } = createMockTransport();
    const img = new File(['png'], 'shot.png', { type: 'image/png' });
    const doc = new File(['pdf'], 'spec.pdf', { type: 'application/pdf' });
    const res = await uploadItemsToRemoteInboxAndGetPaths({
      transport,
      sessionId: 'sess-1',
      items: [
        { id: '1', kind: 'image', label: 'shot.png', file: img, mimeType: img.type, size: img.size },
        { id: '2', kind: 'file', label: 'spec.pdf', file: doc, mimeType: doc.type, size: doc.size },
      ],
    });

    expect(res.errors).toEqual([]);
    expect(res.paths).toEqual([
      '/Users/dev/Downloads/zterm-inbox/shot.png',
      '/Users/dev/Downloads/zterm-inbox/spec.pdf',
    ]);
    const starts = sent.filter((s) => s.msg.type === 'file-upload-start');
    expect(starts).toHaveLength(2);
    expect((starts[0]!.msg.payload as Record<string, unknown>).avoidOverwrite).toBe(true);
    expect((starts[1]!.msg.payload as Record<string, unknown>).avoidOverwrite).toBe(true);
  });

  it('uploads dropped files directly to File Hub target and updates manifest', async () => {
    const { transport, sent } = createMockTransport();
    const doc = new File(['data'], 'report.pdf', { type: 'application/pdf' });
    const res = await uploadItemsToFileHubTarget({
      transport,
      hosts: [makeHost('t2s', 't2s', '100.77.11.8')],
      items: [{ id: '1', kind: 'file', label: 'report.pdf', file: doc, mimeType: doc.type, size: doc.size }],
      targetId: 'MacStudio',
      sourceDevice: 'HarmonyOS',
    });

    expect(res).toEqual({ count: 1, targetHostName: 't2s' });
    const starts = sent.filter((s) => s.msg.type === 'file-upload-start');
    expect(starts).toHaveLength(2);
    expect((starts[1]!.msg.payload as Record<string, unknown>).fileName).toBe(FILE_HUB_MANIFEST_NAME);
  });
});
