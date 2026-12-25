// @policy-table
import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions, Rectangle } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm-node';
import { createMainWindowOptions } from './window-options.js';
import {
  DEFAULT_FLOATING_ASPECT,
  DEFAULT_FLOATING_CHROME_HEIGHT,
  FLOATING_ASPECT_UPDATE_DEADBAND,
  clampFloatingAspectRatio,
  clampRectIntoWorkArea,
  computeFloatingMinSize,
  computeFloatingWindowBounds,
  snapBoundsToAspectRatio,
} from './floating-window-geometry.js';

export type MacWindowActionName =
  | 'collapse'
  | 'expand'
  | 'toggle-collapse'
  | 'fit-display'
  | 'toggle-fullscreen'
  | 'enter-fullscreen'
  | 'exit-fullscreen'
  | 'toggle-floating'
  | 'enter-floating'
  | 'exit-floating';

export interface MacFloatingWindowBootstrapPayload {
  tab: unknown;
  title: string;
  aspectRatio: number;
  chromeHeight: number;
  sourceWindowId?: string;
  layout?: unknown;
}

export interface MacWindowDisplayContext {
  displayId: number | null;
  displayLabel: string;
  workArea: Rectangle;
  physicalWidth?: number;
  physicalHeight?: number;
  recommendedLayout?: string;
}

export interface MacWindowPaneSummary {
  paneId: string;
  tabId: string;
  kind: 'tui' | 'remote-stream' | 'web' | 'empty';
  title: string;
  hostName?: string;
  hostEndpoint?: string;
  targetLabel?: string;
  streamActive?: boolean;
}

export interface MacWindowInstanceSummary {
  windowId: string;
  title: string;
  displayId: number | null;
  displayLabel: string;
  layoutPreset?: string;
  collapsed: boolean;
  fullScreen: boolean;
  alwaysOnTop?: boolean;
  floating?: boolean;
  floatingOrb?: boolean;
  focused: boolean;
  lastFocusedAt: number;
  panes: MacWindowPaneSummary[];
}

export interface MacWindowDisplayState {
  windowId: string;
  displayId: number | null;
  displayLabel: string;
  collapsed: boolean;
  fullScreen: boolean;
  floating?: boolean;
  alwaysOnTop?: boolean;
  floatingOrb?: boolean;
  aspectRatio?: number | null;
  chromeHeight?: number;
  physicalWidth?: number;
  physicalHeight?: number;
  recommendedLayout?: string;
}

export interface MacRestorePillHandle {
  close(): void;
  isDestroyed(): boolean;
}

export interface MacManagedWindow {
  once(event: 'ready-to-show' | 'closed' | 'leave-full-screen', listener: () => void): this;
  on(
    event:
      | 'focus'
      | 'closed'
      | 'minimize'
      | 'restore'
      | 'enter-full-screen'
      | 'leave-full-screen'
      | 'moved'
      | 'resize',
    listener: () => void,
  ): this;
  on(
    event: 'close',
    listener: (event: { preventDefault(): void }) => void,
  ): this;
  loadURL(url: string): Promise<unknown> | unknown;
  loadFile(filePath: string, options?: { query?: Record<string, string> }): Promise<unknown> | unknown;
  maximize(): void;
  unmaximize?(): void;
  setBounds?(bounds: Rectangle): void;
  getContentBounds?(): Rectangle;
  setContentBounds?(bounds: Rectangle): void;
  setContentSize?(width: number, height: number): void;
  setAspectRatio?(aspectRatio: number, extraSize?: { width: number; height: number }): void;
  setAlwaysOnTop?(flag: boolean, level?: 'normal' | 'floating' | 'screen-saver'): void;
  setResizable?(resizable: boolean): void;
  setMinimumSize?(width: number, height: number): void;
  setFullScreen?(flag: boolean): void;
  setFullScreenable?(flag: boolean): void;
  isFullScreen?(): boolean;
  isMinimized?(): boolean;
  restore?(): void;
  setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
  close?(): void;
  show(): void;
  hide?(): void;
  focus(): void;
  isDestroyed(): boolean;
  getBounds(): Rectangle;
  webContents: {
    send?(channel: string, ...args: unknown[]): void;
    on(event: 'console-message', listener: (event: unknown, level: number, message: string, line: number, sourceId: string) => void): void;
    on(event: 'render-process-gone', listener: (event: unknown, details: unknown) => void): void;
    on(event: 'unresponsive', listener: () => void): void;
  };
}

export interface MacWindowRecord {
  windowId: string;
  title: string;
  bounds?: Rectangle;
  workspaceId: string;
  lastFocusedAt: number;
  displayId?: number;
  layoutPreset?: string;
  floating?: boolean;
  aspectRatio?: number;
  chromeHeight?: number;
  collapsed?: boolean;
  fullScreen?: boolean;
  floatingOrb?: boolean;
  alwaysOnTop?: boolean;
  floatingPayload?: MacFloatingWindowBootstrapPayload;
}

export interface MacDisplayProjectionRequest {
  displayId: number;
  bounds: Rectangle;
  title?: string;
  layoutPreset?: string;
  windowId?: string;
}

export interface MacDisplayProjectionResult {
  windowId: string;
  displayId: number;
  reused: boolean;
}

export interface MacWindowRecordStore {
  load(): MacWindowRecord[];
  save(records: MacWindowRecord[]): void;
}

export interface MacRendererLoadTarget {
  kind: 'url' | 'file';
  url?: string;
  filePath?: string;
  query?: Record<string, string>;
}

export type MacWindowCloseChoice = 'close-all' | 'close-only-this' | 'cancel';

export interface CreateMacWindowManagerOptions {
  createBrowserWindow(options: BrowserWindowConstructorOptions): MacManagedWindow;
  preloadPath: string;
  rendererIndexPath: string;
  getDevServerUrl(): string | null;
  now?: () => number;
  createWindowId?: () => string;
  recordStore?: MacWindowRecordStore;
  logger?: Pick<Console, 'error'>;
  confirmCloseWindow?(context: {
    windowId: string;
    totalOpenWindows: number;
    otherManagedWindows: number;
    portalWindows: number;
    window: MacManagedWindow;
  }): MacWindowCloseChoice;
  createRestorePillWindow?(options: {
    windowId: string;
    displayLabel: string;
    bounds: Rectangle;
    onRestore: () => void;
  }): MacRestorePillHandle;
  createFloatingOrbWindow?(options: {
    windowId: string;
    bounds: Rectangle;
    onRestore: () => void;
    onClosed?: () => void;
  }): MacRestorePillHandle;
  resolveDisplayContextForWindow?(
    window: MacManagedWindow,
    record?: MacWindowRecord,
  ): MacWindowDisplayContext;
}

