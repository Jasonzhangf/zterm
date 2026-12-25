// @policy-table
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces } from 'node:os';
import {
  computeClipboardContentHash,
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
  type MacWindowCloseChoice,
  type MacWindowDisplayContext,
  type MacWindowManager,
  type MacWindowRecord,
} from './window-manager.js';
import { createFloatingOrbBrowserWindow as createFloatingOrbWindow } from './floating-orb-window.js';
import {
  MAC_HOTKEY_BLUR_GRACE_MS,
  resolveSwallowedHotkeyTargetAction,
} from './hotkey-tap-policy.js';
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
import { ensureEmbeddedMacDaemonInstalledAndRunning, launchEmbeddedMacDaemonHost } from './embedded-daemon.js';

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
const daemonHostOnlyMode = process.argv.includes('--zterm-daemon-host');
// Advertise Tailscale/VPN 100.x host IPs in WebRTC ICE instead of masking them behind .local mDNS.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Gate experimental Chromium 126 H.265 WebRTC flags behind explicit opt-in so H.264/Windows
// and legacy H.265 negotiation stay rock-solid by default.
((process.env.ZTERM_ENABLE_EXPERIMENTAL_H265 === '1') ? (() => {
  app.commandLine.appendSwitch('enable-features', 'WebRtcAllowH265Receive,WebRtcAllowH265Send,PlatformHEVCDecoderSupport');
})() : undefined);
const remoteDebugArg = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='));
((remoteDebugArg) ? (() => {
  const port = remoteDebugArg.split('=')[1];
  ((port) ? (() => { app.commandLine.appendSwitch('remote-debugging-port', port); })() : undefined);
})() : undefined);
let screenshotHelperServer: ScreenshotHelperServerController | null = null;
let screenshotHelperWindow: BrowserWindow | null = null;
let macWindowManager: MacWindowManager | null = null;

process.on('uncaughtException', (err) => {
  console.error('[MAIN UNCAUGHT]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[MAIN UNHANDLED REJECTION]', err);
});

const MAC_INPUT_DIAG_LOG_PATH = path.join(homedir(), '.zterm', 'mac-input-diag.log');
const MAC_INPUT_DIAG_MAX_BYTES = 64 * 1024;

