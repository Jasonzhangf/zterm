import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAC_FILE_SYSTEM_CHANNELS,
  createMacLocalFileSystemService,
  registerMacFileSystemIpcHandlers,
} from '../../electron/file-system.js';

let tmpDir = '';

beforeEach(async () => {
  tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zterm-mac-fs-'));
});

afterEach(async () => {
  if (tmpDir) {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

describe('Mac local file-system adapter', () => {
  it('lists local filesystem facts without hiding provider errors as empty directories', async () => {
    await fs.promises.mkdir(path.join(tmpDir, 'src'));
    await fs.promises.writeFile(path.join(tmpDir, 'README.md'), 'hello');

    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const listed = await service.readdir(tmpDir);
    const missing = await service.readdir(path.join(tmpDir, 'missing'));

    expect(listed.ok).toBe(true);
    expect(listed.entries.map((entry) => ({
      name: entry.name,
      type: entry.type,
      hasPath: entry.path.startsWith(tmpDir),
    }))).toEqual(expect.arrayContaining([
      { name: 'src', type: 'directory', hasPath: true },
      { name: 'README.md', type: 'file', hasPath: true },
    ]));
    expect(listed.entries.find((entry) => entry.name === 'README.md')?.size).toBe(5);
    expect(missing.ok).toBe(false);
    expect(missing.entries).toEqual([]);
    expect(missing.error).toContain('ENOENT');
  });

  it('reads, writes, and creates directories as IO-only operations', async () => {
    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const created = await service.mkdir(path.join(tmpDir, 'out'));
    const saved = await service.saveFile(path.join(tmpDir, 'out'), 'note.txt', Buffer.from('saved text').toString('base64'));
    const read = await service.readFile(path.join(tmpDir, 'out', 'note.txt'));

    expect(created).toEqual({ ok: true });
    expect(saved.ok).toBe(true);
    expect(saved.path).toBe(path.join(tmpDir, 'out', 'note.txt'));
    expect(Buffer.from(read.dataBase64, 'base64').toString('utf8')).toBe('saved text');
  });

  it('reads source files in raw chunks and writes downloaded bytes without base64', async () => {
    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const sourcePath = path.join(tmpDir, 'source.bin');
    await fs.promises.writeFile(sourcePath, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));

    const stat = await service.statFile(sourcePath);
    expect(stat).toEqual({ ok: true, size: 8 });
    const missingStat = await service.statFile(path.join(tmpDir, 'missing.bin'));
    expect(missingStat.ok).toBe(false);
    expect(missingStat.size).toBe(0);
    expect(missingStat.error).toContain('ENOENT');

    const first = await service.readFileChunk(sourcePath, 0, 3);
    const second = await service.readFileChunk(sourcePath, 3, 10);
    expect(first.ok).toBe(true);
    expect(first.bytesRead).toBe(3);
    expect(first.eof).toBe(false);
    expect(Array.from(new Uint8Array(first.data))).toEqual([0, 1, 2]);
    expect(second.bytesRead).toBe(5);
    expect(second.eof).toBe(true);
    expect(Array.from(new Uint8Array(second.data))).toEqual([3, 4, 5, 6, 7]);

    const outputDir = path.join(tmpDir, 'out');
    const opened = await service.openWriteFile(outputDir, 'download.bin');
    expect(opened.ok).toBe(true);
    expect(opened.streamId).toBeTruthy();
    const appended = await service.appendWriteFile(opened.streamId!, new Uint8Array([9, 8, 7]).buffer);
    expect(appended).toEqual({ ok: true, bytesWritten: 3, size: 3 });
    const closed = await service.closeWriteFile(opened.streamId!);
    expect(closed).toEqual({ ok: true, path: path.join(outputDir, 'download.bin'), size: 3 });
    expect(Array.from(await fs.promises.readFile(path.join(outputDir, 'download.bin')))).toEqual([9, 8, 7]);

    const reopened = await service.openWriteFile(outputDir, 'download.bin', { append: true });
    expect(reopened.ok).toBe(true);
    await service.appendWriteFile(reopened.streamId!, new Uint8Array([6]).buffer);
    await service.closeWriteFile(reopened.streamId!);
    expect(Array.from(await fs.promises.readFile(path.join(outputDir, 'download.bin')))).toEqual([9, 8, 7, 6]);

    const aborted = await service.openWriteFile(outputDir, 'partial.bin');
    await service.appendWriteFile(aborted.streamId!, new Uint8Array([1]).buffer);
    await service.abortWriteFile(aborted.streamId!);
    await expect(fs.promises.stat(path.join(outputDir, 'partial.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects path traversal file names on chunked write streams', async () => {
    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const opened = await service.openWriteFile(tmpDir, '../escape.bin');
    expect(opened.ok).toBe(false);
    expect(opened.error).toContain('Invalid file name');
  });

  it('rejects path traversal file names on save', async () => {
    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const result = await service.saveFile(tmpDir, '../escape.txt', Buffer.from('bad').toString('base64'));

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Invalid file name');
  });

  it('registers IPC handlers including explicit directory selection', async () => {
    const handlers = new Map<string, (...args: any[]) => unknown>();
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    };
    const showOpenDialog = vi.fn().mockResolvedValue({ canceled: false, filePaths: [tmpDir] });

    registerMacFileSystemIpcHandlers(ipcMain as any, {
      service: createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') }),
      showOpenDialog,
    });

    expect(ipcMain.handle).toHaveBeenCalledWith(MAC_FILE_SYSTEM_CHANNELS.readdir, expect.any(Function));
    expect(ipcMain.handle).toHaveBeenCalledWith(MAC_FILE_SYSTEM_CHANNELS.selectDirectory, expect.any(Function));

    const selected = await handlers.get(MAC_FILE_SYSTEM_CHANNELS.selectDirectory)?.({});
    const downloadDir = await handlers.get(MAC_FILE_SYSTEM_CHANNELS.getDownloadDir)?.({});

    expect(selected).toEqual({ ok: true, path: tmpDir });
    expect(downloadDir).toBe(path.join(tmpDir, 'downloads'));
  });

  it('saves files collision-free when avoidOverwrite is true', async () => {
    const service = createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') });
    const first = await service.saveFile(tmpDir, 'report.pdf', Buffer.from('v1').toString('base64'), { avoidOverwrite: true });
    const second = await service.saveFile(tmpDir, 'report.pdf', Buffer.from('v2').toString('base64'), { avoidOverwrite: true });
    const third = await service.saveFile(tmpDir, 'report.pdf', Buffer.from('v3').toString('base64'), { avoidOverwrite: true });

    expect(first.path).toBe(path.join(tmpDir, 'report.pdf'));
    expect(second.path).toBe(path.join(tmpDir, 'report (2).pdf'));
    expect(third.path).toBe(path.join(tmpDir, 'report (3).pdf'));
    expect(await fs.promises.readFile(first.path!, 'utf8')).toBe('v1');
    expect(await fs.promises.readFile(second.path!, 'utf8')).toBe('v2');
    expect(await fs.promises.readFile(third.path!, 'utf8')).toBe('v3');

    const stream1 = await service.openWriteFile(tmpDir, 'report.pdf', { avoidOverwrite: true });
    expect(stream1.ok).toBe(true);
    expect(stream1.path).toBe(path.join(tmpDir, 'report (4).pdf'));
    await service.appendWriteFile(stream1.streamId!, Buffer.from('v4'));
    await service.closeWriteFile(stream1.streamId!);
    expect(await fs.promises.readFile(stream1.path!, 'utf8')).toBe('v4');
    expect(await fs.promises.readFile(first.path!, 'utf8')).toBe('v1');
  });

  it('selects and recursively enumerates files and directories for upload', async () => {
    const nestedDir = path.join(tmpDir, 'assets', 'icons');
    await fs.promises.mkdir(nestedDir, { recursive: true });
    await fs.promises.writeFile(path.join(tmpDir, 'assets', 'index.txt'), 'root');
    await fs.promises.writeFile(path.join(nestedDir, 'logo.png'), 'pngdata');
    const singleFile = path.join(tmpDir, 'standalone.md');
    await fs.promises.writeFile(singleFile, 'hi');

    const handlers = new Map<string, (...args: any[]) => unknown>();
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    };
    const showOpenDialog = vi.fn().mockResolvedValue({
      canceled: false,
      filePaths: [path.join(tmpDir, 'assets'), singleFile],
    });

    registerMacFileSystemIpcHandlers(ipcMain as any, {
      service: createMacLocalFileSystemService({ defaultDownloadDir: path.join(tmpDir, 'downloads') }),
      showOpenDialog,
    });

    const selected = await handlers.get(MAC_FILE_SYSTEM_CHANNELS.selectUploadEntries)?.({}) as {
      ok: boolean;
      entries: Array<{ relativePath: string; fileName: string; size: number }>;
    };

    expect(showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    }));
    expect(selected.ok).toBe(true);
    expect(selected.entries.map((e) => ({ relativePath: e.relativePath, fileName: e.fileName, size: e.size }))).toEqual(
      expect.arrayContaining([
        { relativePath: 'assets/index.txt', fileName: 'index.txt', size: 4 },
        { relativePath: 'assets/icons/logo.png', fileName: 'logo.png', size: 7 },
        { relativePath: 'standalone.md', fileName: 'standalone.md', size: 2 },
      ]),
    );
  });
});
