import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain, OpenDialogOptions, OpenDialogReturnValue } from 'electron';

export const MAC_FILE_SYSTEM_CHANNELS = {
  readdir: 'zterm:fs:readdir',
  saveFile: 'zterm:fs:save-file',
  readFile: 'zterm:fs:read-file',
  readFileChunk: 'zterm:fs:read-file-chunk',
  statFile: 'zterm:fs:stat-file',
  openWriteFile: 'zterm:fs:open-write-file',
  appendWriteFile: 'zterm:fs:append-write-file',
  closeWriteFile: 'zterm:fs:close-write-file',
  abortWriteFile: 'zterm:fs:abort-write-file',
  mkdir: 'zterm:fs:mkdir',
  getDownloadDir: 'zterm:fs:get-download-dir',
  selectDirectory: 'zterm:fs:select-directory',
} as const;

export interface MacLocalFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
  modifiedMs: number;
  path: string;
}

export interface MacLocalDirectoryReadResult {
  ok: boolean;
  path: string;
  entries: MacLocalFileEntry[];
  error?: string;
}

export interface MacLocalFileReadResult {
  ok: boolean;
  dataBase64: string;
  size: number;
  error?: string;
}

export interface MacLocalFileSaveResult {
  ok: boolean;
  path?: string;
  error?: string;
}

export interface MacLocalFileStatResult {
  ok: boolean;
  size: number;
  error?: string;
}

export interface MacLocalFileReadChunkResult {
  ok: boolean;
  data: ArrayBuffer;
  bytesRead: number;
  eof: boolean;
  error?: string;
}

export interface MacLocalFileWriteOpenResult {
  ok: boolean;
  streamId?: string;
  path?: string;
  error?: string;
}

export interface MacLocalFileWriteCloseResult {
  ok: boolean;
  path?: string;
  size?: number;
  error?: string;
}

export interface MacLocalFileWriteAppendResult {
  ok: boolean;
  bytesWritten?: number;
  size?: number;
  error?: string;
}

export interface MacLocalDirectorySelectResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

export interface MacLocalFileSystemService {
  readdir: (dirPath: string) => Promise<MacLocalDirectoryReadResult>;
  saveFile: (dirPath: string, fileName: string, dataBase64: string) => Promise<MacLocalFileSaveResult>;
  readFile: (filePath: string) => Promise<MacLocalFileReadResult>;
  readFileChunk: (filePath: string, offset: number, length: number) => Promise<MacLocalFileReadChunkResult>;
  statFile: (filePath: string) => Promise<MacLocalFileStatResult>;
  openWriteFile: (dirPath: string, fileName: string, options?: { append?: boolean }) => Promise<MacLocalFileWriteOpenResult>;
  appendWriteFile: (streamId: string, data: ArrayBuffer | ArrayBufferView) => Promise<MacLocalFileWriteAppendResult>;
  closeWriteFile: (streamId: string) => Promise<MacLocalFileWriteCloseResult>;
  abortWriteFile: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
  mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  getDownloadDir: () => string;
}

interface MacFileSystemServiceOptions {
  defaultDownloadDir?: string;
}

