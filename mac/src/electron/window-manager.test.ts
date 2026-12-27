import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron';
import {
  appendWindowIdToRendererUrl,
  buildMacRendererLoadTarget,
  createMacWindowManager,
  createMacWindowMenuTemplate,
  createMemoryMacWindowRecordStore,
  type MacManagedWindow,
} from '../../electron/window-manager.js';

class FakeWindow implements MacManagedWindow {
  readonly options: BrowserWindowConstructorOptions;
  readonly listeners = new Map<string, Array<() => void>>();
  readonly webContents = {
    on: vi.fn(),
    send: vi.fn(),
  };
  loadURL = vi.fn();
  loadFile = vi.fn();
  maximize = vi.fn();
  unmaximize = vi.fn();
  bounds: Rectangle = { x: 10, y: 20, width: 1440, height: 900 };
  alwaysOnTop = false;
  resizable = true;
  minimumSize: [number, number] = [640, 420];
  fullScreen = false;
  fullScreenable = true;
  minimized = false;
  aspectRatio = 0;
  setAspectRatio = vi.fn((ratio: number) => {
    this.aspectRatio = ratio;
  });
  setBounds = vi.fn((next: Rectangle) => {
    this.bounds = { ...next };
  });
  setAlwaysOnTop = vi.fn((flag: boolean) => {
    this.alwaysOnTop = flag;
  });
  setResizable = vi.fn((flag: boolean) => {
    this.resizable = flag;
  });
  setMinimumSize = vi.fn((width: number, height: number) => {
    this.minimumSize = [width, height];
  });
  setFullScreen = vi.fn((flag: boolean) => {
    this.fullScreen = flag;
  });
  setFullScreenable = vi.fn((flag: boolean) => {
    this.fullScreenable = flag;
  });
  isFullScreen = vi.fn(() => this.fullScreen);
  isMinimized = vi.fn(() => this.minimized);
  restore = vi.fn(() => {
    this.minimized = false;
  });
  setVisibleOnAllWorkspaces = vi.fn();
  close = vi.fn(() => {
    this.destroyed = true;
    this.emit('closed');
  });
  show = vi.fn();
  hide = vi.fn();
  focus = vi.fn();
  destroyed = false;

  constructor(options: BrowserWindowConstructorOptions) {
    this.options = options;
    if (
      typeof options.x === 'number'
      && typeof options.y === 'number'
      && typeof options.width === 'number'
      && typeof options.height === 'number'
    ) {
      this.bounds = {
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
      };
    }
  }

  once(event: 'ready-to-show' | 'closed' | 'leave-full-screen', listener: () => void): this {
    return this.on(event, listener);
  }

  on(
    event: 'focus' | 'closed' | 'ready-to-show' | 'minimize' | 'restore' | 'show' | 'enter-full-screen' | 'leave-full-screen',
    listener: () => void,
  ): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  emit(event: string) {
    (this.listeners.get(event) ?? []).forEach((listener) => listener());
  }

  isDestroyed() {
    return this.destroyed;
  }

  getBounds(): Rectangle {
    return { ...this.bounds };
  }
}

