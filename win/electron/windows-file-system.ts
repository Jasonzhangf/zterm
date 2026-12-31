import fs from 'node:fs';
import path from 'node:path';
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import {
  DesktopGatewayError,
  type DesktopCommandHandler,
  type SelectDirectoryPayload,
} from '@zterm/desktop-gateway';

export interface WindowsLocalFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
  modifiedMs: number;
  path: string;
}

export interface WindowsLocalDirectoryReadResult {
  ok: boolean;
  path: string;
  entries: WindowsLocalFileEntry[];
  error?: string;
}

export interface WindowsLocalFileReadResult {
  ok: boolean;
  dataBase64: string;
  size: number;
  error?: string;
}

export interface WindowsLocalFileSystemService {
  readdir: (dirPath: string) => Promise<WindowsLocalDirectoryReadResult>;
  readFile: (filePath: string) => Promise<WindowsLocalFileReadResult>;
}

type ShowOpenDialog = (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function resolveRequiredPath(value: string, label: string) {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required`);
  return path.resolve(trimmed);
}

export function createWindowsLocalFileSystemService(): WindowsLocalFileSystemService {
  return {
    async readdir(dirPath) {
      try {
        const resolvedPath = resolveRequiredPath(dirPath, 'Directory path');
        const entries = await fs.promises.readdir(resolvedPath, { withFileTypes: true });
        const projected: WindowsLocalFileEntry[] = [];
        for (const entry of entries) {
          const entryPath = path.join(resolvedPath, entry.name);
          const stat = await fs.promises.stat(entryPath);
          projected.push({
            name: entry.name,
            type: entry.isDirectory() ? 'directory' : 'file',
            size: stat.size,
            modified: Math.floor(stat.mtimeMs / 1000),
            modifiedMs: stat.mtimeMs,
            path: entryPath,
          });
        }
        return { ok: true, path: resolvedPath, entries: projected };
      } catch (error) {
        return { ok: false, path: dirPath, entries: [], error: errorMessage(error) };
      }
    },
    async readFile(filePath) {
      try {
        const resolvedPath = resolveRequiredPath(filePath, 'File path');
        const data = await fs.promises.readFile(resolvedPath);
        return { ok: true, dataBase64: data.toString('base64'), size: data.length };
      } catch (error) {
        return { ok: false, dataBase64: '', size: 0, error: errorMessage(error) };
      }
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readRequiredParam(value: unknown, field: 'dirPath' | 'filePath', message: string): string {
  if (!isRecord(value) || typeof value[field] !== 'string' || value[field].trim().length === 0) {
    throw new DesktopGatewayError('INVALID_PARAMS', message);
  }
  return value[field];
}

export function registerWindowsFileSystemGatewayCommands(
  gateway: Pick<DesktopCommandHandler, 'register'>,
  options: { service?: WindowsLocalFileSystemService; showOpenDialog?: ShowOpenDialog } = {},
): void {
  const service = options.service ?? createWindowsLocalFileSystemService();
  gateway.register('desktop.listDir', async (params) => {
    const dirPath = readRequiredParam(params, 'dirPath', 'dirPath required');
    const result = await service.readdir(dirPath);
    if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'directory read failed');
    return { path: result.path, entries: result.entries };
  });
  gateway.register('desktop.readFile', async (params) => {
    const filePath = readRequiredParam(params, 'filePath', 'filePath required');
    const result = await service.readFile(filePath);
    if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'file read failed');
    return { dataBase64: result.dataBase64, size: result.size };
  });
  gateway.register('desktop.selectDirectory', async (): Promise<SelectDirectoryPayload> => {
    if (!options.showOpenDialog) {
      throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'Directory selection is unavailable');
    }
    const result = await options.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) {
      return { canceled: true };
    }
    return { canceled: false, path: path.resolve(result.filePaths[0]) };
  });
}
