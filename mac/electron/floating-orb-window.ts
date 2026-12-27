import { BrowserWindow, nativeImage } from 'electron';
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

function escapeOrbHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createFloatingOrbBrowserWindow(options: {
  windowId: string;
  title?: string;
  bounds: { x: number; y: number; width: number; height: number };
  onRestore: () => void;
  onClosed?: () => void;
}, baseDir: string, resourcesPath: string): MacRestorePillHandle {
  const safeTitle = options.title?.trim() || '';
  const windowTitle = safeTitle ? `ZTerm · ${safeTitle}` : 'ZTerm 悬浮球';
  const restoreTooltip = safeTitle ? `点击恢复「${escapeOrbHtml(safeTitle)}」` : '点击恢复窗口';
  const orb = new BrowserWindow({
    x: options.bounds.x,
    y: options.bounds.y,
    width: options.bounds.width,
    height: options.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: windowTitle,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  orb.setAlwaysOnTop(true, 'floating');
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
  const iconHtml = iconDataUrl
    ? `<img src="${iconDataUrl}" alt="ZTerm" draggable="false" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;pointer-events:none;" />`
    : `<span style="font:700 22px -apple-system,BlinkMacSystemFont,sans-serif;color:#f8fafc;">Z</span>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:56px;height:56px;background:transparent;overflow:hidden;}*{box-sizing:border-box;}</style></head><body><div style="width:56px;height:56px;border-radius:999px;display:flex;align-items:center;justify-content:center;-webkit-app-region:drag;background:radial-gradient(circle at 30% 25%,rgba(255,255,255,0.24),rgba(15,23,42,0.82) 72%);border:1.5px solid rgba(148,163,184,0.45);box-shadow:0 8px 20px rgba(0,0,0,0.38);overflow:hidden;"><button type="button" aria-label="${restoreTooltip}" title="${restoreTooltip}" onclick="window.location.href='zterm-orb://restore'" style="width:46px;height:46px;border-radius:999px;border:0;padding:0;background:transparent;cursor:pointer;overflow:hidden;display:flex;align-items:center;justify-content:center;-webkit-app-region:no-drag;">${iconHtml}</button></div></body></html>`;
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
