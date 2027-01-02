import { dialog, ipcMain, shell } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import type { WindowsHubFloatingOrbController } from './hub-floating-orb.js';

const execFileAsync = promisify(execFile);

async function runZtermHubCli(args: readonly string[]): Promise<Record<string, unknown>> {
  const cliArgs = ['hub', ...args, '--json'];
  try {
    const { stdout } = await execFileAsync('zterm', cliArgs, {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    const trimmed = stdout.trim();
    if (!trimmed) return { ok: true };
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return { ok: true, raw: trimmed };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

export function registerWindowsFileHubIpcHandlers(
  getOrbController: () => WindowsHubFloatingOrbController | null,
): void {
  ipcMain.handle('zterm:file-hub:select-files', async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: '选择要发送的文件',
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled) return { ok: true, canceled: true, paths: [] };
      return { ok: true, canceled: false, paths: result.filePaths };
    } catch (err) {
      return { ok: false, paths: [], error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('zterm:file-hub:list', async () => runZtermHubCli(['list']));

  ipcMain.handle(
    'zterm:file-hub:put',
    async (
      _event,
      payload: { filePath: string; targets?: string[]; route?: 'auto' | 'direct' | 'hub' | 't2s'; device?: string; message?: string },
    ) => {
      const args = ['put', payload.filePath];
      if (payload.targets && payload.targets.length > 0) args.push('--to', payload.targets.join(','));
      if (payload.route) args.push('--route', payload.route);
      if (payload.device?.trim()) args.push('--device', payload.device.trim());
      if (payload.message?.trim()) args.push('--message', payload.message.trim());
      return runZtermHubCli(args);
    },
  );

  ipcMain.handle('zterm:file-hub:get', async (_event, payload: { itemId: string; outDir?: string }) => {
    const args = ['get', payload.itemId];
    if (payload.outDir?.trim()) args.push('--out', payload.outDir.trim());
    return runZtermHubCli(args);
  });

  ipcMain.handle('zterm:file-hub:rm', async (_event, payload: { itemId: string }) =>
    runZtermHubCli(['rm', payload.itemId]),
  );

  ipcMain.handle('zterm:file-hub:reveal-path', async (_event, payload: { localPath?: string }) => {
    const target = typeof payload?.localPath === 'string' ? payload.localPath.trim() : '';
    if (!target || !existsSync(target)) return { ok: false, error: '文件不存在' };
    shell.showItemInFolder(target);
    return { ok: true, localPath: target };
  });

  ipcMain.handle('zterm:file-hub:open-path', async (_event, payload: { localPath?: string }) => {
    const target = typeof payload?.localPath === 'string' ? payload.localPath.trim() : '';
    if (!target || !existsSync(target)) return { ok: false, localPath: target, error: '文件不存在' };
    const openError = await shell.openPath(target);
    return openError ? { ok: false, localPath: target, error: openError } : { ok: true, localPath: target };
  });

  ipcMain.handle('zterm:file-hub:stage-drop', async (_event, payload: { paths?: string[] }) => {
    const paths = Array.isArray(payload?.paths) ? payload.paths.filter((p) => typeof p === 'string') : [];
    getOrbController()?.stageDropPaths(paths);
    return { ok: true, count: paths.length };
  });

  ipcMain.handle('zterm:file-hub:recent-inbox', async () => ({
    ok: true,
    items: getOrbController()?.getRecentInbox() ?? [],
  }));

  ipcMain.handle('zterm:file-hub:toggle-orb', async () => ({
    ok: true,
    visible: getOrbController()?.toggleOrb() ?? false,
  }));

  ipcMain.handle('zterm:file-hub:toggle-popover', async () => {
    getOrbController()?.togglePopover();
    return { ok: true };
  });

  ipcMain.handle('zterm:file-hub:clear-badge', async () => {
    getOrbController()?.clearBadge();
    return { ok: true };
  });
}
