// @policy-pep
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
  computeDefaultNonMaximizedBounds,
  computeFloatingMinSize,
  computeFloatingWindowBounds,
  snapBoundsToAspectRatio,
} from './floating-window-geometry.js';
import {
  computeMacHalfScreenBounds,
  computeMacTargetAdaptiveWindowBounds,
} from '@zterm/shared/workspace/mac-window-geometry';

export type MacWindowActionName =
  | 'collapse'
  | 'expand'
  | 'toggle-collapse'
  | 'fit-display'
  | 'snap-half-left'
  | 'snap-half-right'
  | 'auto-fit-targets'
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
  floatingOrbOverlay?: boolean;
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
      | 'show'
      | 'enter-full-screen'
      | 'leave-full-screen'
      | 'moved'
      | 'resize',
    listener: () => void,
  ): this;
  loadURL(url: string): Promise<unknown> | unknown;
  loadFile(filePath: string, options?: { query?: Record<string, string> }): Promise<unknown> | unknown;
  maximize(): void;
  unmaximize?(): void;
  setBounds?(bounds: Rectangle): void;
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

export interface CreateMacWindowManagerOptions {
  createBrowserWindow(options: BrowserWindowConstructorOptions): MacManagedWindow;
  preloadPath: string;
  rendererIndexPath: string;
  getDevServerUrl(): string | null;
  now?: () => number;
  createWindowId?: () => string;
  recordStore?: MacWindowRecordStore;
  logger?: Pick<Console, 'error'>;
  createRestorePillWindow?(options: {
    windowId: string;
    displayLabel: string;
    bounds: Rectangle;
    onRestore: () => void;
  }): MacRestorePillHandle;
  createFloatingOrbWindow?(options: {
    windowId: string;
    title?: string;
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
    initialOrb?: boolean;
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
    floatingOptions?: {
      aspectRatio?: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
      targetCount?: number;
      targetAspects?: number[];
    },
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
    if ((typeof extra?.displayId === 'number')) url.searchParams.set('displayId', String(extra.displayId));
    if ((extra?.layoutPreset)) url.searchParams.set('layout', extra.layoutPreset);
    if ((extra?.floating)) url.searchParams.set('floating', '1');
    if ((typeof extra?.aspectRatio === 'number' && Number.isFinite(extra.aspectRatio) && extra.aspectRatio > 0)) url.searchParams.set('aspect', String(Number(extra.aspectRatio.toFixed(4))));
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
if ((options.devServerUrl)) return ({
      kind: 'url',
      url: appendWindowIdToRendererUrl(options.devServerUrl, options.windowId, {
        displayId: options.displayId,
        layoutPreset: options.layoutPreset,
        floating: options.floating,
        aspectRatio: options.aspectRatio,
      }),
    });
if ((typeof options.displayId === 'number' || options.layoutPreset || options.floating || typeof options.aspectRatio === 'number')) return ({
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
    });
return ({
    kind: 'file',
    filePath: options.rendererIndexPath,
    query: { windowId: options.windowId },
  });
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
  const editSubmenu: MenuItemConstructorOptions[] = MAC_EDIT_MENU_SHORTCUT_TABLE.map((entry) => (!actions.onShortcut && entry.spec.localAction) ? (({ role: entry.spec.localAction })) : (({
      label: entry.label,
      accelerator: entry.accelerator,
      click: () => actions.onShortcut?.(entry.spec),
    })));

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
if ((!fs.existsSync(filePath))) return [];
{
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as MacWindowRecord[];
    if ((!Array.isArray(parsed))) throw new Error('Invalid Mac window records: expected array');
  return parsed.map((record) => ({
          ...record,
          bounds: record.bounds ? { ...record.bounds } : undefined,
        }));
}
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
  { action: 'snap-half-left' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: false },
  { action: 'snap-half-right' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: false },
  { action: 'auto-fit-targets' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, nextFloating: false, fitToDisplay: false },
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
    maxContentWidth?: number;
    maxContentHeight?: number;
  }>();
  const floatingPayloads = new Map<string, MacFloatingWindowBootstrapPayload>();
  const restorePills = new Map<string, MacRestorePillHandle>();
  const floatingOrbWindows = new Map<string, MacRestorePillHandle>();
  const pendingFloatEnterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let preserveRecordsOnClose = false;
  let lastFocusedWindowId: string | null = null;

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
    win.unmaximize?.();
    win.setFullScreenable?.(false);
    win.setResizable?.(true);
    win.setMinimumSize?.(320, 220);
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.setBounds?.(floatBounds);
    win.setAspectRatio?.(ratio, { width: 0, height: chromeHeight });
    applyWindowAlwaysOnTop(win, alwaysOnTop);
    win.show();
    win.focus();
  }

