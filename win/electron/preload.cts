import { contextBridge, ipcRenderer } from 'electron';
import {
  createDesktopGatewayPreloadApi,
  type ListDirPayload,
  type ReadFilePayload,
  type SelectDirectoryPayload,
} from '@zterm/desktop-gateway';

const runtimeGateway = createDesktopGatewayPreloadApi(
  (channel, wire) => ipcRenderer.invoke(channel, wire),
  (channel, listener) => ipcRenderer.on(channel, listener),
  (channel, listener) => ipcRenderer.removeListener(channel, listener),
);

let nextFsCmdSeq = 0;

function nextCommandId(prefix: string): { commandId: string; correlationId: string } {
  nextFsCmdSeq += 1;
  const id = `${prefix}-${nextFsCmdSeq}`;
  return { commandId: id, correlationId: id };
}

async function invokeFsGateway<TPayload, TResult>(
  prefix: string,
  commandType: string,
  params: unknown,
  onSuccess: (value: TPayload) => TResult,
  onError: (message: string) => TResult,
): Promise<TResult> {
  const { commandId, correlationId } = nextCommandId(prefix);
  const result = await runtimeGateway.execute<TPayload>(commandType, commandId, correlationId, params);
  if (!result.outcome.ok) return onError(result.outcome.error.message);
  return onSuccess(result.outcome.value as TPayload);
}

contextBridge.exposeInMainWorld('ztermWindows', {
  platform: 'windows',
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  fileSystem: {
    readdir: (dirPath: string) => invokeFsGateway<ListDirPayload, { ok: boolean; path: string; entries: ListDirPayload['entries']; error?: string }>(
      'win-fs-readdir',
      'desktop.listDir',
      { dirPath },
      (value) => ({ ok: true, path: value.path, entries: value.entries }),
      (error) => ({ ok: false, path: dirPath, entries: [], error }),
    ),
    readFile: (filePath: string) => invokeFsGateway<ReadFilePayload, { ok: boolean; dataBase64: string; size: number; error?: string }>(
      'win-fs-read',
      'desktop.readFile',
      { filePath },
      (value) => ({ ok: true, dataBase64: value.dataBase64, size: value.size }),
      (error) => ({ ok: false, dataBase64: '', size: 0, error }),
    ),
    selectDirectory: () => invokeFsGateway<SelectDirectoryPayload, { ok: boolean; path?: string; canceled?: boolean; error?: string }>(
      'win-fs-select-dir',
      'desktop.selectDirectory',
      undefined,
      (value) => (value.canceled || !value.path
        ? { ok: false, canceled: true, error: 'Directory selection canceled' }
        : { ok: true, path: value.path }),
      (error) => ({ ok: false, error }),
    ),
  },
  runtimeGateway,
});
