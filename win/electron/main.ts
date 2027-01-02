import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  DESKTOP_GATEWAY_COMMAND_CHANNEL,
  DesktopCommandHandler,
} from '@zterm/desktop-gateway';
import {
  createWindowsLocalFileSystemService,
  registerWindowsFileSystemGatewayCommands,
} from './windows-file-system.js';
import {
  clampWindowBoundsToWorkArea,
  loadWindowsWindowState,
  saveWindowsWindowState,
  type PersistedWindowsWindowState,
} from './window-state-store.js';
import { registerWindowsFileHubIpcHandlers } from './file-hub-bridge.js';
import {
  createWindowsHubFloatingOrbController,
  type WindowsHubFloatingOrbController,
} from './hub-floating-orb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let hubOrbController: WindowsHubFloatingOrbController | null = null;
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
registerWindowsFileSystemGatewayCommands(desktopCommandHandler, {
  service: localFileSystem,
  showOpenDialog: (options) => dialog.showOpenDialog(options),
});
ipcMain.handle(DESKTOP_GATEWAY_COMMAND_CHANNEL, (_event, wire) => desktopCommandHandler.execute(wire));
registerWindowsFileHubIpcHandlers(() => hubOrbController);

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'quit' }] },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '显示/隐藏中转站浮窗', click: () => hubOrbController?.toggleOrb() },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
  ]));
  createMainWindow();
  hubOrbController = createWindowsHubFloatingOrbController({
    statePath: path.join(app.getPath('userData'), 'hub-orb-state.json'),
    preloadPath: path.join(__dirname, 'preload.cjs'),
    rendererIndexPath: path.join(__dirname, '../../dist/index.html'),
    getDevServerUrl: () => process.env.VITE_DEV_SERVER_URL?.trim() || null,
  });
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
  hubOrbController?.dispose();
  hubOrbController = null;
});

app.on('window-all-closed', () => {
  hubOrbController?.dispose();
  hubOrbController = null;
  app.quit();
});
