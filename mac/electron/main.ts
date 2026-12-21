import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, screen, session, systemPreferences } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces } from 'node:os';
import {
  removeQuickPhrase,
  upsertClipboardHistoryEntry,
  upsertQuickPhrase,
  type ClipboardHistoryItem,
  type QuickPhraseItem,
} from '@zterm/shared/operators/clipboard-hub-chips';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { LocalTmuxManager } from './local-tmux.js';
import {
  registerDesktopGatewayCommandTable,
  registerIpcEndpointTable,
  type DesktopGatewayCommandRow,
  type IpcEndpointRow,
} from './ipc-rate-guard.js';
import {
  checkForMacUpdates,
  getMacAppVersionInfo,
  getStagedMacUpdate,
  installMacUpdate,
  stageMacUpdateSilently,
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
  type MacManagedWindow,
  type MacWindowActionName,
  type MacWindowDisplayContext,
  type MacWindowManager,
  type MacWindowRecord,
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

const CLIPBOARD_READ_CHANNELS = ['zterm:clipboard:read-text', 'zterm:clipboard:read-image-png'] as const;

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
// Advertise Tailscale/VPN 100.x host IPs in WebRTC ICE instead of masking them behind .local mDNS.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Gate experimental Chromium 126 H.265 WebRTC flags behind explicit opt-in so H.264/Windows
// and legacy H.265 negotiation stay rock-solid by default.
if (process.env.ZTERM_ENABLE_EXPERIMENTAL_H265 === '1') {
  app.commandLine.appendSwitch('enable-features', 'WebRtcAllowH265Receive,WebRtcAllowH265Send,PlatformHEVCDecoderSupport');
}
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
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function installHelperOnlyAppMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: 'ZTerm Screenshot Helper',
      submenu: [
        { label: '状态：运行中', enabled: false },
        { label: `Socket：${DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH}`, enabled: false },
        { type: 'separator' },
        { label: '退出 Helper', click: () => app.quit() },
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
    webPreferences: { sandbox: false },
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
  const menu = Menu.buildFromTemplate(createMacWindowMenuTemplate({
    newTab: () => BrowserWindow.getFocusedWindow()?.webContents.send('zterm:mac-menu:new-tab'),
    newWindow: () => manager.createWindow(),
    onShortcut: (spec) => {
      const focused = BrowserWindow.getFocusedWindow();
      if (!focused || focused.isDestroyed()) return;
      const contents = focused.webContents;
      if (capturedShortcutWebContents.has(contents.id)) {
        const metaKey = Boolean(spec.metaKey);
        const shiftKey = Boolean(spec.shiftKey);
        const clipboardText = readClipboardTextForCmdV({
          isKeyDown: true,
          metaKey,
          ctrlKey: false,
          altKey: false,
          shiftKey,
          code: spec.code,
          key: spec.key,
        });
        const base = {
          key: spec.key,
          code: spec.code,
          metaKey,
          ctrlKey: false,
          altKey: false,
          shiftKey,
        };
        contents.send('zterm:remote-window:intercepted-key', {
          phase: 'down',
          ...base,
          ...(clipboardText ? { clipboardText } : {}),
        });
        setTimeout(() => {
          if (!contents.isDestroyed()) {
            contents.send('zterm:remote-window:intercepted-key', {
              phase: 'up',
              ...base,
            });
          }
        }, 15);
        return;
      }
      if (spec.localAction) {
        contents[spec.localAction]();
      }
    },
  }));
  Menu.setApplicationMenu(menu);
  if (process.platform === 'darwin') {
    app.dock?.setMenu(Menu.buildFromTemplate([
      {
        label: '新建独立窗口',
        click: () => manager.createWindow(),
      },
      {
        label: '在全部屏幕各开独立窗口',
        click: () => {
          const liveDisplays = new Map(screen.getAllDisplays().map((d) => [d.id, d]));
          for (const info of listLocalMacDisplays()) {
            const disp = liveDisplays.get(info.displayId);
            if (!disp) continue;
            manager.createWindowOnDisplay({
              displayId: disp.id,
              bounds: { ...disp.workArea },
              title: `ZTerm · ${info.label}`,
              layoutPreset: info.recommendedLayout,
            });
          }
        },
      },
    ]));
  }
}

function listLocalMacDisplays() {
  const allDisplays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  const projectedMap = macWindowManager?.getProjectedDisplayWindowMap() ?? {};
  let externalIndex = 0;
  return allDisplays.map((d) => {
    const isInternal = Boolean(d.internal);
    const isPrimary = d.id === primaryId;
    const label = isInternal ? '内建显示器' : `外接显示器 ${(externalIndex += 1)}`;
    const physicalWidth = Math.round(d.size.width * d.scaleFactor);
    const physicalHeight = Math.round(d.size.height * d.scaleFactor);
    const recommendedLayout =
      d.workArea.height > d.workArea.width || physicalHeight > physicalWidth
        ? 'split-vertical'
        : d.workArea.width >= 2560 || (physicalWidth >= 3440 && d.workArea.width >= 1920)
          ? 'split-horizontal'
          : 'single';
    return {
      displayId: d.id,
      label,
      isPrimary,
      isInternal,
      scaleFactor: d.scaleFactor,
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      physicalWidth,
      physicalHeight,
      recommendedLayout,
      ...(projectedMap[d.id] ? { projectedWindowId: projectedMap[d.id] } : {}),
    };
  });
}

function resolveDisplayContextForWindow(
  win: MacManagedWindow,
  _record?: MacWindowRecord,
): MacWindowDisplayContext {
  const displayInfos = listLocalMacDisplays();
  // Always sense the display that actually hosts this window right now so dragging
  // a window onto another monitor immediately picks up that monitor's resolution.
  const matched = screen.getDisplayMatching(win.getBounds());
  const info = displayInfos.find((d) => d.displayId === matched.id);
  const physicalWidth = info?.physicalWidth ?? Math.round(matched.size.width * matched.scaleFactor);
  const physicalHeight = info?.physicalHeight ?? Math.round(matched.size.height * matched.scaleFactor);
  return {
    displayId: matched.id,
    displayLabel: info?.label ?? (matched.internal ? '内建显示器' : '当前屏幕'),
    workArea: { ...matched.workArea },
    physicalWidth,
    physicalHeight,
    recommendedLayout: info?.recommendedLayout,
  };
}

function escapeHtmlText(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function createRestorePillBrowserWindow(options: {
  windowId: string;
  displayLabel: string;
  bounds: { x: number; y: number; width: number; height: number };
  onRestore: () => void;
}) {
  const pill = new BrowserWindow({
    x: options.bounds.x,
    y: options.bounds.y,
    width: options.bounds.width,
    height: options.bounds.height,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    backgroundColor: '#0f172a',
    title: `ZTerm · ${options.displayLabel}`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  pill.setAlwaysOnTop(true, 'floating');
  pill.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('zterm-pill://restore')) {
      event.preventDefault();
      options.onRestore();
    }
  });
  const safeLabel = escapeHtmlText(options.displayLabel || '当前屏幕');
  const html = `<!doctype html><html><body style="margin:0;background:#0f172a;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;"><button type="button" onclick="window.location.href='zterm-pill://restore'" style="width:100%;height:100%;border:1px solid rgba(56,189,248,0.55);border-radius:10px;background:linear-gradient(135deg,#0f172a,#1e293b);color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:0 12px;"><span>${safeLabel}</span><span style="color:#38bdf8;">点击展开</span></button></body></html>`;
  void pill.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    close: () => {
      if (!pill.isDestroyed()) pill.close();
    },
    isDestroyed: () => pill.isDestroyed(),
  };
}

