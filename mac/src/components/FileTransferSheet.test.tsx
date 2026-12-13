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

async function setupTransfer(localContents = 'CD', size = entry.size) {
  type Frame = { type: string; payload: Record<string, unknown> };
  const frames: Frame[] = [];
  let listener: ((message: Frame) => void) | undefined;
  const localDir = await mkdtemp(join(tmpdir(), 'zterm-file-sheet-'));
  fixtureDirs.push(localDir);
  const localFile = join(localDir, fileName);
  await writeFile(localFile, localContents);
  const fileSystem = createMacLocalFileSystemService({ defaultDownloadDir: localDir });
  const saveFile = vi.fn(fileSystem.saveFile);
  Object.defineProperty(window, 'ztermMac', {
    configurable: true,
    value: { fileSystem: { ...fileSystem, getDownloadDir: async () => fileSystem.getDownloadDir(), saveFile } },
  });
  render(<FileTransferSheet
    open
    remoteCwd="/fixture-source"
    onClose={() => {}}
    sendJson={(frame) => { frames.push(frame as Frame); return true; }}
    onFileTransferMessage={(next) => {
      listener = next;
      return () => { listener = undefined; };
    }}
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
    entries: [{ ...entry, size }],
  });
  return { frames, receive, saveFile, localDir, localFile };
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'ztermMac');
  await Promise.all(fixtureDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

describe('Mac FileTransferSheet', () => {
  it('only settles the current upload once and preserves retry data after invalid receipts', async () => {
    const { frames, receive } = await setupTransfer();
    fireEvent.click(await within(screen.getByTestId('mac-file-local-pane')).findByText(fileName));
    fireEvent.click(screen.getByTestId('mac-file-upload-btn'));
    const row = within(await screen.findByTestId(/^mac-transfer-row-ful-/));
    const current = () => frames.filter(f => f.type === 'file-upload-end').at(-1)!.payload.requestId;
    const first = current();
    await receive('file-upload-complete', { requestId: first, bytes: 1, filePath: '/x' });
    expect(row.getByText(/中断/)).toBeTruthy();
    await receive('file-upload-complete', { requestId: first, bytes: 2, filePath: '/x' });
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    const second = current();
    expect(second).not.toBe(first);
    await receive('file-upload-error', { requestId: first, error: 'late' });
    expect(row.queryByText(/中断/)).toBeNull();
    await receive('file-upload-complete', { requestId: second, bytes: 2, filePath: '/x' });
    await receive('file-upload-error', { requestId: second, error: 'late' });
    expect(row.getByText('完成')).toBeTruthy();
  });

  it('restarts a partial legacy download without combining bytes from two attempts', async () => {
    const { frames, receive, saveFile, localDir, localFile } = await setupTransfer();
    fireEvent.click(within(screen.getByTestId('mac-file-remote-pane')).getByText(fileName));
    fireEvent.click(screen.getByTestId('mac-file-download-btn'));
    const requestId = frames.find((frame) => frame.type === 'file-download-request')?.payload.requestId;
    const row = within(screen.getByTestId(/^mac-transfer-row-fdl-/));
    await receive('file-download-chunk', { requestId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==' });
    await receive('file-download-complete', { requestId, fileName, totalBytes: 2 });
    expect(saveFile).not.toHaveBeenCalled();
    expect(await readFile(localFile, 'utf-8')).toBe('CD');
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ type: 'file-download-request', payload: { startChunkIndex: 0 } }));
    const resumedId = frames.at(-1)?.payload.requestId;
    expect(resumedId).not.toBe(requestId);
    await receive('file-download-complete', { requestId, fileName, totalBytes: 2 });
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 1, totalChunks: 2, dataBase64: 'Qg==' });
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==' });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2 });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2 });
    expect(saveFile).toHaveBeenCalledOnce();
    expect(saveFile).toHaveBeenCalledWith(localDir, fileName, 'QUI=');
    expect(await readFile(localFile, 'utf-8')).toBe('AB');
    expect(await row.findByText('完成')).toBeVisible();
  });

  it('resumes a verified prefix and refuses suffix data without its matching proof', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const { frames, receive, saveFile, localFile } = await setupTransfer();
    fireEvent.click(within(screen.getByTestId('mac-file-remote-pane')).getByText(fileName));
    fireEvent.click(screen.getByTestId('mac-file-download-btn'));
    const initial = frames.find((frame) => frame.type === 'file-download-request')!.payload;
    const emptyProof = createHash('sha256').digest('hex');
    expect(initial.prefixSha256).toBe(emptyProof);
    const { requestId } = initial;
    const row = within(screen.getByTestId(/^mac-transfer-row-fdl-/));
    await receive('file-download-chunk', { requestId, fileName, chunkIndex: 0, totalChunks: 2, dataBase64: 'QQ==', prefixSha256: emptyProof });
    fireEvent.click(row.getByRole('button', { name: /暂停/ }));
    fireEvent.click(row.getByRole('button', { name: /断点续传/ }));
    const prefixSha256 = createHash('sha256').update('A').digest('hex');
    await waitFor(() => expect(frames.at(-1)).toMatchObject({ payload: { startChunkIndex: 1, prefixSha256 } }));
    const resumedId = frames.at(-1)!.payload.requestId;
    await receive('file-download-chunk', { requestId: resumedId, fileName, chunkIndex: 1, totalChunks: 2, dataBase64: 'WQ==' });
    await receive('file-download-complete', { requestId: resumedId, fileName, totalBytes: 2, prefixSha256 });
    expect(saveFile).not.toHaveBeenCalled();
    expect(await readFile(localFile, 'utf8')).toBe('CD');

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
    fireEvent.click(within(screen.getByTestId('mac-file-remote-pane')).getByText(fileName));
    fireEvent.click(screen.getByTestId('mac-file-download-btn'));
    const { requestId, prefixSha256: empty } = frames.find((frame) => frame.type === 'file-download-request')!.payload;
    const chunk = (chunkIndex: number, dataBase64: string) => ({ fileName, chunkIndex, totalChunks: 3, dataBase64 });
    await receive('file-download-chunk', { requestId, ...chunk(0, 'QQ=='), prefixSha256: empty });
    await receive('file-download-chunk', { requestId, ...chunk(2, 'Wg=='), prefixSha256: empty });
    const row = within(screen.getByTestId(/^mac-transfer-row-fdl-/));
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
});
