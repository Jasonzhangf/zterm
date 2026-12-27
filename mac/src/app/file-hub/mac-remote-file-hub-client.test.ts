// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Host } from '@zterm/shared';
import type { MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';
import {
  downloadHubFileToLocalWithFallback,
  downloadRemoteHubFileToLocal,
  listRemoteHubFiles,
  refreshHubFilesWithFallback,
  removeRemoteHubItem,
  resolveMacStorageHost,
  uint8ToBase64Chunked,
  uploadHubFileWithFallback,
  uploadLocalFileToRemoteHub,
} from './mac-remote-file-hub-client';

function makeHost(overrides: Partial<Host> = {}): Host {
  return {
    id: 'host-t2s',
    name: 'T2S',
    bridgeHost: '192.168.0.13',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'token',
    authToken: 'tok',
    createdAt: 1,
    ...overrides,
  } as Host;
}

function createFakeRuntimeRegistry(handlers: {
  onSend: (msg: Record<string, unknown>, emit: (reply: Record<string, unknown>) => void) => boolean;
}): { registry: MacRuntimeRegistry; emit: (reply: Record<string, unknown>) => void } {
  const listeners = new Set<(msg: unknown) => void>();
  const emit = (reply: Record<string, unknown>) => {
    for (const listener of listeners) {
      listener(reply);
    }
  };
  const fakeRuntime = {
    getState: () => ({ connection: { status: 'connected' } }),
    sendRawJson: (msg: unknown) => handlers.onSend(msg as Record<string, unknown>, emit),
    onFileTransferMessage: (cb: (msg: unknown) => void) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  };
  const registry = {
    ensureRuntime: vi.fn(() => fakeRuntime),
    subscribeRuntime: vi.fn(() => () => {}),
  } as unknown as MacRuntimeRegistry;
  return { registry, emit };
}

describe('mac-remote-file-hub-client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline in test')));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('resolves storage host by selectedStorageId, isStorageDevice, and T2S fallback', () => {
    const t2s = makeHost({ id: 't2s-host', name: 'T2S NAS', bridgeHost: '192.168.0.13' });
    const other = makeHost({
      id: 'z4',
      name: 'Z4Pro',
      bridgeHost: '192.168.0.20',
      isStorageDevice: true,
      storageProfile: {
        storageKind: 'nas',
        defaultRootPath: '/mnt/z4/zterm-hub',
        shareDirName: 'share',
      },
    });
    expect(resolveMacStorageHost([t2s, other], 'z4', null)?.id).toBe('z4');
    expect(resolveMacStorageHost([t2s, other], null, null)?.id).toBe('z4');
    expect(resolveMacStorageHost([t2s], null, null)?.id).toBe('t2s-host');
  });

  it('lists and merges hub manifest with share directory entries', async () => {
    const manifestJson = JSON.stringify({
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-23T00:00:00.000Z',
      items: [
        {
          itemId: 'hub-1',
          fileName: 'report.pdf',
          bytes: 1234,
          sha256: '',
          sourceDevice: 'HarmonyOS',
          targetDevices: ['*'],
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          hubRelPath: 'share/report.pdf',
          createdAt: '2026-12-23T00:00:00.000Z',
        },
      ],
    });
    const manifestB64 = uint8ToBase64Chunked(new TextEncoder().encode(manifestJson));
    const { registry } = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          queueMicrotask(() => {
            emit({ type: 'file-download-chunk', payload: { requestId, chunkIndex: 0, dataBase64: manifestB64 } });
            emit({ type: 'file-download-complete', payload: { requestId } });
          });
          return true;
        }
        if (msg.type === 'file-list-request') {
          queueMicrotask(() => {
            emit({
              type: 'file-list-response',
              payload: {
                requestId,
                entries: [
                  { name: 'report.pdf', type: 'file', size: 1234, modified: 1000 },
                  { name: 'notes.txt', type: 'file', size: 55, modified: 2000 },
                ],
              },
            });
          });
          return true;
        }
        return false;
      },
    });

    const res = await listRemoteHubFiles(registry, makeHost(), '/data/zterm-hub', 'share');
    expect(res.ok).toBe(true);
    expect(res.items.map((i) => i.fileName)).toEqual(expect.arrayContaining(['report.pdf', 'notes.txt']));
  });

  it('downloads a remote hub file to local Downloads/zterm via fs bridge', async () => {
    const content = new TextEncoder().encode('hello-hub-download');
    const contentB64 = uint8ToBase64Chunked(content);
    const { registry } = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          expect(payload.remotePath).toBe('/data/zterm-hub/share/hello.txt');
          queueMicrotask(() => {
            emit({ type: 'file-download-chunk', payload: { requestId, chunkIndex: 0, dataBase64: contentB64 } });
            emit({ type: 'file-download-complete', payload: { requestId } });
          });
          return true;
        }
        return false;
      },
    });
    const fsApi = {
      getDownloadDir: vi.fn().mockResolvedValue('/Users/jason/Downloads'),
      mkdir: vi.fn().mockResolvedValue({ ok: true }),
      saveFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/hello.txt' }),
      readFile: vi.fn(),
    };
    const res = await downloadRemoteHubFileToLocal(
      registry,
      makeHost(),
      '/data/zterm-hub',
      { fileName: 'hello.txt', hubRelPath: 'share/hello.txt' },
      fsApi,
    );
    expect(res).toEqual({ ok: true, localPath: '/Users/jason/Downloads/zterm/hello.txt' });
    expect(fsApi.mkdir).toHaveBeenCalledWith('/Users/jason/Downloads/zterm');
    expect(fsApi.saveFile).toHaveBeenCalledWith('/Users/jason/Downloads/zterm', 'hello.txt', contentB64, { avoidOverwrite: true });
  });

  it('uploads a file and updates manifest, then removes it from manifest', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline in test')));
    let savedManifest = '';
    const uploadedPaths: string[] = [];
    const { registry } = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          queueMicrotask(() => {
            if (savedManifest) {
              emit({
                type: 'file-download-chunk',
                payload: {
                  requestId,
                  chunkIndex: 0,
                  dataBase64: uint8ToBase64Chunked(new TextEncoder().encode(savedManifest)),
                },
              });
              emit({ type: 'file-download-complete', payload: { requestId } });
            } else {
              emit({ type: 'file-download-error', payload: { requestId, error: 'not found' } });
            }
          });
          return true;
        }
        if (msg.type === 'file-upload-start') {
          uploadedPaths.push(`${payload.targetDir}/${payload.fileName}`);
          return true;
        }
        if (msg.type === 'file-upload-chunk') {
          if (uploadedPaths.at(-1)?.endsWith('hub-manifest.json')) {
            savedManifest = new TextDecoder().decode(Uint8Array.from(atob(String(payload.dataBase64)), (c) => c.charCodeAt(0)));
          }
          return true;
        }
        if (msg.type === 'file-upload-end') {
          queueMicrotask(() => {
            emit({ type: 'file-upload-complete', payload: { requestId, filePath: uploadedPaths.at(-1) } });
          });
          return true;
        }
        return false;
      },
    });

    const b64 = uint8ToBase64Chunked(new TextEncoder().encode('upload-body'));
    const upRes = await uploadLocalFileToRemoteHub(
      registry,
      makeHost(),
      '/data/zterm-hub',
      'share',
      { fileName: 'demo.txt', bytesBase64: b64, size: 11 },
      'MacBookPro',
    );
    expect(upRes.ok).toBe(true);
    expect(upRes.item?.fileName).toBe('demo.txt');
    expect(uploadedPaths).toContain('/data/zterm-hub/share/demo.txt');
    expect(uploadedPaths).toContain('/data/zterm-hub/hub-manifest.json');
    expect(JSON.parse(savedManifest).items).toHaveLength(1);

    const rmRes = await removeRemoteHubItem(registry, makeHost(), '/data/zterm-hub', upRes.item!.itemId);
    expect(rmRes.ok).toBe(true);
    expect(JSON.parse(savedManifest).items).toHaveLength(0);
  });

  it('falls back from failed CLI bridge to remote storage host for refresh, upload, and download', async () => {
    const manifestB64 = uint8ToBase64Chunked(new TextEncoder().encode(JSON.stringify({
      schemaVersion: 'zterm-file-hub/v1',
      updatedAt: '2026-12-23T00:00:00.000Z',
      items: [],
    })));
    const fileB64 = uint8ToBase64Chunked(new TextEncoder().encode('file-bytes'));
    const { registry } = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          const isManifest = String(payload.remotePath).endsWith('hub-manifest.json');
          queueMicrotask(() => {
            emit({ type: 'file-download-chunk', payload: { requestId, chunkIndex: 0, dataBase64: isManifest ? manifestB64 : fileB64 } });
            emit({ type: 'file-download-complete', payload: { requestId } });
          });
          return true;
        }
        if (msg.type === 'file-list-request') {
          queueMicrotask(() => {
            emit({
              type: 'file-list-response',
              payload: { requestId, entries: [{ name: 'a.txt', type: 'file', size: 10, modified: 100 }] },
            });
          });
          return true;
        }
        if (msg.type === 'file-upload-start' || msg.type === 'file-upload-chunk') {
          return true;
        }
        if (msg.type === 'file-upload-end') {
          queueMicrotask(() => emit({ type: 'file-upload-complete', payload: { requestId } }));
          return true;
        }
        return false;
      },
    });
    const enoent = { ok: false, error: 'spawn zterm ENOENT' };
    const cliBridge = {
      list: vi.fn().mockResolvedValue(enoent),
      put: vi.fn().mockResolvedValue(enoent),
      get: vi.fn().mockResolvedValue(enoent),
    };
    const fsApi = {
      getDownloadDir: vi.fn().mockResolvedValue('/Users/jason/Downloads'),
      mkdir: vi.fn().mockResolvedValue({ ok: true }),
      saveFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/a.txt' }),
      readFile: vi.fn().mockResolvedValue({ ok: true, dataBase64: fileB64, size: 10 }),
    };
    const hosts = [makeHost()];
    const hubConfig = {
      schemaVersion: 1 as const,
      shareDirName: 'share',
      registeredStorageDevices: [],
      updatedAt: '2026-12-23T00:00:00.000Z',
    };

    const listOut = await refreshHubFilesWithFallback({
      fileHubApi: cliBridge,
      runtimeRegistry: registry,
      hosts,
      hubConfig,
      activeStorage: null,
    });
    expect(listOut.ok).toBe(true);
    expect(listOut.source).toBe('remote');
    expect(listOut.items.map((i) => i.fileName)).toContain('a.txt');

    const upOut = await uploadHubFileWithFallback({
      fileHubApi: cliBridge,
      fsApi,
      runtimeRegistry: registry,
      hosts,
      hubConfig,
      activeStorage: null,
      filePath: '/tmp/a.txt',
    });
    expect(upOut).toEqual({ ok: true, fileName: 'a.txt' });

    const dlOut = await downloadHubFileToLocalWithFallback({
      fileHubApi: cliBridge,
      fsApi,
      runtimeRegistry: registry,
      hosts,
      hubConfig,
      activeStorage: null,
      item: listOut.items[0]!,
    });
    expect(dlOut).toEqual({ ok: true, localPath: '/Users/jason/Downloads/zterm/a.txt' });
  });

  it('streams remote hub downloads directly to local file over raw HTTP without base64', async () => {
    const content = new TextEncoder().encode('hello-http-hub-download');
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/api/v1/files/download');
      expect(parsed.searchParams.get('path')).toBe('/data/zterm-hub/share/hello.txt');
      expect(parsed.searchParams.get('token')).toBe('tok');
      expect(init?.method).toBe('GET');
      const chunks = [content.slice(0, 8), content.slice(8)];
      let index = 0;
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-length' ? String(content.length) : null),
        },
        body: {
          getReader: () => ({
            read: async () => (index < chunks.length
              ? { done: false, value: chunks[index++] }
              : { done: true, value: undefined }),
            releaseLock: () => undefined,
          }),
        },
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const { registry } = createFakeRuntimeRegistry({ onSend: () => false });
    const appended: Uint8Array[] = [];
    const fsApi = {
      getDownloadDir: vi.fn().mockResolvedValue('/Users/jason/Downloads'),
      mkdir: vi.fn().mockResolvedValue({ ok: true }),
      saveFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/hello.txt' }),
      readFile: vi.fn(),
      openWriteFile: vi.fn().mockResolvedValue({ ok: true, streamId: 'stream-1', path: '/Users/jason/Downloads/zterm/hello.txt' }),
      appendWriteFile: vi.fn(async (_streamId: string, chunk: Uint8Array) => {
        appended.push(chunk.slice());
        return { ok: true, bytesWritten: chunk.byteLength };
      }),
      closeWriteFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/hello.txt' }),
      abortWriteFile: vi.fn().mockResolvedValue({ ok: true }),
    };
    const res = await downloadRemoteHubFileToLocal(
      registry,
      makeHost(),
      '/data/zterm-hub',
      { fileName: 'hello.txt', hubRelPath: 'share/hello.txt' },
      fsApi,
    );
    expect(res).toEqual({ ok: true, localPath: '/Users/jason/Downloads/zterm/hello.txt' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fsApi.openWriteFile).toHaveBeenCalledWith('/Users/jason/Downloads/zterm', 'hello.txt', { avoidOverwrite: true });
    const total = appended.reduce((sum, part) => sum + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of appended) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    expect(Array.from(merged)).toEqual(Array.from(content));
    expect(fsApi.closeWriteFile).toHaveBeenCalledWith('stream-1');
    expect(fsApi.abortWriteFile).not.toHaveBeenCalled();
    expect(fsApi.saveFile).not.toHaveBeenCalled();
  });


  it('aborts a partial HTTP download and falls back to WebSocket chunks when HTTP fails', async () => {
    const content = new TextEncoder().encode('fallback-content');
    const contentB64 = uint8ToBase64Chunked(content);
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { registry } = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          queueMicrotask(() => {
            emit({ type: 'file-download-chunk', payload: { requestId, chunkIndex: 0, dataBase64: contentB64 } });
            emit({ type: 'file-download-complete', payload: { requestId } });
          });
          return true;
        }
        return false;
      },
    });
    const fsApi = {
      getDownloadDir: vi.fn().mockResolvedValue('/Users/jason/Downloads'),
      mkdir: vi.fn().mockResolvedValue({ ok: true }),
      saveFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/hello.txt' }),
      readFile: vi.fn(),
      openWriteFile: vi.fn().mockResolvedValue({ ok: true, streamId: 'stream-failed', path: '/Users/jason/Downloads/zterm/hello.txt' }),
      appendWriteFile: vi.fn().mockResolvedValue({ ok: true, bytesWritten: 0 }),
      closeWriteFile: vi.fn().mockResolvedValue({ ok: true, path: '/Users/jason/Downloads/zterm/hello.txt' }),
      abortWriteFile: vi.fn().mockResolvedValue({ ok: true }),
    };
    const res = await downloadRemoteHubFileToLocal(
      registry,
      makeHost(),
      '/data/zterm-hub',
      { fileName: 'hello.txt', hubRelPath: 'share/hello.txt' },
      fsApi,
    );
    expect(res).toEqual({ ok: true, localPath: '/Users/jason/Downloads/zterm/hello.txt' });
    expect(fsApi.abortWriteFile).toHaveBeenCalledWith('stream-failed');
    expect(fsApi.closeWriteFile).not.toHaveBeenCalled();
    expect(fsApi.saveFile).toHaveBeenCalledWith('/Users/jason/Downloads/zterm', 'hello.txt', contentB64, { avoidOverwrite: true });
  });

  it('streams local file hub uploads over raw HTTP from chunked fs reads without base64', async () => {
    const content = new TextEncoder().encode('upload-http-hub-body');
    const postedBodies: Uint8Array[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/api/v1/remote-transfer');
      expect(parsed.searchParams.get('mode')).toBe('upload-file');
      expect(parsed.searchParams.get('name')).toBe('demo.bin');
      expect(parsed.searchParams.get('targetDir')?.endsWith('/share')).toBe(true);
      expect(parsed.searchParams.get('token')).toBe('tok');
      const uploadId = parsed.searchParams.get('uploadId');
      postedBodies.push(new Uint8Array(init?.body as Uint8Array));
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, complete: true, uploadId, bytes: content.length }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    let savedManifest = '';
    const captured = createFakeRuntimeRegistry({
      onSend: (msg, emit) => {
        const payload = msg.payload as Record<string, unknown>;
        const requestId = String(payload.requestId ?? '');
        if (msg.type === 'file-download-request') {
          queueMicrotask(() => emit({ type: 'file-download-error', payload: { requestId, error: 'not found' } }));
          return true;
        }
        if (msg.type === 'file-upload-start') return true;
        if (msg.type === 'file-upload-chunk') {
          if (String(payload.dataBase64 ?? '').length > 0) {
            savedManifest += new TextDecoder().decode(
              Uint8Array.from(atob(String(payload.dataBase64)), (c) => c.charCodeAt(0)),
            );
          }
          return true;
        }
        if (msg.type === 'file-upload-end') {
          queueMicrotask(() => emit({ type: 'file-upload-complete', payload: { requestId } }));
          return true;
        }
        return false;
      },
    });
    const readFileChunk = vi.fn(async (_path: string, offset: number, length: number) => {
      const part = content.slice(offset, offset + length);
      return {
        ok: true,
        data: part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
        bytesRead: part.byteLength,
        eof: offset + part.byteLength >= content.length,
      };
    });
    const fsApi = {
      getDownloadDir: vi.fn(),
      mkdir: vi.fn(),
      saveFile: vi.fn(),
      readFile: vi.fn(() => {
        throw new Error('legacy whole-file readFile must not be used');
      }),
      statFile: vi.fn().mockResolvedValue({ ok: true, size: content.length }),
      readFileChunk,
    };
    const hubConfig = {
      schemaVersion: 1 as const,
      shareDirName: 'share',
      registeredStorageDevices: [],
      updatedAt: '2026-12-23T00:00:00.000Z',
    };
    const out = await uploadHubFileWithFallback({
      runtimeRegistry: captured.registry,
      fsApi,
      hosts: [makeHost()],
      hubConfig,
      activeStorage: null,
      filePath: '/tmp/demo.bin',
    });
    expect(out).toEqual({ ok: true, fileName: 'demo.bin' });
    expect(readFileChunk).toHaveBeenCalled();
    expect(fsApi.readFile).not.toHaveBeenCalled();
    const postedTotal = postedBodies.reduce((sum, part) => sum + part.byteLength, 0);
    const posted = new Uint8Array(postedTotal);
    let offset = 0;
    for (const part of postedBodies) {
      posted.set(part, offset);
      offset += part.byteLength;
    }
    expect(Array.from(posted)).toEqual(Array.from(content));
    expect(JSON.parse(savedManifest).items[0].fileName).toBe('demo.bin');
  });

});
