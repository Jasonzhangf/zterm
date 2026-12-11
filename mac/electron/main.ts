import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, session, systemPreferences } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { LocalTmuxManager } from './local-tmux.js';
import { invalidateIpcRateCache, registerRateGuardedIpc } from './ipc-rate-guard.js';
import {
  checkForMacUpdates,
  getMacAppVersionInfo,
  installMacUpdate,
} from './mac-updater.js';
import {
  createMacLocalFileSystemService,
  registerMacFileSystemIpcHandlers,
  resolveDefaultMacDownloadDir,
} from './file-system.js';
import {
  DESKTOP_GATEWAY_COMMAND_CHANNEL,
  DesktopCommandHandler,
  DesktopGatewayError,
} from '@zterm/desktop-gateway';
import {
  createMacWindowManager,
  createMacWindowMenuTemplate,
  createFileMacWindowRecordStore,
  resolveDefaultRendererIndexPath,
  type MacWindowManager,
} from './window-manager.js';
import {
  checkAllMacPermissions,
  requestMacPermission,
  type MacPermissionId,
} from './permissions.js';
import {
  DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH,
  cleanupScreenshotHelperRuntimeState,
  persistScreenshotHelperRuntimeState,
  startScreenshotHelperServer,
  type ScreenshotHelperServerController,
} from './screenshot-helper.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
type LocalBufferSyncRequestPayload = { knownRevision: number; localStartIndex: number; localEndIndex: number; requestStartIndex: number; requestEndIndex: number; missingRanges?: Array<{ startIndex: number; endIndex: number }> };

const localTmuxManager = new LocalTmuxManager();
const localFileSystem = createMacLocalFileSystemService({
  defaultDownloadDir: resolveDefaultMacDownloadDir(),
});
let desktopGatewayGeneration = 0;
const desktopCommandHandler = new DesktopCommandHandler({
  getGeneration: () => desktopGatewayGeneration,
  setGeneration: (generation) => {
    desktopGatewayGeneration = generation;
  },
});
const alphaSmokeMode = process.argv.includes('--zterm-alpha-smoke');
const screenshotHelperOnlyMode = process.argv.includes('--screenshot-helper');
const remoteDebugArg = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='));
if (remoteDebugArg) {
  const port = remoteDebugArg.split('=')[1];
  if (port) app.commandLine.appendSwitch('remote-debugging-port', port);
}
let screenshotHelperServer: ScreenshotHelperServerController | null = null;
let screenshotHelperWindow: BrowserWindow | null = null;
let macWindowManager: MacWindowManager | null = null;

process.on('uncaughtException', (err) => {
  console.error('[MAIN UNCAUGHT]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[MAIN UNHANDLED REJECTION]', err);
});