function handleWindowDisplayActionFromIpc(
  sender: Electron.WebContents,
  action: MacWindowActionName | 'get-state',
  floatingOptions?: { aspectRatio?: number; chromeHeight?: number },
) {
  if (screenshotHelperOnlyMode || !macWindowManager) {
    return { ok: false, error: 'Window manager unavailable' };
  }
  const win = BrowserWindow.fromWebContents(sender);
  const windowId = macWindowManager.getWindowIdForWebContents(sender);
  if (!win || win.isDestroyed() || !windowId) {
    return { ok: false, error: 'Window unavailable' };
  }
  const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
  const ctx = resolveDisplayContextForWindow(win, record);
  if (action === 'get-state') {
    return { ok: true, state: macWindowManager.getWindowDisplayState(windowId, ctx) };
  }
  const state = macWindowManager.applyWindowDisplayAction(windowId, action, ctx, floatingOptions);
  return state ? { ok: true, state } : { ok: false, error: 'Window action failed' };
}

function broadcastLocalDisplaysChanged() {
  if (screenshotHelperOnlyMode) return;
  const displays = listLocalMacDisplays();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('zterm:displays:changed', displays);
    }
  }
  macWindowManager?.broadcastDisplayState();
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

function readClipboardTextForCmdV(input: {
  isKeyDown: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  code?: string;
  key?: string;
}): string | undefined {
  if (
    !input.isKeyDown
    || !input.metaKey
    || input.ctrlKey
    || input.altKey
    || input.shiftKey
    || (input.code !== 'KeyV' && (input.key || '').toLowerCase() !== 'v')
  ) {
    return undefined;
  }
  try {
    const formats = clipboard.availableFormats();
    if (!formats.some((f) => f.startsWith('image/'))) {
      const text = clipboard.readText();
      if (text) return text;
    }
  } catch {
    // ignore clipboard read errors
  }
  return undefined;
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
            const metaKey = Boolean(msg.metaKey);
            const ctrlKey = Boolean(msg.ctrlKey);
            const altKey = Boolean(msg.altKey);
            const shiftKey = Boolean(msg.shiftKey);
            const clipboardText = readClipboardTextForCmdV({
              isKeyDown: msg.phase === 'down',
              metaKey,
              ctrlKey,
              altKey,
              shiftKey,
              code: msg.code,
              key: msg.key,
            });
            focused.webContents.send('zterm:remote-window:intercepted-key', {
              phase: msg.phase,
              key: msg.key ?? '',
              code: msg.code,
              metaKey,
              ctrlKey,
              altKey,
              shiftKey,
              ...(clipboardText ? { clipboardText } : {}),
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
    if (MODIFIER_CODES.has(input.code)) return;

    const keyToken = input.code || input.key;
    const timerKey = `${contents.id}:${keyToken}`;
    const hasModifier = Boolean(input.meta || input.control || input.alt);
    let downSet = interceptedDownCodes.get(contents.id);

    if (input.type === 'keyDown') {
      if (!hasModifier) return;
      const isLocalQuit = Boolean(input.meta && !input.control && !input.alt && !input.shift && (input.code === 'KeyQ' || input.key.toLowerCase() === 'q'));
      const isForceQuitDialog = Boolean(input.meta && input.alt && input.code === 'Escape');
      const isInputSourceSwitch = Boolean(input.control && !input.meta && !input.alt && !input.shift && (input.code === 'Space' || input.key === ' '));
      if (isLocalQuit || isForceQuitDialog || isInputSourceSwitch) return;
      if (!downSet) {
        downSet = new Set<string>();
        interceptedDownCodes.set(contents.id, downSet);
      }
      downSet.add(keyToken);
      const prevTimer = interceptedAutoReleaseTimers.get(timerKey);
      if (prevTimer) clearTimeout(prevTimer);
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
    const clipboardText = readClipboardTextForCmdV({
      isKeyDown: input.type === 'keyDown',
      metaKey: Boolean(input.meta),
      ctrlKey: Boolean(input.control),
      altKey: Boolean(input.alt),
      shiftKey: Boolean(input.shift),
      code: input.code,
      key: input.key,
    });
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

let cachedClipboardImage: { fingerprint: string; base64: string } | null = null;
function computeFastBufFingerprint(buf: Buffer): string {
  const len = buf.length;
  if (len === 0) return '';
  const head = buf.subarray(0, Math.min(64, len)).toString('hex');
  const midStart = Math.max(0, Math.floor(len / 2) - 32);
  const mid = buf.subarray(midStart, Math.min(len, midStart + 64)).toString('hex');
  const tail = buf.subarray(Math.max(0, len - 64), len).toString('hex');
  return `${len}:${head}:${mid}:${tail}`;
}

function readMacClipboardPngBase64(): string | null {
  const formats = clipboard.availableFormats();
  if (!formats.some((f) => f.startsWith('image/'))) {
    cachedClipboardImage = null;
    return null;
  }
  const rawPng = clipboard.readBuffer('public.png');
  if (rawPng && rawPng.length > 0) {
    const fp = `png:${computeFastBufFingerprint(rawPng)}`;
    if (cachedClipboardImage?.fingerprint === fp) return cachedClipboardImage.base64;
    const base64 = rawPng.toString('base64');
    cachedClipboardImage = { fingerprint: fp, base64 };
    return base64;
  }
  const rawTiff = clipboard.readBuffer('public.tiff');
  if (rawTiff && rawTiff.length > 0) {
    const fp = `tiff:${computeFastBufFingerprint(rawTiff)}`;
    if (cachedClipboardImage?.fingerprint === fp) return cachedClipboardImage.base64;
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
  if (cachedClipboardImage?.fingerprint === fp) return cachedClipboardImage.base64;
  const base64 = img.toPNG().toString('base64');
  cachedClipboardImage = { fingerprint: fp, base64 };
  return base64;
}

const MAC_DESKTOP_GATEWAY_COMMAND_TABLE: readonly DesktopGatewayCommandRow[] = [
  {
    command: 'desktop.listSessions',
    handler: async () => ({ sessions: await localTmuxManager.listSessions() }),
  },
  {
    command: 'desktop.tmuxConnect',
    schema: { clientId: 'nonEmptyString', sessionName: 'nonEmptyString', cols: 'positiveInt', rows: 'positiveInt' },
    invalidParamsMessage: 'clientId, sessionName, cols, rows required',
    handler: async (params: { clientId: string; sessionName: string; cols: number; rows: number }) => {
      await localTmuxManager.connect(params.clientId, params.sessionName, params.cols, params.rows);
      return { clientId: params.clientId };
    },
  },
  {
    command: 'desktop.tmuxDisconnect',
    schema: { clientId: 'nonEmptyString' },
    invalidParamsMessage: 'clientId required',
    handler: async (params: { clientId: string }) => {
      await localTmuxManager.disconnect(params.clientId);
      return { clientId: params.clientId };
    },
  },
  {
    command: 'desktop.tmuxResize',
    schema: { clientId: 'nonEmptyString', cols: 'positiveInt', rows: 'positiveInt' },
    invalidParamsMessage: 'clientId, cols, rows required',
    handler: async (params: { clientId: string; cols: number; rows: number }) => {
      await localTmuxManager.resize(params.clientId, params.cols, params.rows);
      return { clientId: params.clientId };
    },
  },
  {
    command: 'desktop.listDir',
    schema: { dirPath: 'nonEmptyString' },
    invalidParamsMessage: 'dirPath required',
    handler: async (params: { dirPath: string }) => {
      const result = await localFileSystem.readdir(params.dirPath);
      if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'directory read failed');
      return { path: result.path, entries: result.entries };
    },
  },
  {
    command: 'desktop.createWindow',
    handler: () => {
      if (screenshotHelperOnlyMode) {
        throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'Window creation is unavailable in screenshot-helper mode');
      }
      const created = macWindowManager?.createWindow();
      if (!created) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'MacWindowManager is not initialized');
      return { windowId: created.windowId };
    },
  },
  {
    command: 'desktop.readFile',
    schema: { filePath: 'nonEmptyString' },
    invalidParamsMessage: 'filePath required',
    handler: async (params: { filePath: string }) => {
      const result = await localFileSystem.readFile(params.filePath);
      if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'file read failed');
      return { dataBase64: result.dataBase64, size: result.size };
    },
  },
];

const MAC_MAIN_IPC_ENDPOINT_TABLE: readonly IpcEndpointRow[] = [
  {
    channel: 'zterm:local-tmux:list-sessions',
    handler: () => localTmuxManager.listSessions(),
  },
  {
    channel: 'zterm:local-tmux:connect',
    schema: { clientId: 'nonEmptyString', sessionName: 'nonEmptyString', cols: 'positiveInt', rows: 'positiveInt' },
    handler: (_event, payload: { clientId: string; sessionName: string; cols: number; rows: number; mode?: 'active' | 'idle' }) =>
      localTmuxManager.connect(payload.clientId, payload.sessionName, payload.cols, payload.rows, payload.mode || 'active'),
  },
  {
    channel: 'zterm:local-tmux:disconnect',
    schema: { clientId: 'nonEmptyString' },
    handler: (_event, payload: { clientId: string }) => localTmuxManager.disconnect(payload.clientId),
  },
  {
    channel: 'zterm:local-tmux:force-close-for-smoke',
    schema: { clientId: 'nonEmptyString' },
    handler: (_event, payload: { clientId: string }) => {
      if (!alphaSmokeMode) {
        throw new Error('Local tmux smoke force-close is unavailable outside alpha smoke mode');
      }
      return localTmuxManager.forceCloseForSmoke(payload.clientId);
    },
  },
  {
    channel: 'zterm:local-tmux:input',
    schema: { clientId: 'nonEmptyString', data: 'rawString' },
    handler: (_event, payload: { clientId: string; data: string }) => localTmuxManager.sendInput(payload.clientId, payload.data),
  },
  {
    channel: 'zterm:local-tmux:set-activity-mode',
    schema: { clientId: 'nonEmptyString', mode: 'nonEmptyString' },
    handler: (_event, payload: { clientId: string; mode: 'active' | 'idle' }) =>
      localTmuxManager.setActivityMode(payload.clientId, payload.mode),
  },
  {
    channel: 'zterm:local-tmux:resize',
    schema: { clientId: 'nonEmptyString', cols: 'positiveInt', rows: 'positiveInt' },
    handler: (_event, payload: { clientId: string; cols: number; rows: number }) =>
      localTmuxManager.resize(payload.clientId, payload.cols, payload.rows),
  },
  {
    channel: 'zterm:local-tmux:buffer-head-request',
    schema: { clientId: 'nonEmptyString' },
    handler: (_event, payload: { clientId: string }) => localTmuxManager.requestBufferHead(payload.clientId),
  },
  {
    channel: 'zterm:local-tmux:buffer-sync-request',
    schema: { clientId: 'nonEmptyString', request: 'object' },
    handler: (_event, payload: { clientId: string; request: LocalBufferSyncRequestPayload }) =>
      localTmuxManager.requestBufferSync(payload.clientId, payload.request),
  },
  {
    channel: 'zterm:window:create',
    handler: () => {
      if (screenshotHelperOnlyMode) {
        return { ok: false, error: 'Window creation is unavailable in screenshot-helper mode' };
      }
      const created = macWindowManager?.createWindow();
      return created
        ? { ok: true, windowId: created.windowId }
        : { ok: false, error: 'MacWindowManager is not initialized' };
    },
  },
  {
    channel: 'zterm:window:create-on-display',
    schema: { displayId: 'positiveInt' },
    handler: (_event, payload: { displayId: number; layoutPreset?: string }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Window creation is unavailable' };
      }
      const disp = screen.getAllDisplays().find((d) => d.id === Number(payload.displayId));
      const info = listLocalMacDisplays().find((d) => d.displayId === Number(payload.displayId));
      if (!disp || !info) {
        return { ok: false, error: 'Target display not found' };
      }
      const created = macWindowManager.createWindowOnDisplay({
        displayId: disp.id,
        bounds: { ...disp.workArea },
        title: `ZTerm · ${info.label}`,
        layoutPreset: typeof payload.layoutPreset === 'string' && payload.layoutPreset.trim()
          ? payload.layoutPreset.trim()
          : info.recommendedLayout,
      });
      return { ok: true, windowId: created.windowId, displays: listLocalMacDisplays() };
    },
  },
  {
    channel: 'zterm:displays:list',
    handler: () => ({ ok: true, displays: listLocalMacDisplays() }),
  },
  {
    channel: 'zterm:displays:project',
    schema: { targets: 'object' },
    handler: (_event, payload: { targets: Array<{ displayId: number; layoutPreset?: string }> }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Display projection is unavailable' };
      }
      const rawTargets = Array.isArray(payload?.targets) ? payload.targets : [];
      const liveDisplays = new Map(screen.getAllDisplays().map((d) => [d.id, d]));
      const displayInfos = new Map(listLocalMacDisplays().map((d) => [d.displayId, d]));
      const requests = rawTargets
        .map((t) => {
          const disp = liveDisplays.get(Number(t?.displayId));
          const info = displayInfos.get(Number(t?.displayId));
          if (!disp || !info) return null;
          return {
            displayId: disp.id,
            bounds: { ...disp.workArea },
            title: `ZTerm · ${info.label}`,
            layoutPreset: typeof t?.layoutPreset === 'string' && t.layoutPreset.trim()
              ? t.layoutPreset.trim()
              : info.recommendedLayout,
            windowId: info.projectedWindowId,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const projected = macWindowManager.projectDisplays(requests);
      return { ok: true, projected, displays: listLocalMacDisplays() };
    },
  },
  {
    channel: 'zterm:displays:close',
    schema: { displayId: 'positiveInt' },
    handler: (_event, payload: { displayId: number }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Display projection is unavailable' };
      }
      const closed = macWindowManager.closeProjectedDisplay(payload.displayId);
      return { ok: true, closed, displays: listLocalMacDisplays() };
    },
  },
  {
    channel: 'zterm:window:list-instances',
    handler: () => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, instances: [] };
      }
      return {
        ok: true,
        instances: macWindowManager.listWindowInstances(),
        displays: listLocalMacDisplays(),
      };
    },
  },
  {
    channel: 'zterm:window:report-summary',
    schema: { windowId: 'nonEmptyString' },
    handler: (
      event,
      payload: {
        windowId: string;
        panes?: Array<{
          paneId: string;
          tabId: string;
          kind: 'tui' | 'remote-stream' | 'web' | 'empty';
          title: string;
          hostName?: string;
          hostEndpoint?: string;
          targetLabel?: string;
          streamActive?: boolean;
        }>;
        layoutPreset?: string;
        activeAppTabTitle?: string;
      },
    ) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, instances: [] };
      }
      const senderWindowId = macWindowManager.getWindowIdForWebContents(event.sender) ?? payload.windowId;
      const instances = macWindowManager.reportWindowSummary(senderWindowId, {
        panes: Array.isArray(payload.panes) ? payload.panes : [],
        ...(typeof payload.layoutPreset === 'string' && payload.layoutPreset.trim()
          ? { layoutPreset: payload.layoutPreset.trim() }
          : {}),
        ...(typeof payload.activeAppTabTitle === 'string'
          ? { activeAppTabTitle: payload.activeAppTabTitle }
          : {}),
      });
      return { ok: true, instances };
    },
  },
  {
    channel: 'zterm:window:highlight',
    schema: { windowId: 'nonEmptyString' },
    handler: (_event, payload: { windowId: string }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Window highlight is unavailable' };
      }
      const highlighted = macWindowManager.highlightWindow(payload.windowId);
      return { ok: highlighted, instances: macWindowManager.listWindowInstances() };
    },
  },
  {
    channel: 'zterm:window:apply-layout-preset',
    schema: { windowId: 'nonEmptyString', layoutPreset: 'nonEmptyString' },
    handler: (_event, payload: { windowId: string; layoutPreset: string }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Window layout switching is unavailable' };
      }
      const applied = macWindowManager.applyWindowLayoutPreset(payload.windowId, payload.layoutPreset.trim());
      return { ok: applied, instances: macWindowManager.listWindowInstances() };
    },
  },
  {
    channel: 'zterm:window:get-display-state',
    handler: (event) => handleWindowDisplayActionFromIpc(event.sender, 'get-state'),
  },
  {
    channel: 'zterm:window:toggle-collapse',
    handler: (event) => handleWindowDisplayActionFromIpc(event.sender, 'toggle-collapse'),
  },
  {
    channel: 'zterm:window:fit-display',
    handler: (event) => handleWindowDisplayActionFromIpc(event.sender, 'fit-display'),
  },
  {
    channel: 'zterm:window:toggle-fullscreen',
    handler: (event, payload?: { fullScreen?: boolean }) => {
      const action: MacWindowActionName =
        payload?.fullScreen === true
          ? 'enter-fullscreen'
          : payload?.fullScreen === false
            ? 'exit-fullscreen'
            : 'toggle-fullscreen';
      return handleWindowDisplayActionFromIpc(event.sender, action);
    },
  },
  {
    channel: 'zterm:window:toggle-floating',
    handler: (event, payload?: { floating?: boolean; aspectRatio?: number; chromeHeight?: number }) => {
      const action: MacWindowActionName =
        payload?.floating === true
          ? 'enter-floating'
          : payload?.floating === false
            ? 'exit-floating'
            : 'toggle-floating';
      return handleWindowDisplayActionFromIpc(event.sender, action, {
        aspectRatio: typeof payload?.aspectRatio === 'number' ? payload.aspectRatio : undefined,
        chromeHeight: typeof payload?.chromeHeight === 'number' ? payload.chromeHeight : undefined,
      });
    },
  },
  {
    channel: 'zterm:window:set-floating-aspect',
    handler: (event, payload?: { aspectRatio?: number; chromeHeight?: number }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Window manager unavailable' };
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      const windowId = macWindowManager.getWindowIdForWebContents(event.sender);
      if (!win || win.isDestroyed() || !windowId) {
        return { ok: false, error: 'Window unavailable' };
      }
      const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
      const ctx = resolveDisplayContextForWindow(win, record);
      const aspectRatio = Number(payload?.aspectRatio);
      if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
        return { ok: false, error: 'Invalid aspect ratio' };
      }
      const state = macWindowManager.setFloatingAspectRatio(windowId, {
        aspectRatio,
        chromeHeight: typeof payload?.chromeHeight === 'number' ? payload.chromeHeight : undefined,
        displayContext: ctx,
      });
      return state ? { ok: true, state } : { ok: false, error: 'Window is not floating' };
    },
  },
  {
    channel: 'zterm:window:detach-pane-floating',
    schema: { tab: 'object', title: 'nonEmptyString' },
    handler: (
      event,
      payload: {
        tab: unknown;
        title: string;
        aspectRatio: number;
        chromeHeight?: number;
        preferredContentWidth?: number;
        preferredContentHeight?: number;
      },
    ) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, error: 'Window manager unavailable' };
      }
      const sourceWin = BrowserWindow.fromWebContents(event.sender);
      const sourceWindowId = macWindowManager.getWindowIdForWebContents(event.sender) ?? undefined;
      const record = sourceWindowId ? (macWindowManager.getWindowRecord(sourceWindowId) ?? undefined) : undefined;
      const primaryDisplay = screen.getPrimaryDisplay();
      const ctx: MacWindowDisplayContext = sourceWin && !sourceWin.isDestroyed()
        ? resolveDisplayContextForWindow(sourceWin, record)
        : {
            displayId: primaryDisplay.id,
            displayLabel: primaryDisplay.internal ? '内建显示器' : '当前屏幕',
            workArea: { ...primaryDisplay.workArea },
          };
      const created = macWindowManager.createFloatingWindow({
        title: payload.title,
        tab: payload.tab,
        aspectRatio: Number(payload.aspectRatio),
        chromeHeight: typeof payload.chromeHeight === 'number' ? payload.chromeHeight : undefined,
        preferredContentWidth: typeof payload.preferredContentWidth === 'number' ? payload.preferredContentWidth : undefined,
        preferredContentHeight: typeof payload.preferredContentHeight === 'number' ? payload.preferredContentHeight : undefined,
        sourceWindowId,
        displayContext: ctx,
      });
      return { ok: true, windowId: created.windowId };
    },
  },
  {
    channel: 'zterm:window:get-floating-payload',
    handler: (event, payload?: { windowId?: string }) => {
      if (screenshotHelperOnlyMode || !macWindowManager) {
        return { ok: false, payload: null };
      }
      const windowId = macWindowManager.getWindowIdForWebContents(event.sender) ?? payload?.windowId;
      if (!windowId) {
        return { ok: false, payload: null };
      }
      return { ok: true, payload: macWindowManager.getFloatingPayload(windowId) };
    },
  },
  {
    channel: DESKTOP_GATEWAY_COMMAND_CHANNEL,
    handler: (_event, wire) => desktopCommandHandler.execute(wire),
  },
  {
    channel: 'zterm:clipboard:read-text',
    handler: () => clipboard.readText(),
  },
  {
    channel: 'zterm:clipboard:write-text',
    invalidates: CLIPBOARD_READ_CHANNELS,
    handler: (_event, text: string) => {
      if (typeof text === 'string') {
        clipboard.writeText(text);
      }
    },
  },
  {
    channel: 'zterm:clipboard:read-image-png',
    handler: () => readMacClipboardPngBase64(),
  },
  {
    channel: 'zterm:clipboard:write-image-png',
    invalidates: CLIPBOARD_READ_CHANNELS,
    handler: (_event, base64: string) => {
      if (typeof base64 === 'string' && base64.length > 0) {
        const img = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));
        if (!img.isEmpty()) {
          clipboard.writeImage(img);
        }
      }
    },
  },
  {
    channel: 'zterm:media:ask-microphone',
    handler: async () => {
      if (process.platform === 'darwin' && typeof systemPreferences.askForMediaAccess === 'function') {
        return systemPreferences.askForMediaAccess('microphone');
      }
      return true;
    },
  },
  {
    channel: 'zterm:permissions:check-all',
    handler: () => checkAllMacPermissions(),
  },
  {
    channel: 'zterm:permissions:request',
    schema: { id: 'nonEmptyString' },
    handler: (_event, payload: { id: MacPermissionId }) => requestMacPermission(payload.id),
  },
  {
    channel: 'zterm:app-update:get-info',
    handler: () => getMacAppVersionInfo(),
  },
  {
    channel: 'zterm:app-update:check',
    handler: (_event, payload?: { manifestUrl?: string }) => checkForMacUpdates(payload),
  },
  {
    channel: 'zterm:app-update:get-staged',
    handler: () => getStagedMacUpdate(),
  },
  {
    channel: 'zterm:app-update:stage-silent',
    handler: (_event, payload: { versionName: string; versionCode: number; resolvedPackageUrl: string; releaseNotes?: string }) =>
      stageMacUpdateSilently(payload),
  },
  {
    channel: 'zterm:app-update:install',
    schema: { packageUrl: 'nonEmptyString' },
    handler: (event, payload: { packageUrl: string }) =>
      installMacUpdate(payload.packageUrl, (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('zterm:app-update:progress', progress);
        }
      }),
  },
  {
    channel: 'zterm:panel:capture-screenshot',
    invalidates: CLIPBOARD_READ_CHANNELS,
    handler: async (event, payload: { rect: { x: number; y: number; width: number; height: number } }) => {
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
      const size = image.getSize();
      return {
        ok: true,
        pngBase64: image.toPNG().toString('base64'),
        width: size.width,
        height: size.height,
      };
    },
  },
  {
    channel: 'zterm:panel:save-screenshot',
    handler: async (_event, payload: { pngBase64: string; fileName?: string }) => {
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
    },
  },
  {
    channel: 'zterm:diagnostics:write-report',
    handler: async (_event, payload: unknown) => {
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
    },
  },
  {
    channel: 'zterm:network:list-interfaces',
    handler: () => {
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
    },
  },
  {
    channel: 'zterm:file-hub:select-files',
    handler: async () => {
      try {
        const result = await dialog.showOpenDialog({
          title: '选择要投放到中转站的文件',
          properties: ['openFile', 'multiSelections'],
        });
        if (result.canceled || result.filePaths.length === 0) {
          return { ok: false, canceled: true, paths: [] };
        }
        return { ok: true, paths: result.filePaths };
      } catch (err) {
        return { ok: false, paths: [], error: err instanceof Error ? err.message : String(err) };
      }
    },
  },
  {
    channel: 'zterm:file-hub:list',
    handler: async () => runZtermHubCli(['list']),
  },
  {
    channel: 'zterm:file-hub:put',
    handler: async (
      _event,
      payload: {
        filePath: string;
        targets?: string[];
        route?: 'auto' | 'direct' | 'hub' | 't2s';
        device?: string;
        message?: string;
        agent?: string;
      },
    ) => {
      const args = ['put', payload.filePath];
      if (payload.targets && payload.targets.length > 0) {
        args.push('--to', payload.targets.join(','));
      }
      if (payload.route) {
        args.push('--route', payload.route);
      }
      if (payload.device?.trim()) {
        args.push('--device', payload.device.trim());
      }
      if (payload.message?.trim()) {
        args.push('--message', payload.message.trim());
      }
      if (payload.agent?.trim()) {
        args.push('--agent', payload.agent.trim());
      }
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:file-hub:get',
    handler: async (_event, payload: { itemId: string; outDir?: string }) => {
      const args = ['get', payload.itemId];
      if (payload.outDir?.trim()) {
        args.push('--out', payload.outDir.trim());
      }
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:file-hub:rm',
    handler: async (_event, payload: { itemId: string }) => runZtermHubCli(['rm', payload.itemId]),
  },
  {
    channel: 'zterm:file-hub:storage-list',
    handler: async () => runZtermHubCli(['storage', 'list']),
  },
  {
    channel: 'zterm:file-hub:storage-register',
    handler: async (
      _event,
      payload: {
        device: string;
        rootPath: string;
        storageKind?: 'nas' | 'server' | 'custom';
        shareDirName?: string;
        localMountPath?: string;
        label?: string;
        setDefault?: boolean;
      },
    ) => {
      const args = ['storage', 'register', payload.device.trim(), '--root', payload.rootPath.trim()];
      if (payload.storageKind) {
        args.push('--kind', payload.storageKind);
      }
      if (payload.shareDirName?.trim()) {
        args.push('--share-dir', payload.shareDirName.trim());
      }
      if (payload.localMountPath?.trim()) {
        args.push('--mount', payload.localMountPath.trim());
      }
      if (payload.label?.trim()) {
        args.push('--label', payload.label.trim());
      }
      if (payload.setDefault) {
        args.push('--default');
      }
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:file-hub:config-get',
    handler: async () => runZtermHubCli(['config', 'show']),
  },
  {
    channel: 'zterm:file-hub:config-set',
    handler: async (
      _event,
      payload: {
        deviceId?: string;
        rootPath?: string;
        shareDirName?: string;
        localMountRoot?: string;
      },
    ) => {
      const args = ['config', 'set'];
      if (payload.deviceId?.trim()) {
        args.push('--device', payload.deviceId.trim());
      }
      if (payload.rootPath?.trim()) {
        args.push('--root', payload.rootPath.trim());
      }
      if (payload.shareDirName?.trim()) {
        args.push('--share-dir', payload.shareDirName.trim());
      }
      if (payload.localMountRoot?.trim()) {
        args.push('--mount', payload.localMountRoot.trim());
      }
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:clipboard-hub:list',
    handler: () => {
      captureCurrentClipboardEntry();
      return {
        ok: true,
        localItems: readJsonArrayFile<ClipboardHistoryItem>(localClipboardHistoryPath()),
        sharedItems: readJsonArrayFile<ClipboardHistoryItem>(sharedClipboardPath()),
        quickPhrases: readJsonArrayFile<QuickPhraseItem>(quickPhrasesPath()),
      };
    },
  },
  {
    channel: 'zterm:clipboard-hub:share',
    handler: (_event, payload: { item: ClipboardHistoryItem }) => {
      const targetPath = sharedClipboardPath();
      const existing = readJsonArrayFile<ClipboardHistoryItem>(targetPath);
      const next = upsertClipboardHistoryEntry(
        existing,
        {
          ...payload.item,
          shared: true,
          sourceDevice: payload.item.sourceDevice || hostname(),
          updatedAtMs: Date.now(),
        },
        100,
      );
      writeJsonArrayFile(targetPath, next);
      return { ok: true, sharedItems: next };
    },
  },
  {
    channel: 'zterm:clipboard-hub:save-phrase',
    handler: (_event, payload: { phraseId?: string; title: string; content: string }) => {
      const targetPath = quickPhrasesPath();
      const existing = readJsonArrayFile<QuickPhraseItem>(targetPath);
      const next = upsertQuickPhrase(existing, payload);
      writeJsonArrayFile(targetPath, next);
      return { ok: true, quickPhrases: next };
    },
  },
  {
    channel: 'zterm:clipboard-hub:delete-phrase',
    handler: (_event, payload: { phraseId: string }) => {
      const targetPath = quickPhrasesPath();
      const existing = readJsonArrayFile<QuickPhraseItem>(targetPath);
      const next = removeQuickPhrase(existing, payload.phraseId);
      writeJsonArrayFile(targetPath, next);
      return { ok: true, quickPhrases: next };
    },
  },
  {
    channel: 'zterm:clipboard-hub:clear-local',
    handler: () => {
      writeJsonArrayFile(localClipboardHistoryPath(), []);
      return { ok: true, localItems: [] };
    },
  },
];

function localClipboardHistoryPath(): string {
  return path.join(homedir(), '.zterm', 'clipboard-history.json');
}

function quickPhrasesPath(): string {
  return path.join(homedir(), '.zterm', 'quick-phrases.json');
}

function resolveConfiguredMountDir(): string | null {
  try {
    const configPath = path.join(homedir(), '.zterm', 'file-hub-config.json');
    if (!existsSync(configPath)) return null;
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as {
      localMountRoot?: unknown;
      defaultStorageDeviceId?: unknown;
      registeredStorageDevices?: Array<{ deviceId?: unknown; localMountPath?: unknown }>;
    };
    const defaultDeviceMount =
      typeof raw.defaultStorageDeviceId === 'string' && Array.isArray(raw.registeredStorageDevices)
        ? raw.registeredStorageDevices.find((item) => item?.deviceId === raw.defaultStorageDeviceId)?.localMountPath
        : undefined;
    const candidate =
      typeof raw.localMountRoot === 'string' && raw.localMountRoot.trim()
        ? raw.localMountRoot.trim()
        : typeof defaultDeviceMount === 'string' && defaultDeviceMount.trim()
          ? defaultDeviceMount.trim()
          : '';
    if (!candidate) return null;
    const expanded = candidate === '~'
      ? homedir()
      : candidate.startsWith('~/')
        ? path.join(homedir(), candidate.slice(2))
        : candidate;
    return existsSync(expanded) ? expanded : null;
  } catch {
    return null;
  }
}

function sharedClipboardPath(): string {
  const configuredMount = resolveConfiguredMountDir();
  if (configuredMount) {
    mkdirSync(configuredMount, { recursive: true });
    return path.join(configuredMount, 'shared-clipboard.json');
  }
  const t2sMountHub = path.join(homedir(), 'Mounts', 't2s-nvme11', 'zterm-hub');
  if (existsSync(path.join(homedir(), 'Mounts', 't2s-nvme11'))) {
    mkdirSync(t2sMountHub, { recursive: true });
    return path.join(t2sMountHub, 'shared-clipboard.json');
  }
  return path.join(homedir(), '.zterm', 'shared-clipboard.json');
}

function readJsonArrayFile<T>(filePath: string): T[] {
  try {
    if (!existsSync(filePath)) return [];
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeJsonArrayFile<T>(filePath: string, items: readonly T[]): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

let lastCapturedClipboardSignature = '';

function captureCurrentClipboardEntry(): void {
  try {
    const img = clipboard.readImage();
    if (!img.isEmpty()) {
      const pngBase64 = img.toPNG().toString('base64');
      const sig = `img:${pngBase64.length}:${pngBase64.slice(0, 64)}`;
      if (sig === lastCapturedClipboardSignature) return;
      lastCapturedClipboardSignature = sig;
      const nowMs = Date.now();
      const existing = readJsonArrayFile<ClipboardHistoryItem>(localClipboardHistoryPath());
      const next = upsertClipboardHistoryEntry(existing, {
        entryId: `clip-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'image',
        imagePngBase64: pngBase64,
        sourceDevice: hostname(),
        createdAt: new Date(nowMs).toISOString(),
        updatedAtMs: nowMs,
      });
      writeJsonArrayFile(localClipboardHistoryPath(), next);
      return;
    }

    const text = clipboard.readText();
    if (!text) return;
    const sig = `txt:${text.length}:${text}`;
    if (sig === lastCapturedClipboardSignature) return;
    lastCapturedClipboardSignature = sig;
    const nowMs = Date.now();
    const existing = readJsonArrayFile<ClipboardHistoryItem>(localClipboardHistoryPath());
    const next = upsertClipboardHistoryEntry(existing, {
      entryId: `clip-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'text',
      text,
      sourceDevice: hostname(),
      createdAt: new Date(nowMs).toISOString(),
      updatedAtMs: nowMs,
    });
    writeJsonArrayFile(localClipboardHistoryPath(), next);
  } catch {
    // ignore transient clipboard read errors
  }
}

let clipboardPollTimer: ReturnType<typeof setInterval> | null = null;

const execFileAsync = promisify(execFile);

function resolveZtermCliBinary(): string {
  const candidates = ['/opt/homebrew/bin/zterm', '/usr/local/bin/zterm', 'zterm'];
  for (const candidate of candidates) {
    if (candidate === 'zterm' || existsSync(candidate)) {
      return candidate;
    }
  }
  return 'zterm';
}

async function runZtermHubCli(args: string[]): Promise<Record<string, unknown>> {
  try {
    const bin = resolveZtermCliBinary();
    const { stdout } = await execFileAsync(bin, ['hub', ...args, '--json'], {
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}`,
      },
    });
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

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
      createRestorePillWindow: createRestorePillBrowserWindow,
      resolveDisplayContextForWindow,
    });
    installMainAppMenu(macWindowManager);
  }

  ipcMain.on('zterm:remote-window:capture-shortcuts', (event, active: boolean) => {
    if (active) {
      capturedShortcutWebContents.add(event.sender.id);
    } else {
      capturedShortcutWebContents.delete(event.sender.id);
      interceptedDownCodes.delete(event.sender.id);
    }
    syncHotkeyTapState();
  });

  registerDesktopGatewayCommandTable(
    desktopCommandHandler,
    MAC_DESKTOP_GATEWAY_COMMAND_TABLE,
    (msg) => new DesktopGatewayError('INVALID_PARAMS', msg),
  );
  registerIpcEndpointTable(ipcMain, MAC_MAIN_IPC_ENDPOINT_TABLE);
  registerMacFileSystemIpcHandlers(ipcMain, {
    service: localFileSystem,
    showOpenDialog: (options) => dialog.showOpenDialog(options),
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
  });

  captureCurrentClipboardEntry();
  clipboardPollTimer = setInterval(captureCurrentClipboardEntry, 1500);

  if (!screenshotHelperOnlyMode) {
    macWindowManager?.restoreWindows();
    screen.on('display-added', broadcastLocalDisplaysChanged);
    screen.on('display-removed', broadcastLocalDisplaysChanged);
    screen.on('display-metrics-changed', broadcastLocalDisplaysChanged);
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
  if (clipboardPollTimer) {
    clearInterval(clipboardPollTimer);
    clipboardPollTimer = null;
  }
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