describe('MacWindowManager', () => {
  it('adds windowId to dev-server renderer URLs', () => {
    expect(appendWindowIdToRendererUrl('http://127.0.0.1:5174/?foo=bar', 'window-a')).toBe(
      'http://127.0.0.1:5174/?foo=bar&windowId=window-a',
    );
  });

  it('builds file renderer load targets with a windowId query', () => {
    expect(buildMacRendererLoadTarget({
      devServerUrl: null,
      rendererIndexPath: '/tmp/index.html',
      windowId: 'window-a',
    })).toEqual({
      kind: 'file',
      filePath: '/tmp/index.html',
      query: { windowId: 'window-a' },
    });
  });

  it('creates managed BrowserWindows with stable window records', () => {
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => `window-${windows.length + 1}`,
      now: () => 100,
      logger: { error: vi.fn() },
    });

    const created = manager.createWindow();
    expect(created.windowId).toBe('window-1');
    expect(windows[0].options.webPreferences).toMatchObject({ preload: '/tmp/preload.cjs' });
    expect(windows[0].loadFile).toHaveBeenCalledWith('/tmp/index.html', { query: { windowId: 'window-1' } });
    expect(manager.getWindowRecord('window-1')).toMatchObject({
      windowId: 'window-1',
      workspaceId: 'workspace:window-1',
      title: 'ZTerm',
    });

    windows[0].emit('ready-to-show');
    expect(windows[0].maximize).not.toHaveBeenCalled();
    expect(windows[0].setBounds).toHaveBeenCalledTimes(1);
    expect(windows[0].getBounds().width).toBeLessThanOrEqual(1440);
    expect(windows[0].getBounds().height).toBeLessThanOrEqual(900);
    expect(windows[0].show).toHaveBeenCalledTimes(1);
    expect(windows[0].focus).toHaveBeenCalledTimes(1);
  });

  it('focuses an existing window on activate instead of creating a duplicate', () => {
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => `window-${windows.length + 1}`,
      now: () => 100 + windows.length,
      logger: { error: vi.fn() },
    });

    manager.createWindow();
    const restored = manager.restoreOrCreateWindow();

    expect(windows).toHaveLength(1);
    expect(restored.windowId).toBe('window-1');
    expect(windows[0].focus).toHaveBeenCalledTimes(1);
  });

  it('creates a new window after the previous managed window is closed', () => {
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => `window-${windows.length + 1}`,
      logger: { error: vi.fn() },
    });

    manager.createWindow();
    windows[0].emit('closed');
    const restored = manager.restoreOrCreateWindow();

    expect(windows).toHaveLength(2);
    expect(restored.windowId).toBe('window-2');
  });

  it('persists open window records across app quit and restores them with the same windowId', () => {
    const store = createMemoryMacWindowRecordStore();
    const firstWindows: FakeWindow[] = [];
    const firstManager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        firstWindows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => `window-${firstWindows.length + 1}`,
      recordStore: store,
      logger: { error: vi.fn() },
    });
    firstManager.createWindow();
    firstManager.createWindow();
    firstManager.prepareForQuit();
    firstWindows.forEach((window) => window.emit('closed'));

    const restoredWindows: FakeWindow[] = [];
    const restoredManager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        restoredWindows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => 'unexpected-window',
      recordStore: store,
      logger: { error: vi.fn() },
    });

    const restored = restoredManager.restoreWindows();

    expect(restored.map((item) => item.windowId)).toEqual(['window-1', 'window-2']);
    expect(restoredWindows[0].loadFile).toHaveBeenCalledWith('/tmp/index.html', { query: { windowId: 'window-1' } });
    expect(restoredWindows[1].loadFile).toHaveBeenCalledWith('/tmp/index.html', { query: { windowId: 'window-2' } });
  });

  it('exposes a New Window menu action bound to the window owner and silent Edit shortcut dispatch', () => {
    const newWindow = vi.fn();
    const template = createMacWindowMenuTemplate({ newWindow });
    const fileMenu = template.find((item) => item.label === 'File');
    const submenu = fileMenu?.submenu as Array<{ label?: string; click?: () => void }>;
    const newWindowItem = submenu.find((item) => item.label === 'New Window');

    newWindowItem?.click?.();

    expect(newWindow).toHaveBeenCalledTimes(1);

    const onShortcut = vi.fn();
    const customTemplate = createMacWindowMenuTemplate({ newWindow, onShortcut });
    const editMenu = customTemplate.find((item) => item.label === 'Edit');
    const editSubmenu = editMenu?.submenu as Array<{ label?: string; accelerator?: string; click?: () => void }>;
    const copyItem = editSubmenu.find((item) => item.label === 'Copy');
    const findItem = editSubmenu.find((item) => item.label === 'Find');
    expect(copyItem?.accelerator).toBe('CmdOrCtrl+C');
    expect(findItem?.accelerator).toBe('Cmd+F');
    copyItem?.click?.();
    findItem?.click?.();
    expect(onShortcut).toHaveBeenNthCalledWith(1, expect.objectContaining({ code: 'KeyC', metaKey: true, localAction: 'copy' }));
    expect(onShortcut).toHaveBeenNthCalledWith(2, expect.objectContaining({ code: 'KeyF', metaKey: true }));
  });

  it('projects independent decoupled windows across 3 Mac displays with per-screen bounds and reuses existing projected windows', () => {
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const win = new FakeWindow(options);
        windows.push(win);
        return win;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: createMemoryMacWindowRecordStore(),
      logger: { error: vi.fn() },
    });

    const firstPass = manager.projectDisplays([
      { displayId: 10, bounds: { x: 0, y: 25, width: 1470, height: 870 }, title: 'ZTerm · 内建显示器', layoutPreset: 'single' },
      { displayId: 20, bounds: { x: 1470, y: 25, width: 3008, height: 1667 }, title: 'ZTerm · 外接显示器 1', layoutPreset: 'split-horizontal' },
      { displayId: 30, bounds: { x: -1080, y: 25, width: 1080, height: 1895 }, title: 'ZTerm · 外接显示器 2', layoutPreset: 'split-vertical' },
    ]);
    expect(firstPass).toHaveLength(3);
    expect(firstPass.every((entry) => entry.reused === false)).toBe(true);
    expect(windows).toHaveLength(3);
    expect(windows[1].loadFile).toHaveBeenCalledWith('/tmp/index.html', {
      query: { windowId: 'display-proj-20', displayId: '20', layout: 'split-horizontal' },
    });
    expect(windows[2].getBounds()).toEqual({ x: -1080, y: 25, width: 1080, height: 1895 });

    const secondPass = manager.projectDisplays([
      { displayId: 20, bounds: { x: 1470, y: 25, width: 2560, height: 1415 }, layoutPreset: 'grid-2x2' },
    ]);
    expect(secondPass).toEqual([{ windowId: 'display-proj-20', displayId: 20, reused: true }]);
    expect(windows).toHaveLength(3);
    expect(windows[1].setBounds).toHaveBeenCalledWith({ x: 1470, y: 25, width: 2560, height: 1415 });
    expect(manager.closeProjectedDisplay(30)).toBe(true);
    expect(manager.getProjectedDisplayWindowMap()).toEqual({
      10: 'display-proj-10',
      20: 'display-proj-20',
    });
  });

  it('collapses to floating pill on that display, restores workArea on expand/fit-display, toggles fullscreen, and handles native minimize pill cleanup', () => {
    const windows: FakeWindow[] = [];
    const createdPills: Array<{
      windowId: string;
      displayLabel: string;
      bounds: Rectangle;
      onRestore: () => void;
      closed: boolean;
    }> = [];
    const displayCtx = {
      displayId: 20,
      displayLabel: '外接显示器 1',
      workArea: { x: 1470, y: 25, width: 2560, height: 1415 },
    };

    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const win = new FakeWindow(options);
        windows.push(win);
        return win;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: createMemoryMacWindowRecordStore(),
      logger: { error: vi.fn() },
      resolveDisplayContextForWindow: () => displayCtx,
      createRestorePillWindow: (opts) => {
        const entry = { ...opts, closed: false };
        createdPills.push(entry);
        return {
          close: () => {
            entry.closed = true;
          },
          isDestroyed: () => entry.closed,
        };
      },
    });

    const [{ windowId }] = manager.projectDisplays([
      { displayId: 20, bounds: displayCtx.workArea, title: 'ZTerm · 外接显示器 1', layoutPreset: 'split-horizontal' },
    ]);
    const win = windows[0]!;
    expect(manager.getWindowIdForWebContents(win.webContents)).toBe(windowId);

    const collapsed = manager.applyWindowDisplayAction(windowId, 'toggle-collapse', displayCtx);
    expect(collapsed).toEqual({
      windowId,
      displayId: 20,
      displayLabel: '外接显示器 1',
      collapsed: true,
      fullScreen: false,
      floating: false,
      alwaysOnTop: false,
      floatingOrb: false,
      floatingOrbOverlay: false,
      aspectRatio: null,
    });
    expect(win.alwaysOnTop).toBe(true);
    expect(win.resizable).toBe(false);
    expect(win.getBounds()).toEqual({ x: 3802, y: 37, width: 212, height: 44 });

    const expanded = manager.applyWindowDisplayAction(windowId, 'toggle-collapse', displayCtx);
    expect(expanded).toEqual({
      windowId,
      displayId: 20,
      displayLabel: '外接显示器 1',
      collapsed: false,
      fullScreen: false,
      floating: false,
      alwaysOnTop: false,
      floatingOrb: false,
      floatingOrbOverlay: false,
      aspectRatio: null,
    });
    expect(win.alwaysOnTop).toBe(false);
    expect(win.resizable).toBe(true);
    expect(win.getBounds()).toEqual(displayCtx.workArea);

    win.setBounds({ x: 1500, y: 80, width: 900, height: 600 });
    manager.applyWindowDisplayAction(windowId, 'fit-display', displayCtx);
    expect(win.getBounds()).toEqual(displayCtx.workArea);

    manager.applyWindowDisplayAction(windowId, 'snap-half-left', displayCtx);
    expect(win.getBounds()).toEqual({
      x: displayCtx.workArea.x,
      y: displayCtx.workArea.y,
      width: Math.floor(displayCtx.workArea.width / 2),
      height: displayCtx.workArea.height,
    });
    manager.applyWindowDisplayAction(windowId, 'snap-half-right', displayCtx);
    expect(win.getBounds()).toEqual({
      x: displayCtx.workArea.x + Math.floor(displayCtx.workArea.width / 2),
      y: displayCtx.workArea.y,
      width: displayCtx.workArea.width - Math.floor(displayCtx.workArea.width / 2),
      height: displayCtx.workArea.height,
    });
    manager.applyWindowDisplayAction(windowId, 'auto-fit-targets', displayCtx, {
      targetCount: 1,
      targetAspects: [0.56],
    });
    expect(win.getBounds().width).toBeLessThan(displayCtx.workArea.width * 0.6);
    expect(win.getBounds().height).toBeLessThanOrEqual(displayCtx.workArea.height);

    const fsState = manager.applyWindowDisplayAction(windowId, 'toggle-fullscreen', displayCtx);
    expect(fsState?.fullScreen).toBe(true);
    expect(win.fullScreen).toBe(true);
    const fsExit = manager.applyWindowDisplayAction(windowId, 'toggle-fullscreen', displayCtx);
    expect(fsExit?.fullScreen).toBe(false);
    expect(win.fullScreen).toBe(false);

    win.minimized = true;
    win.emit('minimize');
    expect(createdPills).toHaveLength(1);
    expect(createdPills[0]!.bounds).toEqual({ x: 3802, y: 37, width: 212, height: 44 });

    win.setBounds({ x: 1600, y: 100, width: 800, height: 500 });
    createdPills[0]!.onRestore();
    expect(createdPills[0]!.closed).toBe(true);
    expect(win.minimized).toBe(false);
    expect(win.getBounds()).toEqual(displayCtx.workArea);

    win.minimized = true;
    win.emit('minimize');
    expect(createdPills).toHaveLength(2);
    expect(createdPills[1]!.closed).toBe(false);
    manager.prepareForQuit();
    expect(createdPills[1]!.closed).toBe(true);
  });

  it('creates floating portrait window with locked aspect ratio, updates ratio dynamically, and unfloats cleanly', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 1000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const portraitRatio = 9 / 19.5;
    const created = manager.createFloatingWindow({
      title: 'Phone Mirror',
      tab: { id: 'tab-phone', kind: 'remote-stream', title: 'Phone Mirror' },
      aspectRatio: portraitRatio,
      chromeHeight: 32,
      preferredContentWidth: 390,
      displayContext: displayCtx,
    });
    const win = created.window as FakeWindow;
    expect(win.loadFile).toHaveBeenCalledWith('/tmp/index.html', {
      query: {
        windowId: created.windowId,
        displayId: '1',
        floating: '1',
        aspect: String(Number(portraitRatio.toFixed(4))),
      },
    });
    expect(manager.getFloatingPayload(created.windowId)?.title).toBe('Phone Mirror');
    win.emit('ready-to-show');
    expect(win.maximize).not.toHaveBeenCalled();
    expect(win.alwaysOnTop).toBe(true);
    expect(win.setAspectRatio).toHaveBeenCalledWith(0);
    const bounds = win.getBounds();
    expect(bounds.width).toBeLessThan(bounds.height - 32);

    // Dynamic ratio update to landscape snaps bounds and updates native aspect lock.
    const landscapeState = manager.setFloatingAspectRatio(created.windowId, {
      aspectRatio: 16 / 9,
      chromeHeight: 32,
      displayContext: displayCtx,
    });
    expect(landscapeState?.floating).toBe(true);
    expect(landscapeState?.aspectRatio).toBeCloseTo(16 / 9, 3);
    expect(win.getBounds().width).toBeGreaterThan(win.getBounds().height - 32);
    expect(win.setAspectRatio).toHaveBeenLastCalledWith(16 / 9, { width: 0, height: 32 });

    // Unfloating clears aspect lock, always-on-top, and restores minimum size.
    const unfloated = manager.applyWindowDisplayAction(created.windowId, 'exit-floating', displayCtx);
    expect(unfloated?.floating).toBe(false);
    expect(unfloated?.aspectRatio).toBeNull();
    expect(win.aspectRatio).toBe(0);
    expect(win.alwaysOnTop).toBe(false);
    expect(win.minimumSize).toEqual([640, 420]);

    // Closing a floating window while another window stays open removes its record and memory payload.
    manager.createWindow();
    win.close();
    expect(manager.getFloatingPayload(created.windowId)).toBeNull();
  });

  it('toggles an existing main window into floating mode and restores original bounds on exit', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 2000,
    });
    const displayCtx = {
      displayId: 2,
      displayLabel: '外接屏',
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    };
    const { windowId, window } = manager.createWindow();
    const win = window as FakeWindow;
    win.setBounds({ x: 100, y: 120, width: 1200, height: 800 });

    const floated = manager.applyWindowDisplayAction(windowId, 'toggle-floating', displayCtx, {
      aspectRatio: 9 / 16,
      chromeHeight: 32,
    });
    expect(floated?.floating).toBe(true);
    expect(win.alwaysOnTop).toBe(true);
    expect(win.getBounds().width).toBeLessThan(win.getBounds().height - 32);

    const restored = manager.applyWindowDisplayAction(windowId, 'toggle-floating', displayCtx);
    expect(restored?.floating).toBe(false);
    expect(win.alwaysOnTop).toBe(false);
    expect(win.aspectRatio).toBe(0);
    expect(win.getBounds()).toEqual({ x: 100, y: 120, width: 1200, height: 800 });
  });

  it('pins floating window on top by default, toggles pin state, and collapses/restores exact resized floating bounds via orb', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 3000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const created = manager.createFloatingWindow({
      title: 'Remote Mac',
      tab: { id: 'tab-remote', kind: 'remote-stream', title: 'Remote Mac' },
      aspectRatio: 16 / 9,
      chromeHeight: 32,
      preferredContentWidth: 640,
      displayContext: displayCtx,
    });
    const win = created.window as FakeWindow;
    win.emit('ready-to-show');
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating');
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true });
    expect(win.setFullScreenable).toHaveBeenCalledWith(false);

    // Resize floating window manually to a custom size.
    const customBounds = { x: 220, y: 160, width: 520, height: 325 };
    win.setBounds(customBounds);

    // Toggle pin off and back on.
    const unpinned = manager.setFloatingAlwaysOnTop(created.windowId, {
      alwaysOnTop: false,
      displayContext: displayCtx,
    });
    expect(unpinned?.alwaysOnTop).toBe(false);
    expect(win.alwaysOnTop).toBe(false);

    const repinned = manager.setFloatingAlwaysOnTop(created.windowId, {
      alwaysOnTop: true,
      displayContext: displayCtx,
    });
    expect(repinned?.alwaysOnTop).toBe(true);
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating');

    // Native minimize collapses floating window into 56x56 hovering orb instead of disappearing.
    win.emit('minimize');
    expect(win.restore).toHaveBeenCalled();
    expect(win.getBounds().width).toBe(56);
    expect(win.getBounds().height).toBe(56);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(true);

    // Expanding from orb restores EXACT previously resized floating bounds (NOT full-screen workArea).
    const restored = manager.applyWindowDisplayAction(created.windowId, 'expand', displayCtx);
    expect(restored?.floating).toBe(true);
    expect(restored?.floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);

    // Collapse action on floating window also turns it into an orb and toggle-collapse restores exact bounds.
    const orbState = manager.applyWindowDisplayAction(created.windowId, 'collapse', displayCtx);
    expect(orbState?.floatingOrb).toBe(true);
    expect(win.getBounds().width).toBe(56);
    const expandedAgain = manager.applyWindowDisplayAction(created.windowId, 'toggle-collapse', displayCtx);
    expect(expandedAgain?.floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);

    // Highlighting a minimized floating orb restores it before focusing.
    manager.applyWindowDisplayAction(created.windowId, 'collapse', displayCtx);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(true);
    expect(manager.highlightWindow(created.windowId)).toBe(true);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);
  });

  it('allows pinning any normal (non-floating) window on top at floating level and reports alwaysOnTop in window list', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 4000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const { windowId, window } = manager.createWindow();
    const win = window as FakeWindow;

    const pinned = manager.setFloatingAlwaysOnTop(windowId, {
      alwaysOnTop: true,
      displayContext: displayCtx,
    });
    expect(pinned?.alwaysOnTop).toBe(true);
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating');
    expect(win.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
    expect(manager.listWindowInstances().find((w) => w.windowId === windowId)?.alwaysOnTop).toBe(true);

    const unpinned = manager.setFloatingAlwaysOnTop(windowId, {
      alwaysOnTop: false,
      displayContext: displayCtx,
    });
    expect(unpinned?.alwaysOnTop).toBe(false);
    expect(manager.listWindowInstances().find((w) => w.windowId === windowId)?.alwaysOnTop).toBe(false);
  });

  it('collapses any normal independent window into a 56x56 orb and restores exact bounds, min size, pin state, and focus', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 5000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const { windowId, window } = manager.createWindow();
    const win = window as FakeWindow;
    const savedBounds = { x: 180, y: 110, width: 1080, height: 720 };
    win.setBounds(savedBounds);

    const orbState = manager.setFloatingOrb(windowId, {
      orb: true,
      displayContext: displayCtx,
    });
    expect(orbState?.floating).toBe(false);
    expect(orbState?.floatingOrb).toBe(true);
    expect(win.alwaysOnTop).toBe(true);
    expect(win.resizable).toBe(false);
    expect(win.getBounds().width).toBe(56);
    expect(win.getBounds().height).toBe(56);
    expect(manager.listWindowInstances().find((w) => w.windowId === windowId)?.floatingOrb).toBe(true);

    const restored = manager.setFloatingOrb(windowId, {
      orb: false,
      displayContext: displayCtx,
    });
    expect(restored?.floatingOrb).toBe(false);
    expect(win.resizable).toBe(true);
    expect(win.minimumSize).toEqual([640, 420]);
    expect(win.alwaysOnTop).toBe(false);
    expect(win.getBounds()).toEqual(savedBounds);
    expect(win.focus).toHaveBeenCalled();

    // highlightWindow also restores a normal window from orb.
    manager.setFloatingOrb(windowId, { orb: true, displayContext: displayCtx });
    expect(manager.getWindowDisplayState(windowId, displayCtx).floatingOrb).toBe(true);
    expect(manager.highlightWindow(windowId)).toBe(true);
    expect(manager.getWindowDisplayState(windowId, displayCtx).floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(savedBounds);
  });

  it('restores fullscreen, collapsed pill, and floating orb window states after quit', () => {
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const store = createMemoryMacWindowRecordStore();
    const firstWindows: FakeWindow[] = [];
    const firstManager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        firstWindows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      logger: { error: vi.fn() },
      resolveDisplayContextForWindow: () => displayCtx,
    });
    const fullscreen = firstManager.createWindow();
    const stableBounds = firstManager.getWindowRecord(fullscreen.windowId)?.bounds;
    firstManager.applyWindowDisplayAction(fullscreen.windowId, 'enter-fullscreen', displayCtx);
    firstWindows[0]!.setBounds(displayCtx.workArea);
    firstManager.focusLastFocusedWindow();
    expect(firstManager.getWindowRecord(fullscreen.windowId)?.bounds).toEqual(stableBounds);
    const collapsed = firstManager.createWindow();
    firstManager.applyWindowDisplayAction(collapsed.windowId, 'collapse', displayCtx);
    const orb = firstManager.createWindow();
    firstManager.applyWindowDisplayAction(orb.windowId, 'enter-floating', displayCtx);
    firstManager.setFloatingOrb(orb.windowId, { orb: true, displayContext: displayCtx });
    firstManager.prepareForQuit();
    firstWindows.forEach((window) => window.emit('closed'));

    const restoredWindows: FakeWindow[] = [];
    const restoredManager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        restoredWindows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      logger: { error: vi.fn() },
      resolveDisplayContextForWindow: () => displayCtx,
    });
    restoredManager.restoreWindows();
    restoredWindows.forEach((window) => window.emit('ready-to-show'));
    const summary = new Map(restoredManager.listWindowInstances().map((item) => [item.windowId, item]));
    expect(summary.get(fullscreen.windowId)?.fullScreen).toBe(true);
    expect(summary.get(collapsed.windowId)?.collapsed).toBe(true);
    expect(summary.get(orb.windowId)?.floating).toBe(true);
    expect(summary.get(orb.windowId)?.floatingOrb).toBe(true);
    const restoredOrbRecord = restoredManager.getWindowRecord(orb.windowId);
    expect(restoredOrbRecord?.bounds?.width).toBeGreaterThan(56);
    expect(restoredOrbRecord?.bounds?.height).toBeGreaterThan(56);
  });

  it('uses a frameless overlay orb that restores the exact window on click, independent of the source window', () => {
    const sourceWindows: FakeWindow[] = [];
    const orbRestoreCallbacks: Array<() => void> = [];
    const orbHandles: Array<{ closed: boolean; close: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }> = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        sourceWindows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: createMemoryMacWindowRecordStore(),
      logger: { error: vi.fn() },
      createFloatingOrbWindow: (options) => {
        orbRestoreCallbacks.push(options.onRestore);
        const handle = {
          closed: false,
          close: vi.fn(() => {
            handle.closed = true;
            options.onClosed?.();
          }),
          isDestroyed: () => handle.closed,
        };
        orbHandles.push(handle);
        return handle;
      },
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const source = manager.createWindow();
    sourceWindows[0]!.emit('ready-to-show');
    const floating = manager.createFloatingWindow({
      title: 'Detached Phone',
      tab: { id: 'tab-phone', kind: 'remote-stream', title: 'Phone' },
      aspectRatio: 9 / 19.5,
      chromeHeight: 32,
      sourceWindowId: source.windowId,
      displayContext: displayCtx,
    });
    const floatingWin = sourceWindows[1]!;
    floatingWin.emit('ready-to-show');
    const savedBounds = floatingWin.getBounds();

    // Closing the original window must not take away the detached floating window or its content.
    source.window.close();
    expect(floatingWin.isDestroyed()).toBe(false);
    expect(manager.getFloatingPayload(floating.windowId)?.title).toBe('Detached Phone');

    const orbState = manager.setFloatingOrb(floating.windowId, { orb: true, displayContext: displayCtx });
    expect(orbState?.floatingOrb).toBe(true);
    expect(orbState?.floatingOrbOverlay).toBe(true);
    expect(floatingWin.hide).toHaveBeenCalledTimes(1);
    expect(orbHandles).toHaveLength(1);
    expect(floatingWin.getBounds()).toEqual(savedBounds);

    // Async macOS deminiaturize/restore or show events must not resurface the hidden floating window.
    floatingWin.emit('restore');
    floatingWin.emit('show');
    expect(floatingWin.hide).toHaveBeenCalledTimes(3);

    // Clicking the orb restores the same window at its saved bounds with content intact.
    orbRestoreCallbacks[0]!();
    expect(orbHandles[0]!.closed).toBe(true);
    const restoredState = manager.getWindowDisplayState(floating.windowId, displayCtx);
    expect(restoredState.floatingOrb).toBe(false);
    expect(restoredState.floatingOrbOverlay).toBe(false);
    expect(floatingWin.show).toHaveBeenCalled();
    expect(floatingWin.focus).toHaveBeenCalled();

    // Minimizing a floating window in overlay mode spawns the orb first and keeps the window hidden across async restore.
    floatingWin.hide.mockClear();
    floatingWin.restore.mockClear();
    floatingWin.emit('minimize');
    expect(orbHandles).toHaveLength(2);
    expect(floatingWin.hide).toHaveBeenCalled();
    expect(floatingWin.restore).toHaveBeenCalledTimes(1);
    expect(manager.getWindowDisplayState(floating.windowId, displayCtx).floatingOrbOverlay).toBe(true);
    floatingWin.emit('restore');
    expect(floatingWin.hide.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(floatingWin.getBounds()).toEqual(savedBounds);
    orbRestoreCallbacks[1]!();
    expect(manager.getWindowDisplayState(floating.windowId, displayCtx).floatingOrb).toBe(false);
    expect(manager.getWindowDisplayState(floating.windowId, displayCtx).floatingOrbOverlay).toBe(false);
    expect(floatingWin.getBounds()).toEqual(savedBounds);
    expect(manager.getFloatingPayload(floating.windowId)?.title).toBe('Detached Phone');
  });

  it('restores both main and floating windows together with floating minimized as an orb that expands on click', () => {
    const store = createMemoryMacWindowRecordStore();
    const windows: FakeWindow[] = [];
    const orbHandles: Array<{ close: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }> = [];
    const orbRestoreCallbacks: Array<() => void> = [];
    const create = () => createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      logger: { error: vi.fn() },
      createFloatingOrbWindow: ({ onRestore }) => {
        let closed = false;
        orbRestoreCallbacks.push(onRestore);
        const handle = { close: vi.fn(() => { closed = true; }), isDestroyed: () => closed };
        orbHandles.push(handle);
        return handle;
      },
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const manager = create();
    const source = manager.createWindow();
    const floating = manager.createFloatingWindow({
      title: 'Persisted Float',
      tab: { id: 'tab-float', kind: 'remote-stream', title: 'Persisted Float' },
      aspectRatio: 16 / 9,
      chromeHeight: 32,
      sourceWindowId: source.windowId,
      displayContext: displayCtx,
    });
    windows[1]!.emit('ready-to-show');
    manager.setFloatingOrb(floating.windowId, { orb: true, displayContext: displayCtx });
    manager.prepareForQuit();
    windows.forEach((window) => window.emit('closed'));
    windows.length = 0;
    orbHandles.length = 0;
    orbRestoreCallbacks.length = 0;

    const restarted = create();
    const restoredEntries = restarted.restoreWindows();
    expect(restoredEntries).toHaveLength(2);
    expect(restoredEntries.map((entry) => entry.windowId)).toEqual([floating.windowId, source.windowId]);
    windows.forEach((window) => window.emit('ready-to-show'));

    const restoredFloatWin = windows[0]!;
    const restoredMainWin = windows[1]!;
    expect(restoredFloatWin.hide).toHaveBeenCalled();
    expect(orbHandles).toHaveLength(1);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).floatingOrb).toBe(true);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).floating).toBe(true);
    expect(restarted.getWindowDisplayState(source.windowId, displayCtx).floating).toBe(false);
    expect(restoredMainWin.show).toHaveBeenCalled();
    expect(restarted.getFloatingPayload(floating.windowId)?.title).toBe('Persisted Float');

    // Clicking the orb expands the floating window to its saved bounds without fullscreen.
    orbRestoreCallbacks[0]!();
    expect(orbHandles[0]!.isDestroyed()).toBe(true);
    expect(restoredFloatWin.bounds.width).toBeGreaterThan(56);
    expect(restoredFloatWin.bounds.height).toBeGreaterThan(56);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).floatingOrb).toBe(false);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).floating).toBe(true);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).fullScreen).toBe(false);
  });

  it('keeps last normal window record when closed while floating stays open and ensures a main window on restore', () => {
    const store = createMemoryMacWindowRecordStore();
    const windows: FakeWindow[] = [];
    const orbHandles: Array<{ close: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }> = [];
    const create = () => createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      logger: { error: vi.fn() },
      createFloatingOrbWindow: () => {
        let closed = false;
        const handle = { close: vi.fn(() => { closed = true; }), isDestroyed: () => closed };
        orbHandles.push(handle);
        return handle;
      },
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const manager = create();
    const main = manager.createWindow();
    const floating = manager.createFloatingWindow({
      title: 'Side Float',
      tab: { id: 'tab-side', kind: 'remote-stream', title: 'Side Float' },
      aspectRatio: 0.75,
      chromeHeight: 32,
      sourceWindowId: main.windowId,
      displayContext: displayCtx,
    });
    // Closing the sole normal main window while a floating window stays alive MUST preserve the main record.
    (main.window as FakeWindow).emit('closed');
    expect(store.dump().map((r) => r.windowId).sort()).toEqual([floating.windowId, main.windowId].sort());

    // Simulating OTA restart: prepareForQuit() before destroying all windows preserves every record.
    manager.prepareForQuit();
    (floating.window as FakeWindow).emit('closed');
    expect(store.dump().map((r) => r.windowId).sort()).toEqual([floating.windowId, main.windowId].sort());

    // If an older store had ONLY floating records, restoreWindows restores it as orb AND opens a main window.
    const floatOnlyStore = createMemoryMacWindowRecordStore([
      {
        windowId: 'legacy-float-only',
        title: 'Legacy Float',
        workspaceId: 'workspace:legacy-float-only',
        lastFocusedAt: 100,
        floating: true,
        aspectRatio: 0.75,
        chromeHeight: 32,
        bounds: { x: 100, y: 100, width: 420, height: 560 },
      },
    ]);
    windows.length = 0;
    orbHandles.length = 0;
    const recovered = createMacWindowManager({
      createBrowserWindow: (options) => {
        const w = new FakeWindow(options);
        windows.push(w);
        return w;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: floatOnlyStore,
      logger: { error: vi.fn() },
      createFloatingOrbWindow: () => {
        let closed = false;
        const handle = { close: vi.fn(() => { closed = true; }), isDestroyed: () => closed };
        orbHandles.push(handle);
        return handle;
      },
    });
    const entries = recovered.restoreWindows();
    windows.forEach((w) => w.emit('ready-to-show'));
    expect(entries).toHaveLength(2);
    expect(entries[0]!.windowId).toBe('legacy-float-only');
    expect(recovered.getWindowDisplayState('legacy-float-only', displayCtx).floatingOrb).toBe(true);
    expect(recovered.getWindowDisplayState(entries[1]!.windowId, displayCtx).floating).toBe(false);
  });

  it('closes the owner orb overlay when the owner window closes', () => {
    const windows: FakeWindow[] = [];
    const orbHandles: Array<{ close: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }> = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      logger: { error: vi.fn() },
      createFloatingOrbWindow: () => {
        let closed = false;
        const handle = { close: vi.fn(() => { closed = true; }), isDestroyed: () => closed };
        orbHandles.push(handle);
        return handle;
      },
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };
    const { windowId } = manager.createWindow();
    manager.setFloatingOrb(windowId, { orb: true, displayContext: displayCtx });
    expect(orbHandles).toHaveLength(1);
    windows[0]!.close();
    expect(orbHandles[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the final closed window record so reopening restores the last window', () => {
    const store = createMemoryMacWindowRecordStore();
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (options) => {
        const window = new FakeWindow(options);
        windows.push(window);
        return window;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      logger: { error: vi.fn() },
    });
    const created = manager.createWindow();
    windows[0]!.emit('closed');
    expect(store.load().map((record) => record.windowId)).toEqual([created.windowId]);
  });

  it('creates floating windows non-fullscreenable with compact bounds even for 1920x1080 streams', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 5000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const created = manager.createFloatingWindow({
      title: 'Fullscreen Stream Float',
      tab: { id: 'tab-fs', kind: 'remote-stream', title: 'Fullscreen Stream Float' },
      aspectRatio: 16 / 9,
      chromeHeight: 32,
      preferredContentWidth: 1920,
      preferredContentHeight: 1080,
      displayContext: displayCtx,
    });
    const win = created.window as FakeWindow;
    expect(win.options.fullscreenable).toBe(false);
    expect(win.options.maximizable).toBe(false);
    expect(win.options.resizable).toBe(true);
    expect(win.fullScreenable).toBe(false);
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true });
    const bounds = win.getBounds();
    expect(bounds.width).toBeLessThanOrEqual(820);
    expect(bounds.height).toBeLessThanOrEqual(540);
    expect(win.minimumSize).toEqual([320, 220]);
  });

  it('exits native fullscreen asynchronously before applying compact floating bounds and restores fullscreenable on exit', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 6000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: '内建显示器',
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    };
    const { windowId, window } = manager.createWindow();
    const win = window as FakeWindow;
    win.fullScreen = true;
    win.setBounds({ x: 0, y: 0, width: 1920, height: 1080 });
    win.emit('enter-full-screen');
    win.setBounds.mockClear();

    const floated = manager.applyWindowDisplayAction(windowId, 'toggle-floating', displayCtx, {
      aspectRatio: 16 / 9,
      chromeHeight: 32,
    });
    expect(floated?.floating).toBe(true);
    expect(win.setFullScreen).toHaveBeenCalledWith(false);
    expect(win.setBounds).not.toHaveBeenCalled();

    // AppKit fires leave-full-screen asynchronously; only then do compact bounds apply.
    win.fullScreen = false;
    win.emit('leave-full-screen');
    expect(win.setFullScreenable).toHaveBeenCalledWith(false);
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true });
    expect(win.getBounds().width).toBeLessThanOrEqual(820);
    expect(win.getBounds().height).toBeLessThanOrEqual(540);

    const exited = manager.applyWindowDisplayAction(windowId, 'exit-floating', displayCtx);
    expect(exited?.floating).toBe(false);
    expect(win.setFullScreenable).toHaveBeenLastCalledWith(true);
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false);
  });

  it('creates normal detached resizable window on target display with retrievable bootstrap payload', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 7000,
    });
    const displayCtx = {
      displayId: 2,
      displayLabel: '外接显示器',
      workArea: { x: 1440, y: 0, width: 1920, height: 1080 },
    };
    const created = manager.createDetachedWindow({
      title: 'Detached Workspace Tab',
      layout: { version: 2, layout: { appTabs: [] }, content: {} },
      sourceWindowId: 'mac-win-1',
      displayContext: displayCtx,
    });
    const win = created.window as FakeWindow;
    expect(win.options.fullscreenable).not.toBe(false);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floating).toBe(false);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).displayId).toBe(2);
    expect(win.getBounds().x).toBeGreaterThanOrEqual(1440);
    expect(manager.getFloatingPayload(created.windowId)?.title).toBe('Detached Workspace Tab');
  });

  it('clears floatingPayload on exit-floating, fit-display, and enter-fullscreen and drops closed floating window records', () => {
    const store = createMemoryMacWindowRecordStore();
    const windows: FakeWindow[] = [];
    const create = () => createMacWindowManager({
      createBrowserWindow: (opts) => {
        const w = new FakeWindow(opts);
        windows.push(w);
        return w;
      },
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      now: () => 9000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: 'Main',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const manager = create();
    const floated = manager.createFloatingWindow({
      title: 'Windows Virtual Screen',
      tab: { id: 'tab-win', kind: 'remote-stream', title: 'Windows Virtual Screen' },
      aspectRatio: 0.75,
      chromeHeight: 32,
      displayContext: displayCtx,
    });
    expect(manager.getFloatingPayload(floated.windowId)?.title).toBe('Windows Virtual Screen');

    // Transitioning out of floating clears payload immediately and persists without it.
    manager.applyWindowDisplayAction(floated.windowId, 'exit-floating', displayCtx);
    expect(manager.getFloatingPayload(floated.windowId)).toBeNull();
    expect(store.dump().find((r) => r.windowId === floated.windowId)?.floatingPayload).toBeUndefined();
    const unfloatedBounds = windows[0]!.getBounds();
    expect(unfloatedBounds.width).toBeLessThan(displayCtx.workArea.width);
    expect(unfloatedBounds.height).toBeLessThan(displayCtx.workArea.height);

    // Even if a stale floatingPayload exists in the store on a non-floating record, restoreWindows scrubs it.
    const staleStore = createMemoryMacWindowRecordStore([
      {
        windowId: 'stale-win',
        title: 'Mac Studio',
        workspaceId: 'workspace:stale-win',
        lastFocusedAt: 1,
        floating: false,
        fullScreen: true,
        floatingPayload: {
          tab: { id: 'other-pc', kind: 'remote-stream', title: 'Other PC' },
          title: 'Other PC',
          aspectRatio: 0.75,
          chromeHeight: 32,
        },
      },
    ]);
    const scrubbedManager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: staleStore,
    });
    scrubbedManager.restoreWindows();
    expect(scrubbedManager.getFloatingPayload('stale-win')).toBeNull();

    // Explicitly closing even the SOLE floating window deletes its persisted record.
    const soleStore = createMemoryMacWindowRecordStore();
    const soleManager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: soleStore,
    });
    const soleFloat = soleManager.createFloatingWindow({
      title: 'Temp Float',
      tab: { id: 'temp-float', kind: 'remote-stream', title: 'Temp Float' },
      aspectRatio: 0.75,
      chromeHeight: 32,
      displayContext: displayCtx,
    });
    expect(soleStore.dump()).toHaveLength(1);
    (soleFloat.window as FakeWindow).emit('closed');
    expect(soleStore.dump()).toHaveLength(0);
  });

  it('caps in-place enter-floating bounds to source preferredContentWidth/Height and exits fullscreen without maximizing', () => {
    const windows: FakeWindow[] = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => {
        const w = new FakeWindow(opts);
        windows.push(w);
        return w;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 5000,
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: 'Main',
      workArea: { x: 0, y: 25, width: 1920, height: 1055 },
    };

    const { windowId, window: win } = manager.createWindow();
    win.emit('ready-to-show');
    expect(win.maximize).not.toHaveBeenCalled();

    manager.applyWindowDisplayAction(windowId, 'enter-fullscreen', displayCtx);
    expect(win.fullScreen).toBe(true);

    const floatedState = manager.applyWindowDisplayAction(windowId, 'enter-floating', displayCtx, {
      aspectRatio: 420 / 600,
      chromeHeight: 32,
      preferredContentWidth: 420,
      preferredContentHeight: 600,
    });
    expect(floatedState?.floating).toBe(true);
    win.emit('leave-full-screen');
    expect(win.getBounds().width).toBeLessThanOrEqual(420);
    expect(win.getBounds().height).toBeLessThanOrEqual(632);
    expect(win.maximize).not.toHaveBeenCalled();
  });

  it('spawns a detached floating window directly as an orb without hiding the source window', () => {
    const windows: FakeWindow[] = [];
    const createdOrbs: Array<{ windowId: string; title?: string; restore: () => void }> = [];
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => {
        const w = new FakeWindow(opts);
        windows.push(w);
        return w;
      },
      preloadPath: '/tmp/preload.cjs',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      now: () => 6000,
      createFloatingOrbWindow: ({ windowId, title, onRestore }) => {
        createdOrbs.push({ windowId, title, restore: onRestore });
        return { close: vi.fn(), isDestroyed: () => false };
      },
    });
    const displayCtx = {
      displayId: 1,
      displayLabel: 'Main',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    };

    const source = manager.createWindow();
    const sourceWin = source.window as FakeWindow;
    sourceWin.emit('ready-to-show');
    sourceWin.hide.mockClear();

    const orbFloat = manager.createFloatingWindow({
      title: 'Detached App',
      tab: { id: 't-1', kind: 'connection', title: 'Detached App' },
      aspectRatio: 420 / 600,
      chromeHeight: 32,
      preferredContentWidth: 420,
      preferredContentHeight: 600,
      sourceWindowId: source.windowId,
      initialOrb: true,
      displayContext: displayCtx,
    });
    const orbWin = orbFloat.window as FakeWindow;
    orbWin.emit('ready-to-show');

    // Source main window stays untouched and visible.
    expect(sourceWin.hide).not.toHaveBeenCalled();
    expect(manager.getWindowDisplayState(source.windowId, displayCtx).floating).toBe(false);
    expect(manager.getWindowDisplayState(source.windowId, displayCtx).floatingOrb).toBe(false);

    // Detached floating window starts directly as an orb with its own title.
    expect(orbWin.hide).toHaveBeenCalledTimes(1);
    expect(manager.getWindowDisplayState(orbFloat.windowId, displayCtx).floating).toBe(true);
    expect(manager.getWindowDisplayState(orbFloat.windowId, displayCtx).floatingOrb).toBe(true);
    expect(createdOrbs).toHaveLength(1);
    expect(createdOrbs[0]!.windowId).toBe(orbFloat.windowId);
    expect(createdOrbs[0]!.title).toBe('Detached App');

    // Restoring the orb opens the detached floating window at compact bounds without touching source.
    createdOrbs[0]!.restore();
    expect(manager.getWindowDisplayState(orbFloat.windowId, displayCtx).floatingOrb).toBe(false);
    expect(orbWin.getBounds().width).toBeLessThanOrEqual(420);
    expect(orbWin.getBounds().height).toBeLessThanOrEqual(632);
    expect(sourceWin.hide).not.toHaveBeenCalled();
  });
});
