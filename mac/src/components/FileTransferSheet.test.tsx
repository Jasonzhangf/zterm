// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMacLocalFileSystemService } from '../../electron/file-system.js';
import { FileTransferSheet } from './FileTransferSheet';

const fileName = 'sample.bin';
const entry = { name: fileName, type: 'file' as const, size: 2, modified: 0 };
const fixtureDirs: string[] = [];

async function setupTransfer(localContents = 'CD', size = entry.size, options?: { httpBaseUrl?: string; httpToken?: string }) {
  type Frame = { type: string; payload: Record<string, unknown> };
  const frames: Frame[] = [];
  let listener: ((message: Frame) => void) | undefined;
  const localDir = await mkdtemp(join(tmpdir(), 'zterm-file-sheet-'));
  fixtureDirs.push(localDir);
  const localFile = join(localDir, 'zterm', fileName);
  const fileSystem = createMacLocalFileSystemService({ defaultDownloadDir: localDir });
  const saveFile = vi.fn(fileSystem.saveFile);
  const openPath = vi.fn().mockResolvedValue({ ok: true });
  const revealPath = vi.fn().mockResolvedValue({ ok: true });
  const selectUploadEntries = vi.fn().mockResolvedValue({
    ok: true,
    entries: [{
      localPath: join(localDir, 'up.txt'),
      relativePath: 'sub/up.txt',
      fileName: 'up.txt',
      size: 2,
    }],
  });
  await writeFile(join(localDir, 'up.txt'), localContents);
  Object.defineProperty(window, 'ztermMac', {
    configurable: true,
    value: {
      fileSystem: {
        ...fileSystem,
        getDownloadDir: async () => fileSystem.getDownloadDir(),
        saveFile,
        selectUploadEntries,
      },
      fileHub: { openPath, revealPath },
    },
  });
  render(<FileTransferSheet
    open
    remoteCwd="/fixture-source"
    hubShareDir="/data/zterm-hub/share"
    hosts={[{
      id: 'coder2',
      name: 'coder2',
      relayDeviceId: 'coder2',
      bridgeHost: '10.0.0.2',
      bridgePort: 3333,
      sessionName: 'main',
      authType: 'password',
      tags: [],
      pinned: false,
      createdAt: 1,
    }]}
    activeHostId="coder2"
    onSelectHost={() => {}}
    onClose={() => {}}
    sendJson={(frame) => { frames.push(frame as Frame); return true; }}
    onFileTransferMessage={(next) => {
      listener = next;
      return () => { listener = undefined; };
    }}
    httpBaseUrl={options?.httpBaseUrl}
    httpToken={options?.httpToken}
  />);
  const receive = async (type: string, payload: Record<string, unknown>) => {
    await act(async () => {
      if (!listener) throw new Error('File transfer consumer is not subscribed');
      listener({ type, payload });
    });
  };
  await receive('file-list-response', {
    requestId: frames[0]?.payload.requestId,
    path: '/fixture-source',
    parentPath: '/',
    entries: [
      { ...entry, size },
      { name: 'docs', type: 'directory', size: 0, modified: 0 },
    ],
  });
  return { frames, receive, saveFile, openPath, revealPath, selectUploadEntries, localDir, localFile };
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'ztermMac');
  await Promise.all(fixtureDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

describe('Mac FileTransferSheet (Pure Remote File Browser)', () => {
  it('removes custom local file pane and supports hub shortcut, collision-free download toast, upload picker, and remote push-to-hub', async () => {
    const { frames, receive, saveFile, openPath, revealPath, selectUploadEntries, localDir } = await setupTransfer();

    // Local custom tree pane is removed
    expect(screen.queryByTestId('mac-file-local-pane')).toBeNull();

    // Hub dir shortcut navigates to configured share dir
    fireEvent.click(screen.getByTestId('mac-file-hub-dir-btn'));
    expect(frames.at(-1)).toMatchObject({ type: 'file-list-request', payload: { path: '/data/zterm-hub/share' } });

    // Upload picker supports folders and sends avoidOverwrite + relative subdir target
    fireEvent.click(screen.getByTestId('mac-file-upload-btn'));
    await waitFor(() => {
      expect(selectUploadEntries).toHaveBeenCalledOnce();
      const start = frames.find((f) => f.type === 'file-upload-start');
      expect(start?.payload).toMatchObject({
        targetDir: '/fixture-source/sub',
        fileName: 'up.txt',
        avoidOverwrite: true,
      });
    });

    // Push remote file directly to hub (zero local byte round-trip)
    fireEvent.click(screen.getByTestId(`mac-file-row-push-hub-${fileName}`));
    fireEvent.click(await screen.findByTestId('mac-file-push-hub-target-option-coder2'));
    expect(frames.at(-1)).toMatchObject({
      type: 'file-hub-push-remote-request',
      payload: {
        path: `/fixture-source/${fileName}`,
        targets: ['coder2'],
      },
    });
    await receive('file-hub-push-remote-response', {
      requestId: frames.at(-1)!.payload.requestId,
      ok: true,
      item: { fileName },
    });
    expect(screen.getByTestId('mac-file-toast').textContent).toContain(`已转存到中转站：${fileName}`);

    // Per-row download saves collision-free to ~/Downloads/zterm/ and displays non-blocking toast with Open & Finder Reveal
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(() => expect(frames.some((f) => f.type === 'file-download-request')).toBe(true));
    const dlReq = frames.find((f) => f.type === 'file-download-request')!.payload;
    await receive('file-download-chunk', { requestId: dlReq.requestId, fileName, chunkIndex: 0, totalChunks: 1, dataBase64: 'QUI=' });
    await receive('file-download-complete', { requestId: dlReq.requestId, fileName, totalBytes: 2 });

    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledWith(join(localDir, 'zterm'), fileName, 'QUI=', { avoidOverwrite: true });
      expect(screen.getByTestId('mac-file-toast-open-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('mac-file-toast-open-btn'));
    expect(openPath).toHaveBeenCalledWith(join(localDir, 'zterm', fileName));
    fireEvent.click(screen.getByTestId('mac-file-toast-reveal-btn'));
    expect(revealPath).toHaveBeenCalledWith(join(localDir, 'zterm', fileName));
  });

  it('supports recursive folder download preserving directory structure', async () => {
    const { frames, receive, localDir } = await setupTransfer();
    fireEvent.click(screen.getByTestId('mac-file-row-download-docs'));
    await waitFor(() => expect(frames.some((f) => f.type === 'file-list-request' && f.payload.path === '/fixture-source/docs')).toBe(true));
    const scanReq = frames.find((f) => f.type === 'file-list-request' && f.payload.path === '/fixture-source/docs');
    expect(scanReq).toBeTruthy();

    await receive('file-list-response', {
      requestId: scanReq!.payload.requestId,
      path: '/fixture-source/docs',
      parentPath: '/fixture-source',
      entries: [{ name: 'readme.txt', type: 'file', size: 2, modified: 0 }],
    });

    const dlReq = frames.find((f) => f.type === 'file-download-request' && f.payload.remotePath === '/fixture-source/docs/readme.txt');
    expect(dlReq).toBeTruthy();
    await receive('file-download-chunk', { requestId: dlReq!.payload.requestId, fileName: 'readme.txt', chunkIndex: 0, totalChunks: 1, dataBase64: 'T0s=' });
    await receive('file-download-complete', { requestId: dlReq!.payload.requestId, fileName: 'readme.txt', totalBytes: 2 });
    await waitFor(async () => expect(await readFile(join(localDir, 'zterm', 'docs', 'readme.txt'), 'utf8')).toBe('OK'));
  });

  it('restarts a partial legacy download without combining bytes from two attempts', async () => {
    const { frames, receive, saveFile, localDir, localFile } = await setupTransfer();
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(() => expect(frames.some((f) => f.type === 'file-download-request')).toBe(true));
    const requestId = frames.find((frame) => frame.type === 'file-download-request')?.payload.requestId;
    const row = within(screen.getByTestId(`mac-transfer-row-${requestId}`));
    await receive('file-download-chunk', { requestId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==' });
    await receive('file-download-complete', { requestId, fileName, totalBytes: 2 });
    expect(saveFile).not.toHaveBeenCalled();
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ type: 'file-download-request', payload: { startChunkIndex: 0 } }));
    const resumedId = frames.at(-1)?.payload.requestId;
    expect(resumedId).not.toBe(requestId);
    await receive('file-download-complete', { requestId, fileName, totalBytes: 2 });
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 1, totalChunks: 2, dataBase64: 'Qg==' });
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==' });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2 });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2 });
    expect(await row.findByText('完成')).toBeVisible();
    expect(saveFile).toHaveBeenCalledOnce();
    expect(saveFile).toHaveBeenCalledWith(join(localDir, 'zterm'), fileName, 'QUI=', { avoidOverwrite: true });
    expect(await readFile(localFile, 'utf-8')).toBe('AB');
  });

  it('resumes a verified prefix and refuses suffix data without its matching proof', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const { frames, receive, saveFile, localFile } = await setupTransfer();
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(() => expect(frames.some((f) => f.type === 'file-download-request')).toBe(true));
    const initial = frames.find((frame) => frame.type === 'file-download-request')!.payload;
    const emptyProof = createHash('sha256').digest('hex');
    expect(initial.prefixSha256).toBe(emptyProof);
    const { requestId } = initial;
    const row = within(screen.getByTestId(`mac-transfer-row-${requestId}`));
    await receive('file-download-chunk', { requestId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==', prefixSha256: emptyProof });
    fireEvent.click(row.getByRole('button', { name: /暂停/ }));
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    const prefixSha256 = createHash('sha256').update('A').digest('hex');
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ payload: { startChunkIndex: 1, prefixSha256 } }));
    const resumedId = frames.at(-1)!.payload.requestId;
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 1, totalChunks: 2, dataBase64: 'WQ==' });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2, prefixSha256 });
    expect(saveFile).not.toHaveBeenCalled();

    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ payload: { startChunkIndex: 0, prefixSha256: emptyProof } }));
    const restartedId = frames.at(-1)!.payload.requestId;
    await receive('file-download-chunk', { requestId: restartedId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'WA==', prefixSha256: emptyProof });
    await receive('file-download-chunk', { requestId: restartedId, fileName, chunkIndex: 1, totalChunks: 2, dataBase64: 'WQ==', prefixSha256: emptyProof });
    await receive('file-download-complete', { requestId: restartedId, fileName, totalBytes: 2, prefixSha256: emptyProof });
    expect(saveFile).toHaveBeenCalledOnce();
    await waitFor(async () => expect(await readFile(localFile, 'utf8')).toBe('XY'));
  });

  it('saves a verified resumed download after replacing buffered chunks beyond the first gap', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const { frames, receive, localFile } = await setupTransfer('prior', 3);
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(() => expect(frames.some((f) => f.type === 'file-download-request')).toBe(true));
    const { requestId, prefixSha256: empty } = frames.find((frame) => frame.type === 'file-download-request')!.payload;
    const chunk = (chunkIndex: number, dataBase64: string) => ({ fileName, chunkIndex, totalChunks: 3, dataBase64 });
    await receive('file-download-chunk', { requestId, ...chunk(0, 'QQ=='), prefixSha256: empty });
    await receive('file-download-chunk', { requestId, ...chunk(2, 'Wg=='), prefixSha256: empty });
    const row = within(screen.getByTestId(`mac-transfer-row-${requestId}`));
    fireEvent.click(row.getByRole('button', { name: /暂停/ }));
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    const proof = createHash('sha256').update('A').digest('hex');
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ payload: { startChunkIndex: 1, prefixSha256: proof } }));
    const id = frames.at(-1)!.payload.requestId;
    await receive('file-download-chunk', { requestId: id, ...chunk(1, 'Qg=='), prefixSha256: proof });
    await receive('file-download-chunk', { requestId: id, ...chunk(2, 'Qw=='), prefixSha256: proof });
    await receive('file-download-complete', { requestId: id, fileName, totalBytes: 3, prefixSha256: proof });
    await waitFor(async () => expect(await readFile(localFile, 'utf8')).toBe('ABC'));
  });

  it('downloads raw HTTP bytes directly into the local file without base64 wire frames', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([0x41, 0x42]), {
      status: 200,
      headers: { 'content-length': '2' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { frames, saveFile, localFile } = await setupTransfer('CD', 2, {
      httpBaseUrl: 'http://127.0.0.1:3333',
      httpToken: 'tok',
    });
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(async () => expect(await readFile(localFile, 'utf8')).toBe('AB'));
    expect(saveFile).not.toHaveBeenCalled();
    expect(frames.some((frame) => frame.type === 'file-download-request')).toBe(false);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe('/api/v1/files/download');
    expect(url.searchParams.get('path')).toBe(`/fixture-source/${fileName}`);
    expect(url.searchParams.get('token')).toBe('tok');
  });

  it('uploads raw HTTP chunks from local file reads without base64 wire frames', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      const requestId = parsed.searchParams.get('uploadId');
      const totalBytes = Number(parsed.searchParams.get('totalBytes'));
      return new Response(JSON.stringify({
        ok: true,
        uploadId: requestId,
        complete: parsed.searchParams.get('final') === '1',
        bytes: totalBytes,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { frames } = await setupTransfer('CD', 2, {
      httpBaseUrl: 'http://127.0.0.1:3333',
      httpToken: 'tok',
    });
    fireEvent.click(screen.getByTestId('mac-file-upload-btn'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('完成')).toBeVisible());
    expect(frames.some((frame) => frame.type === 'file-upload-start' || frame.type === 'file-upload-chunk')).toBe(false);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/api/v1/remote-transfer');
    expect(parsed.searchParams.get('mode')).toBe('upload-file');
    expect(parsed.searchParams.get('offset')).toBe('0');
    expect(parsed.searchParams.get('final')).toBe('1');
    expect(parsed.searchParams.get('targetDir')).toBe('/fixture-source/sub');
    expect(parsed.searchParams.get('avoidOverwrite')).toBe('1');
    expect(Array.from(init.body as Uint8Array)).toEqual([0x43, 0x44]);
  });

  it('falls back to the legacy WebSocket download when raw HTTP is unreachable', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('network down'); });
    vi.stubGlobal('fetch', fetchMock);
    const { frames } = await setupTransfer('CD', 2, {
      httpBaseUrl: 'http://127.0.0.1:3333',
    });
    fireEvent.click(screen.getByTestId(`mac-file-row-download-${fileName}`));
    await waitFor(() => expect(frames.some((frame) => frame.type === 'file-download-request')).toBe(true), { timeout: 4000 });
    expect(fetchMock).toHaveBeenCalled();
  });
});
