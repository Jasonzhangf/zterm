import { BrowserWindow, nativeImage, type BrowserWindowConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { MacRestorePillHandle } from './window-manager.js';

export function resolveMacFloatingOrbIconDataUrl(__dirname: string, resourcesPath: string): string | null {
  const candidates = [
    path.join(resourcesPath, 'icon.icns'),
    path.resolve(__dirname, '../../build/icon.png'),
    path.resolve(__dirname, '../../src/assets/zterm-app-icon.png'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const image = nativeImage.createFromPath(candidate);
    if (image.isEmpty()) continue;
    return image.resize({ width: 96, height: 96 }).toDataURL();
  }
  return null;
}

export function buildFloatingOrbWindowOptions(bounds: {
  x: number;
  y: number;
  width: number;
  height: number;
}): BrowserWindowConstructorOptions {
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    roundedCorners: false,
    show: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    acceptFirstMouse: true,
    title: 'ZTerm 悬浮球',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
}

export function buildFloatingOrbHtml(iconDataUrl: string | null): string {
  const iconHtml = iconDataUrl
    ? `<img src="${iconDataUrl}" alt="ZTerm" draggable="false" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;pointer-events:none;" />`
    : `<span style="font:700 22px -apple-system,BlinkMacSystemFont,sans-serif;color:#f8fafc;">Z</span>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:56px;height:56px;background:transparent !important;overflow:hidden;}*{box-sizing:border-box;}</style></head><body><div style="width:56px;height:56px;border-radius:50%;display:flex;align-items:center;justify-content:center;-webkit-app-region:drag;background:#141c28;border:1px solid rgba(148,163,184,0.25);overflow:hidden;"><button type="button" aria-label="恢复窗口" title="点击恢复窗口" onclick="window.location.href='zterm-orb://restore'" style="width:48px;height:48px;border-radius:50%;border:0;padding:0;background:transparent;cursor:pointer;overflow:hidden;display:flex;align-items:center;justify-content:center;-webkit-app-region:no-drag;">${iconHtml}</button></div></body></html>`;
}

export function createFloatingOrbBrowserWindow(options: {
  windowId: string;
  bounds: { x: number; y: number; width: number; height: number };
  onRestore: () => void;
  onClosed?: () => void;
}, baseDir: string, resourcesPath: string): MacRestorePillHandle {
  const orb = new BrowserWindow(buildFloatingOrbWindowOptions(options.bounds));
  orb.setAlwaysOnTop(true, 'floating');
  orb.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  orb.once('ready-to-show', () => {
    if (!orb.isDestroyed()) orb.showInactive();
  });
  let closedNotified = false;
  orb.on('closed', () => {
    if (closedNotified) return;
    closedNotified = true;
    options.onClosed?.();
  });
  orb.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('zterm-orb://restore')) return;
    event.preventDefault();
    options.onRestore();
  });
  const iconDataUrl = resolveMacFloatingOrbIconDataUrl(baseDir, resourcesPath);
  const html = buildFloatingOrbHtml(iconDataUrl);
  void orb.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    close: () => {
      if (orb.isDestroyed()) return;
      closedNotified = true;
      orb.close();
    },
    isDestroyed: () => orb.isDestroyed(),
  };
}
