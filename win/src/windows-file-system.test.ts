import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopCommandHandler } from '@zterm/desktop-gateway';
import {
  createWindowsLocalFileSystemService,
  registerWindowsFileSystemGatewayCommands,
} from '../electron/windows-file-system';

const tempPaths: string[] = [];

afterEach(async () => {
  await Promise.all(tempPaths.splice(0).map((target) => fs.promises.rm(target, { recursive: true, force: true })));
});

function createGateway() {
  let generation = 0;
  return new DesktopCommandHandler({
    getGeneration: () => generation,
    setGeneration: (next) => { generation = next; },
  });
}

describe('windows local filesystem provider', () => {
  it('lists and reads a real fixture directory through DesktopCommandHandler', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zterm-win-fs-'));
    tempPaths.push(root);
    await fs.promises.mkdir(path.join(root, 'src'));
    await fs.promises.writeFile(path.join(root, 'README.md'), 'WINDOWS_FILE_PREVIEW_SOURCE\n');
    const service = createWindowsLocalFileSystemService();
    const gateway = createGateway();
    registerWindowsFileSystemGatewayCommands(gateway, { service });

    const dirRes = await gateway.execute({
      commandType: 'desktop.listDir',
      commandId: 'c1',
      correlationId: 'c1',
      params: { dirPath: root },
      generation: 1,
    });
    expect(dirRes.outcome.ok).toBe(true);
    if (dirRes.outcome.ok) {
      const value = dirRes.outcome.value as { path: string; entries: Array<{ name: string; type: string }> };
      expect(value.entries.map((entry) => [entry.name, entry.type])).toEqual(expect.arrayContaining([
        ['README.md', 'file'],
        ['src', 'directory'],
      ]));
    }

    const fileRes = await gateway.execute({
      commandType: 'desktop.readFile',
      commandId: 'c2',
      correlationId: 'c2',
      params: { filePath: path.join(root, 'README.md') },
      generation: 2,
    });
    expect(fileRes.outcome.ok).toBe(true);
    if (fileRes.outcome.ok) {
      const value = fileRes.outcome.value as { dataBase64: string; size: number };
      expect(Buffer.from(value.dataBase64, 'base64').toString('utf8')).toBe('WINDOWS_FILE_PREVIEW_SOURCE\n');
    }
  });

  it('surfaces missing paths, canceled selection, and unavailable selection explicitly', async () => {
    const service = createWindowsLocalFileSystemService();
    await expect(service.readdir('')).resolves.toMatchObject({ ok: false, entries: [], error: 'Directory path is required' });
    await expect(service.readFile('')).resolves.toMatchObject({ ok: false, dataBase64: '', error: 'File path is required' });

    const gatewayUnavailable = createGateway();
    registerWindowsFileSystemGatewayCommands(gatewayUnavailable, { service });
    const invalidDir = await gatewayUnavailable.execute({
      commandType: 'desktop.listDir',
      commandId: 'c0',
      correlationId: 'c0',
      params: { dirPath: '   ' },
      generation: 1,
    });
    expect(invalidDir.outcome.ok).toBe(false);
    if (!invalidDir.outcome.ok) expect(invalidDir.outcome.error.code).toBe('INVALID_PARAMS');

    const unavailableSelect = await gatewayUnavailable.execute({
      commandType: 'desktop.selectDirectory',
      commandId: 'c1',
      correlationId: 'c1',
      generation: 2,
    });
    expect(unavailableSelect.outcome.ok).toBe(false);
    if (!unavailableSelect.outcome.ok) {
      expect(unavailableSelect.outcome.error.code).toBe('PLATFORM_CAPABILITY_UNAVAILABLE');
      expect(unavailableSelect.outcome.error.message).toBe('Directory selection is unavailable');
    }

    const gatewayDialog = createGateway();
    const showOpenDialog = vi.fn()
      .mockResolvedValueOnce({ canceled: true, filePaths: [] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/demo'] });
    registerWindowsFileSystemGatewayCommands(gatewayDialog, { service, showOpenDialog });
    const canceled = await gatewayDialog.execute({
      commandType: 'desktop.selectDirectory',
      commandId: 'c2',
      correlationId: 'c2',
      generation: 1,
    });
    expect(canceled.outcome).toEqual({ ok: true, value: { canceled: true } });
    const selected = await gatewayDialog.execute({
      commandType: 'desktop.selectDirectory',
      commandId: 'c3',
      correlationId: 'c3',
      generation: 2,
    });
    expect(selected.outcome).toEqual({ ok: true, value: { canceled: false, path: path.resolve('/tmp/demo') } });
  });
});