function writeMacInputDiag(entry: Record<string, unknown>): void {
  try {
    const dir = path.dirname(MAC_INPUT_DIAG_LOG_PATH);
    ((!existsSync(dir)) ? (() => {
      mkdirSync(dir, { recursive: true });
    })() : undefined);
    const shouldReset = existsSync(MAC_INPUT_DIAG_LOG_PATH)
      && statSync(MAC_INPUT_DIAG_LOG_PATH).size > MAC_INPUT_DIAG_MAX_BYTES;
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`;
    ((shouldReset) ? (() => {
      writeFileSync(MAC_INPUT_DIAG_LOG_PATH, line, 'utf8');
    })() : (() => {
      appendFileSync(MAC_INPUT_DIAG_LOG_PATH, line, 'utf8');
    })());
  } catch {
    // best-effort bounded diagnostic log
  }
}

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
  ((process.platform === 'darwin') ? (() => {
    app.dock?.setMenu(menu);
  })() : undefined);
}

function createScreenshotHelperWindow() {
return (screenshotHelperWindow && !screenshotHelperWindow.isDestroyed()) ? (() => {
    screenshotHelperWindow.show();
    screenshotHelperWindow.focus();
    return screenshotHelperWindow;
  })() : (() => {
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
})();
}

function installMainAppMenu(manager: MacWindowManager) {
  const menu = Menu.buildFromTemplate(createMacWindowMenuTemplate({
    newTab: () => BrowserWindow.getFocusedWindow()?.webContents.send('zterm:mac-menu:new-tab'),
    newWindow: () => manager.createWindow(),
    onShortcut: (spec) => {
const focused = BrowserWindow.getFocusedWindow();
return (!focused || focused.isDestroyed()) ? (() => { return; })() : (() => {
const contents = focused.webContents;
return (capturedShortcutWebContents.has(contents.id)) ? (() => {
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
        ((spec.code === 'KeyV') ? (() => {
          writeMacInputDiag({
            src: 'menu-shortcut',
            phase: 'down',
            code: spec.code,
            metaKey,
            textLen: clipboardText ? clipboardText.length : 0,
            winId: focused.webContents.id,
          });
        })() : undefined);
        contents.send('zterm:remote-window:intercepted-key', {
          phase: 'down',
          ...base,
          ...(clipboardText ? { clipboardText } : {}),
        });
        setTimeout(() => {
          ((!contents.isDestroyed()) ? (() => {
            contents.send('zterm:remote-window:intercepted-key', {
              phase: 'up',
              ...base,
            });
          })() : undefined);
        }, 15);
        return;
      })() : (() => {
((spec.localAction) ? (() => {
        contents[spec.localAction]();
      })() : undefined);
})();
})();
},
  }));
  Menu.setApplicationMenu(menu);
  ((process.platform === 'darwin') ? (() => {
    app.dock?.setMenu(Menu.buildFromTemplate([
      {
        label: '新建独立窗口',
        click: () => manager.createWindow(),
      },
      {
        label: '在全部屏幕各开独立窗口',
        click: () => {
          const liveDisplays = new Map(screen.getAllDisplays().map((d) => [d.id, d]));
          __policyT1: for (const info of listLocalMacDisplays()) {
            const disp = liveDisplays.get(info.displayId);
            for (let __policyOnce6 = (!disp) ? 1 : 0; __policyOnce6-- > 0;) { continue __policyT1; }
            const liveDisp = disp!;
            manager.createWindowOnDisplay({
              displayId: liveDisp.id,
              bounds: { ...liveDisp.workArea },
              title: `ZTerm · ${info.label}`,
              layoutPreset: info.recommendedLayout,
            });
          }
        },
      },
    ]));
  })() : undefined);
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
    __policySw1: {
const __policyDisc1 = (ch);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('&');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return '&amp;';
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('<');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return '&lt;';
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('>');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return '&gt;';
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('"');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return '&quot;';
}
__policyActive1 = __policyActive1 || true;
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return '&#39;';
}
}
    return ch;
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
    ((url.startsWith('zterm-pill://restore')) ? (() => {
      event.preventDefault();
      options.onRestore();
    })() : undefined);
  });
  const safeLabel = escapeHtmlText(options.displayLabel || '当前屏幕');
  const html = `<!doctype html><html><body style="margin:0;background:#0f172a;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;"><button type="button" onclick="window.location.href='zterm-pill://restore'" style="width:100%;height:100%;border:1px solid rgba(56,189,248,0.55);border-radius:10px;background:linear-gradient(135deg,#0f172a,#1e293b);color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:0 12px;"><span>${safeLabel}</span><span style="color:#38bdf8;">点击展开</span></button></body></html>`;
  void pill.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    close: () => {
      ((!pill.isDestroyed()) ? (() => { pill.close(); })() : undefined);
    },
    isDestroyed: () => pill.isDestroyed(),
  };
}

function handleWindowDisplayActionFromIpc(
  sender: Electron.WebContents,
  action: MacWindowActionName | 'get-state',
  floatingOptions?: { aspectRatio?: number; chromeHeight?: number },
) {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
    return { ok: false, error: 'Window manager unavailable' };
  })() : (() => {
const win = BrowserWindow.fromWebContents(sender);
const windowId = macWindowManager.getWindowIdForWebContents(sender);
return (!win || win.isDestroyed() || !windowId) ? (() => {
    return { ok: false, error: 'Window unavailable' };
  })() : (() => {
const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
const ctx = resolveDisplayContextForWindow(win, record);
return (action === 'get-state') ? (() => {
    return { ok: true, state: macWindowManager.getWindowDisplayState(windowId, ctx) };
  })() : (() => {
const state = macWindowManager.applyWindowDisplayAction(windowId, action, ctx, floatingOptions);
return state ? { ok: true, state } : { ok: false, error: 'Window action failed' };
})();
})();
})();
}

function broadcastLocalDisplaysChanged() {
return (screenshotHelperOnlyMode) ? (() => { return; })() : (() => {
const displays = listLocalMacDisplays();
for (const win of BrowserWindow.getAllWindows()) {
    ((!win.isDestroyed()) ? (() => {
      win.webContents.send('zterm:displays:changed', displays);
    })() : undefined);
  }
macWindowManager?.broadcastDisplayState();
})();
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
    for (let __policyOnce10 = (existsSync(candidate)) ? 1 : 0; __policyOnce10-- > 0;) { return candidate; }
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
return (!input.isKeyDown
    || !input.metaKey
    || input.ctrlKey
    || input.altKey
    || input.shiftKey
    || (input.code !== 'KeyV' && (input.key || '').toLowerCase() !== 'v')) ? (() => {
    return undefined;
  })() : (() => {
try {
    const formats = clipboard.availableFormats();
    for (let __policyOnce3 = (!formats.some((f) => f.startsWith('image/'))) ? 1 : 0; __policyOnce3-- > 0;) {
      const text = clipboard.readText();
      for (let __policyOnce11 = (text) ? 1 : 0; __policyOnce11-- > 0;) { return text; }
    }
  } catch {
    // ignore clipboard read errors
  }
return undefined;
})();
}

function ensureHotkeyTapStarted(): void {
return (process.platform !== 'darwin' || hotkeyTapChild || hotkeyTapUnavailable) ? (() => { return; })() : (() => {
const bin = resolveHotkeyTapBinary();
return (!bin) ? (() => {
    hotkeyTapUnavailable = true;
    return;
  })() : (() => {
const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] });
hotkeyTapChild = child;
let stdoutBuf = '';
child.stdout?.setEncoding('utf8');
child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk;
    let idx = stdoutBuf.indexOf('\n');
    __policyT2: while (idx >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      idx = stdoutBuf.indexOf('\n');
      for (let __policyOnce12 = (!line) ? 1 : 0; __policyOnce12-- > 0;) { continue __policyT2; }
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
        ((msg.type === 'status') ? (() => {
          writeMacInputDiag({ src: 'hotkey-tap', phase: 'status', action: msg.ok ? 'ok' : 'unavailable' });
        })() : undefined);
        ((msg.type === 'status' && msg.ok === false) ? (() => {
          hotkeyTapUnavailable = true;
        })() : (() => { ((msg.type === 'key' && msg.phase && msg.code) ? (() => {
          const focused = BrowserWindow.getFocusedWindow();
          const focusedCaptured = Boolean(focused && !focused.isDestroyed() && capturedShortcutWebContents.has(focused.webContents.id));
          const recentBlur = lastCapturedBlur;
          const hasRecentCapturedBlur = Boolean(
            recentBlur
            && Date.now() - recentBlur.atMs <= MAC_HOTKEY_BLUR_GRACE_MS
            && capturedShortcutWebContents.has(recentBlur.webContentsId),
          );
          const blurredWin = hasRecentCapturedBlur && recentBlur
            ? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === recentBlur.webContentsId) ?? null
            : null;
          const targetAction = resolveSwallowedHotkeyTargetAction({
            focusedWindowCaptured: focusedCaptured,
            hasRecentCapturedBlur,
            lastCapturedWindowAlive: Boolean(blurredWin && blurredWin.isVisible()),
          });
          const targetWin = targetAction === 'focused-window'
            ? focused
            : targetAction === 'recent-blurred-captured-window'
              ? blurredWin
              : null;
          ((msg.code === 'KeyV') ? (() => {
            writeMacInputDiag({
              src: 'hotkey-tap',
              phase: msg.phase,
              code: msg.code,
              metaKey: Boolean(msg.metaKey),
              action: targetAction,
              winId: targetWin?.webContents.id ?? null,
            });
          })() : undefined);
          ((targetWin && !targetWin.isDestroyed()) ? (() => {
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
            targetWin.webContents.send('zterm:remote-window:intercepted-key', {
              phase: msg.phase,
              key: msg.key ?? '',
              code: msg.code,
              metaKey,
              ctrlKey,
              altKey,
              shiftKey,
              ...(clipboardText ? { clipboardText } : {}),
            });
          })() : undefined);
        })() : undefined); })());
      } catch {
        // ignore malformed tap line
      }
    }
  });
child.on('exit', () => {
    ((hotkeyTapChild === child) ? (() => {
      hotkeyTapChild = null;
      hotkeyTapEnabled = false;
    })() : undefined);
  });
})();
})();
}

function syncHotkeyTapState(): void {
const focused = BrowserWindow.getFocusedWindow();
const shouldEnable = Boolean(focused && capturedShortcutWebContents.has(focused.webContents.id));
((shouldEnable) ? (() => {
    ensureHotkeyTapStarted();
  })() : undefined);
return (!hotkeyTapChild?.stdin?.writable) ? (() => { return; })() : (shouldEnable === hotkeyTapEnabled) ? (() => { return; })() : (() => {
hotkeyTapEnabled = shouldEnable;
hotkeyTapChild.stdin.write(shouldEnable ? 'enable\n' : 'disable\n');
})();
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
    ((contentsId === undefined || key.startsWith(`${contentsId}:`)) ? (() => {
      clearTimeout(timer);
      interceptedAutoReleaseTimers.delete(key);
    })() : undefined);
  }
}

let lastCapturedBlur: { webContentsId: number; atMs: number } | null = null;
let hotkeyTapWakeTimer: ReturnType<typeof setTimeout> | null = null;

function restartHotkeyTapAfterWake(): void {
  const prev = hotkeyTapChild;
  hotkeyTapChild = null;
  hotkeyTapEnabled = false;
  hotkeyTapUnavailable = false;
  ((prev) ? (() => {
    try {
      prev.stdin?.write('quit\n');
      prev.kill();
    } catch {
      // ignore stale tap cleanup errors
    }
  })() : undefined);
  ((hotkeyTapWakeTimer) ? (() => {
    clearTimeout(hotkeyTapWakeTimer);
  })() : undefined);
  hotkeyTapWakeTimer = setTimeout(() => {
    hotkeyTapWakeTimer = null;
    syncHotkeyTapState();
  }, 300);
}

app.on('browser-window-focus', (_event, win) => {
  lastCapturedBlur = null;
  writeMacInputDiag({
    src: 'browser-window-focus',
    winId: win && !win.isDestroyed() ? win.webContents.id : null,
    captured: Boolean(win && !win.isDestroyed() && capturedShortcutWebContents.has(win.webContents.id)),
  });
  syncHotkeyTapState();
});
app.on('browser-window-blur', (_event, win) => {
  ((win && !win.isDestroyed() && capturedShortcutWebContents.has(win.webContents.id)) ? (() => {
    lastCapturedBlur = { webContentsId: win.webContents.id, atMs: Date.now() };
  })() : undefined);
  writeMacInputDiag({
    src: 'browser-window-blur',
    winId: win && !win.isDestroyed() ? win.webContents.id : null,
    captured: Boolean(win && !win.isDestroyed() && capturedShortcutWebContents.has(win.webContents.id)),
  });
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
return (!capturedShortcutWebContents.has(contents.id)) ? (() => { return; })() : (input.isComposing) ? (() => { return; })() : (input.type !== 'keyDown' && input.type !== 'keyUp') ? (() => { return; })() : (MODIFIER_CODES.has(input.code)) ? (() => { return; })() : (() => {
const keyToken = input.code || input.key;
const timerKey = `${contents.id}:${keyToken}`;
const hasModifier = Boolean(input.meta || input.control || input.alt);
let downSet = interceptedDownCodes.get(contents.id);
for (const __policyCond2 of [(input.type === 'keyDown')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      for (let __policyOnce17 = (!hasModifier) ? 1 : 0; __policyOnce17-- > 0;) { return; }
      const isLocalQuit = Boolean(input.meta && !input.control && !input.alt && !input.shift && (input.code === 'KeyQ' || input.key.toLowerCase() === 'q'));
      const isForceQuitDialog = Boolean(input.meta && input.alt && input.code === 'Escape');
      const isInputSourceSwitch = Boolean(input.control && !input.meta && !input.alt && !input.shift && (input.code === 'Space' || input.key === ' '));
      for (let __policyOnce18 = (isLocalQuit || isForceQuitDialog || isInputSourceSwitch) ? 1 : 0; __policyOnce18-- > 0;) { return; }
      ((!downSet) ? (() => {
        downSet = new Set<string>();
        interceptedDownCodes.set(contents.id, downSet);
      })() : undefined);
      downSet.add(keyToken);
      const prevTimer = interceptedAutoReleaseTimers.get(timerKey);
      ((prevTimer) ? (() => { clearTimeout(prevTimer); })() : undefined);
      ((input.meta) ? (() => {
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
            ((downSet?.delete(keyToken) && !contents.isDestroyed()) ? (() => {
              contents.send('zterm:remote-window:intercepted-key', payload);
            })() : undefined);
          }, 90),
        );
      })() : undefined);
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
      const prevTimer = interceptedAutoReleaseTimers.get(timerKey);
      ((prevTimer) ? (() => {
        clearTimeout(prevTimer);
        interceptedAutoReleaseTimers.delete(timerKey);
      })() : undefined);
      const wasIntercepted = Boolean(downSet?.delete(keyToken));
      for (let __policyOnce23 = (!hasModifier && !wasIntercepted) ? 1 : 0; __policyOnce23-- > 0;) { return; }
    } }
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
((input.code === 'KeyV') ? (() => {
  writeMacInputDiag({
    src: 'before-input',
    phase: input.type === 'keyDown' ? 'down' : 'up',
    code: input.code,
    metaKey: Boolean(input.meta),
    isComposing: Boolean(input.isComposing),
    textLen: clipboardText ? clipboardText.length : 0,
    winId: contents.id,
  });
})() : undefined);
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
})();
});
});

let cachedClipboardImage: { fingerprint: string; base64: string } | null = null;
function computeFastBufFingerprint(buf: Buffer): string {
const len = buf.length;
return (len === 0) ? (() => { return ''; })() : (() => {
const head = buf.subarray(0, Math.min(64, len)).toString('hex');
const midStart = Math.max(0, Math.floor(len / 2) - 32);
const mid = buf.subarray(midStart, Math.min(len, midStart + 64)).toString('hex');
const tail = buf.subarray(Math.max(0, len - 64), len).toString('hex');
return `${len}:${head}:${mid}:${tail}`;
})();
}

function readMacClipboardPngBase64(): string | null {
const formats = clipboard.availableFormats();
return (!formats.some((f) => f.startsWith('image/'))) ? (() => {
    cachedClipboardImage = null;
    return null;
  })() : (() => {
const rawPng = clipboard.readBuffer('public.png');
return (rawPng && rawPng.length > 0) ? (() => {
const fp = `png:${computeFastBufFingerprint(rawPng)}`;
return (cachedClipboardImage?.fingerprint === fp) ? (() => { return cachedClipboardImage.base64; })() : (() => {
const base64 = rawPng.toString('base64');
cachedClipboardImage = { fingerprint: fp, base64 };
return base64;
})();
})() : (() => {
const rawTiff = clipboard.readBuffer('public.tiff');
return (rawTiff && rawTiff.length > 0) ? (() => {
const fp = `tiff:${computeFastBufFingerprint(rawTiff)}`;
return (cachedClipboardImage?.fingerprint === fp) ? (() => { return cachedClipboardImage.base64; })() : (() => {
const img = clipboard.readImage();
return (!img || img.isEmpty()) ? (() => { return null; })() : (() => {
const base64 = img.toPNG().toString('base64');
cachedClipboardImage = { fingerprint: fp, base64 };
return base64;
})();
})();
})() : (() => {
const img = clipboard.readImage();
return (!img || img.isEmpty()) ? (() => { return null; })() : (() => {
const sz = img.getSize();
const fp = `img:${sz.width}x${sz.height}:${formats.join(',')}`;
return (cachedClipboardImage?.fingerprint === fp) ? (() => { return cachedClipboardImage.base64; })() : (() => {
const base64 = img.toPNG().toString('base64');
cachedClipboardImage = { fingerprint: fp, base64 };
return base64;
})();
})();
})();
})();
})();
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
return (!result.ok) ? (() => { throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'directory read failed'); })() : (async () => {
return { path: result.path, entries: result.entries };
})();
},
  },
  {
    command: 'desktop.createWindow',
    handler: () => {
return (screenshotHelperOnlyMode) ? (() => {
        throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'Window creation is unavailable in screenshot-helper mode');
      })() : (() => {
const created = macWindowManager?.createWindow();
return (!created) ? (() => { throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', 'MacWindowManager is not initialized'); })() : (() => {
return { windowId: created.windowId };
})();
})();
},
  },
  {
    command: 'desktop.readFile',
    schema: { filePath: 'nonEmptyString' },
    invalidParamsMessage: 'filePath required',
    handler: async (params: { filePath: string }) => {
const result = await localFileSystem.readFile(params.filePath);
return (!result.ok) ? (() => { throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'file read failed'); })() : (async () => {
return { dataBase64: result.dataBase64, size: result.size };
})();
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
return (!alphaSmokeMode) ? (() => {
        throw new Error('Local tmux smoke force-close is unavailable outside alpha smoke mode');
      })() : (() => {
return localTmuxManager.forceCloseForSmoke(payload.clientId);
})();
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
return (screenshotHelperOnlyMode) ? (() => {
        return { ok: false, error: 'Window creation is unavailable in screenshot-helper mode' };
      })() : (() => {
const created = macWindowManager?.createWindow();
return created
        ? { ok: true, windowId: created.windowId }
        : { ok: false, error: 'MacWindowManager is not initialized' };
})();
},
  },
  {
    channel: 'zterm:window:create-on-display',
    schema: { displayId: 'positiveInt' },
    handler: (_event, payload: { displayId: number; layoutPreset?: string }) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Window creation is unavailable' };
      })() : (() => {
const disp = screen.getAllDisplays().find((d) => d.id === Number(payload.displayId));
const info = listLocalMacDisplays().find((d) => d.displayId === Number(payload.displayId));
return (!disp || !info) ? (() => {
        return { ok: false, error: 'Target display not found' };
      })() : (() => {
const created = macWindowManager.createWindowOnDisplay({
        displayId: disp.id,
        bounds: { ...disp.workArea },
        title: `ZTerm · ${info.label}`,
        layoutPreset: typeof payload.layoutPreset === 'string' && payload.layoutPreset.trim()
          ? payload.layoutPreset.trim()
          : info.recommendedLayout,
      });
return { ok: true, windowId: created.windowId, displays: listLocalMacDisplays() };
})();
})();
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
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Display projection is unavailable' };
      })() : (() => {
const rawTargets = Array.isArray(payload?.targets) ? payload.targets : [];
const liveDisplays = new Map(screen.getAllDisplays().map((d) => [d.id, d]));
const displayInfos = new Map(listLocalMacDisplays().map((d) => [d.displayId, d]));
const requests = rawTargets
        .map((t) => {
const disp = liveDisplays.get(Number(t?.displayId));
const info = displayInfos.get(Number(t?.displayId));
return (!disp || !info) ? (() => { return null; })() : (() => {
return {
            displayId: disp.id,
            bounds: { ...disp.workArea },
            title: `ZTerm · ${info.label}`,
            layoutPreset: typeof t?.layoutPreset === 'string' && t.layoutPreset.trim()
              ? t.layoutPreset.trim()
              : info.recommendedLayout,
            windowId: info.projectedWindowId,
          };
})();
})
        .filter((item): item is NonNullable<typeof item> => item !== null);
const projected = macWindowManager.projectDisplays(requests);
return { ok: true, projected, displays: listLocalMacDisplays() };
})();
},
  },
  {
    channel: 'zterm:displays:close',
    schema: { displayId: 'positiveInt' },
    handler: (_event, payload: { displayId: number }) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Display projection is unavailable' };
      })() : (() => {
const closed = macWindowManager.closeProjectedDisplay(payload.displayId);
return { ok: true, closed, displays: listLocalMacDisplays() };
})();
},
  },
  {
    channel: 'zterm:window:list-instances',
    handler: () => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, instances: [] };
      })() : (() => {
return {
        ok: true,
        instances: macWindowManager.listWindowInstances(),
        displays: listLocalMacDisplays(),
      };
})();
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
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, instances: [] };
      })() : (() => {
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
})();
},
  },
  {
    channel: 'zterm:window:highlight',
    schema: { windowId: 'nonEmptyString' },
    handler: (_event, payload: { windowId: string }) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Window highlight is unavailable' };
      })() : (() => {
const highlighted = macWindowManager.highlightWindow(payload.windowId);
return { ok: highlighted, instances: macWindowManager.listWindowInstances() };
})();
},
  },
  {
    channel: 'zterm:window:apply-layout-preset',
    schema: { windowId: 'nonEmptyString', layoutPreset: 'nonEmptyString' },
    handler: (_event, payload: { windowId: string; layoutPreset: string }) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Window layout switching is unavailable' };
      })() : (() => {
const applied = macWindowManager.applyWindowLayoutPreset(payload.windowId, payload.layoutPreset.trim());
return { ok: applied, instances: macWindowManager.listWindowInstances() };
})();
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
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Window manager unavailable' };
      })() : (() => {
const win = BrowserWindow.fromWebContents(event.sender);
const windowId = macWindowManager.getWindowIdForWebContents(event.sender);
return (!win || win.isDestroyed() || !windowId) ? (() => {
        return { ok: false, error: 'Window unavailable' };
      })() : (() => {
const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
const ctx = resolveDisplayContextForWindow(win, record);
const aspectRatio = Number(payload?.aspectRatio);
return (!Number.isFinite(aspectRatio) || aspectRatio <= 0) ? (() => {
        return { ok: false, error: 'Invalid aspect ratio' };
      })() : (() => {
const state = macWindowManager.setFloatingAspectRatio(windowId, {
        aspectRatio,
        chromeHeight: typeof payload?.chromeHeight === 'number' ? payload.chromeHeight : undefined,
        displayContext: ctx,
      });
return state ? { ok: true, state } : { ok: false, error: 'Window is not floating' };
})();
})();
})();
},
  },
  {
    channel: 'zterm:window:set-portal-aspect',
    schema: { portalId: 'nonEmptyString' },
    handler: (event, payload?: { portalId?: string; aspectRatio?: number; chromeHeight?: number }) => {
      return (screenshotHelperOnlyMode || !macWindowManager) ? { ok: false, error: 'Window manager unavailable' } : (() => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const windowId = macWindowManager.getWindowIdForWebContents(event.sender);
        const record = windowId ? (macWindowManager.getWindowRecord(windowId) ?? undefined) : undefined;
        const primaryDisplay = screen.getPrimaryDisplay();
        const ctx: MacWindowDisplayContext = win && !win.isDestroyed()
          ? resolveDisplayContextForWindow(win, record)
          : {
              displayId: primaryDisplay.id,
              displayLabel: primaryDisplay.internal ? '内建显示器' : '当前屏幕',
              workArea: { ...primaryDisplay.workArea },
            };
        const aspectRatio = Number(payload?.aspectRatio);
        const portalId = typeof payload?.portalId === 'string' ? payload.portalId.trim() : '';
        return (!portalId || !Number.isFinite(aspectRatio) || aspectRatio <= 0)
          ? { ok: false, error: 'Invalid portal aspect ratio' }
          : {
              ok: macWindowManager.setFloatingPortalAspectRatio(portalId, {
                aspectRatio,
                chromeHeight: typeof payload?.chromeHeight === 'number' ? payload.chromeHeight : undefined,
                displayContext: ctx,
              }),
            };
      })();
    },
  },
  {
    channel: 'zterm:window:set-floating-always-on-top',
    schema: {},
    handler: (event, payload?: { alwaysOnTop?: boolean }) => {
      return (screenshotHelperOnlyMode || !macWindowManager) ? { ok: false, error: 'Window manager unavailable' } : (() => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const windowId = macWindowManager.getWindowIdForWebContents(event.sender);
        return (!win || win.isDestroyed() || !windowId) ? { ok: false, error: 'Window unavailable' } : (() => {
          const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
          const ctx = resolveDisplayContextForWindow(win, record);
          const state = macWindowManager.setFloatingAlwaysOnTop(windowId, {
            alwaysOnTop: Boolean(payload?.alwaysOnTop),
            displayContext: ctx,
          });
          return state ? { ok: true, state } : { ok: false, error: 'Window unavailable' };
        })();
      })();
    },
  },
  {
    channel: 'zterm:window:set-floating-orb',
    schema: {},
    handler: (event, payload?: { orb?: boolean }) => {
      return (screenshotHelperOnlyMode || !macWindowManager) ? { ok: false, error: 'Window manager unavailable' } : (() => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const windowId = macWindowManager.getWindowIdForWebContents(event.sender);
        return (!win || win.isDestroyed() || !windowId) ? { ok: false, error: 'Window unavailable' } : (() => {
          const record = macWindowManager.getWindowRecord(windowId) ?? undefined;
          const ctx = resolveDisplayContextForWindow(win, record);
          const state = macWindowManager.setFloatingOrb(windowId, {
            orb: Boolean(payload?.orb),
            displayContext: ctx,
          });
          return state ? { ok: true, state } : { ok: false, error: 'Window unavailable' };
        })();
      })();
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
        layout?: unknown;
      },
    ) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, error: 'Window manager unavailable' };
      })() : (() => {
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
        layout: payload.layout,
        displayContext: ctx,
      });
return { ok: true, windowId: created.windowId };
})();
},
  },
  {
    channel: 'zterm:window:detach-tab-window',
    schema: { title: 'nonEmptyString' },
    handler: (
      event,
      payload: {
        title: string;
        tab?: unknown;
        layout?: unknown;
        displayId?: number;
      },
    ) => {
      const manager = macWindowManager;
      const unavailable = screenshotHelperOnlyMode || !manager;
      const sourceWin = unavailable ? null : BrowserWindow.fromWebContents(event.sender);
      const sourceWindowId = unavailable ? undefined : (manager!.getWindowIdForWebContents(event.sender) ?? undefined);
      const record = sourceWindowId ? (manager!.getWindowRecord(sourceWindowId) ?? undefined) : undefined;
      const requestedDisplay = !unavailable && typeof payload.displayId === 'number'
        ? screen.getAllDisplays().find((d) => d.id === Number(payload.displayId))
        : undefined;
      const requestedInfo = requestedDisplay
        ? listLocalMacDisplays().find((d) => d.displayId === requestedDisplay.id)
        : undefined;
      const primaryDisplay = screen.getPrimaryDisplay();
      const ctx: MacWindowDisplayContext = requestedDisplay
        ? {
            displayId: requestedDisplay.id,
            displayLabel: requestedInfo?.label || (requestedDisplay.internal ? '内建显示器' : '外接显示器'),
            workArea: { ...requestedDisplay.workArea },
          }
        : sourceWin && !sourceWin.isDestroyed()
          ? resolveDisplayContextForWindow(sourceWin, record)
          : {
              displayId: primaryDisplay.id,
              displayLabel: primaryDisplay.internal ? '内建显示器' : '当前屏幕',
              workArea: { ...primaryDisplay.workArea },
            };
      const created = unavailable ? null : manager!.createDetachedWindow({
        title: payload.title,
        tab: payload.tab,
        layout: payload.layout,
        sourceWindowId,
        displayContext: ctx,
      });
      return created
        ? { ok: true, windowId: created.windowId }
        : { ok: false, error: 'Window manager unavailable' };
    },
  },
  {
    channel: 'zterm:window:get-floating-payload',
    handler: (event, payload?: { windowId?: string }) => {
return (screenshotHelperOnlyMode || !macWindowManager) ? (() => {
        return { ok: false, payload: null };
      })() : (() => {
const windowId = macWindowManager.getWindowIdForWebContents(event.sender) ?? payload?.windowId;
return (!windowId) ? (() => {
        return { ok: false, payload: null };
      })() : (() => {
return { ok: true, payload: macWindowManager.getFloatingPayload(windowId) };
})();
})();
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
      ((typeof text === 'string') ? (() => {
        clipboard.writeText(text);
      })() : undefined);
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
      ((typeof base64 === 'string' && base64.length > 0) ? (() => {
        const img = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));
        ((!img.isEmpty()) ? (() => {
          clipboard.writeImage(img);
        })() : undefined);
      })() : undefined);
    },
  },
  {
    channel: 'zterm:media:ask-microphone',
    handler: async () => {
return (process.platform === 'darwin' && typeof systemPreferences.askForMediaAccess === 'function') ? (() => {
        return systemPreferences.askForMediaAccess('microphone');
      })() : (() => {
return true;
})();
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
        ((!event.sender.isDestroyed()) ? (() => {
          event.sender.send('zterm:app-update:progress', progress);
        })() : undefined);
      }),
  },
  {
    channel: 'zterm:panel:capture-screenshot',
    invalidates: CLIPBOARD_READ_CHANNELS,
    handler: async (event, payload: { rect: { x: number; y: number; width: number; height: number } }) => {
const win = BrowserWindow.fromWebContents(event.sender);
return (!win || win.isDestroyed()) ? (() => {
        return { ok: false, error: 'Window unavailable' };
      })() : (async () => {
const raw = payload?.rect;
return (!raw || !Number.isFinite(raw.width) || !Number.isFinite(raw.height) || raw.width < 1 || raw.height < 1) ? (() => {
        return { ok: false, error: 'Invalid capture rectangle' };
      })() : (async () => {
const rect = {
        x: Math.max(0, Math.round(raw.x)),
        y: Math.max(0, Math.round(raw.y)),
        width: Math.max(1, Math.round(raw.width)),
        height: Math.max(1, Math.round(raw.height)),
      };
const image = await win.webContents.capturePage(rect);
return (image.isEmpty()) ? (() => {
        return { ok: false, error: 'Captured image is empty' };
      })() : (async () => {
clipboard.writeImage(image);
const size = image.getSize();
return {
        ok: true,
        pngBase64: image.toPNG().toString('base64'),
        width: size.width,
        height: size.height,
      };
})();
})();
})();
},
  },
  {
    channel: 'zterm:panel:save-screenshot',
    handler: async (_event, payload: { pngBase64: string; fileName?: string }) => {
const raw = typeof payload?.pngBase64 === 'string' ? payload.pngBase64.trim() : '';
return (!raw) ? (() => {
        return { ok: false, error: 'Empty screenshot data' };
      })() : (() => {
const ztermDownloadDir = path.join(resolveDefaultMacDownloadDir(), 'ZTerm');
mkdirSync(ztermDownloadDir, { recursive: true });
const safeName = (payload.fileName && /^[a-zA-Z0-9._-]+$/.test(payload.fileName))
        ? payload.fileName
        : `zterm-panel-${Date.now()}.png`;
const filePath = path.join(ztermDownloadDir, safeName);
writeFileSync(filePath, Buffer.from(raw, 'base64'));
return { ok: true, filePath };
})();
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
        for (let __policyOnce27 = (raw.length > 512 * 1024) ? 1 : 0; __policyOnce27-- > 0;) {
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
      __policyT3: for (const [name, entries] of Object.entries(ifaces)) {
        for (let __policyOnce28 = (!entries) ? 1 : 0; __policyOnce28-- > 0;) { continue __policyT3; }
        __policyT4: for (const entry of entries!) {
          for (let __policyOnce29 = (entry.internal || entry.family !== 'IPv4') ? 1 : 0; __policyOnce29-- > 0;) { continue __policyT4; }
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
        for (let __policyOnce30 = (result.canceled || result.filePaths.length === 0) ? 1 : 0; __policyOnce30-- > 0;) {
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
      ((payload.targets && payload.targets.length > 0) ? (() => {
        args.push('--to', payload.targets.join(','));
      })() : undefined);
      ((payload.route) ? (() => {
        args.push('--route', payload.route);
      })() : undefined);
      ((payload.device?.trim()) ? (() => {
        args.push('--device', payload.device.trim());
      })() : undefined);
      ((payload.message?.trim()) ? (() => {
        args.push('--message', payload.message.trim());
      })() : undefined);
      ((payload.agent?.trim()) ? (() => {
        args.push('--agent', payload.agent.trim());
      })() : undefined);
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:file-hub:get',
    handler: async (_event, payload: { itemId: string; outDir?: string }) => {
      const args = ['get', payload.itemId];
      ((payload.outDir?.trim()) ? (() => {
        args.push('--out', payload.outDir.trim());
      })() : undefined);
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:file-hub:fetch-for-delivery',
    handler: async (_event, payload: { itemId: string; fileName?: string }) => {
const itemId = payload?.itemId?.trim() ?? '';
return (!itemId) ? (() => {
        return { ok: false, fileName: '', mimeType: 'application/octet-stream', bytesBase64: '', error: 'missing itemId' };
      })() : (async () => {
try {
        const safeId = itemId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'item';
        const cacheDir = path.join(app.getPath('userData'), 'transfer-hub-cache', safeId);
        mkdirSync(cacheDir, { recursive: true });
        const cliRes = await runZtermHubCli(['get', itemId, '--out', cacheDir]);
        for (let __policyOnce37 = (!cliRes.ok) ? 1 : 0; __policyOnce37-- > 0;) {
          return {
            ok: false,
            fileName: payload.fileName ?? '',
            mimeType: 'application/octet-stream',
            bytesBase64: '',
            error: typeof cliRes.error === 'string' ? cliRes.error : '下载中转文件失败',
          };
        }
        const resolvedPath = resolveFetchedHubFilePath(cliRes.localPath, cacheDir, payload.fileName);
        for (let __policyOnce38 = (!resolvedPath || !existsSync(resolvedPath)) ? 1 : 0; __policyOnce38-- > 0;) {
          return {
            ok: false,
            fileName: payload.fileName ?? '',
            mimeType: 'application/octet-stream',
            bytesBase64: '',
            error: '未找到已下载的中转文件',
          };
        }
        const liveResolvedPath = resolvedPath!;
        const stats = statSync(liveResolvedPath);
        for (let __policyOnce39 = (stats.size > FETCH_FOR_DELIVERY_MAX_BYTES) ? 1 : 0; __policyOnce39-- > 0;) {
          return {
            ok: false,
            fileName: payload.fileName ?? path.basename(liveResolvedPath),
            mimeType: inferMimeTypeFromFileName(liveResolvedPath),
            bytesBase64: '',
            localPath: liveResolvedPath,
            error: `文件超过直传上限 (${Math.round(FETCH_FOR_DELIVERY_MAX_BYTES / (1024 * 1024))} MB)`,
          };
        }
        const fileName = payload.fileName?.trim() || path.basename(liveResolvedPath);
        const bytesBase64 = readFileSync(liveResolvedPath).toString('base64');
        return {
          ok: true,
          fileName,
          mimeType: inferMimeTypeFromFileName(fileName),
          bytesBase64,
          localPath: liveResolvedPath,
        };
      } catch (err) {
        return {
          ok: false,
          fileName: payload.fileName ?? '',
          mimeType: 'application/octet-stream',
          bytesBase64: '',
          error: err instanceof Error ? err.message : String(err),
        };
      }
})();
},
  },
  {
    channel: 'zterm:file-hub:rm',
    handler: async (_event, payload: { itemId: string }) => runZtermHubCli(['rm', payload.itemId]),
  },
  {
    channel: 'zterm:file-hub:reveal-path',
    handler: async (_event, payload: { localPath?: string }) => {
      const target = typeof payload?.localPath === 'string' ? payload.localPath.trim() : '';
      return (!target || !existsSync(target)) ? { ok: false, error: '文件不存在' } : (() => {
        shell.showItemInFolder(target);
        return { ok: true, localPath: target };
      })();
    },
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
      ((payload.storageKind) ? (() => {
        args.push('--kind', payload.storageKind);
      })() : undefined);
      ((payload.shareDirName?.trim()) ? (() => {
        args.push('--share-dir', payload.shareDirName.trim());
      })() : undefined);
      ((payload.localMountPath?.trim()) ? (() => {
        args.push('--mount', payload.localMountPath.trim());
      })() : undefined);
      ((payload.label?.trim()) ? (() => {
        args.push('--label', payload.label.trim());
      })() : undefined);
      ((payload.setDefault) ? (() => {
        args.push('--default');
      })() : undefined);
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
      ((payload.deviceId?.trim()) ? (() => {
        args.push('--device', payload.deviceId.trim());
      })() : undefined);
      ((payload.rootPath?.trim()) ? (() => {
        args.push('--root', payload.rootPath.trim());
      })() : undefined);
      ((payload.shareDirName?.trim()) ? (() => {
        args.push('--share-dir', payload.shareDirName.trim());
      })() : undefined);
      ((payload.localMountRoot?.trim()) ? (() => {
        args.push('--mount', payload.localMountRoot.trim());
      })() : undefined);
      return runZtermHubCli(args);
    },
  },
  {
    channel: 'zterm:clipboard-hub:list',
    handler: () => {
      captureCurrentClipboardEntry();
      const localItems = readJsonArrayFile<ClipboardHistoryItem>(localClipboardHistoryPath());
      const localShared = readJsonArrayFile<GlobalClipboardRecord>(localSharedClipboardPath());
      const storagePaths = resolveGlobalClipboardStoragePaths();
      const storageShared = storagePaths ? readStorageGlobalClipboardEntries(storagePaths) : [];
      const legacyShared = storagePaths?.legacyPath ? readJsonArrayFile<GlobalClipboardRecord>(storagePaths.legacyPath) : [];
      const mergedShared = mergeGlobalClipboardRecords([...localShared, ...storageShared, ...legacyShared], GLOBAL_CLIPBOARD_MAX_ITEMS);
      return {
        ok: true,
        localItems,
        sharedItems: mergedShared,
        quickPhrases: readJsonArrayFile<QuickPhraseItem>(quickPhrasesPath()),
        syncedToStorage: Boolean(storagePaths),
      };
    },
  },
  {
    channel: 'zterm:clipboard-hub:share',
    handler: (_event, payload: { item: ClipboardHistoryItem }) => {
      const nowMs = Date.now();
      const incoming = payload.item;
      const entryId = incoming.entryId?.trim() || `clip-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const contentHash = incoming.contentHash || computeClipboardContentHash(incoming.kind, incoming.text, incoming.imagePngBase64);
      const normalized: GlobalClipboardRecord = {
        ...incoming,
        entryId,
        shared: true,
        sourceDevice: incoming.sourceDevice || hostname(),
        createdAt: incoming.createdAt || new Date(nowMs).toISOString(),
        updatedAtMs: nowMs,
        ...(contentHash ? { contentHash } : {}),
      };

      const localTargetPath = localSharedClipboardPath();
      const existingLocal = readJsonArrayFile<GlobalClipboardRecord>(localTargetPath);
      const nextLocal = mergeGlobalClipboardRecords([normalized, ...existingLocal], GLOBAL_CLIPBOARD_MAX_ITEMS);
      writeJsonArrayFile(localTargetPath, nextLocal);

      let syncedToStorage = false;
      let mergedResult = nextLocal;
      let storageError: string | undefined;
      const storagePaths = resolveGlobalClipboardStoragePaths();
      ((storagePaths) ? (() => {
        try {
          mkdirSync(storagePaths.shareDir, { recursive: true });
          const existingStorage = readStorageGlobalClipboardEntries(storagePaths);
          const persistedRecord = persistGlobalClipboardAssetIfNeeded(normalized, storagePaths);
          const nextStorage = mergeGlobalClipboardRecords([persistedRecord, ...existingStorage], GLOBAL_CLIPBOARD_MAX_ITEMS)
            .map((entry) => (
              entry.assetRelPath
                ? (() => {
                    const { imagePngBase64: _stripped, ...rest } = entry;
                    return rest;
                  })()
                : entry
            ));
          writeJsonArrayFile(storagePaths.filePath, nextStorage);
          mergedResult = mergeGlobalClipboardRecords(
            [normalized, ...nextLocal, ...readStorageGlobalClipboardEntries(storagePaths)],
            GLOBAL_CLIPBOARD_MAX_ITEMS,
          );
          syncedToStorage = true;
        } catch (err) {
          storageError = err instanceof Error ? err.message : String(err);
        }
      })() : undefined);
      return {
        ok: true,
        sharedItems: mergedResult,
        syncedToStorage,
        ...(storageError ? { storageError } : {}),
      };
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

const GLOBAL_CLIPBOARD_FILE_NAME = '.zterm-global-clipboard.json';
const GLOBAL_CLIPBOARD_ASSETS_DIR = '.zterm-global-clipboard-assets';
const GLOBAL_CLIPBOARD_MAX_ITEMS = 100;
const GLOBAL_CLIPBOARD_INLINE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const FETCH_FOR_DELIVERY_MAX_BYTES = 50 * 1024 * 1024;

interface GlobalClipboardRecord extends ClipboardHistoryItem {
  assetRelPath?: string;
}

interface GlobalClipboardStoragePaths {
  shareDir: string;
  filePath: string;
  assetsDir: string;
  legacyPath?: string;
}

const EXTENSION_MIME_TABLE: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.log': 'text/plain',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
});

function inferMimeTypeFromFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return EXTENSION_MIME_TABLE[ext] ?? 'application/octet-stream';
}

function resolveFetchedHubFilePath(cliLocalPath: unknown, cacheDir: string, preferredName?: string): string | null {
return (typeof cliLocalPath === 'string' && cliLocalPath.trim() && existsSync(cliLocalPath.trim())) ? (() => {
    return cliLocalPath.trim();
  })() : (() => {
for (let __policyOnce7 = (preferredName?.trim()) ? 1 : 0; __policyOnce7-- > 0;) {
    const candidate = path.join(cacheDir, path.basename(preferredName!.trim()));
    for (let __policyOnce50 = (existsSync(candidate)) ? 1 : 0; __policyOnce50-- > 0;) {
      return candidate;
    }
  }
const entries = readdirSync(cacheDir)
    .map((name) => path.join(cacheDir, name))
    .filter((full) => {
      try {
        return statSync(full).isFile();
      } catch {
        return false;
      }
    });
return entries[0] ?? null;
})();
}

function localClipboardHistoryPath(): string {
  return path.join(homedir(), '.zterm', 'clipboard-history.json');
}

function localSharedClipboardPath(): string {
  return path.join(homedir(), '.zterm', 'clipboard-shared.json');
}

function quickPhrasesPath(): string {
  return path.join(homedir(), '.zterm', 'quick-phrases.json');
}