function getDevServerUrl() {
  const value = process.env.VITE_DEV_SERVER_URL;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPositiveInt(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isClientParams(value: unknown): value is { clientId: string } {
  return isRecord(value) && typeof value.clientId === 'string' && value.clientId.trim().length > 0;
}

function isTmuxConnectParams(value: unknown): value is {
  clientId: string;
  sessionName: string;
  cols: number;
  rows: number;
} {
  if (!isRecord(value)) return false;
  if (typeof value.clientId !== 'string' || value.clientId.trim().length === 0) return false;
  if (typeof value.sessionName !== 'string' || value.sessionName.trim().length === 0) return false;
  if (!isPositiveInt(value.cols)) return false;
  if (!isPositiveInt(value.rows)) return false;
  return true;
}

function isResizeParams(value: unknown): value is { clientId: string; cols: number; rows: number } {
  if (!isRecord(value)) return false;
  if (typeof value.clientId !== 'string' || value.clientId.trim().length === 0) return false;
  if (!isPositiveInt(value.cols)) return false;
  if (!isPositiveInt(value.rows)) return false;
  return true;
}

function isDirParams(value: unknown): value is { dirPath: string } {
  return isRecord(value) && typeof value.dirPath === 'string' && value.dirPath.trim().length > 0;
}

function isFileParams(value: unknown): value is { filePath: string } {
  return isRecord(value) && typeof value.filePath === 'string' && value.filePath.trim().length > 0;
}

function installHelperOnlyAppMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: 'ZTerm Screenshot Helper',
      submenu: [
        { label: '状态：运行中', enabled: false },
        { label: `Socket：${DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH}`, enabled: false },
        { type: 'separator' },
        {
          label: '退出 Helper',
          click: () => {
            app.quit();
          },
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
  if (process.platform === 'darwin') {
    app.dock?.setMenu(menu);
  }
}

function createScreenshotHelperWindow() {
  if (screenshotHelperWindow && !screenshotHelperWindow.isDestroyed()) {
    screenshotHelperWindow.show();
    screenshotHelperWindow.focus();
    return screenshotHelperWindow;
  }

  const helperWindow = new BrowserWindow({
    width: 420,
    height: 180,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    show: true,
    title: 'ZTerm Screenshot Helper',
    backgroundColor: '#10131b',
    webPreferences: {
      sandbox: false,
    },
  });

  helperWindow.on('closed', () => {
    screenshotHelperWindow = null;
  });

  const helperHtml = `
    <html>
      <body style="margin:0;background:#10131b;color:#dbeafe;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;">
        <div style="padding:20px;max-width:320px;text-align:center;line-height:1.5;">
          <div style="font-size:16px;font-weight:600;margin-bottom:8px;">ZTerm Screenshot Helper</div>
          <div style="font-size:13px;color:#93c5fd;">
            首次截图时 macOS 可能会要求授予 Screen Recording 权限。授权完成后可保留此窗口最小化。
          </div>
        </div>
      </body>
    </html>
  `;
  void helperWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(helperHtml)}`);
  screenshotHelperWindow = helperWindow;
  return helperWindow;
}

function installMainAppMenu(manager: MacWindowManager) {
  Menu.setApplicationMenu(Menu.buildFromTemplate(createMacWindowMenuTemplate({
    newTab: () => {
      BrowserWindow.getFocusedWindow()?.webContents.send('zterm:mac-menu:new-tab');
    },
    newWindow: () => {
      manager.createWindow();
    },
  })));
}

const capturedShortcutWebContents = new Set<number>();
const interceptedDownCodes = new Map<number, Set<string>>();
let hotkeyTapChild: ChildProcess | null = null;
let hotkeyTapUnavailable = false;
let hotkeyTapEnabled = false;

function resolveHotkeyTapBinary(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'zterm-hotkey-tap'),
    path.resolve(__dirname, '../../rust/target/release/zterm-hotkey-tap'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function ensureHotkeyTapStarted(): void {
  if (process.platform !== 'darwin' || hotkeyTapChild || hotkeyTapUnavailable) return;
  const bin = resolveHotkeyTapBinary();
  if (!bin) {
    hotkeyTapUnavailable = true;
    return;
  }
  const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  hotkeyTapChild = child;
  let stdoutBuf = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk;
    let idx = stdoutBuf.indexOf('\n');
    while (idx >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      idx = stdoutBuf.indexOf('\n');
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as {
          type?: string;
          ok?: boolean;
          phase?: 'down' | 'up';
          key?: string;
          code?: string;
          metaKey?: boolean;
          ctrlKey?: boolean;
          altKey?: boolean;
          shiftKey?: boolean;
        };
        if (msg.type === 'status' && msg.ok === false) {
          hotkeyTapUnavailable = true;
        } else if (msg.type === 'key' && msg.phase && msg.code) {
          const focused = BrowserWindow.getFocusedWindow();
          if (focused && capturedShortcutWebContents.has(focused.webContents.id)) {
            focused.webContents.send('zterm:remote-window:intercepted-key', {
              phase: msg.phase,
              key: msg.key ?? '',
              code: msg.code,
              metaKey: Boolean(msg.metaKey),
              ctrlKey: Boolean(msg.ctrlKey),
              altKey: Boolean(msg.altKey),
              shiftKey: Boolean(msg.shiftKey),
            });
          }
        }
      } catch {
        // ignore malformed tap line
      }
    }
  });
  child.on('exit', () => {
    if (hotkeyTapChild === child) {
      hotkeyTapChild = null;
      hotkeyTapEnabled = false;
    }
  });
}

function syncHotkeyTapState(): void {
  const focused = BrowserWindow.getFocusedWindow();
  const shouldEnable = Boolean(focused && capturedShortcutWebContents.has(focused.webContents.id));
  if (shouldEnable) {
    ensureHotkeyTapStarted();
  }
  if (!hotkeyTapChild?.stdin?.writable) return;
  if (shouldEnable === hotkeyTapEnabled) return;
  hotkeyTapEnabled = shouldEnable;
  hotkeyTapChild.stdin.write(shouldEnable ? 'enable\n' : 'disable\n');
}

const MODIFIER_CODES = new Set([
  'ShiftLeft', 'ShiftRight',
  'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight',
  'MetaLeft', 'MetaRight',
  'CapsLock',
]);
const interceptedAutoReleaseTimers = new Map<string, NodeJS.Timeout>();

function clearInterceptedAutoRelease(contentsId?: number) {
  for (const [key, timer] of interceptedAutoReleaseTimers.entries()) {
    if (contentsId === undefined || key.startsWith(`${contentsId}:`)) {
      clearTimeout(timer);
      interceptedAutoReleaseTimers.delete(key);
    }
  }
}

app.on('browser-window-focus', () => syncHotkeyTapState());
app.on('browser-window-blur', () => {
  interceptedDownCodes.clear();
  clearInterceptedAutoRelease();
  syncHotkeyTapState();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('destroyed', () => {
    capturedShortcutWebContents.delete(contents.id);
    interceptedDownCodes.delete(contents.id);
    clearInterceptedAutoRelease(contents.id);
    syncHotkeyTapState();
  });
  contents.on('before-input-event', (event, input) => {
    if (!capturedShortcutWebContents.has(contents.id)) return;
    if (input.isComposing) return;
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;

    // Never intercept standalone modifier keys in before-input-event:
    // Chromium/macOS NSFlagsChanged keyUp pairing is unreliable when preventDefault()
    // is called on modifier keyDown, which leaves Ctrl/Shift/Cmd stuck on the host.
    if (MODIFIER_CODES.has(input.code)) return;

    const keyToken = input.code || input.key;
    const timerKey = `${contents.id}:${keyToken}`;
    const hasModifier = Boolean(input.meta || input.control || input.alt);
    let downSet = interceptedDownCodes.get(contents.id);

    if (input.type === 'keyDown') {
      if (!hasModifier) return;
      // Never swallow Cmd+Q or Cmd+Option+Escape so the user can always quit ZTerm locally.
      const isLocalQuit = Boolean(input.meta && !input.control && !input.alt && !input.shift && (input.code === 'KeyQ' || input.key.toLowerCase() === 'q'));
      const isForceQuitDialog = Boolean(input.meta && input.alt && input.code === 'Escape');
      if (isLocalQuit || isForceQuitDialog) return;
      if (!downSet) {
        downSet = new Set<string>();
        interceptedDownCodes.set(contents.id, downSet);
      }
      downSet.add(keyToken);
      const prevTimer = interceptedAutoReleaseTimers.get(timerKey);
      if (prevTimer) clearTimeout(prevTimer);
      // On macOS, Cocoa swallows keyUp for non-modifier keys while Cmd (meta) is held
      // (e.g. Ctrl+Cmd+A, Cmd+C). Auto-pair a synthetic keyUp after 90ms if macOS never delivers it,
      // otherwise the key stays logically held on the remote host and blocks subsequent hotkeys.
      if (input.meta) {
        const payload = {
          phase: 'up' as const,
          key: input.key,
          code: input.code,
          metaKey: input.meta,
          ctrlKey: input.control,
          altKey: input.alt,
          shiftKey: input.shift,
        };
        interceptedAutoReleaseTimers.set(
          timerKey,
          setTimeout(() => {
            interceptedAutoReleaseTimers.delete(timerKey);
            if (downSet?.delete(keyToken) && !contents.isDestroyed()) {
              contents.send('zterm:remote-window:intercepted-key', payload);
            }
          }, 90),
        );
      }
    } else {
      const prevTimer = interceptedAutoReleaseTimers.get(timerKey);
      if (prevTimer) {
        clearTimeout(prevTimer);
        interceptedAutoReleaseTimers.delete(timerKey);
      }
      const wasIntercepted = Boolean(downSet?.delete(keyToken));
      if (!hasModifier && !wasIntercepted) return;
    }

    event.preventDefault();
    let clipboardText: string | undefined;
    if (
      input.type === 'keyDown'
      && input.meta
      && !input.control
      && !input.alt
      && !input.shift
      && (input.code === 'KeyV' || input.key.toLowerCase() === 'v')
    ) {
      try {
        const formats = clipboard.availableFormats();
        if (!formats.some((f) => f.startsWith('image/'))) {
          const text = clipboard.readText();
          if (text) clipboardText = text;
        }
      } catch {
        // ignore clipboard read errors
      }
    }
    contents.send('zterm:remote-window:intercepted-key', {
      phase: input.type === 'keyDown' ? 'down' : 'up',
      key: input.key,
      code: input.code,
      metaKey: input.meta,
      ctrlKey: input.control,
      altKey: input.alt,
      shiftKey: input.shift,
      ...(clipboardText ? { clipboardText } : {}),
    });
  });
});

app.whenReady().then(async () => {
  if (screenshotHelperOnlyMode) {
    app.setName('ZTerm Screenshot Helper');
  }
  screenshotHelperServer = await startScreenshotHelperServer();
  if (screenshotHelperOnlyMode) {
    persistScreenshotHelperRuntimeState(DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH);
    installHelperOnlyAppMenu();
    createScreenshotHelperWindow();
    app.focus({ steal: true });
  } else {
    macWindowManager = createMacWindowManager({
      createBrowserWindow: (options) => new BrowserWindow(options),
      preloadPath: path.join(__dirname, 'preload.cjs'),
      rendererIndexPath: resolveDefaultRendererIndexPath(__dirname),
      getDevServerUrl,
      recordStore: createFileMacWindowRecordStore(path.join(app.getPath('userData'), 'mac-window-records.v1.json')),
      logger: console,
    });
    installMainAppMenu(macWindowManager);
  }
  ipcMain.handle('zterm:local-tmux:list-sessions', () => localTmuxManager.listSessions());
  ipcMain.handle('zterm:local-tmux:connect', (_event, payload: { clientId: string; sessionName: string; cols: number; rows: number; mode?: 'active' | 'idle' }) =>
    localTmuxManager.connect(payload.clientId, payload.sessionName, payload.cols, payload.rows, payload.mode || 'active'));
  ipcMain.handle('zterm:local-tmux:disconnect', (_event, payload: { clientId: string }) =>
    localTmuxManager.disconnect(payload.clientId));
  ipcMain.handle('zterm:local-tmux:force-close-for-smoke', (_event, payload: { clientId: string }) => {
    if (!alphaSmokeMode) {
      throw new Error('Local tmux smoke force-close is unavailable outside alpha smoke mode');
    }
    return localTmuxManager.forceCloseForSmoke(payload.clientId);
  });
  ipcMain.handle('zterm:local-tmux:input', (_event, payload: { clientId: string; data: string }) =>
    localTmuxManager.sendInput(payload.clientId, payload.data));
  ipcMain.handle('zterm:local-tmux:set-activity-mode', (_event, payload: { clientId: string; mode: 'active' | 'idle' }) =>
    localTmuxManager.setActivityMode(payload.clientId, payload.mode));
  ipcMain.handle('zterm:local-tmux:resize', (_event, payload: { clientId: string; cols: number; rows: number }) =>
    localTmuxManager.resize(payload.clientId, payload.cols, payload.rows));
  ipcMain.handle('zterm:local-tmux:buffer-head-request', (_event, payload: { clientId: string }) =>
    localTmuxManager.requestBufferHead(payload.clientId));
  ipcMain.handle('zterm:local-tmux:buffer-sync-request', (_event, payload: { clientId: string; request: LocalBufferSyncRequestPayload }) =>
    localTmuxManager.requestBufferSync(payload.clientId, payload.request));
  ipcMain.handle('zterm:window:create', () => {
    if (screenshotHelperOnlyMode) {
      return { ok: false, error: 'Window creation is unavailable in screenshot-helper mode' };
    }
    const created = macWindowManager?.createWindow();
    return created
      ? { ok: true, windowId: created.windowId }
      : { ok: false, error: 'MacWindowManager is not initialized' };
  });
  ipcMain.on('zterm:remote-window:capture-shortcuts', (event, active: boolean) => {
    if (active) {
      capturedShortcutWebContents.add(event.sender.id);
    } else {
      capturedShortcutWebContents.delete(event.sender.id);
      interceptedDownCodes.delete(event.sender.id);
    }
    syncHotkeyTapState();
  });


  desktopCommandHandler.register('desktop.listSessions', async () => ({
    sessions: await localTmuxManager.listSessions(),
  }));
  desktopCommandHandler.register('desktop.tmuxConnect', async (params) => {
    if (!isTmuxConnectParams(params)) {
      throw new DesktopGatewayError('INVALID_PARAMS', 'clientId, sessionName, cols, rows required');
    }
    await localTmuxManager.connect(params.clientId, params.sessionName, params.cols, params.rows);
    return { clientId: params.clientId };
  });
  desktopCommandHandler.register('desktop.tmuxDisconnect', async (params) => {
    if (!isClientParams(params)) throw new DesktopGatewayError('INVALID_PARAMS', 'clientId required');
    await localTmuxManager.disconnect(params.clientId);
    return { clientId: params.clientId };
  });
  desktopCommandHandler.register('desktop.tmuxResize', async (params) => {
    if (!isResizeParams(params)) {
      throw new DesktopGatewayError('INVALID_PARAMS', 'clientId, cols, rows required');
    }
    await localTmuxManager.resize(params.clientId, params.cols, params.rows);
    return { clientId: params.clientId };
  });
  desktopCommandHandler.register('desktop.listDir', async (params) => {
    if (!isDirParams(params)) throw new DesktopGatewayError('INVALID_PARAMS', 'dirPath required');
    const result = await localFileSystem.readdir(params.dirPath);
    if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'directory read failed');
    return { path: result.path, entries: result.entries };
  });
  desktopCommandHandler.register('desktop.createWindow', () => {
    if (screenshotHelperOnlyMode) {
      throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'Window creation is unavailable in screenshot-helper mode');
    }
    const created = macWindowManager?.createWindow();
    if (!created) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'MacWindowManager is not initialized');
    return { windowId: created.windowId };
  });
  desktopCommandHandler.register('desktop.readFile', async (params) => {
    if (!isFileParams(params)) throw new DesktopGatewayError('INVALID_PARAMS', 'filePath required');
    const result = await localFileSystem.readFile(params.filePath);
    if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'file read failed');
    return { dataBase64: result.dataBase64, size: result.size };
  });
  ipcMain.handle(DESKTOP_GATEWAY_COMMAND_CHANNEL, (_event, wire) => desktopCommandHandler.execute(wire));
  registerRateGuardedIpc(ipcMain, 'zterm:clipboard:read-text', () => clipboard.readText());
  ipcMain.handle('zterm:clipboard:write-text', (_event, text: string) => {
    if (typeof text === 'string') {
      clipboard.writeText(text);
      invalidateIpcRateCache(['zterm:clipboard:read-text', 'zterm:clipboard:read-image-png']);
    }
  });
  let cachedClipboardImage: { fingerprint: string; base64: string } | null = null;
  const computeFastBufFingerprint = (buf: Buffer): string => {
    const len = buf.length;
    if (len === 0) return '';
    const head = buf.subarray(0, Math.min(64, len)).toString('hex');
    const midStart = Math.max(0, Math.floor(len / 2) - 32);
    const mid = buf.subarray(midStart, Math.min(len, midStart + 64)).toString('hex');
    const tail = buf.subarray(Math.max(0, len - 64), len).toString('hex');
    return `${len}:${head}:${mid}:${tail}`;
  };
  registerRateGuardedIpc(ipcMain, 'zterm:clipboard:read-image-png', () => {
    const formats = clipboard.availableFormats();
    if (!formats.some((f) => f.startsWith('image/'))) {
      cachedClipboardImage = null;
      return null;
    }
    const rawPng = clipboard.readBuffer('public.png');
    if (rawPng && rawPng.length > 0) {
      const fp = `png:${computeFastBufFingerprint(rawPng)}`;
      if (cachedClipboardImage?.fingerprint === fp) {
        return cachedClipboardImage.base64;
      }
      const base64 = rawPng.toString('base64');
      cachedClipboardImage = { fingerprint: fp, base64 };
      return base64;
    }
    const rawTiff = clipboard.readBuffer('public.tiff');
    if (rawTiff && rawTiff.length > 0) {
      const fp = `tiff:${computeFastBufFingerprint(rawTiff)}`;
      if (cachedClipboardImage?.fingerprint === fp) {
        return cachedClipboardImage.base64;
      }
      const img = clipboard.readImage();
      if (!img || img.isEmpty()) return null;
      const base64 = img.toPNG().toString('base64');
      cachedClipboardImage = { fingerprint: fp, base64 };
      return base64;
    }
    const img = clipboard.readImage();
    if (!img || img.isEmpty()) return null;
    const sz = img.getSize();
    const fp = `img:${sz.width}x${sz.height}:${formats.join(',')}`;
    if (cachedClipboardImage?.fingerprint === fp) {
      return cachedClipboardImage.base64;
    }
    const base64 = img.toPNG().toString('base64');
    cachedClipboardImage = { fingerprint: fp, base64 };
    return base64;
  });
  ipcMain.handle('zterm:clipboard:write-image-png', (_event, base64: string) => {
    if (typeof base64 === 'string' && base64.length > 0) {
      const img = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));
      if (!img.isEmpty()) {
        clipboard.writeImage(img);
        invalidateIpcRateCache(['zterm:clipboard:read-text', 'zterm:clipboard:read-image-png']);
      }
    }
  });
  ipcMain.handle('zterm:media:ask-microphone', async () => {
    if (process.platform === 'darwin' && typeof systemPreferences.askForMediaAccess === 'function') {
      return systemPreferences.askForMediaAccess('microphone');
    }
    return true;
  });
  registerRateGuardedIpc(ipcMain, 'zterm:permissions:check-all', () => checkAllMacPermissions());
  ipcMain.handle('zterm:permissions:request', (_event, payload: { id: MacPermissionId }) =>
    requestMacPermission(payload.id),
  );
  ipcMain.handle('zterm:app-update:get-info', () => getMacAppVersionInfo());
  registerRateGuardedIpc(ipcMain, 'zterm:app-update:check', (_event, payload?: { manifestUrl?: string }) =>
    checkForMacUpdates(payload),
  );
  ipcMain.handle('zterm:app-update:install', (event, payload: { packageUrl: string }) =>
    installMacUpdate(payload.packageUrl, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('zterm:app-update:progress', progress);
      }
    }),
  );
  ipcMain.handle('zterm:panel:capture-screenshot', async (event, payload: { rect: { x: number; y: number; width: number; height: number } }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false, error: 'Window unavailable' };
    }
    const raw = payload?.rect;
    if (!raw || !Number.isFinite(raw.width) || !Number.isFinite(raw.height) || raw.width < 1 || raw.height < 1) {
      return { ok: false, error: 'Invalid capture rectangle' };
    }
    const rect = {
      x: Math.max(0, Math.round(raw.x)),
      y: Math.max(0, Math.round(raw.y)),
      width: Math.max(1, Math.round(raw.width)),
      height: Math.max(1, Math.round(raw.height)),
    };
    const image = await win.webContents.capturePage(rect);
    if (image.isEmpty()) {
      return { ok: false, error: 'Captured image is empty' };
    }
    clipboard.writeImage(image);
    invalidateIpcRateCache(['zterm:clipboard:read-text', 'zterm:clipboard:read-image-png']);
    const size = image.getSize();
    return {
      ok: true,
      pngBase64: image.toPNG().toString('base64'),
      width: size.width,
      height: size.height,
    };
  });
  ipcMain.handle('zterm:panel:save-screenshot', async (_event, payload: { pngBase64: string; fileName?: string }) => {
    const raw = typeof payload?.pngBase64 === 'string' ? payload.pngBase64.trim() : '';
    if (!raw) {
      return { ok: false, error: 'Empty screenshot data' };
    }
    const ztermDownloadDir = path.join(resolveDefaultMacDownloadDir(), 'ZTerm');
    mkdirSync(ztermDownloadDir, { recursive: true });
    const safeName = (payload.fileName && /^[a-zA-Z0-9._-]+$/.test(payload.fileName))
      ? payload.fileName
      : `zterm-panel-${Date.now()}.png`;
    const filePath = path.join(ztermDownloadDir, safeName);
    writeFileSync(filePath, Buffer.from(raw, 'base64'));
    return { ok: true, filePath };
  });
  registerRateGuardedIpc(ipcMain, 'zterm:diagnostics:write-report', async (_event, payload: unknown) => {
    try {
      const ztermDir = path.join(homedir(), '.zterm');
      mkdirSync(ztermDir, { recursive: true });
      const targetPath = path.join(ztermDir, 'mac-client-diagnostics.json');
      const tmpPath = `${targetPath}.tmp`;
      const raw = JSON.stringify(payload, null, 2);
      if (raw.length > 512 * 1024) {
        return { ok: false, error: 'diagnostics payload too large' };
      }
      writeFileSync(tmpPath, `${raw}\n`, 'utf8');
      renameSync(tmpPath, targetPath);
      return { ok: true, path: targetPath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  registerRateGuardedIpc(ipcMain, 'zterm:network:list-interfaces', () => {
    const ifaces = networkInterfaces();
    const result: Array<{ name: string; address: string; kind: 'wifi' | 'ethernet' | 'tailscale' | 'other' }> = [];
    for (const [name, entries] of Object.entries(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.internal || entry.family !== 'IPv4') continue;
        const kind = name === 'en0'
          ? 'wifi'
          : name.startsWith('en')
            ? 'ethernet'
            : name.startsWith('utun') || entry.address.startsWith('100.')
              ? 'tailscale'
              : 'other';
        result.push({ name, address: entry.address, kind });
      }
    }
    return result;
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
      callback(true);
      return;
    }
    callback(false);
  });
  registerMacFileSystemIpcHandlers(ipcMain, {
    service: localFileSystem,
    showOpenDialog: (options) => dialog.showOpenDialog(options),
  });

  if (!screenshotHelperOnlyMode) {
    macWindowManager?.restoreWindows();
  }

  app.on('activate', () => {
    if (screenshotHelperOnlyMode) {
      createScreenshotHelperWindow();
      return;
    }
    macWindowManager?.restoreOrCreateWindow();
  });
});

app.on('window-all-closed', () => {
  void localTmuxManager.dispose();
  if (!screenshotHelperOnlyMode) {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (hotkeyTapChild) {
    try {
      hotkeyTapChild.stdin?.write('quit\n');
      hotkeyTapChild.kill();
    } catch {
      // ignore
    }
    hotkeyTapChild = null;
  }
  macWindowManager?.prepareForQuit();
  void localTmuxManager.dispose();
  if (screenshotHelperOnlyMode) {
    cleanupScreenshotHelperRuntimeState();
  }
  if (screenshotHelperServer) {
    void screenshotHelperServer.close();
    screenshotHelperServer = null;
  }
});
