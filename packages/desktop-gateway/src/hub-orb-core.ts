import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HUB_ORB_SIZE_PX = 48;
export const HUB_POPOVER_WIDTH = 380;
export const HUB_POPOVER_HEIGHT = 540;
export const DEFAULT_HUB_INBOX_DIR = path.join(os.homedir(), 'Downloads', 'zterm-inbox');
const MAX_RECENT_INBOX_ITEMS = 10;

export interface HubOrbRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HubOrbPersistedState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

export interface RecentHubInboxItem {
  readonly fileName: string;
  readonly localPath: string;
  readonly bytes: number;
  readonly arrivedAtMs: number;
}

export interface DesktopHubWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  getBounds(): HubOrbRect;
  setBounds(bounds: HubOrbRect): void;
  setAlwaysOnTop(flag: boolean, level?: string): void;
  setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
  show(): void;
  showInactive(): void;
  hide(): void;
  focus(): void;
  close(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  loadFile(filePath: string, options?: { query?: Record<string, string> }): Promise<void>;
  once(event: 'ready-to-show', listener: () => void): void;
  on(event: 'move' | 'blur' | 'closed', listener: () => void): void;
  webContents: {
    isLoading(): boolean;
    send(channel: string, payload: unknown): void;
    once(event: 'did-finish-load', listener: () => void): void;
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): void;
  };
}

export interface DesktopHubElectronAdapter {
  readonly platformGlobalKey: 'ztermMac' | 'ztermWindows';
  readonly fontFamily: string;
  readonly allWorkspacesFloating: boolean;
  readonly roundedCornersFalse?: boolean;
  readonly acceptFirstMouse?: boolean;
  createWindow(options: Record<string, unknown>): DesktopHubWindowLike;
  getPrimaryWorkArea(): HubOrbRect;
  getDisplayWorkAreaForRect(rect: HubOrbRect): HubOrbRect;
  isNotificationSupported(): boolean;
  showNotification(title: string, body: string, onClick: () => void): void;
  showItemInFolder(fullPath: string): void;
}

export interface DesktopHubFloatingOrbController {
  readonly toggleOrb: () => boolean;
  readonly isOrbVisible: () => boolean;
  readonly showPopover: () => void;
  readonly togglePopover: () => void;
  readonly getRecentInbox: () => RecentHubInboxItem[];
  readonly stageDropPaths: (paths: readonly string[]) => void;
  readonly clearBadge: () => void;
  readonly dispose: () => void;
}

export function isIgnorableInboxFileName(fileName: string): boolean {
  const clean = fileName.trim();
  if (!clean || clean.startsWith('.')) return true;
  const lower = clean.toLowerCase();
  return lower.endsWith('.part')
    || lower.endsWith('.crdownload')
    || lower.endsWith('.tmp')
    || lower.endsWith('.download');
}

export function computeHubPopoverBounds(
  orbBounds: HubOrbRect,
  workArea: HubOrbRect,
  popoverWidth = HUB_POPOVER_WIDTH,
  popoverHeight = HUB_POPOVER_HEIGHT,
): HubOrbRect {
  const gap = 8;
  const preferLeft = orbBounds.x + orbBounds.width / 2 > workArea.x + workArea.width / 2;
  const rawX = preferLeft
    ? orbBounds.x - popoverWidth - gap
    : orbBounds.x + orbBounds.width + gap;
  const x = Math.min(
    Math.max(workArea.x + 8, rawX),
    Math.max(workArea.x + 8, workArea.x + workArea.width - popoverWidth - 8),
  );
  const rawY = orbBounds.y + Math.round((orbBounds.height - popoverHeight) / 2);
  const y = Math.min(
    Math.max(workArea.y + 8, rawY),
    Math.max(workArea.y + 8, workArea.y + workArea.height - popoverHeight - 8),
  );
  return { x, y, width: popoverWidth, height: popoverHeight };
}