type ShowOpenDialog = (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;

function errorToMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validatePathInput(value: string, label: string): string {
const trimmed = value.trim();
if ((!trimmed)) throw new Error(`${label} is required`);
return path.resolve(trimmed);
}

function validateFileName(fileName: string): string {
const trimmed = fileName.trim();
if ((!trimmed || trimmed.includes('/') || trimmed.includes('\\'))) throw new Error(`Invalid file name: ${fileName}`);
return trimmed;
}

export function resolveDefaultMacDownloadDir() {
  const downloads = path.join(os.homedir(), 'Downloads');
  try {
    if ((fs.existsSync(downloads))) { return downloads; }
  } catch {
    // ignore
  }
  return os.homedir();
}

export function createMacLocalFileSystemService(
  options: MacFileSystemServiceOptions = {},
): MacLocalFileSystemService {
  const defaultDownloadDir = options.defaultDownloadDir ?? resolveDefaultMacDownloadDir();
  const writeStreams = new Map<string, { handle: Awaited<ReturnType<typeof fs.promises.open>>; filePath: string; size: number }>();

  const appendChunk = async (
    streamId: string,
    data: ArrayBuffer | ArrayBufferView,
  ): Promise<MacLocalFileWriteAppendResult> => {
    const stream = writeStreams.get(streamId);
    if (!stream) {
      return { ok: false, error: 'Write stream not found' };
    }
    try {
      const chunk = ArrayBuffer.isView(data)
        ? Buffer.from(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
        : Buffer.from(new Uint8Array(data as ArrayBuffer));
      if (chunk.byteLength === 0) {
        return { ok: true, bytesWritten: 0, size: stream.size };
      }
      const result = await stream.handle.write(chunk, 0, chunk.byteLength, null);
      stream.size += result.bytesWritten;
      return { ok: true, bytesWritten: result.bytesWritten, size: stream.size };
    } catch (error) {
      return { ok: false, error: errorToMessage(error) };
    }
  };

  return {
    async readdir(dirPath: string): Promise<MacLocalDirectoryReadResult> {
      try {
        const resolvedPath = validatePathInput(dirPath, 'Directory path');
        const entries = await fs.promises.readdir(resolvedPath, { withFileTypes: true });
        const result: MacLocalFileEntry[] = [];
        for (const entry of entries) {
          const fullPath = path.join(resolvedPath, entry.name);
          const stat = await fs.promises.stat(fullPath);
          result.push({
            name: entry.name,
            type: entry.isDirectory() ? 'directory' : 'file',
            size: stat.size,
            modified: Math.floor(stat.mtimeMs / 1000),
            modifiedMs: stat.mtimeMs,
            path: fullPath,
          });
        }
        return { ok: true, path: resolvedPath, entries: result };
      } catch (error) {
        return { ok: false, path: dirPath, error: errorToMessage(error), entries: [] };
      }
    },

    async saveFile(dirPath: string, fileName: string, dataBase64: string): Promise<MacLocalFileSaveResult> {
      try {
        const resolvedDir = validatePathInput(dirPath, 'Directory path');
        const safeFileName = validateFileName(fileName);
        await fs.promises.mkdir(resolvedDir, { recursive: true });
        const filePath = path.join(resolvedDir, safeFileName);
        const buffer = Buffer.from(dataBase64, 'base64');
        await fs.promises.writeFile(filePath, buffer);
        return { ok: true, path: filePath };
      } catch (error) {
        return { ok: false, error: errorToMessage(error) };
      }
    },

    async readFile(filePath: string): Promise<MacLocalFileReadResult> {
      try {
        const resolvedPath = validatePathInput(filePath, 'File path');
        const buffer = await fs.promises.readFile(resolvedPath);
        return { ok: true, dataBase64: buffer.toString('base64'), size: buffer.length };
      } catch (error) {
        return { ok: false, error: errorToMessage(error), dataBase64: '', size: 0 };
      }
    },

    async readFileChunk(filePath: string, offset: number, length: number): Promise<MacLocalFileReadChunkResult> {
      try {
        const resolvedPath = validatePathInput(filePath, 'File path');
        const safeOffset = Math.max(0, Math.floor(offset));
        const safeLength = Math.min(16 * 1024 * 1024, Math.max(0, Math.floor(length)));
        if (!Number.isFinite(safeOffset) || !Number.isFinite(safeLength) || safeLength === 0) {
          return { ok: true, data: new ArrayBuffer(0), bytesRead: 0, eof: true };
        }
        const handle = await fs.promises.open(resolvedPath, 'r');
        try {
          const buffer = Buffer.allocUnsafe(safeLength);
          const result = await handle.read(buffer, 0, safeLength, safeOffset);
          const bytesRead = result.bytesRead;
          const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytesRead);
          const stat = await handle.stat();
          return {
            ok: true,
            data,
            bytesRead,
            eof: bytesRead < safeLength || safeOffset + bytesRead >= stat.size,
          };
        } finally {
          await handle.close();
        }
      } catch (error) {
        return { ok: false, data: new ArrayBuffer(0), bytesRead: 0, eof: true, error: errorToMessage(error) };
      }
    },

    async statFile(filePath: string): Promise<MacLocalFileStatResult> {
      try {
        const resolvedPath = validatePathInput(filePath, 'File path');
        const stat = await fs.promises.stat(resolvedPath);
        return { ok: true, size: stat.size };
      } catch (error) {
        return { ok: false, size: 0, error: errorToMessage(error) };
      }
    },

    async openWriteFile(dirPath: string, fileName: string, openOptions?: { append?: boolean }): Promise<MacLocalFileWriteOpenResult> {
      try {
        const resolvedDir = validatePathInput(dirPath, 'Directory path');
        const safeFileName = validateFileName(fileName);
        await fs.promises.mkdir(resolvedDir, { recursive: true });
        const filePath = path.join(resolvedDir, safeFileName);
        const handle = await fs.promises.open(filePath, openOptions?.append ? 'a' : 'w');
        const stat = await handle.stat();
        const streamId = randomUUID();
        writeStreams.set(streamId, { handle, filePath, size: stat.size });
        return { ok: true, streamId, path: filePath };
      } catch (error) {
        return { ok: false, error: errorToMessage(error) };
      }
    },

    appendWriteFile(streamId: string, data: ArrayBuffer | ArrayBufferView): Promise<MacLocalFileWriteAppendResult> {
      return appendChunk(streamId, data);
    },

    async closeWriteFile(streamId: string): Promise<MacLocalFileWriteCloseResult> {
      const stream = writeStreams.get(streamId);
      if (!stream) {
        return { ok: false, error: 'Write stream not found' };
      }
      writeStreams.delete(streamId);
      try {
        await stream.handle.close();
        return { ok: true, path: stream.filePath, size: stream.size };
      } catch (error) {
        return { ok: false, path: stream.filePath, size: stream.size, error: errorToMessage(error) };
      }
    },

    async abortWriteFile(streamId: string): Promise<{ ok: boolean; error?: string }> {
      const stream = writeStreams.get(streamId);
      if (!stream) {
        return { ok: true };
      }
      writeStreams.delete(streamId);
      try {
        await stream.handle.close();
        await fs.promises.unlink(stream.filePath).catch(() => undefined);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorToMessage(error) };
      }
    },

    async mkdir(dirPath: string): Promise<{ ok: boolean; error?: string }> {
      try {
        const resolvedPath = validatePathInput(dirPath, 'Directory path');
        await fs.promises.mkdir(resolvedPath, { recursive: true });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorToMessage(error) };
      }
    },

    getDownloadDir() {
      return defaultDownloadDir;
    },
  };
}

export function registerMacFileSystemIpcHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  options: {
    service?: MacLocalFileSystemService;
    showOpenDialog?: ShowOpenDialog;
  } = {},
) {
  const service = options.service ?? createMacLocalFileSystemService();

  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.readdir, (_event, payload: { dirPath: string }) =>
    service.readdir(payload.dirPath));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.saveFile, (_event, payload: { dirPath: string; fileName: string; dataBase64: string }) =>
    service.saveFile(payload.dirPath, payload.fileName, payload.dataBase64));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.readFile, (_event, payload: { filePath: string }) =>
    service.readFile(payload.filePath));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.readFileChunk, (_event, payload: { filePath: string; offset: number; length: number }) =>
    service.readFileChunk(payload.filePath, payload.offset, payload.length));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.statFile, (_event, payload: { filePath: string }) =>
    service.statFile(payload.filePath));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.openWriteFile, (_event, payload: { dirPath: string; fileName: string; append?: boolean }) =>
    service.openWriteFile(payload.dirPath, payload.fileName, { append: payload.append }));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.appendWriteFile, (_event, payload: { streamId: string; data: ArrayBuffer | ArrayBufferView }) =>
    service.appendWriteFile(payload.streamId, payload.data));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.closeWriteFile, (_event, payload: { streamId: string }) =>
    service.closeWriteFile(payload.streamId));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.abortWriteFile, (_event, payload: { streamId: string }) =>
    service.abortWriteFile(payload.streamId));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.mkdir, (_event, payload: { dirPath: string }) =>
    service.mkdir(payload.dirPath));
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.getDownloadDir, () => service.getDownloadDir());
  ipcMain.handle(MAC_FILE_SYSTEM_CHANNELS.selectDirectory, async () => (!options.showOpenDialog) ? ({
        ok: false,
        error: 'Directory selection is unavailable',
      } satisfies MacLocalDirectorySelectResult) : (async () => {
const result = await options.showOpenDialog!({
      properties: ['openDirectory', 'createDirectory'],
    });
return (result.canceled || !result.filePaths[0]) ? ({
        ok: false,
        canceled: true,
        error: 'Directory selection canceled',
      } satisfies MacLocalDirectorySelectResult) : (async () => ({
      ok: true,
      path: path.resolve(result.filePaths[0]),
    } satisfies MacLocalDirectorySelectResult))();
})());
}