  function clearGeometryPersistTimer(windowId: string) {
    const timer = geometryPersistTimers.get(windowId);
        if ((timer !== undefined)) {
    clearTimeout(timer);
    geometryPersistTimers.delete(windowId);
    }
  }

  function buildWindowInstances(): MacWindowInstanceSummary[] {
    const list: MacWindowInstanceSummary[] = [];
    flowLabel1: for (const [winId, win] of windows.entries()) {
            if ((win.isDestroyed())) continue flowLabel1;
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
    for (const win of windows.values())     if ((!win.isDestroyed())) win.webContents.send?.('zterm:window:instances-changed', instances);
  }

  function destroyRestorePill(windowId: string) {
const pill = restorePills.get(windowId);
if ((!pill)) return;
restorePills.delete(windowId);
if ((!pill.isDestroyed())) pill.close();
}

  function destroyFloatingOrbWindow(windowId: string) {
    const orb = floatingOrbWindows.get(windowId);
    orb && (() => {
      floatingOrbWindows.delete(windowId);
      !orb.isDestroyed() && orb.close();
    })();
  }

  function isWindowFullScreen(windowId: string, win?: MacManagedWindow): boolean {
if ((win && typeof win.isFullScreen === 'function')) return Boolean(win.isFullScreen()) || fullScreenWindowIds.has(windowId); return fullScreenWindowIds.has(windowId);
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
      floatingOrbOverlay: floatingOrbWindows.has(windowId),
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
        if ((!win.isDestroyed())) win.webContents.send?.('zterm:window:display-state', state);
    return state;
  }

  function getWindowIdForWebContents(webContents: unknown): string | null {
    for (const [windowId, win] of windows.entries()) for (let __policyOnce9 = (!win.isDestroyed() && win.webContents === webContents) ? 1 : 0; __policyOnce9-- > 0;) return windowId;
    return null;
  }

  function applyWindowDisplayAction(
    windowId: string,
    action: MacWindowActionName,
    displayContext: MacWindowDisplayContext,
    floatingOptions?: {
      aspectRatio?: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
      targetCount?: number;
      targetAspects?: number[];
    },
  ): MacWindowDisplayState | null {
const win = windows.get(windowId);
if ((!win || win.isDestroyed())) return null;
{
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
    if ((canonicalAction === 'collapse' && currentlyFloating)) return setFloatingOrb(windowId, { orb: true, displayContext });
  if ((canonicalAction === 'expand' && currentlyOrb)) return setFloatingOrb(windowId, { orb: false, displayContext });
  {
    const plan = decideWorkspaceExact(MAIN_WINDOW_ACTION_TRANSITIONS, {
          action: canonicalAction,
          collapsed: currentlyCollapsed,
        });
        if ((canonicalAction === 'enter-floating')) {
      destroyRestorePill(windowId);
      clearPendingFloatEnterTimer(windowId);
            if ((win.isMinimized?.())) win.restore?.();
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
      const maxContentWidth = typeof floatingOptions?.preferredContentWidth === 'number'
        && Number.isFinite(floatingOptions.preferredContentWidth)
        && floatingOptions.preferredContentWidth > 0
        ? Math.round(floatingOptions.preferredContentWidth)
        : existingFloat?.maxContentWidth;
      const maxContentHeight = typeof floatingOptions?.preferredContentHeight === 'number'
        && Number.isFinite(floatingOptions.preferredContentHeight)
        && floatingOptions.preferredContentHeight > 0
        ? Math.round(floatingOptions.preferredContentHeight)
        : existingFloat?.maxContentHeight;
      const floatBounds = computeFloatingWindowBounds({
        workArea: displayContext.workArea,
        aspectRatio: ratio,
        chromeHeight,
        preferredContentWidth: floatingOptions?.preferredContentWidth,
        preferredContentHeight: floatingOptions?.preferredContentHeight,
        maxContentWidth,
        maxContentHeight,
        anchorBounds: restoreBounds,
      });
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.delete(windowId);
      const nextAlwaysOnTop = existingFloat ? existingFloat.alwaysOnTop : pinnedWindowIds.has(windowId) || true;
      if ((nextAlwaysOnTop)) { pinnedWindowIds.add(windowId); } else { pinnedWindowIds.delete(windowId); }
      floatingWindowStates.set(windowId, {
        aspectRatio: ratio,
        chromeHeight,
        alwaysOnTop: nextAlwaysOnTop,
        floatingOrb: false,
        restoreBounds,
        ...(maxContentWidth ? { maxContentWidth } : {}),
        ...(maxContentHeight ? { maxContentHeight } : {}),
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
    }
    if ((canonicalAction === 'exit-floating')) {
      clearPendingFloatEnterTimer(windowId);
      const existingFloat = floatingWindowStates.get(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      pinnedWindowIds.delete(windowId);
      win.setAspectRatio?.(0);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setVisibleOnAllWorkspaces?.(false);
      win.setFullScreenable?.(true);
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      const nextBounds = existingFloat?.restoreBounds
        ? { ...existingFloat.restoreBounds }
        : computeDefaultNonMaximizedBounds(displayContext.workArea);
      win.setBounds?.(nextBounds);
      win.show();
      win.focus();
      updateRecord(windowId, {
        bounds: nextBounds,
        floating: false,
        floatingPayload: undefined,
        aspectRatio: undefined,
        chromeHeight: undefined,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    }
    if (canonicalAction === 'snap-half-left' || canonicalAction === 'snap-half-right' || canonicalAction === 'auto-fit-targets') {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
      if (currentlyFloating) {
        floatingWindowStates.delete(windowId);
        floatingPayloads.delete(windowId);
        pinnedWindowIds.delete(windowId);
        win.setAspectRatio?.(0);
        win.setVisibleOnAllWorkspaces?.(false);
        win.setFullScreenable?.(true);
      }
      if (win.isMinimized?.()) win.restore?.();
      if (currentlyFullScreen) {
        fullScreenWindowIds.delete(windowId);
        win.setFullScreen?.(false);
      }
      collapsedWindowIds.delete(windowId);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setResizable?.(true);
      win.setMinimumSize?.(520, 400);
      win.unmaximize?.();
      const currentBounds = win.getBounds?.();
      const nextBounds = canonicalAction === 'snap-half-left'
        ? computeMacHalfScreenBounds(displayContext.workArea, 'left')
        : canonicalAction === 'snap-half-right'
          ? computeMacHalfScreenBounds(displayContext.workArea, 'right')
          : computeMacTargetAdaptiveWindowBounds({
              workArea: displayContext.workArea,
              targetCount: floatingOptions?.targetCount ?? (floatingOptions?.targetAspects?.length || 1),
              targetAspects: floatingOptions?.targetAspects ?? [],
              currentBounds,
            });
      win.setBounds?.(nextBounds);
      win.show();
      win.focus();
      updateRecord(windowId, {
        bounds: nextBounds,
        floating: false,
        floatingPayload: undefined,
        fullScreen: false,
        collapsed: false,
        aspectRatio: undefined,
        chromeHeight: undefined,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    }
    if ((plan.nextCollapsed)) {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
            if ((currentlyFloating)) {
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      win.setAspectRatio?.(0);
      }
            if ((currentlyFullScreen)) {
      fullScreenWindowIds.delete(windowId);
      win.setFullScreen?.(false);
      }
            if ((win.isMinimized?.())) win.restore?.();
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
      updateRecord(windowId, {
        floating: false,
        floatingPayload: undefined,
        aspectRatio: undefined,
        chromeHeight: undefined,
        collapsed: true,
        fullScreen: false,
      });
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    }
    {
            if ((plan.fitToDisplay)) {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
            if ((currentlyFloating)) {
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      win.setAspectRatio?.(0);
      win.setVisibleOnAllWorkspaces?.(false);
      }
            if ((win.isMinimized?.())) win.restore?.();
            if ((currentlyFullScreen && !plan.nextFullScreen)) {
      fullScreenWindowIds.delete(windowId);
      win.setFullScreen?.(false);
      }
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
        floatingPayload: undefined,
        aspectRatio: undefined,
        chromeHeight: undefined,
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
      }
            if ((plan.nextFullScreen && !currentlyFullScreen)) {
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      orbWindowStates.delete(windowId);
            if ((currentlyFloating)) {
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      win.setAspectRatio?.(0);
      win.setVisibleOnAllWorkspaces?.(false);
      }
            if ((win.isMinimized?.())) win.restore?.();
      collapsedWindowIds.delete(windowId);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      fullScreenWindowIds.add(windowId);
      win.setFullScreen?.(true);
      win.show();
      win.focus();
      } else if ((!plan.nextFullScreen && currentlyFullScreen)) {
      fullScreenWindowIds.delete(windowId);
      win.setFullScreen?.(false);
      }
      const actionFloatingState = floatingWindowStates.get(windowId);
      updateRecord(windowId, {
        collapsed: collapsedWindowIds.has(windowId),
        fullScreen: fullScreenWindowIds.has(windowId),
        floating: Boolean(actionFloatingState),
        floatingOrb: orbWindowStates.has(windowId) || Boolean(actionFloatingState?.floatingOrb),
        alwaysOnTop: pinnedWindowIds.has(windowId),
        ...(actionFloatingState ? { aspectRatio: actionFloatingState.aspectRatio, chromeHeight: actionFloatingState.chromeHeight } : { aspectRatio: undefined, chromeHeight: undefined, floatingPayload: undefined }),
      });
      const nextState = emitWindowDisplayState(windowId, win, displayContext);
      broadcastWindowInstances();
      return nextState;
    }
  }
}
}

  function persistRecords() {
    options.recordStore?.save(Array.from(records.values()));
  }

  function updateRecord(windowId: string, updates: Partial<MacWindowRecord>) {
const current = records.get(windowId);
if ((!current)) return;
records.set(windowId, {
      ...current,
      ...updates,
    });
persistRecords();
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
if ((target.kind === 'url')) {
  void window.loadURL(target.url!);
  return;
}
void window.loadFile(target.filePath!, { query: target.query });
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

  function createWindowWithRecord(restoredRecord?: MacWindowRecord, createOptions?: { fromRestore?: boolean }) {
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
        alwaysOnTop: restoredRecord?.alwaysOnTop ?? true,
        fullscreenable: false,
        maximizable: false,
        resizable: true,
        title: restoredRecord?.title || 'ZTerm',
      } : {}),
      webPreferences: {
        preload: options.preloadPath,
        webviewTag: true,
      },
    });
    windows.set(windowId, window);
        if ((isFloating && floatingRatio)) {
    const restoredAlwaysOnTop = restoredRecord?.alwaysOnTop ?? true;
    if ((restoredAlwaysOnTop)) { pinnedWindowIds.add(windowId); }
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
    }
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
            if ((restoredRecord?.collapsed)) {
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
      } else if ((restoredRecord?.fullScreen && !isFloating)) {
      fullScreenWindowIds.add(windowId);
      window.setFullScreen?.(true);
      window.show();
      window.focus();
      updateRecord(windowId, { collapsed: false, fullScreen: true, lastFocusedAt: now() });
      } else if ((isFloating && (Boolean(createOptions?.fromRestore) || Boolean(restoredRecord?.floatingOrb)))) {
      const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
        displayId: null,
        displayLabel: '当前屏幕',
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      };
      const readyBounds = explicitBounds && explicitBounds.width >= 320 && explicitBounds.height >= 220
        ? explicitBounds
        : computeFloatingWindowBounds({
            workArea: ctx.workArea,
            aspectRatio: floatingRatio ?? DEFAULT_FLOATING_ASPECT,
            chromeHeight: floatingChromeHeight,
          });
      window.setFullScreenable?.(false);
      window.setResizable?.(true);
      if ((floatingMin)) window.setMinimumSize?.(floatingMin.minWidth, floatingMin.minHeight);
      window.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      applyWindowAlwaysOnTop(window, pinnedWindowIds.has(windowId));
      window.setAspectRatio?.(0);
      window.setBounds?.(readyBounds);
      updateRecord(windowId, {
        bounds: readyBounds,
        collapsed: false,
        fullScreen: false,
        lastFocusedAt: restoredRecord?.lastFocusedAt ?? now(),
      });
      setFloatingOrb(windowId, { orb: true, displayContext: ctx });
      } else {
            if ((explicitBounds && window.setBounds)) {
      const readyBounds = isFloating && restoredRecord?.floatingOrb
        && (explicitBounds.width < 320 || explicitBounds.height < 220)
        ? computeFloatingWindowBounds({
            workArea: (options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
              displayId: null,
              displayLabel: '当前屏幕',
              workArea: { x: 0, y: 0, width: 1440, height: 900 },
            }).workArea,
            aspectRatio: floatingRatio ?? DEFAULT_FLOATING_ASPECT,
            chromeHeight: floatingChromeHeight,
          })
        : explicitBounds;
      window.setBounds(readyBounds);
      } else if ((!isFloating)) {
      const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
        displayId: null,
        displayLabel: '当前屏幕',
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      };
      window.setBounds?.(computeDefaultNonMaximizedBounds(ctx.workArea));
      }
            if ((isFloating && floatingRatio)) {
      window.setFullScreenable?.(false);
      window.setResizable?.(true);
            if ((floatingMin)) window.setMinimumSize?.(floatingMin.minWidth, floatingMin.minHeight);
      window.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      applyWindowAlwaysOnTop(window, pinnedWindowIds.has(windowId));
      window.setAspectRatio?.(0);
      }
      window.show();
      window.focus();
      updateRecord(windowId, {
        bounds: window.getBounds(),
        collapsed: false,
        fullScreen: false,
        floatingOrb: false,
        lastFocusedAt: now(),
      });
            if ((isFloating)) emitWindowDisplayState(windowId, window);
      }
    });
    window.on('focus', () => {
lastFocusedWindowId = windowId;
if ((collapsedWindowIds.has(windowId) || fullScreenWindowIds.has(windowId)
  || orbWindowStates.has(windowId) || Boolean(floatingWindowStates.get(windowId)?.floatingOrb))) {
  updateRecord(windowId, { lastFocusedAt: now() });
  broadcastWindowInstances();
  return;
}
updateRecord(windowId, {
        bounds: window.getBounds(),
        lastFocusedAt: now(),
      });
broadcastWindowInstances();
});
    window.on('minimize', () => (collapsedWindowIds.has(windowId)) ? undefined : (floatingWindowStates.has(windowId)) ? (() => {
        const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? {
          displayId: null,
          displayLabel: '当前屏幕',
          workArea: { x: 0, y: 0, width: 1440, height: 900 },
        };
        const useOverlayOrb = Boolean(options.createFloatingOrbWindow && window.hide);
        if (useOverlayOrb) {
          setFloatingOrb(windowId, { orb: true, displayContext: ctx });
          window.restore?.();
          if (orbWindowStates.has(windowId) && floatingOrbWindows.has(windowId)) {
            window.hide?.();
          }
        } else {
          window.restore?.();
          setFloatingOrb(windowId, { orb: true, displayContext: ctx });
        }
      })() : (!options.createRestorePillWindow) ? undefined : (() => {
destroyRestorePill(windowId);
const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
if ((!ctx)) return;
{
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
}
})());
    window.on('restore', () => {
      if (orbWindowStates.has(windowId) && floatingOrbWindows.has(windowId)) {
        window.hide?.();
        return;
      }
      destroyRestorePill(windowId);
      emitWindowDisplayState(windowId, window);
    });
    window.on('show', () => {
      if (orbWindowStates.has(windowId) && floatingOrbWindows.has(windowId)) {
        window.hide?.();
      }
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
    const syncMovedDisplayContext = () => (window.isDestroyed() || collapsedWindowIds.has(windowId)) ? undefined : (() => {
clearGeometryPersistTimer(windowId);
geometryPersistTimers.set(windowId, setTimeout(() => {
  geometryPersistTimers.delete(windowId);
    if (!((window.isDestroyed() || collapsedWindowIds.has(windowId)))) {
  const preserveStableBounds = fullScreenWindowIds.has(windowId)
    || orbWindowStates.has(windowId)
    || Boolean(floatingWindowStates.get(windowId)?.floatingOrb);
  const nextBounds = window.getBounds();
  const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
  updateRecord(windowId, {
    ...(preserveStableBounds ? {} : { bounds: nextBounds }),
    ...(typeof ctx?.displayId === 'number' ? { displayId: ctx.displayId } : {}),
  });
      if ((ctx)) {
  emitWindowDisplayState(windowId, window, ctx);
  broadcastWindowInstances();
  }
  }
}, 250));
})();
    window.on('moved', syncMovedDisplayContext);
    window.on('resize', syncMovedDisplayContext);
    window.on('closed', () => {
      clearPendingFloatEnterTimer(windowId);
      clearGeometryPersistTimer(windowId);
      destroyRestorePill(windowId);
      destroyFloatingOrbWindow(windowId);
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.delete(windowId);
      pinnedWindowIds.delete(windowId);
      orbWindowStates.delete(windowId);
      const wasFloating = floatingWindowStates.has(windowId);
      floatingWindowStates.delete(windowId);
      floatingPayloads.delete(windowId);
      windowSummaries.delete(windowId);
      windows.delete(windowId);
      const remainingNormalCount = Array.from(windows.keys()).filter((id) => !floatingWindowStates.has(id)).length;
            if ((lastFocusedWindowId === windowId)) lastFocusedWindowId = null;
            if ((!preserveRecordsOnClose && (wasFloating || remainingNormalCount > 0))) {
      records.delete(windowId);
      persistRecords();
      } else persistRecords();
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
    initialOrb?: boolean;
    displayContext: MacWindowDisplayContext;
  }) {
    const newId = createWindowId();
    const ratio = clampFloatingAspectRatio(request.aspectRatio);
    const chromeHeight = Math.max(0, Math.round(request.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT));
    const maxContentWidth = typeof request.preferredContentWidth === 'number'
      && Number.isFinite(request.preferredContentWidth)
      && request.preferredContentWidth > 0
      ? Math.round(request.preferredContentWidth)
      : undefined;
    const maxContentHeight = typeof request.preferredContentHeight === 'number'
      && Number.isFinite(request.preferredContentHeight)
      && request.preferredContentHeight > 0
      ? Math.round(request.preferredContentHeight)
      : undefined;
    const bounds = computeFloatingWindowBounds({
      workArea: request.displayContext.workArea,
      aspectRatio: ratio,
      chromeHeight,
      preferredContentWidth: request.preferredContentWidth,
      preferredContentHeight: request.preferredContentHeight,
      maxContentWidth,
      maxContentHeight,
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
      floatingOrb: Boolean(request.initialOrb),
      aspectRatio: ratio,
      chromeHeight,
      floatingPayload: payload,
    });
    const createdState = floatingWindowStates.get(newId);
    if (createdState && (maxContentWidth || maxContentHeight)) {
      floatingWindowStates.set(newId, {
        ...createdState,
        ...(maxContentWidth ? { maxContentWidth } : {}),
        ...(maxContentHeight ? { maxContentHeight } : {}),
      });
    }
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
if ((!win || win.isDestroyed() || !existing)) return null;
{
  const nextRatio = clampFloatingAspectRatio(opts.aspectRatio);
  const nextChrome = Math.max(0, Math.round(opts.chromeHeight ?? existing.chromeHeight));
  const ratioChanged = Math.abs(nextRatio - existing.aspectRatio) > FLOATING_ASPECT_UPDATE_DEADBAND;
  const chromeChanged = nextChrome !== existing.chromeHeight;
    if ((!ratioChanged && !chromeChanged)) return getWindowDisplayState(windowId, opts.displayContext);
  if ((existing.floatingOrb)) {
    const nextSavedBounds = existing.orbSavedBounds
      ? snapBoundsToAspectRatio(
          existing.orbSavedBounds,
          nextRatio,
          nextChrome,
          opts.displayContext.workArea,
          existing.maxContentWidth,
          existing.maxContentHeight,
        )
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
  }
  {
    const minSize = computeFloatingMinSize(nextRatio, nextChrome, opts.displayContext.workArea);
    const clampedMinW = existing.maxContentWidth ? Math.min(minSize.minWidth, existing.maxContentWidth) : minSize.minWidth;
    const clampedMinH = existing.maxContentHeight ? Math.min(minSize.minHeight, existing.maxContentHeight + nextChrome) : minSize.minHeight;
    win.setMinimumSize?.(Math.max(160, clampedMinW), Math.max(120 + nextChrome, clampedMinH));
    win.setAspectRatio?.(nextRatio, { width: 0, height: nextChrome });
    const nextBounds = snapBoundsToAspectRatio(
      win.getBounds(),
      nextRatio,
      nextChrome,
      opts.displayContext.workArea,
      existing.maxContentWidth,
      existing.maxContentHeight,
    );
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
  }
}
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
        if ((!win || win.isDestroyed())) return null;
    {
      const nextPinned = Boolean(opts.alwaysOnTop);
      if ((nextPinned)) { pinnedWindowIds.add(windowId); } else { pinnedWindowIds.delete(windowId); }
            if ((existing)) floatingWindowStates.set(windowId, { ...existing, alwaysOnTop: nextPinned });
      if ((!existing?.floatingOrb && !orbWindowStates.has(windowId))) { applyWindowAlwaysOnTop(win, nextPinned); }
      updateRecord(windowId, { alwaysOnTop: nextPinned });
      const state = emitWindowDisplayState(windowId, win, opts.displayContext);
      broadcastWindowInstances();
      return state;
    }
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
        if ((!win || win.isDestroyed())) return null;
    if ((opts.orb)) {
      const alreadyOrb = orbWindowStates.has(windowId) || Boolean(existing?.floatingOrb);
            if (alreadyOrb) return getWindowDisplayState(windowId, opts.displayContext);
      {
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
                if ((useOverlayOrb)) {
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
          title: records.get(windowId)?.title || 'ZTerm',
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
        } else {
        win.setMinimumSize?.(56, 56);
        win.setBounds?.(orbBounds);
        win.setResizable?.(false);
        applyWindowAlwaysOnTop(win, true);
        win.show();
        updateRecord(windowId, { floatingOrb: true });
        }
        const state = emitWindowDisplayState(windowId, win, opts.displayContext);
        broadcastWindowInstances();
        return state;
      }
    }
    {
      const orbState = orbWindowStates.get(windowId);
            if ((!orbState && !existing?.floatingOrb)) return getWindowDisplayState(windowId, opts.displayContext);
      {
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
        win.setAspectRatio?.(0);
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
      }
    }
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
    for (const [winId, win] of windows.entries())     if ((!win.isDestroyed())) emitWindowDisplayState(winId, win);
  }

  function getProjectedDisplayWindowMap(): Record<number, string> {
    const map: Record<number, string> = {};
    for (const [winId, rec] of records.entries()) {
      const liveWin = windows.get(winId);
            if ((typeof rec.displayId === 'number' && liveWin && !liveWin.isDestroyed())) map[rec.displayId] = winId;
    }
    return map;
  }

  function projectDisplays(targets: MacDisplayProjectionRequest[]): MacDisplayProjectionResult[] {
    const results: MacDisplayProjectionResult[] = [];
    flowLabel2: for (const target of targets) {
      const existingByDisplay = Array.from(records.values()).find(
        (rec) => rec.displayId === target.displayId && windows.get(rec.windowId) && !windows.get(rec.windowId)!.isDestroyed(),
      );
      const preferredId = existingByDisplay?.windowId ?? target.windowId ?? `display-proj-${Math.trunc(target.displayId)}`;
      const live = windows.get(preferredId);
            if ((live && !live.isDestroyed())) {
        const liveWindow = live!;
        destroyRestorePill(preferredId);
                if ((liveWindow.isMinimized?.())) liveWindow.restore?.();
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
        continue flowLabel2;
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
if ((!match)) return false;
{
  const win = windows.get(match.windowId);
    if ((!win || win.isDestroyed())) {
    windows.delete(match.windowId);
    records.delete(match.windowId);
    persistRecords();
    return false;
  }
  win.close?.();
  return true;
}
}

  function focusLastFocusedWindow() {
    const candidates = Array.from(records.values())
      .sort((left, right) => right.lastFocusedAt - left.lastFocusedAt);
    flowLabel3: for (const record of candidates) {
      const window = windows.get(record.windowId);
            if ((!window || window.isDestroyed())) {
        windows.delete(record.windowId);
        records.delete(record.windowId);
        continue flowLabel3;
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
if ((!windows.has(windowId))) return buildWindowInstances();
windowSummaries.set(windowId, summary);
if ((summary.layoutPreset && records.has(windowId))) updateRecord(windowId, { layoutPreset: summary.layoutPreset });
broadcastWindowInstances();
return buildWindowInstances();
}

  function listWindowInstances(): MacWindowInstanceSummary[] {
    return buildWindowInstances();
  }

  function highlightWindow(windowId: string): boolean {
const win = windows.get(windowId);
if ((!win || win.isDestroyed())) return false;
if ((orbWindowStates.has(windowId) || floatingWindowStates.get(windowId)?.floatingOrb)) {
  const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId)) ?? {
    displayId: null,
    displayLabel: '当前屏幕',
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
  };
  setFloatingOrb(windowId, { orb: false, displayContext: ctx });
}
if ((collapsedWindowIds.has(windowId))) {
  const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId));
    if ((ctx)) applyWindowDisplayAction(windowId, 'expand', ctx);
}
if ((win.isMinimized?.())) win.restore?.();
lastFocusedWindowId = windowId;
win.show();
win.focus();
updateRecord(windowId, { lastFocusedAt: now() });
win.webContents.send?.('zterm:window:highlight-flash', { windowId, at: now() });
broadcastWindowInstances();
return true;
}

  function applyWindowLayoutPreset(windowId: string, layoutPreset: string): boolean {
const win = windows.get(windowId);
if ((!win || win.isDestroyed())) return false;
{
  const existingSummary = windowSummaries.get(windowId);
    if ((existingSummary)) windowSummaries.set(windowId, { ...existingSummary, layoutPreset });
  updateRecord(windowId, { layoutPreset });
  win.webContents.send?.('zterm:window:apply-layout-preset', { windowId, layoutPreset });
  broadcastWindowInstances();
  return true;
}
}

  return {
    createWindow,
    createWindowOnDisplay,
    createFloatingWindow,
    createDetachedWindow,
    getFloatingPayload,
    setFloatingAspectRatio,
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
const storedRecords = options.recordStore?.load() ?? [];
if ((storedRecords.length === 0)) return [createWindow()];
const restored = [...storedRecords]
          .sort((left, right) => {
            const leftFloat = left.floating ? 0 : 1;
            const rightFloat = right.floating ? 0 : 1;
            return leftFloat - rightFloat || (left.lastFocusedAt ?? 0) - (right.lastFocusedAt ?? 0) || left.windowId.localeCompare(right.windowId);
          })
          .map((record) => {
            const sanitized = record.floating ? record : { ...record, floatingPayload: undefined };
            return createWindowWithRecord(sanitized, { fromRestore: true });
          });
return storedRecords.every((r) => Boolean(r.floating))
          ? [...restored, createWindow()]
          : restored;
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
      for (const timer of pendingFloatEnterTimers.values()) clearTimeout(timer);
      pendingFloatEnterTimers.clear();
      for (const timer of geometryPersistTimers.values()) clearTimeout(timer);
      geometryPersistTimers.clear();
      for (const windowId of Array.from(restorePills.keys())) destroyRestorePill(windowId);
      for (const windowId of Array.from(floatingOrbWindows.keys())) destroyFloatingOrbWindow(windowId);
      for (const [windowId, win] of windows.entries()) {
        const current = records.get(windowId);
        const floatingState = floatingWindowStates.get(windowId);
        const preserveStableBounds = collapsedWindowIds.has(windowId)
          || fullScreenWindowIds.has(windowId)
          || orbWindowStates.has(windowId)
          || Boolean(floatingState?.floatingOrb);
        records.set(windowId, {
          windowId,
          title: current?.title ?? 'ZTerm',
          workspaceId: current?.workspaceId ?? `workspace:${windowId}`,
          lastFocusedAt: current?.lastFocusedAt ?? now(),
          ...(current ?? {}),
          ...(preserveStableBounds || win.isDestroyed() ? {} : { bounds: win.getBounds() }),
          collapsed: collapsedWindowIds.has(windowId),
          fullScreen: fullScreenWindowIds.has(windowId),
          floating: Boolean(floatingState),
          floatingOrb: Boolean(floatingState)
            ? (orbWindowStates.has(windowId) || Boolean(floatingState?.floatingOrb))
            : false,
          alwaysOnTop: pinnedWindowIds.has(windowId),
          ...(floatingState ? { aspectRatio: floatingState.aspectRatio, chromeHeight: floatingState.chromeHeight } : { aspectRatio: undefined, chromeHeight: undefined, floatingPayload: undefined }),
        });
      }
      preserveRecordsOnClose = true;
      persistRecords();
    },
  };
}

export function resolveDefaultRendererIndexPath(electronDirname: string) {
  return path.join(electronDirname, '../../dist/index.html');
}