export function readHubOrbState(statePath: string): HubOrbPersistedState | null {
  try {
    if (!existsSync(statePath)) return null;
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<HubOrbPersistedState>;
    if (typeof raw.x === 'number' && typeof raw.y === 'number') {
      return {
        x: Math.round(raw.x),
        y: Math.round(raw.y),
        visible: raw.visible !== false,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeHubOrbState(statePath: string, state: HubOrbPersistedState): void {
  try {
    mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // ignore persistence errors
  }
}

export function buildHubOrbHtml(
  badgeCount: number,
  platformGlobalKey: 'ztermMac' | 'ztermWindows',
  fontFamily: string,
): string {
  const badgeHtml = badgeCount > 0
    ? `<span id="badge">${badgeCount > 99 ? '99+' : badgeCount}</span>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:light dark;--orb-bg:#1b1f24;--orb-bg-hover:#2c3034;--orb-border:#3b434c;--orb-border-hover:#eceef0;--orb-text:#eceef0;--orb-badge-bg:#63c79b;--orb-badge-text:#0d0f11;}
@media (prefers-color-scheme: light){:root{--orb-bg:#ffffff;--orb-bg-hover:#e3e4e0;--orb-border:#c8c8c0;--orb-border-hover:#1a1c1e;--orb-text:#1a1c1e;--orb-badge-bg:#116337;--orb-badge-text:#ffffff;}}
html,body{margin:0;padding:0;width:${HUB_ORB_SIZE_PX}px;height:${HUB_ORB_SIZE_PX}px;background:transparent!important;overflow:hidden;user-select:none;}
*{box-sizing:border-box;}
#orb{position:relative;width:${HUB_ORB_SIZE_PX}px;height:${HUB_ORB_SIZE_PX}px;border-radius:999px;background:var(--orb-bg);border:1px solid var(--orb-border);color:var(--orb-text);display:flex;align-items:center;justify-content:center;font:600 11px ${fontFamily};-webkit-app-region:drag;cursor:grab;}
#orb.hover{background:var(--orb-bg-hover);border-color:var(--orb-border-hover);}
#btn{border:0;background:transparent;color:inherit;font:inherit;width:36px;height:36px;border-radius:999px;padding:0;cursor:pointer;-webkit-app-region:no-drag;display:flex;align-items:center;justify-content:center;}
#badge{position:absolute;top:0;right:0;min-width:16px;height:16px;border-radius:999px;background:var(--orb-badge-bg);color:var(--orb-badge-text);font:600 11px/16px ${fontFamily};text-align:center;padding:0 4px;}
</style></head><body>
<div id="orb"><button id="btn" type="button" title="ZTerm 中转站（点击打开 / 拖入文件发送）">中转</button>${badgeHtml}</div>
<script>
const orb=document.getElementById('orb');
const btn=document.getElementById('btn');
btn.addEventListener('click',()=>{window.location.href='zterm-hub-orb://toggle';});
orb.addEventListener('dragover',(e)=>{e.preventDefault();orb.classList.add('hover');btn.textContent='吸入';});
orb.addEventListener('dragleave',()=>{orb.classList.remove('hover');btn.textContent='中转';});
orb.addEventListener('drop',(e)=>{
  e.preventDefault();
  orb.classList.remove('hover');
  btn.textContent='中转';
  const files=Array.from(e.dataTransfer?.files||[]);
  const api=window.${platformGlobalKey}&&window.${platformGlobalKey}.fileHub;
  const paths=files.map((f)=>(api&&typeof api.getPathForFile==='function'?api.getPathForFile(f):(f.path||''))).filter(Boolean);
  if(paths.length>0&&api&&typeof api.stageDrop==='function'){api.stageDrop(paths);}
  else{window.location.href='zterm-hub-orb://toggle';}
});
</script></body></html>`;
}

export function createDesktopHubFloatingOrbController(
  adapter: DesktopHubElectronAdapter,
  options: {
    readonly statePath: string;
    readonly preloadPath: string;
    readonly rendererIndexPath: string;
    readonly getDevServerUrl: () => string | null;
    readonly inboxDir?: string;
  },
): DesktopHubFloatingOrbController {
  const inboxDir = options.inboxDir ?? DEFAULT_HUB_INBOX_DIR;
  let orbWindow: DesktopHubWindowLike | null = null;
  let popoverWindow: DesktopHubWindowLike | null = null;
  let inboxWatcher: FSWatcher | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let knownFiles = new Set<string>();
  let recentInbox: RecentHubInboxItem[] = [];
  let badgeCount = 0;
  let disposed = false;

  const persistCurrentState = (visible: boolean) => {
    const workArea = adapter.getPrimaryWorkArea();
    const bounds = orbWindow && !orbWindow.isDestroyed()
      ? orbWindow.getBounds()
      : {
          x: workArea.x + workArea.width - HUB_ORB_SIZE_PX - 20,
          y: workArea.y + Math.round(workArea.height * 0.45),
        };
    writeHubOrbState(options.statePath, { x: bounds.x, y: bounds.y, visible });
  };

  const renderOrbContent = () => {
    if (!orbWindow || orbWindow.isDestroyed()) return;
    const html = buildHubOrbHtml(badgeCount, adapter.platformGlobalKey, adapter.fontFamily);
    void orbWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  };

  const ensurePopoverLoaded = () => {
    if (popoverWindow && !popoverWindow.isDestroyed()) return popoverWindow;
    const primaryWorkArea = adapter.getPrimaryWorkArea();
    const orbBounds: HubOrbRect = orbWindow && !orbWindow.isDestroyed()
      ? orbWindow.getBounds()
      : {
          x: primaryWorkArea.x + primaryWorkArea.width - HUB_ORB_SIZE_PX - 20,
          y: primaryWorkArea.y + 120,
          width: HUB_ORB_SIZE_PX,
          height: HUB_ORB_SIZE_PX,
        };
    const bounds = computeHubPopoverBounds(orbBounds, adapter.getDisplayWorkAreaForRect(orbBounds));
    const win = adapter.createWindow({
      ...bounds,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      title: 'ZTerm 中转站',
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (adapter.allWorkspacesFloating) {
      win.setAlwaysOnTop(true, 'floating');
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    }
    win.on('blur', () => {
      if (!win.isDestroyed() && win.isVisible()) win.hide();
    });
    win.on('closed', () => {
      if (popoverWindow === win) popoverWindow = null;
    });
    const devUrl = options.getDevServerUrl();
    if (devUrl) {
      const sep = devUrl.includes('?') ? '&' : '?';
      void win.loadURL(`${devUrl}${sep}mode=hub-popover`);
    } else {
      void win.loadFile(options.rendererIndexPath, { query: { mode: 'hub-popover' } });
    }
    popoverWindow = win;
    return win;
  };

  const positionAndShowPopover = () => {
    const win = ensurePopoverLoaded();
    const orbBounds: HubOrbRect = orbWindow && !orbWindow.isDestroyed()
      ? orbWindow.getBounds()
      : { ...adapter.getPrimaryWorkArea(), width: HUB_ORB_SIZE_PX, height: HUB_ORB_SIZE_PX };
    win.setBounds(computeHubPopoverBounds(orbBounds, adapter.getDisplayWorkAreaForRect(orbBounds)));
    badgeCount = 0;
    renderOrbContent();
    win.show();
    win.focus();
  };

  const togglePopover = () => {
    if (popoverWindow && !popoverWindow.isDestroyed() && popoverWindow.isVisible()) {
      popoverWindow.hide();
      return;
    }
    positionAndShowPopover();
  };

  const stageDropPaths = (paths: readonly string[]) => {
    const clean = paths.map((p) => p.trim()).filter(Boolean);
    if (clean.length === 0) return;
    positionAndShowPopover();
    const deliver = () => {
      if (popoverWindow && !popoverWindow.isDestroyed()) {
        popoverWindow.webContents.send('zterm:file-hub:staged-drop', { paths: clean });
      }
    };
    if (popoverWindow?.webContents.isLoading()) {
      popoverWindow.webContents.once('did-finish-load', deliver);
    } else {
      deliver();
    }
  };

  const createOrbWindow = () => {
    if (orbWindow && !orbWindow.isDestroyed()) return orbWindow;
    const saved = readHubOrbState(options.statePath);
    const workArea = saved
      ? adapter.getDisplayWorkAreaForRect({ x: saved.x, y: saved.y, width: HUB_ORB_SIZE_PX, height: HUB_ORB_SIZE_PX })
      : adapter.getPrimaryWorkArea();
    const x = saved
      ? Math.min(Math.max(workArea.x + 8, saved.x), workArea.x + workArea.width - HUB_ORB_SIZE_PX - 8)
      : workArea.x + workArea.width - HUB_ORB_SIZE_PX - 20;
    const y = saved
      ? Math.min(Math.max(workArea.y + 8, saved.y), workArea.y + workArea.height - HUB_ORB_SIZE_PX - 8)
      : workArea.y + Math.round(workArea.height * 0.45);
    const win = adapter.createWindow({
      x,
      y,
      width: HUB_ORB_SIZE_PX,
      height: HUB_ORB_SIZE_PX,
      frame: false,
      transparent: true,
      ...(adapter.roundedCornersFalse ? { roundedCorners: false } : {}),
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      ...(adapter.acceptFirstMouse ? { acceptFirstMouse: true } : {}),
      show: false,
      title: 'ZTerm 中转站悬浮球',
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (adapter.allWorkspacesFloating) {
      win.setAlwaysOnTop(true, 'floating');
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    }
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on('move', () => persistCurrentState(true));
    win.on('closed', () => {
      if (orbWindow === win) orbWindow = null;
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('zterm-hub-orb://')) return;
      event.preventDefault();
      if (url.startsWith('zterm-hub-orb://toggle')) {
        togglePopover();
      }
    });
    orbWindow = win;
    renderOrbContent();
    return win;
  };

  const scanInboxDir = (notifyNew: boolean) => {
    try {
      mkdirSync(inboxDir, { recursive: true });
      const entries = readdirSync(inboxDir).filter((name) => !isIgnorableInboxFileName(name));
      const nextSet = new Set(entries);
      if (notifyNew) {
        const arrivals: RecentHubInboxItem[] = [];
        for (const name of entries) {
          if (knownFiles.has(name)) continue;
          const fullPath = path.join(inboxDir, name);
          try {
            const st = statSync(fullPath);
            if (!st.isFile()) continue;
            arrivals.push({
              fileName: name,
              localPath: fullPath,
              bytes: st.size,
              arrivedAtMs: Date.now(),
            });
          } catch {
            // file may still be settling
          }
        }
        if (arrivals.length > 0) {
          recentInbox = [...arrivals, ...recentInbox].slice(0, MAX_RECENT_INBOX_ITEMS);
          badgeCount += arrivals.length;
          renderOrbContent();
          const latest = arrivals[0]!;
          if (adapter.isNotificationSupported()) {
            const body = arrivals.length === 1 ? latest.fileName : `${latest.fileName} 等 ${arrivals.length} 个文件`;
            adapter.showNotification('ZTerm 收到直传文件', body, () => {
              adapter.showItemInFolder(latest.localPath);
            });
          }
          if (popoverWindow && !popoverWindow.isDestroyed()) {
            popoverWindow.webContents.send('zterm:file-hub:inbox-arrived', { items: recentInbox });
          }
        }
      }
      knownFiles = nextSet;
    } catch {
      // ignore inbox watcher errors
    }
  };

  const startInboxWatcher = () => {
    scanInboxDir(false);
    try {
      inboxWatcher = watch(inboxDir, () => {
        if (disposed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          scanInboxDir(true);
        }, 350);
      });
    } catch {
      inboxWatcher = null;
    }
  };

  const initialState = readHubOrbState(options.statePath);
  if (initialState?.visible !== false) {
    createOrbWindow();
  }
  startInboxWatcher();

  return {
    toggleOrb: () => {
      if (orbWindow && !orbWindow.isDestroyed()) {
        orbWindow.close();
        orbWindow = null;
        if (popoverWindow && !popoverWindow.isDestroyed()) popoverWindow.hide();
        persistCurrentState(false);
        return false;
      }
      createOrbWindow();
      persistCurrentState(true);
      return true;
    },
    isOrbVisible: () => Boolean(orbWindow && !orbWindow.isDestroyed()),
    showPopover: positionAndShowPopover,
    togglePopover,
    getRecentInbox: () => recentInbox,
    stageDropPaths,
    clearBadge: () => {
      badgeCount = 0;
      renderOrbContent();
    },
    dispose: () => {
      disposed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (inboxWatcher) {
        try { inboxWatcher.close(); } catch { /* ignore */ }
        inboxWatcher = null;
      }
      if (popoverWindow && !popoverWindow.isDestroyed()) {
        popoverWindow.destroy();
        popoverWindow = null;
      }
      if (orbWindow && !orbWindow.isDestroyed()) {
        orbWindow.destroy();
        orbWindow = null;
      }
    },
  };
}
