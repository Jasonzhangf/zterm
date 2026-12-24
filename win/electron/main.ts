import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  DESKTOP_GATEWAY_COMMAND_CHANNEL,
  DesktopCommandHandler,
  DesktopGatewayError,
} from '@zterm/desktop-gateway';
import {
  createWindowsLocalFileSystemService,
  registerWindowsFileSystemIpcHandlers,
} from './windows-file-system.js';
import {
  clampWindowBoundsToWorkArea,
  loadWindowsWindowState,
  saveWindowsWindowState,
  type PersistedWindowsWindowState,
} from './window-state-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let windowStateTimer: ReturnType<typeof setTimeout> | null = null;
let lastNormalBounds: PersistedWindowsWindowState['bounds'] | null = null;
let desktopGatewayGeneration = 0;
const desktopCommandHandler = new DesktopCommandHandler({
  getGeneration: () => desktopGatewayGeneration,
  setGeneration: (generation) => {
    desktopGatewayGeneration = generation;
  },
});

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'windows-window-state.json');
}

function captureAndSaveWindowState(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  const maximized = window.isMaximized();
  const fullScreen = window.isFullScreen();
  const bounds = !maximized && !fullScreen ? window.getBounds() : (lastNormalBounds ?? window.getBounds());
  if (!maximized && !fullScreen) lastNormalBounds = bounds;
  saveWindowsWindowState(getWindowStatePath(), { bounds, maximized, fullScreen });
}

function scheduleWindowStateSave(window: BrowserWindow) {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    captureAndSaveWindowState(window);
  }, 250);
}

function createMainWindow() {
  const saved = loadWindowsWindowState(getWindowStatePath());
  const clamped = saved
    ? clampWindowBoundsToWorkArea(saved.bounds, screen.getDisplayMatching(saved.bounds).workArea)
    : null;
  if (clamped) lastNormalBounds = clamped;
  const window = new BrowserWindow({
    ...(clamped ? { x: clamped.x, y: clamped.y, width: clamped.width, height: clamped.height } : { width: 1280, height: 820 }),
    minWidth: 820,
    minHeight: 520,
    title: 'ZTerm',
    backgroundColor: '#111318',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.once('ready-to-show', () => {
    if (saved?.maximized) window.maximize();
    if (saved?.fullScreen) window.setFullScreen(true);
    window.show();
  });
  window.on('move', () => scheduleWindowStateSave(window));
  window.on('resize', () => scheduleWindowStateSave(window));
  window.on('maximize', () => captureAndSaveWindowState(window));
  window.on('unmaximize', () => captureAndSaveWindowState(window));
  window.on('enter-full-screen', () => captureAndSaveWindowState(window));
  window.on('leave-full-screen', () => captureAndSaveWindowState(window));
  window.on('close', () => {
    if (windowStateTimer) {
      clearTimeout(windowStateTimer);
      windowStateTimer = null;
    }
    captureAndSaveWindowState(window);
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL?.trim();
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(__dirname, '../../dist/index.html'));
  mainWindow = window;
  return window;
}

const localFileSystem = createWindowsLocalFileSystemService();
desktopCommandHandler.register('desktop.listDir', async (params) => {
  if (!isDirParams(params)) throw new DesktopGatewayError('INVALID_PARAMS', 'dirPath required');
  const result = await localFileSystem.readdir(params.dirPath);
  if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'directory read failed');
  return { path: result.path, entries: result.entries };
});
desktopCommandHandler.register('desktop.readFile', async (params) => {
  if (!isFileParams(params)) throw new DesktopGatewayError('INVALID_PARAMS', 'filePath required');
  const result = await localFileSystem.readFile(params.filePath);
  if (!result.ok) throw new DesktopGatewayError('PLATFORM_CAPABILITY_UNAVAILABLE', result.error ?? 'file read failed');
  return { dataBase64: result.dataBase64, size: result.size };
});
ipcMain.handle(DESKTOP_GATEWAY_COMMAND_CHANNEL, (_event, wire) => desktopCommandHandler.execute(wire));

app.whenReady().then(() => {
  registerWindowsFileSystemIpcHandlers(ipcMain, {
    showOpenDialog: (options) => dialog.showOpenDialog(options),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'quit' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
  ]));
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('before-quit', () => {
  if (windowStateTimer) {
    clearTimeout(windowStateTimer);
    windowStateTimer = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) captureAndSaveWindowState(mainWindow);
});

app.on('window-all-closed', () => app.quit());

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDirParams(value: unknown): value is { dirPath: string } {
  return isRecord(value) && typeof value.dirPath === 'string' && value.dirPath.trim().length > 0;
}

function isFileParams(value: unknown): value is { filePath: string } {
  return isRecord(value) && typeof value.filePath === 'string' && value.filePath.trim().length > 0;
}