export interface MacWindowManager {
  createWindow(): { windowId: string; window: MacManagedWindow };
  createWindowOnDisplay(target: {
    displayId: number;
    bounds: Rectangle;
    title?: string;
    layoutPreset?: string;
  }): { windowId: string; window: MacManagedWindow };
  createFloatingWindow(request: {
    title: string;
    tab: unknown;
    aspectRatio: number;
    chromeHeight?: number;
    preferredContentWidth?: number;
    preferredContentHeight?: number;
    sourceWindowId?: string;
    layout?: unknown;
    displayContext: MacWindowDisplayContext;
  }): { windowId: string; window: MacManagedWindow };
  createDetachedWindow(request: {
    title: string;
    tab?: unknown;
    layout?: unknown;
    sourceWindowId?: string;
    displayContext: MacWindowDisplayContext;
  }): { windowId: string; window: MacManagedWindow };
  getFloatingPayload(windowId: string): MacFloatingWindowBootstrapPayload | null;
  setFloatingAspectRatio(
    windowId: string,
    options: {
      aspectRatio: number;
      chromeHeight?: number;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null;
  setFloatingPortalAspectRatio(
    portalId: string,
    options: {
      aspectRatio: number;
      chromeHeight?: number;
      displayContext: MacWindowDisplayContext;
    },
  ): boolean;
  setFloatingAlwaysOnTop(
    windowId: string,
    options: {
      alwaysOnTop: boolean;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null;
  setFloatingOrb(
    windowId: string,
    options: {
      orb: boolean;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null;
  projectDisplays(targets: MacDisplayProjectionRequest[]): MacDisplayProjectionResult[];
  closeProjectedDisplay(displayId: number): boolean;
  getProjectedDisplayWindowMap(): Record<number, string>;
  broadcastDisplayState(): void;
  getWindowIdForWebContents(webContents: unknown): string | null;
  getWindowDisplayState(
    windowId: string,
    displayMeta: { displayId: number | null; displayLabel: string },
  ): MacWindowDisplayState;
  applyWindowDisplayAction(
    windowId: string,
    action: MacWindowActionName,
    displayContext: MacWindowDisplayContext,
    floatingOptions?: { aspectRatio?: number; chromeHeight?: number },
  ): MacWindowDisplayState | null;
  restoreWindows(): Array<{ windowId: string; window: MacManagedWindow }>;
  restoreOrCreateWindow(): { windowId: string; window: MacManagedWindow };
  focusLastFocusedWindow(): { windowId: string; window: MacManagedWindow } | null;
  getWindowRecords(): MacWindowRecord[];
  getWindowRecord(windowId: string): MacWindowRecord | null;
  reportWindowSummary(
    windowId: string,
    summary: { panes: MacWindowPaneSummary[]; layoutPreset?: string; activeAppTabTitle?: string },
  ): MacWindowInstanceSummary[];
  listWindowInstances(): MacWindowInstanceSummary[];
  highlightWindow(windowId: string): boolean;
  applyWindowLayoutPreset(windowId: string, layoutPreset: string): boolean;
  prepareForQuit(): void;
}

let nextWindowSequence = 1;

function createDefaultWindowId() {
  const random = randomUUID();
  nextWindowSequence += 1;
  return `mac-window-${random}`;
}

export function appendWindowIdToRendererUrl(
  devServerUrl: string,
  windowId: string,
  extra?: { displayId?: number; layoutPreset?: string; floating?: boolean; aspectRatio?: number },
) {
  const url = new URL(devServerUrl);
  url.searchParams.set('windowId', windowId);
  ((typeof extra?.displayId === 'number') ? (() => {
    url.searchParams.set('displayId', String(extra.displayId));
  })() : undefined);
  ((extra?.layoutPreset) ? (() => {
    url.searchParams.set('layout', extra.layoutPreset);
  })() : undefined);
  ((extra?.floating) ? (() => {
    url.searchParams.set('floating', '1');
  })() : undefined);
  ((typeof extra?.aspectRatio === 'number' && Number.isFinite(extra.aspectRatio) && extra.aspectRatio > 0) ? (() => {
    url.searchParams.set('aspect', String(Number(extra.aspectRatio.toFixed(4))));
  })() : undefined);
  return url.toString();
}

export function buildMacRendererLoadTarget(options: {
  devServerUrl: string | null;
  rendererIndexPath: string;
  windowId: string;
  displayId?: number;
  layoutPreset?: string;
  floating?: boolean;
  aspectRatio?: number;
}): MacRendererLoadTarget {
return (options.devServerUrl) ? (() => {
    return {
      kind: 'url',
      url: appendWindowIdToRendererUrl(options.devServerUrl, options.windowId, {
        displayId: options.displayId,
        layoutPreset: options.layoutPreset,
        floating: options.floating,
        aspectRatio: options.aspectRatio,
      }),
    };
  })() : (typeof options.displayId === 'number' || options.layoutPreset || options.floating || typeof options.aspectRatio === 'number') ? (() => {
    return {
      kind: 'file',
      filePath: options.rendererIndexPath,
      query: {
        windowId: options.windowId,
        ...(typeof options.displayId === 'number' ? { displayId: String(options.displayId) } : {}),
        ...(options.layoutPreset ? { layout: options.layoutPreset } : {}),
        ...(options.floating ? { floating: '1' } : {}),
        ...(typeof options.aspectRatio === 'number' && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
          ? { aspect: String(Number(options.aspectRatio.toFixed(4))) }
          : {}),
      },
    };
  })() : (() => {
return {
    kind: 'file',
    filePath: options.rendererIndexPath,
    query: { windowId: options.windowId },
  };
})();
}

export interface MacMenuShortcutSpec {
  key: string;
  code: string;
  metaKey: boolean;
  shiftKey?: boolean;
  localAction?: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll';
}

const MAC_EDIT_MENU_SHORTCUT_TABLE: ReadonlyArray<{
  label: string;
  accelerator: string;
  spec: MacMenuShortcutSpec;
}> = [
  { label: 'Undo', accelerator: 'CmdOrCtrl+Z', spec: { key: 'z', code: 'KeyZ', metaKey: true, localAction: 'undo' } },
  { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', spec: { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, localAction: 'redo' } },
  { label: 'Cut', accelerator: 'CmdOrCtrl+X', spec: { key: 'x', code: 'KeyX', metaKey: true, localAction: 'cut' } },
  { label: 'Copy', accelerator: 'CmdOrCtrl+C', spec: { key: 'c', code: 'KeyC', metaKey: true, localAction: 'copy' } },
  { label: 'Paste', accelerator: 'CmdOrCtrl+V', spec: { key: 'v', code: 'KeyV', metaKey: true, localAction: 'paste' } },
  { label: 'Select All', accelerator: 'CmdOrCtrl+A', spec: { key: 'a', code: 'KeyA', metaKey: true, localAction: 'selectAll' } },
  { label: 'Find', accelerator: 'Cmd+F', spec: { key: 'f', code: 'KeyF', metaKey: true } },
  { label: 'Save', accelerator: 'Cmd+S', spec: { key: 's', code: 'KeyS', metaKey: true } },
  { label: 'Shortcut K', accelerator: 'Cmd+K', spec: { key: 'k', code: 'KeyK', metaKey: true } },
  { label: 'Shortcut L', accelerator: 'Cmd+L', spec: { key: 'l', code: 'KeyL', metaKey: true } },
  { label: 'Shortcut P', accelerator: 'Cmd+P', spec: { key: 'p', code: 'KeyP', metaKey: true } },
];

export function createMacWindowMenuTemplate(actions: {
  newWindow(): void;
  newTab?(): void;
  onShortcut?(spec: MacMenuShortcutSpec): void;
}): MenuItemConstructorOptions[] {
  const editSubmenu: MenuItemConstructorOptions[] = MAC_EDIT_MENU_SHORTCUT_TABLE.map((entry) => {
return (!actions.onShortcut && entry.spec.localAction) ? (() => {
      return { role: entry.spec.localAction };
    })() : (() => {
return {
      label: entry.label,
      accelerator: entry.accelerator,
      click: () => actions.onShortcut?.(entry.spec),
    };
})();
});

  return [
    {
      label: 'File',
      submenu: [
        ...(actions.newTab ? [{
          label: 'New Tab',
          accelerator: 'CmdOrCtrl+T',
          click: actions.newTab,
        }] : []),
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+N',
          click: actions.newWindow,
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: editSubmenu,
    },
    {
      role: 'windowMenu',
    },
  ];
}

export function createMemoryMacWindowRecordStore(initial: MacWindowRecord[] = []): MacWindowRecordStore & {
  dump(): MacWindowRecord[];
} {
  let records = initial.map((record) => ({ ...record }));
  return {
    load() {
      return records.map((record) => ({ ...record }));
    },
    save(nextRecords: MacWindowRecord[]) {
      records = nextRecords.map((record) => ({ ...record }));
    },
    dump() {
      return records.map((record) => ({ ...record }));
    },
  };
}

export function createFileMacWindowRecordStore(filePath: string): MacWindowRecordStore {
  return {
    load() {
return (!fs.existsSync(filePath)) ? (() => {
        return [];
      })() : (() => {
const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as MacWindowRecord[];
return (!Array.isArray(parsed)) ? (() => {
        throw new Error('Invalid Mac window records: expected array');
      })() : (() => {
return parsed.map((record) => ({
        ...record,
        bounds: record.bounds ? { ...record.bounds } : undefined,
      }));
})();
})();
},
    save(records: MacWindowRecord[]) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(records, null, 2));
    },
  };
}

// @table:decisions object=MacDisplayProjection module=window_manager
const MAIN_WINDOW_ACTION_TRANSITIONS = Object.freeze([
  { action: 'collapse' as const, collapsed: null as boolean | null, nextCollapsed: true, nextFullScreen: false, nextFloating: false, fitToDisplay: false },
  { action: 'expand' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: true },
  { action: 'fit-display' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: true },
  { action: 'enter-fullscreen' as const, collapsed: true, nextCollapsed: false, nextFullScreen: true, nextFloating: false, fitToDisplay: true },
  { action: 'enter-fullscreen' as const, collapsed: false, nextCollapsed: false, nextFullScreen: true, nextFloating: false, fitToDisplay: false },
  { action: 'exit-fullscreen' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: true },
  { action: 'enter-floating' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: true, fitToDisplay: false },
  { action: 'exit-floating' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: false },
]);

function computeFloatingOrbBounds(currentBounds: Rectangle, workArea: Rectangle): Rectangle {
  const size = 56;
  const maxX = Math.round(workArea.x + Math.max(0, workArea.width - size));
  const maxY = Math.round(workArea.y + Math.max(0, workArea.height - size));
  const rawX = Math.round(currentBounds.x + currentBounds.width - size - 8);
  const rawY = Math.round(currentBounds.y + 8);
  return {
    x: Math.min(maxX, Math.max(Math.round(workArea.x), rawX)),
    y: Math.min(maxY, Math.max(Math.round(workArea.y), rawY)),
    width: size,
    height: size,
  };
}

function applyWindowAlwaysOnTop(win: MacManagedWindow, alwaysOnTop: boolean) {
  alwaysOnTop
    ? win.setAlwaysOnTop?.(true, 'floating')
    : win.setAlwaysOnTop?.(false, 'normal');
}

function computeCollapsedPillRect(workArea: Rectangle): Rectangle {
  const width = Math.min(212, Math.max(180, Math.round(workArea.width)));
  return {
    x: Math.round(workArea.x + Math.max(0, workArea.width - width - 16)),
    y: Math.round(workArea.y + 12),
    width,
    height: 44,
  };
}

interface MacPortalChildWindow {
  setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
  setAlwaysOnTop?(flag: boolean, level?: string): void;
  setAspectRatio?(aspectRatio: number, extraSize?: { width: number; height: number }): void;
  setMinimumSize?(width: number, height: number): void;
  setContentSize?(width: number, height: number): void;
  setContentBounds?(bounds: Rectangle): void;
  getContentBounds?(): Rectangle;
  setPosition?(x: number, y: number): void;
  setBounds?(bounds: Rectangle): void;
  getBounds?(): Rectangle;
  close?(): void;
  isDestroyed?(): boolean;
  on?(event: string, listener: () => void): void;
}

function getNativeFrameOverheadHeight(win: { getBounds?: () => Rectangle; getContentBounds?: () => Rectangle }): number {
  const outer = win.getBounds?.();
  const content = win.getContentBounds?.();
  return outer && content && Number.isFinite(outer.height) && Number.isFinite(content.height)
    ? Math.max(0, Math.round(outer.height - content.height))
    : 0;
}

function applyPortalChildContentBounds(
  childWin: MacPortalChildWindow,
  desiredContentBounds: Rectangle,
  workArea: Rectangle,
): void {
  const frameOverheadH = getNativeFrameOverheadHeight(childWin);
  const maxOuterH = Math.max(160, Math.round(workArea.height - 12));
  const maxContentH = Math.max(120, maxOuterH - frameOverheadH);
  const clampedContentH = Math.min(Math.round(desiredContentBounds.height), maxContentH);
  const clampedOuter = clampRectIntoWorkArea({
    x: desiredContentBounds.x,
    y: desiredContentBounds.y,
    width: Math.round(desiredContentBounds.width),
    height: clampedContentH + frameOverheadH,
  }, workArea, 12);
  const finalContentW = clampedOuter.width;
  const finalContentH = Math.max(120, clampedOuter.height - frameOverheadH);
  childWin.setContentSize
    ? (childWin.setContentSize(finalContentW, finalContentH), childWin.setPosition?.(clampedOuter.x, clampedOuter.y))
    : childWin.setContentBounds
      ? childWin.setContentBounds({
          x: clampedOuter.x,
          y: clampedOuter.y + frameOverheadH,
          width: finalContentW,
          height: finalContentH,
        })
      : childWin.setBounds?.(clampedOuter);
}

export function createMacWindowManager(options: CreateMacWindowManagerOptions): MacWindowManager {
  const now = options.now ?? Date.now;
  const createWindowId = options.createWindowId ?? createDefaultWindowId;
  const logger = options.logger ?? console;
  const windows = new Map<string, MacManagedWindow>();
  const records = new Map<string, MacWindowRecord>();
  const windowSummaries = new Map<string, { panes: MacWindowPaneSummary[]; layoutPreset?: string; activeAppTabTitle?: string }>();
  const collapsedWindowIds = new Set<string>();
  const fullScreenWindowIds = new Set<string>();
  const pinnedWindowIds = new Set<string>();
  const orbWindowStates = new Map<string, { savedBounds: Rectangle; wasFullScreen: boolean }>();
  const geometryPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const floatingWindowStates = new Map<string, {
    aspectRatio: number;
    chromeHeight: number;
    alwaysOnTop: boolean;
    floatingOrb: boolean;
    restoreBounds?: Rectangle;
    orbSavedBounds?: Rectangle;
  }>();
  const floatingPortalWindows = new Map<string, {
    win: MacPortalChildWindow;
    aspectRatio: number;
    chromeHeight: number;
  }>();
  const pendingPortalSpecs = new Map<string, {
    width: number;
    height: number;
    aspectRatio: number;
    chromeHeight: number;
  }>();
  const floatingPayloads = new Map<string, MacFloatingWindowBootstrapPayload>();
  const restorePills = new Map<string, MacRestorePillHandle>();
  const floatingOrbWindows = new Map<string, MacRestorePillHandle>();
  const pendingFloatEnterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const latestBoundsBeforeDestroy = new Map<string, Rectangle>();
  let preserveRecordsOnClose = false;
  let lastFocusedWindowId: string | null = null;

  function buildPersistedRecordForWindow(winId: string, win?: MacManagedWindow): MacWindowRecord {
    const current = records.get(winId);
    const floatingState = floatingWindowStates.get(winId);
    const orbState = orbWindowStates.get(winId);
    const isOrb = Boolean(orbState || floatingState?.floatingOrb);
    const preserveStableBounds = collapsedWindowIds.has(winId)
      || fullScreenWindowIds.has(winId)
      || isOrb;
    const stableBounds = orbState?.savedBounds
      ?? floatingState?.orbSavedBounds
      ?? current?.bounds;
    const nextBounds = preserveStableBounds
      ? stableBounds
      : (win && !win.isDestroyed() ? win.getBounds() : (latestBoundsBeforeDestroy.get(winId) ?? current?.bounds));
    const payload = floatingPayloads.get(winId) ?? current?.floatingPayload;
    return {
      windowId: winId,
      title: current?.title ?? 'ZTerm',
      workspaceId: current?.workspaceId ?? `workspace:${winId}`,
      lastFocusedAt: current?.lastFocusedAt ?? now(),
      ...(current ?? {}),
      ...(nextBounds ? { bounds: { ...nextBounds } } : {}),
      collapsed: collapsedWindowIds.has(winId),
      fullScreen: fullScreenWindowIds.has(winId),
      floating: Boolean(floatingState ?? current?.floating),
      floatingOrb: false,
      alwaysOnTop: pinnedWindowIds.has(winId),
      ...(floatingState
        ? { aspectRatio: floatingState.aspectRatio, chromeHeight: floatingState.chromeHeight }
        : { aspectRatio: undefined, chromeHeight: undefined }),
      ...(payload ? { floatingPayload: payload } : {}),
    };
  }

  function snapshotAndPrepareForQuit(): void {
    for (const timer of pendingFloatEnterTimers.values()) {
      clearTimeout(timer);
    }
    pendingFloatEnterTimers.clear();
    for (const timer of geometryPersistTimers.values()) {
      clearTimeout(timer);
    }
    geometryPersistTimers.clear();
    for (const id of Array.from(restorePills.keys())) {
      destroyRestorePill(id);
    }
    for (const id of Array.from(floatingOrbWindows.keys())) {
      destroyFloatingOrbWindow(id);
    }
    for (const [id, win] of windows.entries()) {
      records.set(id, buildPersistedRecordForWindow(id, win));
    }
    preserveRecordsOnClose = true;
    persistRecords();
  }

  function closeAllWindowsForQuit(initiatingWindowId?: string): void {
    snapshotAndPrepareForQuit();
    Array.from(floatingPortalWindows.values()).forEach((entry) => {
      !entry.win.isDestroyed?.() && entry.win.close?.();
    });
    floatingPortalWindows.clear();
    pendingPortalSpecs.clear();
    Array.from(windows.entries()).forEach(([id, win]) => {
      id !== initiatingWindowId && !win.isDestroyed() && win.close?.();
    });
  }

  function clearPendingFloatEnterTimer(windowId: string) {
    const timer = pendingFloatEnterTimers.get(windowId);
    timer !== undefined && clearTimeout(timer);
    pendingFloatEnterTimers.delete(windowId);
  }

  function scheduleEnterFloatingAfterFullScreenExit(
    windowId: string,
    win: MacManagedWindow,
    floatBounds: Rectangle,
    ratio: number,
    chromeHeight: number,
    alwaysOnTop: boolean,
    displayContext: MacWindowDisplayContext,
  ) {
    let applied = false;
    const finishEnterFloating = () => {
      const shouldRun = !applied;
      applied = true;
      clearPendingFloatEnterTimer(windowId);
      shouldRun && !win.isDestroyed() && floatingWindowStates.has(windowId) && applyFloatingWindowChromeAndBounds(win, floatBounds, ratio, chromeHeight, alwaysOnTop);
      shouldRun && !win.isDestroyed() && floatingWindowStates.has(windowId) && updateRecord(windowId, { bounds: floatBounds, fullScreen: false });
      shouldRun && !win.isDestroyed() && floatingWindowStates.has(windowId) && emitWindowDisplayState(windowId, win, displayContext);
      shouldRun && !win.isDestroyed() && floatingWindowStates.has(windowId) && broadcastWindowInstances();
    };
    win.once('leave-full-screen', finishEnterFloating);
    pendingFloatEnterTimers.set(windowId, setTimeout(finishEnterFloating, 900));
    win.setFullScreen?.(false);
  }

  function applyFloatingWindowChromeAndBounds(
    win: MacManagedWindow,
    floatBounds: Rectangle,
    ratio: number,
    chromeHeight: number,
    alwaysOnTop: boolean,
  ) {
    const frameOverheadH = getNativeFrameOverheadHeight(win);
    win.unmaximize?.();
    win.setFullScreenable?.(false);
    win.setResizable?.(true);
    win.setMinimumSize?.(320, 220);
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.setBounds?.({
      ...floatBounds,
      height: floatBounds.height + frameOverheadH,
    });
    win.setAspectRatio?.(ratio, { width: 0, height: chromeHeight });
    applyWindowAlwaysOnTop(win, alwaysOnTop);
    win.show();
    win.focus();
  }

  function clearGeometryPersistTimer(windowId: string) {
    const timer = geometryPersistTimers.get(windowId);
    ((timer !== undefined) ? (() => {
      clearTimeout(timer);
      geometryPersistTimers.delete(windowId);
    })() : undefined);
  }

  function buildWindowInstances(): MacWindowInstanceSummary[] {
    const list: MacWindowInstanceSummary[] = [];
    __policyT1: for (const [winId, win] of windows.entries()) {
      for (let __policyOnce5 = (win.isDestroyed()) ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT1; }
      const rec = records.get(winId);
      const ctx = options.resolveDisplayContextForWindow?.(win, rec);
      const summary = windowSummaries.get(winId);
      const displayId = ctx?.displayId ?? rec?.displayId ?? null;
      const displayLabel = ctx?.displayLabel || '当前屏幕';
      const baseTitle = summary?.activeAppTabTitle?.trim() || rec?.title || 'ZTerm';
      const floatingState = floatingWindowStates.get(winId);
      list.push({
        windowId: winId,
        title: baseTitle,
        displayId,
        displayLabel,
        layoutPreset: summary?.layoutPreset ?? rec?.layoutPreset,
        collapsed: collapsedWindowIds.has(winId),
        fullScreen: isWindowFullScreen(winId, win),
        alwaysOnTop: pinnedWindowIds.has(winId),
        floating: Boolean(floatingState),
        floatingOrb: orbWindowStates.has(winId) || Boolean(floatingState?.floatingOrb),
        focused: lastFocusedWindowId === winId,
        lastFocusedAt: rec?.lastFocusedAt ?? 0,
        panes: summary?.panes ?? [],
      });
    }
    return list.sort((a, b) => b.lastFocusedAt - a.lastFocusedAt || a.windowId.localeCompare(b.windowId));
  }

  function broadcastWindowInstances() {
    const instances = buildWindowInstances();
    for (const win of windows.values()) {
      ((!win.isDestroyed()) ? (() => {
        win.webContents.send?.('zterm:window:instances-changed', instances);
      })() : undefined);
    }
  }

  function destroyRestorePill(windowId: string) {
const pill = restorePills.get(windowId);
return (!pill) ? (() => { return; })() : (() => {
restorePills.delete(windowId);
((!pill.isDestroyed()) ? (() => {
      pill.close();
    })() : undefined);
})();
}

  function destroyFloatingOrbWindow(windowId: string) {
    const orb = floatingOrbWindows.get(windowId);
    orb && (() => {
      floatingOrbWindows.delete(windowId);
      !orb.isDestroyed() && orb.close();
    })();
  }

  function isWindowFullScreen(windowId: string, win?: MacManagedWindow): boolean {
return (win && typeof win.isFullScreen === 'function') ? (() => {
      return Boolean(win.isFullScreen()) || fullScreenWindowIds.has(windowId);
    })() : (() => {
return fullScreenWindowIds.has(windowId);
})();
}

  function getWindowDisplayState(
    windowId: string,
    displayMeta: {
      displayId: number | null;
      displayLabel: string;
      physicalWidth?: number;
      physicalHeight?: number;
      recommendedLayout?: string;
    },
  ): MacWindowDisplayState {
    const win = windows.get(windowId);
    const floatingState = floatingWindowStates.get(windowId);
    return {
      windowId,
      displayId: displayMeta.displayId,
      displayLabel: displayMeta.displayLabel,
      collapsed: collapsedWindowIds.has(windowId),
      fullScreen: isWindowFullScreen(windowId, win),
      floating: Boolean(floatingState),
      alwaysOnTop: pinnedWindowIds.has(windowId),
      floatingOrb: orbWindowStates.has(windowId) || Boolean(floatingState?.floatingOrb),
      aspectRatio: floatingState ? floatingState.aspectRatio : null,
      ...(floatingState ? { chromeHeight: floatingState.chromeHeight } : {}),
      ...(typeof displayMeta.physicalWidth === 'number' ? { physicalWidth: displayMeta.physicalWidth } : {}),
      ...(typeof displayMeta.physicalHeight === 'number' ? { physicalHeight: displayMeta.physicalHeight } : {}),
      ...(displayMeta.recommendedLayout ? { recommendedLayout: displayMeta.recommendedLayout } : {}),
    };
  }

  function emitWindowDisplayState(
    windowId: string,
    win: MacManagedWindow,
    displayMeta?: {
      displayId: number | null;
      displayLabel: string;
      physicalWidth?: number;
      physicalHeight?: number;
      recommendedLayout?: string;
    },
  ): MacWindowDisplayState {
    const resolvedMeta =
      displayMeta
      ?? (() => {
        const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId));
        return {
          displayId: ctx?.displayId ?? records.get(windowId)?.displayId ?? null,
          displayLabel: ctx?.displayLabel ?? '当前屏幕',
          ...(typeof ctx?.physicalWidth === 'number' ? { physicalWidth: ctx.physicalWidth } : {}),
          ...(typeof ctx?.physicalHeight === 'number' ? { physicalHeight: ctx.physicalHeight } : {}),
          ...(ctx?.recommendedLayout ? { recommendedLayout: ctx.recommendedLayout } : {}),
        };
      })();
    const state = getWindowDisplayState(windowId, resolvedMeta);
    ((!win.isDestroyed()) ? (() => {
      win.webContents.send?.('zterm:window:display-state', state);
    })() : undefined);
    return state;
  }

  function getWindowIdForWebContents(webContents: unknown): string | null {
    for (const [windowId, win] of windows.entries()) {
      for (let __policyOnce9 = (!win.isDestroyed() && win.webContents === webContents) ? 1 : 0; __policyOnce9-- > 0;) {
        return windowId;
      }
    }
    return null;
  }

  function applyWindowDisplayAction(
    windowId: string,
    action: MacWindowActionName,
    displayContext: MacWindowDisplayContext,
    floatingOptions?: { aspectRatio?: number; chromeHeight?: number },
  ): MacWindowDisplayState | null {
const win = windows.get(windowId);
return (!win || win.isDestroyed()) ? (() => {
      return null;
    })() : (() => {
const currentlyCollapsed = collapsedWindowIds.has(windowId);
const currentlyFullScreen = isWindowFullScreen(windowId, win);
const currentlyFloating = floatingWindowStates.has(windowId);
const existingFloatingState = floatingWindowStates.get(windowId);
const currentlyOrb = orbWindowStates.has(windowId) || Boolean(existingFloatingState?.floatingOrb);
const canonicalAction =
      action === 'toggle-collapse'
        ? ((currentlyCollapsed || currentlyOrb) ? 'expand' : 'collapse')
        : action === 'toggle-fullscreen'
          ? (currentlyFullScreen ? 'exit-fullscreen' : 'enter-fullscreen')
          : action === 'toggle-floating'
            ? (currentlyFloating ? 'exit-floating' : 'enter-floating')
            : action;
return (canonicalAction === 'collapse' && currentlyFloating)
  ? setFloatingOrb(windowId, { orb: true, displayContext })
  : (canonicalAction === 'expand' && currentlyOrb)
    ? setFloatingOrb(windowId, { orb: false, displayContext })
    : (() => {
const plan = decideWorkspaceExact(MAIN_WINDOW_ACTION_TRANSITIONS, {
      action: canonicalAction,
      collapsed: currentlyCollapsed,
    });
return (canonicalAction === 'enter-floating') ? (() => {
      destroyRestorePill(windowId);
      clearPendingFloatEnterTimer(windowId);
      ((win.isMinimized?.()) ? (() => {
        win.restore?.();
      })() : undefined);
      const existingFloat = floatingWindowStates.get(windowId);
      const restoreBounds = existingFloat?.restoreBounds
        ?? (!currentlyCollapsed && !currentlyFullScreen ? win.getBounds() : undefined);
      const ratio = clampFloatingAspectRatio(
        floatingOptions?.aspectRatio ?? existingFloat?.aspectRatio ?? DEFAULT_FLOATING_ASPECT,
      );
      const chromeHeight = Math.max(
        0,
        Math.round(floatingOptions?.chromeHeight ?? existingFloat?.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT),
      );
      const floatBounds = computeFloatingWindowBounds({
        workArea: displayContext.workArea,
        aspectRatio: ratio,
        chromeHeight,
        anchorBounds: restoreBounds,
      });
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.delete(windowId);
      const nextAlwaysOnTop = existingFloat ? existingFloat.alwaysOnTop : pinnedWindowIds.has(windowId) || true;
      ((nextAlwaysOnTop) ? (() => { pinnedWindowIds.add(windowId); })() : (() => { pinnedWindowIds.delete(windowId); })());
      floatingWindowStates.set(windowId, {
        aspectRatio: ratio,
        chromeHeight,
        alwaysOnTop: nextAlwaysOnTop,
        floatingOrb: false,
        restoreBounds,
      });
      updateRecord(windowId, {
        bounds: floatBounds,
        floating: true,
        fullScreen: false,
        aspectRatio: ratio,
        chromeHeight,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
      currentlyFullScreen
        ? scheduleEnterFloatingAfterFullScreenExit(windowId, win, floatBounds, ratio, chromeHeight, nextAlwaysOnTop, displayContext)
        : applyFloatingWindowChromeAndBounds(win, floatBounds, ratio, chromeHeight, nextAlwaysOnTop);
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    })() : (canonicalAction === 'exit-floating') ? (() => {
      clearPendingFloatEnterTimer(windowId);
      const existingFloat = floatingWindowStates.get(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      floatingWindowStates.delete(windowId);
      pinnedWindowIds.delete(windowId);
      win.setAspectRatio?.(0);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setVisibleOnAllWorkspaces?.(false);
      win.setFullScreenable?.(true);
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      const nextBounds = existingFloat?.restoreBounds
        ? { ...existingFloat.restoreBounds }
        : { ...displayContext.workArea };
      win.setBounds?.(nextBounds);
      win.show();
      win.focus();
      updateRecord(windowId, {
        bounds: nextBounds,
        floating: false,
        aspectRatio: undefined,
        chromeHeight: undefined,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    })() : (plan.nextCollapsed) ? (() => {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      ((currentlyFloating) ? (() => {
        floatingWindowStates.delete(windowId);
        win.setAspectRatio?.(0);
      })() : undefined);
      ((currentlyFullScreen) ? (() => {
        fullScreenWindowIds.delete(windowId);
        win.setFullScreen?.(false);
      })() : undefined);
      ((win.isMinimized?.()) ? (() => {
        win.restore?.();
      })() : undefined);
      win.unmaximize?.();
      win.setMinimumSize?.(180, 40);
      win.setResizable?.(false);
      win.setAlwaysOnTop?.(true, 'floating');
      win.setVisibleOnAllWorkspaces?.(false);
      win.setBounds?.(computeCollapsedPillRect(displayContext.workArea));
      win.show();
      win.focus();
      collapsedWindowIds.add(windowId);
      fullScreenWindowIds.delete(windowId);
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    })() : (() => {
((plan.fitToDisplay) ? (() => {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      ((currentlyFloating) ? (() => {
        floatingWindowStates.delete(windowId);
        win.setAspectRatio?.(0);
        win.setVisibleOnAllWorkspaces?.(false);
      })() : undefined);
      ((win.isMinimized?.()) ? (() => {
        win.restore?.();
      })() : undefined);
      ((currentlyFullScreen && !plan.nextFullScreen) ? (() => {
        fullScreenWindowIds.delete(windowId);
        win.setFullScreen?.(false);
      })() : undefined);
      collapsedWindowIds.delete(windowId);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      win.unmaximize?.();
      win.setBounds?.({ ...displayContext.workArea });
      win.show();
      win.focus();
      updateRecord(windowId, {
        bounds: { ...displayContext.workArea },
        floating: false,
        aspectRatio: undefined,
        chromeHeight: undefined,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
    })() : undefined);
((plan.nextFullScreen && !currentlyFullScreen) ? (() => {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      ((currentlyFloating) ? (() => {
        floatingWindowStates.delete(windowId);
        win.setAspectRatio?.(0);
        win.setVisibleOnAllWorkspaces?.(false);
      })() : undefined);
      ((win.isMinimized?.()) ? (() => {
        win.restore?.();
      })() : undefined);
      collapsedWindowIds.delete(windowId);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      fullScreenWindowIds.add(windowId);
      win.setFullScreen?.(true);
      win.show();
      win.focus();
    })() : (() => { ((!plan.nextFullScreen && currentlyFullScreen) ? (() => {
      fullScreenWindowIds.delete(windowId);
      win.setFullScreen?.(false);
    })() : undefined); })());
const actionFloatingState = floatingWindowStates.get(windowId);
updateRecord(windowId, {
  collapsed: collapsedWindowIds.has(windowId),
  fullScreen: fullScreenWindowIds.has(windowId),
  floating: Boolean(actionFloatingState),
  floatingOrb: orbWindowStates.has(windowId) || Boolean(actionFloatingState?.floatingOrb),
  alwaysOnTop: pinnedWindowIds.has(windowId),
  ...(actionFloatingState ? { aspectRatio: actionFloatingState.aspectRatio, chromeHeight: actionFloatingState.chromeHeight } : { aspectRatio: undefined, chromeHeight: undefined }),
});
const nextState = emitWindowDisplayState(windowId, win, displayContext);
broadcastWindowInstances();
return nextState;
})();
})();
})();
}

  function persistRecords() {
    options.recordStore?.save(Array.from(records.values()));
  }

  function updateRecord(windowId: string, updates: Partial<MacWindowRecord>) {
const current = records.get(windowId);
return (!current) ? (() => {
      return;
    })() : (() => {
records.set(windowId, {
      ...current,
      ...updates,
    });
persistRecords();
})();
}

  function loadRenderer(
    window: MacManagedWindow,
    windowId: string,
    extra?: { displayId?: number; layoutPreset?: string; floating?: boolean; aspectRatio?: number },
  ) {
const target = buildMacRendererLoadTarget({
      devServerUrl: options.getDevServerUrl(),
      rendererIndexPath: options.rendererIndexPath,
      windowId,
      displayId: extra?.displayId,
      layoutPreset: extra?.layoutPreset,
      floating: extra?.floating,
      aspectRatio: extra?.aspectRatio,
    });
return (target.kind === 'url') ? (() => {
      void window.loadURL(target.url!);
      return;
    })() : (() => {
void window.loadFile(target.filePath!, { query: target.query });
})();
}

  function wireDiagnostics(window: MacManagedWindow) {
    window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      const levels = ['verbose', 'info', 'warning', 'error'];
      logger.error(`[RENDERER ${levels[level] || level}] ${message} (at ${sourceId}:${line})`);
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      logger.error('[RENDERER CRASHED]', JSON.stringify(details));
    });
    window.webContents.on('unresponsive', () => {
      logger.error('[RENDERER UNRESPONSIVE]');
    });
  }

  function createWindowWithRecord(restoredRecord?: MacWindowRecord) {
    const windowId = restoredRecord?.windowId || createWindowId();
    const explicitBounds = restoredRecord?.bounds;
    const isFloating = Boolean(restoredRecord?.floating);
    const floatingRatio = isFloating
      ? clampFloatingAspectRatio(restoredRecord?.aspectRatio ?? DEFAULT_FLOATING_ASPECT)
      : undefined;
    const floatingChromeHeight = isFloating
      ? Math.max(0, Math.round(restoredRecord?.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT))
      : 0;
    const floatingCtx = isFloating
      ? options.resolveDisplayContextForWindow?.(
          { getBounds: () => explicitBounds ?? { x: 0, y: 0, width: 1440, height: 900 } } as MacManagedWindow,
          restoredRecord,
        )
      : undefined;
    const floatingMin = isFloating && floatingRatio
      ? { minWidth: 320, minHeight: 220 }
      : undefined;
    const window = options.createBrowserWindow({
      ...createMainWindowOptions(),
      ...(explicitBounds ? {
        x: explicitBounds.x,
        y: explicitBounds.y,
        width: explicitBounds.width,
        height: explicitBounds.height,
      } : {}),
      ...(floatingMin ? {
        minWidth: floatingMin.minWidth,
        minHeight: floatingMin.minHeight,
        useContentSize: true,
        alwaysOnTop: restoredRecord?.alwaysOnTop ?? true,
        fullscreenable: false,
        maximizable: false,
        minimizable: true,
        resizable: true,
        title: restoredRecord?.title || 'ZTerm',
      } : {}),
      webPreferences: {
        preload: options.preloadPath,
        webviewTag: true,
      },
    });
    windows.set(windowId, window);
    const webContentsAny = window.webContents as {
      setWindowOpenHandler?: (handler: (details: { url: string; frameName: string; features: string }) => unknown) => void;
      on?: (
        event: string,
        listener: (
          childWindow: MacPortalChildWindow,
          details: { frameName?: string },
        ) => void,
      ) => void;
    } | undefined;
    webContentsAny?.setWindowOpenHandler?.(({ frameName, features }) => {
      const parseDim = (key: string, fallback: number, min: number, max: number) => {
        const match = features?.match(new RegExp(`(?:^|,)\\s*${key}=(\\d+(?:\\.\\d+)?)`, 'i'));
        const parsed = match ? Number(match[1]) : fallback;
        return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : fallback;
      };
      const parseFloatOpt = (key: string, fallback: number) => {
        const match = features?.match(new RegExp(`(?:^|,)\\s*${key}=(\\d+(?:\\.\\d+)?)`, 'i'));
        const parsed = match ? Number(match[1]) : fallback;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
      };
      const isFloatPortal = Boolean(frameName && frameName.startsWith('zterm-float-'));
      const width = parseDim('width', 390, 280, 1600);
      const height = parseDim('height', 820, 220, 1200);
      const chromeHeight = parseDim('chromeHeight', DEFAULT_FLOATING_CHROME_HEIGHT, 0, 120);
      const inferredRatio = (width > 0 && height > chromeHeight)
        ? width / Math.max(1, height - chromeHeight)
        : DEFAULT_FLOATING_ASPECT;
      const aspectRatio = clampFloatingAspectRatio(parseFloatOpt('aspectRatio', inferredRatio));
      isFloatPortal && pendingPortalSpecs.set(frameName, {
        width,
        height,
        aspectRatio,
        chromeHeight,
      });
      return !isFloatPortal
        ? { action: 'deny' }
        : {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width,
              height,
              minWidth: 220,
              minHeight: 220,
              useContentSize: true,
              alwaysOnTop: true,
              frame: true,
              backgroundColor: '#0b1020',
              resizable: true,
              minimizable: true,
              fullscreenable: false,
              maximizable: false,
              autoHideMenuBar: true,
              webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
              },
            },
          };
    });
    webContentsAny?.on?.('did-create-window', (childWin, details) => {
      const frameName = details?.frameName ?? '';
      const isFloatPortal = frameName.startsWith('zterm-float-');
      isFloatPortal && (() => {
        const portalId = frameName.slice('zterm-float-'.length);
        const spec = pendingPortalSpecs.get(frameName);
        pendingPortalSpecs.delete(frameName);
        const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
          displayId: null,
          displayLabel: '当前屏幕',
          workArea: { x: 0, y: 25, width: 1440, height: 875 },
        };
        const ratio = clampFloatingAspectRatio(spec?.aspectRatio ?? DEFAULT_FLOATING_ASPECT);
        const chromeHeight = spec?.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT;
        const safeBounds = computeFloatingWindowBounds({
          workArea: { ...ctx.workArea, y: ctx.workArea.y + 12, height: Math.max(240, ctx.workArea.height - 12) },
          aspectRatio: ratio,
          chromeHeight,
          preferredContentWidth: spec?.width,
        });
        const minSize = computeFloatingMinSize(ratio, chromeHeight, ctx.workArea);
        childWin.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        childWin.setAlwaysOnTop?.(true, 'floating');
        childWin.setMinimumSize?.(minSize.minWidth, minSize.minHeight);
        applyPortalChildContentBounds(childWin, safeBounds, ctx.workArea);
        childWin.setAspectRatio?.(ratio, { width: 0, height: chromeHeight });
        floatingPortalWindows.set(portalId, { win: childWin, aspectRatio: ratio, chromeHeight });
        childWin.on?.('closed', () => {
          floatingPortalWindows.delete(portalId);
        });
      })();
    });
    ((isFloating && floatingRatio) ? (() => {
      const restoredAlwaysOnTop = restoredRecord?.alwaysOnTop ?? true;
      ((restoredAlwaysOnTop) ? (() => { pinnedWindowIds.add(windowId); })() : undefined);
      window.setFullScreenable?.(false);
      window.setResizable?.(true);
      window.setMinimumSize?.(320, 220);
      window.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      applyWindowAlwaysOnTop(window, restoredAlwaysOnTop);
      floatingWindowStates.set(windowId, {
        aspectRatio: floatingRatio,
        chromeHeight: floatingChromeHeight,
        alwaysOnTop: restoredAlwaysOnTop,
        floatingOrb: false,
      });
    })() : undefined);
    records.set(windowId, {
      windowId,
      title: restoredRecord?.title || 'ZTerm',
      ...restoredRecord,
      bounds: explicitBounds ?? window.getBounds(),
      workspaceId: `workspace:${windowId}`,
      lastFocusedAt: restoredRecord?.lastFocusedAt ?? now(),
    });
    persistRecords();

    window.once('ready-to-show', () => {
      ((restoredRecord?.collapsed) ? (() => {
        const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
          displayId: null,
          displayLabel: '当前屏幕',
          workArea: { x: 0, y: 0, width: 1440, height: 900 },
        };
        collapsedWindowIds.add(windowId);
        window.unmaximize?.();
        window.setMinimumSize?.(180, 40);
        window.setResizable?.(false);
        window.setAlwaysOnTop?.(true, 'floating');
        window.setVisibleOnAllWorkspaces?.(false);
        window.setBounds?.(computeCollapsedPillRect(ctx.workArea));
        window.show();
        window.focus();
        updateRecord(windowId, { collapsed: true, fullScreen: false, lastFocusedAt: now() });
      })() : (() => {
        ((restoredRecord?.fullScreen && !isFloating) ? (() => {
          fullScreenWindowIds.add(windowId);
          window.setFullScreen?.(true);
          window.show();
          window.focus();
          updateRecord(windowId, { collapsed: false, fullScreen: true, lastFocusedAt: now() });
        })() : (() => {
          ((explicitBounds && window.setBounds) ? (() => {
            const visibleWorkArea = (options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
              displayId: null,
              displayLabel: '当前屏幕',
              workArea: { x: 0, y: 0, width: 1440, height: 900 },
            }).workArea;
            const readyBounds = isFloating && restoredRecord?.floatingOrb
              && (explicitBounds.width < 320 || explicitBounds.height < 220)
              ? computeFloatingWindowBounds({
                  workArea: visibleWorkArea,
                  aspectRatio: floatingRatio ?? DEFAULT_FLOATING_ASPECT,
                  chromeHeight: floatingChromeHeight,
                })
              : clampBoundsOntoVisibleDisplay(explicitBounds, visibleWorkArea);
            window.setBounds(readyBounds);
          })() : (() => { ((!isFloating) ? (() => {
            window.maximize();
          })() : undefined); })());
          ((isFloating && floatingRatio) ? (() => {
            const readyWorkArea = (options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
              displayId: null,
              displayLabel: '当前屏幕',
              workArea: { x: 0, y: 25, width: 1440, height: 875 },
            }).workArea;
            const readyMin = computeFloatingMinSize(floatingRatio, floatingChromeHeight, readyWorkArea);
            window.setFullScreenable?.(false);
            window.setResizable?.(true);
            window.setMinimumSize?.(readyMin.minWidth, readyMin.minHeight);
            window.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
            applyWindowAlwaysOnTop(window, pinnedWindowIds.has(windowId));
            window.setAspectRatio?.(floatingRatio, { width: 0, height: floatingChromeHeight });
          })() : undefined);
          window.show();
          window.focus();
          updateRecord(windowId, {
            bounds: window.getBounds(),
            collapsed: false,
            fullScreen: false,
            floatingOrb: false,
            lastFocusedAt: now(),
          });
          ((isFloating) ? (() => {
            emitWindowDisplayState(windowId, window);
          })() : undefined);
        })());
      })());
    });
    window.on('focus', () => {
lastFocusedWindowId = windowId;
return (collapsedWindowIds.has(windowId) || fullScreenWindowIds.has(windowId)
  || orbWindowStates.has(windowId) || Boolean(floatingWindowStates.get(windowId)?.floatingOrb)) ? (() => {
        updateRecord(windowId, { lastFocusedAt: now() });
        broadcastWindowInstances();
        return;
      })() : (() => {
updateRecord(windowId, {
        bounds: window.getBounds(),
        lastFocusedAt: now(),
      });
broadcastWindowInstances();
})();
});
    window.on('minimize', () => {
return (collapsedWindowIds.has(windowId) || floatingWindowStates.has(windowId)) ? (() => {
        return;
      })() : (!options.createRestorePillWindow) ? (() => {
        return;
      })() : (() => {
destroyRestorePill(windowId);
const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
return (!ctx) ? (() => { return; })() : (() => {
const pill = options.createRestorePillWindow({
        windowId,
        displayLabel: ctx.displayLabel,
        bounds: computeCollapsedPillRect(ctx.workArea),
        onRestore: () => {
          const latestCtx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? ctx;
          floatingWindowStates.has(windowId)
            ? setFloatingOrb(windowId, { orb: false, displayContext: latestCtx })
            : applyWindowDisplayAction(windowId, 'fit-display', latestCtx);
        },
      });
restorePills.set(windowId, pill);
})();
})();
});
    window.on('restore', () => {
      destroyRestorePill(windowId);
      const floatState = floatingWindowStates.get(windowId);
      floatState && window.setAspectRatio?.(floatState.aspectRatio, { width: 0, height: floatState.chromeHeight });
      emitWindowDisplayState(windowId, window);
    });
    window.on('enter-full-screen', () => {
      destroyRestorePill(windowId);
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.add(windowId);
      updateRecord(windowId, { collapsed: false, fullScreen: true });
      emitWindowDisplayState(windowId, window);
    });
    window.on('leave-full-screen', () => {
      fullScreenWindowIds.delete(windowId);
      updateRecord(windowId, { fullScreen: false });
      emitWindowDisplayState(windowId, window);
    });
    const syncMovedDisplayContext = () => {
return (window.isDestroyed() || collapsedWindowIds.has(windowId)) ? (() => {
        return;
      })() : (() => {
clearGeometryPersistTimer(windowId);
geometryPersistTimers.set(windowId, setTimeout(() => {
  geometryPersistTimers.delete(windowId);
  ((window.isDestroyed() || collapsedWindowIds.has(windowId)) ? (() => { return; })() : (() => {
    const preserveStableBounds = fullScreenWindowIds.has(windowId)
      || orbWindowStates.has(windowId)
      || Boolean(floatingWindowStates.get(windowId)?.floatingOrb);
    const nextBounds = window.getBounds();
    const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
    updateRecord(windowId, {
      ...(preserveStableBounds ? {} : { bounds: nextBounds }),
      ...(typeof ctx?.displayId === 'number' ? { displayId: ctx.displayId } : {}),
    });
    ((ctx) ? (() => {
      emitWindowDisplayState(windowId, window, ctx);
      broadcastWindowInstances();
    })() : undefined);
  })());
}, 250));
})();
};
    window.on('moved', syncMovedDisplayContext);
    window.on('resize', syncMovedDisplayContext);
    window.on('close', (event) => {
      !window.isDestroyed() && latestBoundsBeforeDestroy.set(windowId, window.getBounds());
      const liveManaged = Array.from(windows.values()).filter((w) => !w.isDestroyed()).length;
      const livePortals = Array.from(floatingPortalWindows.values()).filter((e) => !e.win.isDestroyed?.()).length;
      const totalOpenWindows = liveManaged + livePortals;
      const shouldPrompt = !preserveRecordsOnClose && totalOpenWindows > 1 && Boolean(options.confirmCloseWindow);
      const choice = shouldPrompt
        ? options.confirmCloseWindow!({
            windowId,
            totalOpenWindows,
            otherManagedWindows: Math.max(0, liveManaged - 1),
            portalWindows: livePortals,
            window,
          })
        : 'close-only-this';
      choice === 'cancel'
        ? event.preventDefault()
        : choice === 'close-all'
          ? closeAllWindowsForQuit(windowId)
          : undefined;
    });
    window.on('closed', () => {
      const closedRecord = buildPersistedRecordForWindow(windowId, window);
      latestBoundsBeforeDestroy.delete(windowId);
      clearPendingFloatEnterTimer(windowId);
      clearGeometryPersistTimer(windowId);
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.delete(windowId);
      pinnedWindowIds.delete(windowId);
      orbWindowStates.delete(windowId);
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      windowSummaries.delete(windowId);
      windows.delete(windowId);
      ((lastFocusedWindowId === windowId) ? (() => {
        lastFocusedWindowId = null;
      })() : undefined);
      preserveRecordsOnClose
        ? persistRecords()
        : windows.size > 0
          ? (() => {
              records.delete(windowId);
              persistRecords();
            })()
          : (() => {
              records.set(windowId, closedRecord);
              persistRecords();
            })();
      broadcastWindowInstances();
    });

    wireDiagnostics(window);
    loadRenderer(window, windowId, {
      displayId: restoredRecord?.displayId,
      layoutPreset: restoredRecord?.layoutPreset,
      floating: isFloating,
      aspectRatio: floatingRatio,
    });
    broadcastWindowInstances();
    return { windowId, window };
  }

  function createWindow() {
    return createWindowWithRecord();
  }

  function createFloatingWindow(request: {
    title: string;
    tab: unknown;
    aspectRatio: number;
    chromeHeight?: number;
    preferredContentWidth?: number;
    preferredContentHeight?: number;
    sourceWindowId?: string;
    layout?: unknown;
    displayContext: MacWindowDisplayContext;
  }) {
    const newId = createWindowId();
    const ratio = clampFloatingAspectRatio(request.aspectRatio);
    const chromeHeight = Math.max(0, Math.round(request.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT));
    const bounds = computeFloatingWindowBounds({
      workArea: request.displayContext.workArea,
      aspectRatio: ratio,
      chromeHeight,
      preferredContentWidth: request.preferredContentWidth,
      preferredContentHeight: request.preferredContentHeight,
    });
    const payload: MacFloatingWindowBootstrapPayload = {
      tab: request.tab,
      title: request.title || 'ZTerm Float',
      aspectRatio: ratio,
      chromeHeight,
      ...(request.sourceWindowId ? { sourceWindowId: request.sourceWindowId } : {}),
      ...(request.layout ? { layout: request.layout } : {}),
    };
    floatingPayloads.set(newId, payload);
    const created = createWindowWithRecord({
      windowId: newId,
      title: request.title || 'ZTerm Float',
      bounds,
      workspaceId: `workspace:${newId}`,
      lastFocusedAt: now(),
      displayId: request.displayContext.displayId ?? undefined,
      floating: true,
      aspectRatio: ratio,
      chromeHeight,
      floatingPayload: payload,
    });
    return created;
  }

  function createDetachedWindow(request: {
    title: string;
    tab?: unknown;
    layout?: unknown;
    sourceWindowId?: string;
    displayContext: MacWindowDisplayContext;
  }) {
    const newId = createWindowId();
    const wa = request.displayContext.workArea;
    const width = Math.min(Math.max(640, wa.width), Math.min(1280, Math.max(820, wa.width - 80)));
    const height = Math.min(Math.max(420, wa.height), Math.min(820, Math.max(560, wa.height - 80)));
    const bounds: Rectangle = {
      x: Math.round(wa.x + Math.max(0, (wa.width - width) / 2)),
      y: Math.round(wa.y + Math.max(0, (wa.height - height) / 2)),
      width: Math.round(width),
      height: Math.round(height),
    };
    const payload: MacFloatingWindowBootstrapPayload = {
      tab: request.tab ?? null,
      title: request.title || 'ZTerm',
      aspectRatio: 0,
      chromeHeight: 0,
      ...(request.sourceWindowId ? { sourceWindowId: request.sourceWindowId } : {}),
      ...(request.layout ? { layout: request.layout } : {}),
    };
    floatingPayloads.set(newId, payload);
    return createWindowWithRecord({
      windowId: newId,
      title: request.title || 'ZTerm',
      bounds,
      workspaceId: `workspace:${newId}`,
      lastFocusedAt: now(),
      displayId: request.displayContext.displayId ?? undefined,
      floating: false,
      fullScreen: false,
      floatingPayload: payload,
    });
  }

  function getFloatingPayload(windowId: string): MacFloatingWindowBootstrapPayload | null {
    return floatingPayloads.get(windowId) ?? records.get(windowId)?.floatingPayload ?? null;
  }

  function setFloatingAspectRatio(
    windowId: string,
    opts: {
      aspectRatio: number;
      chromeHeight?: number;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null {
const win = windows.get(windowId);
const existing = floatingWindowStates.get(windowId);
return (!win || win.isDestroyed() || !existing) ? (() => {
      return null;
    })() : (() => {
const nextRatio = clampFloatingAspectRatio(opts.aspectRatio);
const nextChrome = Math.max(0, Math.round(opts.chromeHeight ?? existing.chromeHeight));
const ratioChanged = Math.abs(nextRatio - existing.aspectRatio) > FLOATING_ASPECT_UPDATE_DEADBAND;
const chromeChanged = nextChrome !== existing.chromeHeight;
return (!ratioChanged && !chromeChanged) ? (() => {
      return getWindowDisplayState(windowId, opts.displayContext);
    })() : (existing.floatingOrb) ? (() => {
      const nextSavedBounds = existing.orbSavedBounds
        ? snapBoundsToAspectRatio(existing.orbSavedBounds, nextRatio, nextChrome, opts.displayContext.workArea)
        : undefined;
      floatingWindowStates.set(windowId, {
        ...existing,
        aspectRatio: nextRatio,
        chromeHeight: nextChrome,
        ...(nextSavedBounds ? { orbSavedBounds: nextSavedBounds } : {}),
      });
      const state = emitWindowDisplayState(windowId, win, opts.displayContext);
      broadcastWindowInstances();
      return state;
    })() : (() => {
const minSize = computeFloatingMinSize(nextRatio, nextChrome, opts.displayContext.workArea);
const frameOverheadH = getNativeFrameOverheadHeight(win);
win.setMinimumSize?.(minSize.minWidth, minSize.minHeight);
win.setAspectRatio?.(nextRatio, { width: 0, height: nextChrome });
const nextContentBounds = snapBoundsToAspectRatio(win.getBounds(), nextRatio, nextChrome, opts.displayContext.workArea);
const nextBounds = { ...nextContentBounds, height: nextContentBounds.height + frameOverheadH };
win.setBounds?.(nextBounds);
floatingWindowStates.set(windowId, {
      ...existing,
      aspectRatio: nextRatio,
      chromeHeight: nextChrome,
    });
updateRecord(windowId, {
      bounds: nextBounds,
      aspectRatio: nextRatio,
      chromeHeight: nextChrome,
    });
const state = emitWindowDisplayState(windowId, win, opts.displayContext);
broadcastWindowInstances();
return state;
})();
})();
}

  function setFloatingPortalAspectRatio(
    portalId: string,
    opts: {
      aspectRatio: number;
      chromeHeight?: number;
      displayContext: MacWindowDisplayContext;
    },
  ): boolean {
    const entry = floatingPortalWindows.get(portalId);
    const childWin = entry?.win;
    return (!entry || !childWin || childWin.isDestroyed?.()) ? (() => {
      floatingPortalWindows.delete(portalId);
      return false;
    })() : (() => {
      const nextRatio = clampFloatingAspectRatio(opts.aspectRatio);
      const nextChrome = Math.max(0, Math.round(opts.chromeHeight ?? entry.chromeHeight));
      const ratioChanged = Math.abs(nextRatio - entry.aspectRatio) > FLOATING_ASPECT_UPDATE_DEADBAND;
      const chromeChanged = nextChrome !== entry.chromeHeight;
      return (!ratioChanged && !chromeChanged) ? true : (() => {
        const minSize = computeFloatingMinSize(nextRatio, nextChrome, opts.displayContext.workArea);
        const currentContent = childWin.getContentBounds?.() ?? childWin.getBounds?.() ?? {
          x: opts.displayContext.workArea.x + 80,
          y: opts.displayContext.workArea.y + 40,
          width: Math.round(minSize.minWidth),
          height: Math.round(minSize.minHeight),
        };
        const safeWorkArea = {
          ...opts.displayContext.workArea,
          y: opts.displayContext.workArea.y + 12,
          height: Math.max(240, opts.displayContext.workArea.height - 12),
        };
        const snapped = snapBoundsToAspectRatio(currentContent, nextRatio, nextChrome, safeWorkArea);
        childWin.setMinimumSize?.(minSize.minWidth, minSize.minHeight);
        childWin.setAspectRatio?.(nextRatio, { width: 0, height: nextChrome });
        applyPortalChildContentBounds(childWin, snapped, opts.displayContext.workArea);
        floatingPortalWindows.set(portalId, { win: childWin, aspectRatio: nextRatio, chromeHeight: nextChrome });
        return true;
      })();
    })();
  }

  function setFloatingAlwaysOnTop(
    windowId: string,
    opts: {
      alwaysOnTop: boolean;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null {
    const win = windows.get(windowId);
    const existing = floatingWindowStates.get(windowId);
    return (!win || win.isDestroyed()) ? null : (() => {
      const nextPinned = Boolean(opts.alwaysOnTop);
      ((nextPinned) ? (() => { pinnedWindowIds.add(windowId); })() : (() => { pinnedWindowIds.delete(windowId); })());
      ((existing) ? (() => {
        floatingWindowStates.set(windowId, { ...existing, alwaysOnTop: nextPinned });
      })() : undefined);
      ((!existing?.floatingOrb && !orbWindowStates.has(windowId)) ? (() => { applyWindowAlwaysOnTop(win, nextPinned); })() : undefined);
      updateRecord(windowId, { alwaysOnTop: nextPinned });
      const state = emitWindowDisplayState(windowId, win, opts.displayContext);
      broadcastWindowInstances();
      return state;
    })();
  }

  function setFloatingOrb(
    windowId: string,
    opts: {
      orb: boolean;
      displayContext: MacWindowDisplayContext;
    },
  ): MacWindowDisplayState | null {
    const win = windows.get(windowId);
    const existing = floatingWindowStates.get(windowId);
    return (!win || win.isDestroyed()) ? null : (opts.orb) ? (() => {
      const alreadyOrb = orbWindowStates.has(windowId) || Boolean(existing?.floatingOrb);
      return alreadyOrb ? getWindowDisplayState(windowId, opts.displayContext) : (() => {
        const wasCollapsed = collapsedWindowIds.has(windowId);
        wasCollapsed && (() => {
          destroyRestorePill(windowId);
          collapsedWindowIds.delete(windowId);
        })();
        const wasFullScreen = isWindowFullScreen(windowId, win);
        wasFullScreen && (() => {
          fullScreenWindowIds.delete(windowId);
          win.setFullScreen?.(false);
        })();
        const savedBounds = wasCollapsed
          ? { ...(records.get(windowId)?.bounds ?? win.getBounds()) }
          : { ...win.getBounds() };
        const orbBounds = computeFloatingOrbBounds(savedBounds, opts.displayContext.workArea);
        orbWindowStates.set(windowId, { savedBounds, wasFullScreen });
        existing && floatingWindowStates.set(windowId, {
          ...existing,
          floatingOrb: true,
          orbSavedBounds: savedBounds,
        });
        win.setAspectRatio?.(0);
        const useOverlayOrb = Boolean(options.createFloatingOrbWindow && win.hide);
        ((useOverlayOrb) ? (() => {
          win.hide?.();
          updateRecord(windowId, { floatingOrb: true, bounds: savedBounds });
          const resolveLatestContext = () => {
            const current = windows.get(windowId);
            return current && !current.isDestroyed()
              ? (options.resolveDisplayContextForWindow?.(current, records.get(windowId)) ?? opts.displayContext)
              : opts.displayContext;
          };
          let orbHandle: MacRestorePillHandle;
          orbHandle = options.createFloatingOrbWindow!({
            windowId,
            bounds: orbBounds,
            onRestore: () => {
              setFloatingOrb(windowId, { orb: false, displayContext: resolveLatestContext() });
            },
            onClosed: () => {
              (floatingOrbWindows.get(windowId) === orbHandle) && (() => {
                const current = windows.get(windowId);
                (current && !current.isDestroyed()) && setFloatingOrb(windowId, { orb: false, displayContext: resolveLatestContext() });
              })();
            },
          });
          floatingOrbWindows.set(windowId, orbHandle);
        })() : (() => {
          win.setMinimumSize?.(56, 56);
          win.setResizable?.(false);
          applyWindowAlwaysOnTop(win, true);
          win.setBounds?.(orbBounds);
          win.show();
          updateRecord(windowId, { floatingOrb: true });
        })());
        const state = emitWindowDisplayState(windowId, win, opts.displayContext);
        broadcastWindowInstances();
        return state;
      })();
    })() : (() => {
      const orbState = orbWindowStates.get(windowId);
      return (!orbState && !existing?.floatingOrb) ? getWindowDisplayState(windowId, opts.displayContext) : (() => {
        destroyFloatingOrbWindow(windowId);
        const minSize = existing ? { minWidth: 320, minHeight: 220 } : { minWidth: 640, minHeight: 420 };
        const fallbackBounds = existing
          ? computeFloatingWindowBounds({
              workArea: opts.displayContext.workArea,
              aspectRatio: existing.aspectRatio,
              chromeHeight: existing.chromeHeight,
            })
          : { ...opts.displayContext.workArea };
        const restoredBounds = orbState?.savedBounds
          ? { ...orbState.savedBounds }
          : existing?.orbSavedBounds
            ? { ...existing.orbSavedBounds }
            : fallbackBounds;
        orbWindowStates.delete(windowId);
        existing && floatingWindowStates.set(windowId, {
          ...existing,
          floatingOrb: false,
          orbSavedBounds: undefined,
        });
        win.isMinimized?.() && win.restore?.();
        win.setResizable?.(true);
        win.setMinimumSize?.(minSize.minWidth, minSize.minHeight);
        applyWindowAlwaysOnTop(win, pinnedWindowIds.has(windowId));
        existing
          ? win.setAspectRatio?.(existing.aspectRatio, { width: 0, height: existing.chromeHeight })
          : win.setAspectRatio?.(0);
        win.setBounds?.(restoredBounds);
        win.show();
        win.focus();
        orbState?.wasFullScreen && (() => {
          fullScreenWindowIds.add(windowId);
          win.setFullScreen?.(true);
        })();
        updateRecord(windowId, {
          bounds: restoredBounds,
          floatingOrb: false,
          ...(existing ? { aspectRatio: existing.aspectRatio, chromeHeight: existing.chromeHeight } : {}),
        });
        const state = emitWindowDisplayState(windowId, win, opts.displayContext);
        broadcastWindowInstances();
        return state;
      })();
    })();
  }

  function createWindowOnDisplay(target: {
    displayId: number;
    bounds: Rectangle;
    title?: string;
    layoutPreset?: string;
  }) {
    const newId = createWindowId();
    return createWindowWithRecord({
      windowId: newId,
      title: target.title || 'ZTerm',
      bounds: { ...target.bounds },
      workspaceId: `workspace:${newId}`,
      lastFocusedAt: now(),
      displayId: target.displayId,
      layoutPreset: target.layoutPreset,
    });
  }

  function broadcastDisplayState() {
    for (const [winId, win] of windows.entries()) {
      ((!win.isDestroyed()) ? (() => {
        emitWindowDisplayState(winId, win);
      })() : undefined);
    }
  }

  function getProjectedDisplayWindowMap(): Record<number, string> {
    const map: Record<number, string> = {};
    for (const [winId, rec] of records.entries()) {
      const liveWin = windows.get(winId);
      ((typeof rec.displayId === 'number' && liveWin && !liveWin.isDestroyed()) ? (() => {
        map[rec.displayId] = winId;
      })() : undefined);
    }
    return map;
  }

  function projectDisplays(targets: MacDisplayProjectionRequest[]): MacDisplayProjectionResult[] {
    const results: MacDisplayProjectionResult[] = [];
    __policyT2: for (const target of targets) {
      const existingByDisplay = Array.from(records.values()).find(
        (rec) => rec.displayId === target.displayId && windows.get(rec.windowId) && !windows.get(rec.windowId)!.isDestroyed(),
      );
      const preferredId = existingByDisplay?.windowId ?? target.windowId ?? `display-proj-${Math.trunc(target.displayId)}`;
      const live = windows.get(preferredId);
      for (let __policyOnce5 = (live && !live.isDestroyed()) ? 1 : 0; __policyOnce5-- > 0;) {
        const liveWindow = live!;
        destroyRestorePill(preferredId);
        ((liveWindow.isMinimized?.()) ? (() => {
          liveWindow.restore?.();
        })() : undefined);
        collapsedWindowIds.delete(preferredId);
        liveWindow.setAlwaysOnTop?.(false, 'normal');
        liveWindow.setResizable?.(true);
        liveWindow.setMinimumSize?.(640, 420);
        liveWindow.unmaximize?.();
        liveWindow.setBounds?.(target.bounds);
        liveWindow.show();
        liveWindow.focus();
        updateRecord(preferredId, {
          title: target.title || records.get(preferredId)?.title || 'ZTerm',
          bounds: target.bounds,
          displayId: target.displayId,
          layoutPreset: target.layoutPreset,
          lastFocusedAt: now(),
        });
        emitWindowDisplayState(preferredId, liveWindow, {
          displayId: target.displayId,
          displayLabel: target.title?.replace(/^ZTerm\s*·\s*/, '') || '当前屏幕',
        });
        results.push({ windowId: preferredId, displayId: target.displayId, reused: true });
        continue __policyT2;
      }
      const created = createWindowWithRecord({
        windowId: preferredId,
        title: target.title || 'ZTerm',
        bounds: target.bounds,
        workspaceId: `workspace:${preferredId}`,
        lastFocusedAt: now(),
        displayId: target.displayId,
        layoutPreset: target.layoutPreset,
      });
      results.push({ windowId: created.windowId, displayId: target.displayId, reused: false });
    }
    return results;
  }

  function closeProjectedDisplay(displayId: number): boolean {
const match = Array.from(records.values()).find((rec) => rec.displayId === displayId);
return (!match) ? (() => { return false; })() : (() => {
const win = windows.get(match.windowId);
return (!win || win.isDestroyed()) ? (() => {
      windows.delete(match.windowId);
      records.delete(match.windowId);
      persistRecords();
      return false;
    })() : (() => {
win.close?.();
return true;
})();
})();
}

  function focusLastFocusedWindow() {
    const candidates = Array.from(records.values())
      .sort((left, right) => right.lastFocusedAt - left.lastFocusedAt);
    __policyT3: for (const record of candidates) {
      const window = windows.get(record.windowId);
      for (let __policyOnce31 = (!window || window.isDestroyed()) ? 1 : 0; __policyOnce31-- > 0;) {
        windows.delete(record.windowId);
        records.delete(record.windowId);
        continue __policyT3;
      }
      const liveWindow = window!;
      liveWindow.focus();
      updateRecord(record.windowId, {
        bounds: liveWindow.getBounds(),
        lastFocusedAt: now(),
      });
      return { windowId: record.windowId, window: liveWindow };
    }
    return null;
  }

  function reportWindowSummary(
    windowId: string,
    summary: { panes: MacWindowPaneSummary[]; layoutPreset?: string; activeAppTabTitle?: string },
  ): MacWindowInstanceSummary[] {
return (!windows.has(windowId)) ? (() => {
      return buildWindowInstances();
    })() : (() => {
windowSummaries.set(windowId, summary);
((summary.layoutPreset && records.has(windowId)) ? (() => {
      updateRecord(windowId, { layoutPreset: summary.layoutPreset });
    })() : undefined);
broadcastWindowInstances();
return buildWindowInstances();
})();
}

  function listWindowInstances(): MacWindowInstanceSummary[] {
    return buildWindowInstances();
  }

  function highlightWindow(windowId: string): boolean {
const win = windows.get(windowId);
return (!win || win.isDestroyed()) ? (() => {
      return false;
    })() : (() => {
((orbWindowStates.has(windowId) || floatingWindowStates.get(windowId)?.floatingOrb) ? (() => {
      const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId)) ?? {
        displayId: null,
        displayLabel: '当前屏幕',
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      };
      setFloatingOrb(windowId, { orb: false, displayContext: ctx });
    })() : undefined);
((collapsedWindowIds.has(windowId)) ? (() => {
      const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId));
      ((ctx) ? (() => {
        applyWindowDisplayAction(windowId, 'expand', ctx);
      })() : undefined);
    })() : undefined);
((win.isMinimized?.()) ? (() => {
      win.restore?.();
    })() : undefined);
lastFocusedWindowId = windowId;
win.show();
win.focus();
updateRecord(windowId, { lastFocusedAt: now() });
win.webContents.send?.('zterm:window:highlight-flash', { windowId, at: now() });
broadcastWindowInstances();
return true;
})();
}

  function applyWindowLayoutPreset(windowId: string, layoutPreset: string): boolean {
const win = windows.get(windowId);
return (!win || win.isDestroyed()) ? (() => {
      return false;
    })() : (() => {
const existingSummary = windowSummaries.get(windowId);
((existingSummary) ? (() => {
      windowSummaries.set(windowId, { ...existingSummary, layoutPreset });
    })() : undefined);
updateRecord(windowId, { layoutPreset });
win.webContents.send?.('zterm:window:apply-layout-preset', { windowId, layoutPreset });
broadcastWindowInstances();
return true;
})();
}

  return {
    createWindow,
    createWindowOnDisplay,
    createFloatingWindow,
    createDetachedWindow,
    getFloatingPayload,
    setFloatingAspectRatio,
    setFloatingPortalAspectRatio,
    setFloatingAlwaysOnTop,
    setFloatingOrb,
    projectDisplays,
    closeProjectedDisplay,
    getProjectedDisplayWindowMap,
    broadcastDisplayState,
    getWindowIdForWebContents,
    getWindowDisplayState,
    applyWindowDisplayAction,
    reportWindowSummary,
    listWindowInstances,
    highlightWindow,
    applyWindowLayoutPreset,
    restoreWindows() {
      preserveRecordsOnClose = false;
      const storedRecords = (options.recordStore?.load() ?? []).map((record) => ({
        ...record,
        floatingOrb: false,
      }));
      return (storedRecords.length === 0)
        ? [createWindow()]
        : [...storedRecords]
            .sort(
              (left, right) => (left.lastFocusedAt ?? 0) - (right.lastFocusedAt ?? 0) || left.windowId.localeCompare(right.windowId),
            )
            .map((record) => createWindowWithRecord(record));
    },
    restoreOrCreateWindow() {
      return focusLastFocusedWindow() ?? createWindow();
    },
    focusLastFocusedWindow,
    getWindowRecords() {
      return Array.from(records.values()).sort((left, right) => left.windowId.localeCompare(right.windowId));
    },
    getWindowRecord(windowId: string) {
      return records.get(windowId) ?? null;
    },
    prepareForQuit() {
      snapshotAndPrepareForQuit();
      floatingPortalWindows.clear();
      pendingPortalSpecs.clear();
    },
  };
}

export function clampBoundsOntoVisibleDisplay(bounds: Rectangle, workArea: Rectangle): Rectangle {
  const safeW = Math.max(320, Math.min(bounds.width || workArea.width, workArea.width));
  const safeH = Math.max(220, Math.min(bounds.height || workArea.height, workArea.height));
  const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
  const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);
  const visible = overlapX >= 120 && overlapY >= 80;
  return visible
    ? {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(safeW),
        height: Math.round(safeH),
      }
    : {
        x: Math.round(workArea.x + Math.max(0, (workArea.width - safeW) / 2)),
        y: Math.round(workArea.y + Math.max(0, (workArea.height - safeH) / 2)),
        width: Math.round(safeW),
        height: Math.round(safeH),
      };
}

export function resolveDefaultRendererIndexPath(electronDirname: string) {
  return path.join(electronDirname, '../../dist/index.html');
}