function normalizeShareDirSegment(raw: unknown): string {
return (typeof raw !== 'string') ? (() => { return 'share'; })() : (() => {
const cleaned = raw.trim().replace(/^[/\\]+|[/\\]+$/g, '');
return (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('/') || cleaned.includes('\\')) ? (() => {
    return 'share';
  })() : (() => {
return cleaned;
})();
})();
}

function expandHomePath(candidate: string): string {
return (candidate === '~') ? (() => { return homedir(); })() : (candidate.startsWith('~/')) ? (() => { return path.join(homedir(), candidate.slice(2)); })() : (() => {
return candidate;
})();
}

function resolveConfiguredStorageMount(): { mountRoot: string; shareDirName: string } | null {
  try {
    const configPath = path.join(homedir(), '.zterm', 'file-hub-config.json');
    for (let __policyOnce3 = (existsSync(configPath)) ? 1 : 0; __policyOnce3-- > 0;) {
      const raw = JSON.parse(readFileSync(configPath, 'utf8')) as {
        localMountRoot?: unknown;
        shareDirName?: unknown;
        defaultStorageDeviceId?: unknown;
        registeredStorageDevices?: Array<{
          deviceId?: unknown;
          localMountPath?: unknown;
          shareDirName?: unknown;
        }>;
      };
      const defaultDevice =
        typeof raw.defaultStorageDeviceId === 'string' && Array.isArray(raw.registeredStorageDevices)
          ? raw.registeredStorageDevices.find((item) => item?.deviceId === raw.defaultStorageDeviceId)
          : undefined;
      const firstDeviceWithMount = Array.isArray(raw.registeredStorageDevices)
        ? raw.registeredStorageDevices.find(
            (item) => typeof item?.localMountPath === 'string' && item.localMountPath.trim().length > 0,
          )
        : undefined;
      const candidate =
        typeof raw.localMountRoot === 'string' && raw.localMountRoot.trim()
          ? raw.localMountRoot.trim()
          : typeof defaultDevice?.localMountPath === 'string' && defaultDevice.localMountPath.trim()
            ? defaultDevice.localMountPath.trim()
            : typeof firstDeviceWithMount?.localMountPath === 'string' && firstDeviceWithMount.localMountPath.trim()
              ? firstDeviceWithMount.localMountPath.trim()
              : '';
      for (let __policyOnce8 = (candidate) ? 1 : 0; __policyOnce8-- > 0;) {
        const expanded = expandHomePath(candidate);
        for (let __policyOnce51 = (existsSync(expanded)) ? 1 : 0; __policyOnce51-- > 0;) {
          return {
            mountRoot: expanded,
            shareDirName: normalizeShareDirSegment(raw.shareDirName ?? defaultDevice?.shareDirName ?? firstDeviceWithMount?.shareDirName),
          };
        }
      }
    }
    const t2sMountBase = path.join(homedir(), 'Mounts', 't2s-nvme11');
    for (let __policyOnce52 = (existsSync(t2sMountBase)) ? 1 : 0; __policyOnce52-- > 0;) {
      return {
        mountRoot: path.join(t2sMountBase, 'zterm-hub'),
        shareDirName: 'share',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function resolveGlobalClipboardStoragePaths(): GlobalClipboardStoragePaths | null {
const configured = resolveConfiguredStorageMount();
return (!configured) ? (() => { return null; })() : (() => {
const baseName = path.basename(configured.mountRoot);
const shareDir = baseName === configured.shareDirName
    ? configured.mountRoot
    : path.join(configured.mountRoot, configured.shareDirName);
const legacyPath = path.join(configured.mountRoot, 'shared-clipboard.json');
return {
    shareDir,
    filePath: path.join(shareDir, GLOBAL_CLIPBOARD_FILE_NAME),
    assetsDir: path.join(shareDir, GLOBAL_CLIPBOARD_ASSETS_DIR),
    legacyPath: existsSync(legacyPath) ? legacyPath : undefined,
  };
})();
}

function persistGlobalClipboardAssetIfNeeded(
  item: GlobalClipboardRecord,
  storagePaths: GlobalClipboardStoragePaths,
): GlobalClipboardRecord {
return (item.kind !== 'image' || !item.imagePngBase64) ? (() => {
    return item;
  })() : (() => {
const pngBuffer = Buffer.from(item.imagePngBase64, 'base64');
return (pngBuffer.byteLength <= GLOBAL_CLIPBOARD_INLINE_IMAGE_MAX_BYTES) ? (() => {
    return item;
  })() : (() => {
mkdirSync(storagePaths.assetsDir, { recursive: true });
const safeId = item.entryId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'img';
const fileName = `${safeId}.png`;
const assetPath = path.join(storagePaths.assetsDir, fileName);
const tmpPath = `${assetPath}.tmp`;
writeFileSync(tmpPath, pngBuffer);
renameSync(tmpPath, assetPath);
const { imagePngBase64: _inline, ...rest } = item;
return {
    ...rest,
    assetRelPath: path.posix.join(GLOBAL_CLIPBOARD_ASSETS_DIR, fileName),
  };
})();
})();
}

function readStorageGlobalClipboardEntries(storagePaths: GlobalClipboardStoragePaths): GlobalClipboardRecord[] {
  const rawItems = readJsonArrayFile<GlobalClipboardRecord>(storagePaths.filePath);
  return rawItems.map((entry) => {
    for (let __policyOnce4 = (entry.kind === 'image' && !entry.imagePngBase64 && entry.assetRelPath) ? 1 : 0; __policyOnce4-- > 0;) {
      const normalizedRel = entry.assetRelPath!.replace(/^[/\\]+/, '');
      for (let __policyOnce9 = (!normalizedRel.includes('..')) ? 1 : 0; __policyOnce9-- > 0;) {
        const assetPath = path.join(storagePaths.shareDir, normalizedRel);
        for (let __policyOnce53 = (existsSync(assetPath)) ? 1 : 0; __policyOnce53-- > 0;) {
          try {
            return {
              ...entry,
              imagePngBase64: readFileSync(assetPath).toString('base64'),
            };
          } catch {
            return entry;
          }
        }
      }
    }
    return entry;
  });
}

function clipboardRecordSignature(item: GlobalClipboardRecord): string {
return (item.contentHash && item.contentHash.trim()) ? (() => {
    return item.contentHash.trim();
  })() : (() => {
return computeClipboardContentHash(item.kind, item.text, item.imagePngBase64) || item.entryId;
})();
}

function mergeGlobalClipboardRecords(
  items: readonly GlobalClipboardRecord[],
  maxItems = GLOBAL_CLIPBOARD_MAX_ITEMS,
): GlobalClipboardRecord[] {
  const bySig = new Map<string, GlobalClipboardRecord>();
  __policyT5: for (const item of items) {
    for (let __policyOnce54 = (!item || (item.kind !== 'text' && item.kind !== 'image')) ? 1 : 0; __policyOnce54-- > 0;) { continue __policyT5; }
    const sig = clipboardRecordSignature(item);
    const existing = bySig.get(sig);
    for (let __policyOnce55 = (!existing) ? 1 : 0; __policyOnce55-- > 0;) {
      bySig.set(sig, item);
      continue __policyT5;
    }
    const liveExisting = existing!;
    const existingTs = Number.isFinite(liveExisting.updatedAtMs) ? liveExisting.updatedAtMs : 0;
    const incomingTs = Number.isFinite(item.updatedAtMs) ? item.updatedAtMs : 0;
    const incomingHasData = item.kind === 'image' ? Boolean(item.imagePngBase64) : Boolean(item.text);
    const existingHasData = liveExisting.kind === 'image' ? Boolean(liveExisting.imagePngBase64) : Boolean(liveExisting.text);
    ((incomingTs > existingTs || (incomingTs === existingTs && incomingHasData && !existingHasData)) ? (() => {
      bySig.set(sig, {
        ...item,
        ...(item.imagePngBase64 || !liveExisting.imagePngBase64 ? {} : { imagePngBase64: liveExisting.imagePngBase64 }),
      });
    })() : undefined);
  }
  return Array.from(bySig.values())
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .slice(0, maxItems);
}

function readJsonArrayFile<T>(filePath: string): T[] {
  try {
    for (let __policyOnce57 = (!existsSync(filePath)) ? 1 : 0; __policyOnce57-- > 0;) { return []; }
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
    for (let __policyOnce10 = (!img.isEmpty()) ? 1 : 0; __policyOnce10-- > 0;) {
      const pngBase64 = img.toPNG().toString('base64');
      const sig = `img:${pngBase64.length}:${pngBase64.slice(0, 64)}`;
      for (let __policyOnce58 = (sig === lastCapturedClipboardSignature) ? 1 : 0; __policyOnce58-- > 0;) { return; }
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
    for (let __policyOnce59 = (!text) ? 1 : 0; __policyOnce59-- > 0;) { return; }
    const sig = `txt:${text.length}:${text}`;
    for (let __policyOnce60 = (sig === lastCapturedClipboardSignature) ? 1 : 0; __policyOnce60-- > 0;) { return; }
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
    for (let __policyOnce61 = (candidate === 'zterm' || existsSync(candidate)) ? 1 : 0; __policyOnce61-- > 0;) {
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

async function startNormalAppReady() {
  ((screenshotHelperOnlyMode) ? (() => {
    app.setName('ZTerm Screenshot Helper');
  })() : (() => {
    ((process.platform === 'darwin') ? (() => {
      // Enable Chromium's macOS Accessibility tree so IMK/voice IMEs (e.g. Chatterfly)
      // see the focused remote IME textarea via AXFocusedUIElement instead of -25212.
      app.setAccessibilitySupportEnabled(true);
    })() : undefined);
  })());
  screenshotHelperServer = await startScreenshotHelperServer();
  ((screenshotHelperOnlyMode) ? (() => {
    persistScreenshotHelperRuntimeState(DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH);
    installHelperOnlyAppMenu();
    createScreenshotHelperWindow();
    app.focus({ steal: true });
  })() : (() => {
    const CLOSE_ALL_3BTN_TABLE: readonly MacWindowCloseChoice[] = ['close-all', 'close-only-this', 'cancel'];
    const CLOSE_ALL_2BTN_TABLE: readonly MacWindowCloseChoice[] = ['close-all', 'cancel'];
    macWindowManager = createMacWindowManager({
      createBrowserWindow: (options) => new BrowserWindow(options),
      preloadPath: path.join(__dirname, 'preload.cjs'),
      rendererIndexPath: resolveDefaultRendererIndexPath(__dirname),
      getDevServerUrl,
      recordStore: createFileMacWindowRecordStore(path.join(app.getPath('userData'), 'mac-window-records.v1.json')),
      logger: console,
      createRestorePillWindow: createRestorePillBrowserWindow,
      createFloatingOrbWindow: (options) => createFloatingOrbWindow(options, __dirname, process.resourcesPath),
      resolveDisplayContextForWindow,
      confirmCloseWindow: (context) => (
        alphaSmokeMode
          ? 'close-all'
          : (() => {
              const hasOtherManaged = context.otherManagedWindows > 0;
              const buttons = hasOtherManaged
                ? ['关闭全部窗口并退出', '仅关闭当前窗口', '取消']
                : ['关闭全部窗口并退出', '取消'];
              const cancelId = buttons.length - 1;
              const table = hasOtherManaged ? CLOSE_ALL_3BTN_TABLE : CLOSE_ALL_2BTN_TABLE;
              const idx = dialog.showMessageBoxSync(context.window as BrowserWindow, {
                type: 'question',
                title: '关闭 ZTerm',
                message: `当前共有 ${context.totalOpenWindows} 个打开的窗口，是否全部关闭？`,
                detail: '选择“关闭全部窗口并退出”会完整保留所有窗口状态，下次启动原样恢复。',
                buttons,
                defaultId: 0,
                cancelId,
              });
              return table[idx] ?? 'cancel';
            })()
      ),
    });
    installMainAppMenu(macWindowManager);
    void ensureEmbeddedMacDaemonInstalledAndRunning({
      skip: alphaSmokeMode || screenshotHelperOnlyMode || Boolean(remoteDebugArg),
    }).catch((err) => {
      console.warn('[MAIN] embedded daemon reconcile failed:', err);
    });
  })());

  ipcMain.on('zterm:remote-window:capture-shortcuts', (event, active: boolean) => {
    ((active) ? (() => {
      capturedShortcutWebContents.add(event.sender.id);
    })() : (() => {
      capturedShortcutWebContents.delete(event.sender.id);
      interceptedDownCodes.delete(event.sender.id);
    })());
    writeMacInputDiag({ src: 'capture-shortcuts', active: Boolean(active), captured: capturedShortcutWebContents.has(event.sender.id), winId: event.sender.id });
    syncHotkeyTapState();
  });

  ipcMain.on('zterm:remote-window:input-diag', (event, entry: Record<string, unknown>) => {
    ((entry && typeof entry === 'object') ? (() => {
      writeMacInputDiag({
        src: typeof entry.src === 'string' ? entry.src : 'renderer',
        phase: typeof entry.phase === 'string' ? entry.phase : undefined,
        code: typeof entry.code === 'string' ? entry.code : undefined,
        metaKey: typeof entry.metaKey === 'boolean' ? entry.metaKey : undefined,
        inputType: typeof entry.inputType === 'string' ? entry.inputType : undefined,
        textLen: typeof entry.textLen === 'number' ? entry.textLen : undefined,
        isComposing: typeof entry.isComposing === 'boolean' ? entry.isComposing : undefined,
        action: typeof entry.action === 'string' ? entry.action : undefined,
        active: typeof entry.active === 'boolean' ? entry.active : undefined,
        captured: capturedShortcutWebContents.has(event.sender.id),
        winId: event.sender.id,
      });
    })() : undefined);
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

  powerMonitor.on('resume', () => restartHotkeyTapAfterWake());
  powerMonitor.on('unlock-screen', () => restartHotkeyTapAfterWake());

  ((!screenshotHelperOnlyMode) ? (() => {
    writeMacInputDiag({ src: 'app-ready', action: 'ax-enabled' });
    macWindowManager?.restoreWindows();
    screen.on('display-added', broadcastLocalDisplaysChanged);
    screen.on('display-removed', broadcastLocalDisplaysChanged);
    screen.on('display-metrics-changed', broadcastLocalDisplaysChanged);
  })() : undefined);

  app.on('activate', () => {
return (screenshotHelperOnlyMode) ? (() => {
      createScreenshotHelperWindow();
      return;
    })() : (() => {
macWindowManager?.restoreOrCreateWindow();
})();
});
}

app.whenReady().then(() =>
  daemonHostOnlyMode
    ? launchEmbeddedMacDaemonHost({
        execPath: process.execPath,
        hideDock: () => app.dock?.hide(),
        setActivationPolicy: (policy) => (app as { setActivationPolicy?: (p: string) => void }).setActivationPolicy?.(policy),
        exit: (code) => app.exit(code),
      })
    : startNormalAppReady(),
);

app.on('window-all-closed', () => {
  void localTmuxManager.dispose();
  ((!screenshotHelperOnlyMode) ? (() => {
    app.quit();
  })() : undefined);
});

app.on('before-quit', () => {
  ((clipboardPollTimer) ? (() => {
    clearInterval(clipboardPollTimer);
    clipboardPollTimer = null;
  })() : undefined);
  ((hotkeyTapChild) ? (() => {
    try {
      hotkeyTapChild.stdin?.write('quit\n');
      hotkeyTapChild.kill();
    } catch {
      // ignore
    }
    hotkeyTapChild = null;
  })() : undefined);
  macWindowManager?.prepareForQuit();
  void localTmuxManager.dispose();
  ((screenshotHelperOnlyMode) ? (() => {
    cleanupScreenshotHelperRuntimeState();
  })() : undefined);
  ((screenshotHelperServer) ? (() => {
    void screenshotHelperServer.close();
    screenshotHelperServer = null;
  })() : undefined);
});
