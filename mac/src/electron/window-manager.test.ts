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
  readonly listeners = new Map<string, Array<(arg?: unknown) => void>>();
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
    let prevented = false;
    this.emit('close', {
      preventDefault: () => {
        prevented = true;
      },
    });
    if (prevented) return;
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
    event: 'focus' | 'closed' | 'close' | 'ready-to-show' | 'minimize' | 'restore' | 'enter-full-screen' | 'leave-full-screen',
    listener: (arg?: unknown) => void,
  ): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  emit(event: string, arg?: unknown) {
    [...(this.listeners.get(event) ?? [])].forEach((listener) => listener(arg));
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
    expect(windows[0].maximize).toHaveBeenCalledTimes(1);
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
      aspectRatio: null,
    });
    expect(win.alwaysOnTop).toBe(false);
    expect(win.resizable).toBe(true);
    expect(win.getBounds()).toEqual(displayCtx.workArea);

    win.setBounds({ x: 1500, y: 80, width: 900, height: 600 });
    manager.applyWindowDisplayAction(windowId, 'fit-display', displayCtx);
    expect(win.getBounds()).toEqual(displayCtx.workArea);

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
    expect(win.setAspectRatio).toHaveBeenCalledWith(portraitRatio, { width: 0, height: 32 });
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

    // Native minimize lets macOS cleanly minimize floating window to Dock without bouncing back into an orb.
    win.emit('minimize');
    expect(win.restore).not.toHaveBeenCalled();
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);

    // Restoring from Dock re-applies the locked aspect ratio cleanly.
    win.emit('restore');
    expect(win.setAspectRatio).toHaveBeenLastCalledWith(16 / 9, { width: 0, height: 32 });

    // Explicit collapse action ("缩球") on floating window still enters orb and restores exact bounds + aspect ratio.
    const orbState = manager.applyWindowDisplayAction(created.windowId, 'collapse', displayCtx);
    expect(orbState?.floatingOrb).toBe(true);
    expect(win.getBounds().width).toBe(56);
    const expandedAgain = manager.applyWindowDisplayAction(created.windowId, 'toggle-collapse', displayCtx);
    expect(expandedAgain?.floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);
    expect(win.setAspectRatio).toHaveBeenLastCalledWith(16 / 9, { width: 0, height: 32 });

    // Highlighting a minimized floating orb restores it before focusing.
    manager.applyWindowDisplayAction(created.windowId, 'collapse', displayCtx);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(true);
    expect(manager.highlightWindow(created.windowId)).toBe(true);
    expect(manager.getWindowDisplayState(created.windowId, displayCtx).floatingOrb).toBe(false);
    expect(win.getBounds()).toEqual(customBounds);
  });

  it('locks zterm-float-* portal child windows to target aspect ratio without hiddenInset titlebar overlap', () => {
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      resolveDisplayContextForWindow: () => ({
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      }),
    });
    const { window } = manager.createWindow();
    let openHandler: ((details: { url: string; frameName: string; features: string }) => {
      action: string;
      overrideBrowserWindowOptions?: Record<string, unknown>;
    }) | undefined;
    let didCreateListener: ((child: Record<string, unknown>, details: { frameName?: string }) => void) | undefined;
    const wc = window.webContents as unknown as {
      setWindowOpenHandler: (fn: typeof openHandler) => void;
      on: (event: string, fn: typeof didCreateListener) => void;
    };
    wc.setWindowOpenHandler = (fn) => { openHandler = fn; };
    wc.on = (event, fn) => {
      if (event === 'did-create-window') didCreateListener = fn;
    };
    // Re-register through a fresh window so mocked wc hooks are captured at creation time.
    const wc2 = {
      send: vi.fn(),
      on: vi.fn((event: string, fn: typeof didCreateListener) => {
        if (event === 'did-create-window') didCreateListener = fn;
      }),
      setWindowOpenHandler: vi.fn((fn: typeof openHandler) => { openHandler = fn; }),
    };
    const fakeMainWin = new FakeWindow({});
    Object.assign(fakeMainWin, { webContents: wc2 });
    const portalManager = createMacWindowManager({
      createBrowserWindow: () => fakeMainWin,
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      resolveDisplayContextForWindow: () => ({
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      }),
    });
    portalManager.createWindow();

    expect(openHandler).toBeDefined();
    expect(didCreateListener).toBeDefined();
    const decision = openHandler!({
      url: 'about:blank',
      frameName: 'zterm-float-fp-test',
      features: 'width=390,height=820,aspectRatio=0.45,chromeHeight=32,resizable=yes',
    });
    expect(decision.action).toBe('allow');
    expect(decision.overrideBrowserWindowOptions?.titleBarStyle).toBeUndefined();
    expect(decision.overrideBrowserWindowOptions?.useContentSize).toBe(true);
    expect(decision.overrideBrowserWindowOptions?.frame).toBe(true);
    expect(decision.overrideBrowserWindowOptions?.minimizable).toBe(true);

    let childBounds = { x: 0, y: 0, width: 390, height: 848 };
    let childContentBounds = { x: 0, y: 28, width: 390, height: 820 };
    const childWin = {
      setVisibleOnAllWorkspaces: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setMinimumSize: vi.fn(),
      setAspectRatio: vi.fn(),
      setContentSize: vi.fn((w: number, h: number) => {
        childContentBounds = { ...childContentBounds, width: w, height: h };
        childBounds = { ...childBounds, width: w, height: h + 28 };
      }),
      setPosition: vi.fn((x: number, y: number) => {
        childBounds = { ...childBounds, x, y };
        childContentBounds = { ...childContentBounds, x, y: y + 28 };
      }),
      getBounds: vi.fn(() => childBounds),
      getContentBounds: vi.fn(() => childContentBounds),
      isDestroyed: vi.fn(() => false),
      on: vi.fn(),
    };
    didCreateListener!(childWin, { frameName: 'zterm-float-fp-test' });
    expect(childWin.setAspectRatio).toHaveBeenCalledWith(0.45, { width: 0, height: 32 });
    expect(childBounds.y).toBeGreaterThanOrEqual(37); // workArea.y (25) + top margin (12)

    // Live aspect ratio update snaps portal child window cleanly to landscape.
    const updated = portalManager.setFloatingPortalAspectRatio('fp-test', {
      aspectRatio: 16 / 9,
      chromeHeight: 32,
      displayContext: {
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      },
    });
    expect(updated).toBe(true);
    expect(childWin.setAspectRatio).toHaveBeenLastCalledWith(16 / 9, { width: 0, height: 32 });
    expect(childContentBounds.width).toBeGreaterThan(childContentBounds.height - 32);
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
    firstManager.applyWindowDisplayAction(fullscreen.windowId, 'enter-fullscreen', displayCtx);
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
    expect(summary.get(orb.windowId)?.floatingOrb).toBe(false);
    const restoredOrbWindow = restoredWindows.find((window) => !window.destroyed && window.bounds.width !== 56);
    expect(restoredOrbWindow).toBeTruthy();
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
    expect(floatingWin.hide).toHaveBeenCalledTimes(1);
    expect(orbHandles).toHaveLength(1);
    expect(floatingWin.getBounds()).toEqual(savedBounds);

    // Clicking the orb restores the same window at its saved bounds with content intact.
    orbRestoreCallbacks[0]!();
    expect(orbHandles[0]!.closed).toBe(true);
    expect(manager.getWindowDisplayState(floating.windowId, displayCtx).floatingOrb).toBe(false);
    expect(floatingWin.show).toHaveBeenCalled();
    expect(floatingWin.focus).toHaveBeenCalled();
    expect(floatingWin.getBounds()).toEqual(savedBounds);
    expect(manager.getFloatingPayload(floating.windowId)?.title).toBe('Detached Phone');
  });

  it('never leaves an orphan orb when the owner window closes and restores persisted floating content expanded', () => {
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

    const restarted = create();
    restarted.restoreWindows();
    windows.forEach((window) => window.emit('ready-to-show'));
    const restored = windows.find((window) => !window.destroyed);
    expect(restored).toBeTruthy();
    expect(restored!.bounds.width).toBeGreaterThan(56);
    expect(restored!.bounds.height).toBeGreaterThan(56);
    expect(restarted.getWindowDisplayState(floating.windowId, displayCtx).floatingOrb).toBe(false);
    expect(restarted.getFloatingPayload(floating.windowId)?.title).toBe('Persisted Float');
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

  it('prompts on close when multiple windows are open and respects cancel choice', () => {
    const store = createMemoryMacWindowRecordStore();
    const confirmCloseWindow = vi.fn(() => 'cancel' as const);
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      confirmCloseWindow,
      resolveDisplayContextForWindow: () => ({
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      }),
    });

    const main = manager.createWindow();
    const floating = manager.createFloatingWindow({
      title: 'Phone Float',
      tab: { id: 'tab-phone', kind: 'remote-stream', title: 'Phone Float' },
      aspectRatio: 9 / 19.5,
      chromeHeight: 32,
      displayContext: {
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      },
    });

    main.window.close?.();
    expect(confirmCloseWindow).toHaveBeenCalledTimes(1);
    expect(confirmCloseWindow).toHaveBeenCalledWith(expect.objectContaining({
      windowId: main.windowId,
      totalOpenWindows: 2,
      otherManagedWindows: 1,
      portalWindows: 0,
    }));
    expect(main.window.isDestroyed()).toBe(false);
    expect(floating.window.isDestroyed()).toBe(false);
  });

  it('closes all windows and restores all 100 windows verbatim when user chooses close-all', () => {
    const store = createMemoryMacWindowRecordStore();
    let seq = 0;
    const confirmCloseWindow = vi.fn(() => 'close-all' as const);
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      createWindowId: () => `win-${String(++seq).padStart(3, '0')}`,
      recordStore: store,
      confirmCloseWindow,
      resolveDisplayContextForWindow: () => ({
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      }),
    });

    const created = Array.from({ length: 100 }, (_, i) => {
      const item = manager.createWindow();
      item.window.setBounds?.({ x: 10 + i, y: 20 + i, width: 900 + (i % 50), height: 620 + (i % 40) });
      return item;
    });

    created[0]!.window.close?.();
    expect(confirmCloseWindow).toHaveBeenCalledTimes(1);
    expect(confirmCloseWindow).toHaveBeenCalledWith(expect.objectContaining({
      totalOpenWindows: 100,
      otherManagedWindows: 99,
    }));
    expect(created.every((item) => item.window.isDestroyed())).toBe(true);

    const saved = store.dump();
    expect(saved).toHaveLength(100);
    const restoredManager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      resolveDisplayContextForWindow: () => ({
        displayId: 1,
        displayLabel: '内建显示器',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
      }),
    });
    const restored = restoredManager.restoreWindows();
    expect(restored).toHaveLength(100);
    expect(restored.map((item) => item.windowId).sort()).toEqual(created.map((item) => item.windowId).sort());
  });

  it('closes only the target window when user chooses close-only-this', () => {
    const store = createMemoryMacWindowRecordStore();
    const confirmCloseWindow = vi.fn(() => 'close-only-this' as const);
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      confirmCloseWindow,
    });

    const w1 = manager.createWindow();
    const w2 = manager.createWindow();
    w1.window.close?.();
    expect(confirmCloseWindow).toHaveBeenCalledTimes(1);
    expect(w1.window.isDestroyed()).toBe(true);
    expect(w2.window.isDestroyed()).toBe(false);
    expect(store.dump().map((r) => r.windowId)).toEqual([w2.windowId]);
  });

  it('does not prompt when closing the sole open window and persists it verbatim', () => {
    const store = createMemoryMacWindowRecordStore();
    const confirmCloseWindow = vi.fn(() => 'cancel' as const);
    const manager = createMacWindowManager({
      createBrowserWindow: (opts) => new FakeWindow(opts),
      preloadPath: '/tmp/preload.js',
      rendererIndexPath: '/tmp/index.html',
      getDevServerUrl: () => null,
      recordStore: store,
      confirmCloseWindow,
    });

    const w1 = manager.createWindow();
    w1.window.setBounds?.({ x: 80, y: 90, width: 1200, height: 800 });
    w1.window.close?.();
    expect(confirmCloseWindow).not.toHaveBeenCalled();
    expect(w1.window.isDestroyed()).toBe(true);
    expect(store.dump()).toHaveLength(1);
    expect(store.dump()[0]?.bounds).toEqual({ x: 80, y: 90, width: 1200, height: 800 });
  });
});
