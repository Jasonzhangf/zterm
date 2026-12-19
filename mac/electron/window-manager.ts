import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions, Rectangle } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decideRow } from '@zterm/shared/fsm/table-engine';
import { createMainWindowOptions } from './window-options.js';

export type MacWindowActionName =
  | 'collapse'
  | 'expand'
  | 'toggle-collapse'
  | 'fit-display'
  | 'toggle-fullscreen'
  | 'enter-fullscreen'
  | 'exit-fullscreen';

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
  physicalWidth?: number;
  physicalHeight?: number;
  recommendedLayout?: string;
}

export interface MacRestorePillHandle {
  close(): void;
  isDestroyed(): boolean;
}

export interface MacManagedWindow {
  once(event: 'ready-to-show' | 'closed', listener: () => void): this;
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
  loadURL(url: string): Promise<unknown> | unknown;
  loadFile(filePath: string, options?: { query?: Record<string, string> }): Promise<unknown> | unknown;
  maximize(): void;
  unmaximize?(): void;
  setBounds?(bounds: Rectangle): void;
  setAlwaysOnTop?(flag: boolean, level?: 'normal' | 'floating'): void;
  setResizable?(resizable: boolean): void;
  setMinimumSize?(width: number, height: number): void;
  setFullScreen?(flag: boolean): void;
  isFullScreen?(): boolean;
  isMinimized?(): boolean;
  restore?(): void;
  setVisibleOnAllWorkspaces?(visible: boolean): void;
  close?(): void;
  show(): void;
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
  extra?: { displayId?: number; layoutPreset?: string },
) {
  const url = new URL(devServerUrl);
  url.searchParams.set('windowId', windowId);
  if (typeof extra?.displayId === 'number') {
    url.searchParams.set('displayId', String(extra.displayId));
  }
  if (extra?.layoutPreset) {
    url.searchParams.set('layout', extra.layoutPreset);
  }
  return url.toString();
}

export function buildMacRendererLoadTarget(options: {
  devServerUrl: string | null;
  rendererIndexPath: string;
  windowId: string;
  displayId?: number;
  layoutPreset?: string;
}): MacRendererLoadTarget {
  if (options.devServerUrl) {
    return {
      kind: 'url',
      url: appendWindowIdToRendererUrl(options.devServerUrl, options.windowId, {
        displayId: options.displayId,
        layoutPreset: options.layoutPreset,
      }),
    };
  }
  if (typeof options.displayId === 'number' || options.layoutPreset) {
    return {
      kind: 'file',
      filePath: options.rendererIndexPath,
      query: {
        windowId: options.windowId,
        ...(typeof options.displayId === 'number' ? { displayId: String(options.displayId) } : {}),
        ...(options.layoutPreset ? { layout: options.layoutPreset } : {}),
      },
    };
  }
  return {
    kind: 'file',
    filePath: options.rendererIndexPath,
    query: { windowId: options.windowId },
  };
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
    if (!actions.onShortcut && entry.spec.localAction) {
      return { role: entry.spec.localAction };
    }
    return {
      label: entry.label,
      accelerator: entry.accelerator,
      click: () => actions.onShortcut?.(entry.spec),
    };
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
      if (!fs.existsSync(filePath)) {
        return [];
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as MacWindowRecord[];
      if (!Array.isArray(parsed)) {
        throw new Error('Invalid Mac window records: expected array');
      }
      return parsed.map((record) => ({
        ...record,
        bounds: record.bounds ? { ...record.bounds } : undefined,
      }));
    },
    save(records: MacWindowRecord[]) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(records, null, 2));
    },
  };
}

// @table:decisions object=MacDisplayProjection module=window_manager
const MAIN_WINDOW_ACTION_TRANSITIONS = Object.freeze([
  { action: 'collapse' as const, collapsed: null as boolean | null, nextCollapsed: true, nextFullScreen: false, fitToDisplay: false },
  { action: 'expand' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, fitToDisplay: true },
  { action: 'fit-display' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, fitToDisplay: true },
  { action: 'enter-fullscreen' as const, collapsed: true, nextCollapsed: false, nextFullScreen: true, fitToDisplay: true },
  { action: 'enter-fullscreen' as const, collapsed: false, nextCollapsed: false, nextFullScreen: true, fitToDisplay: false },
  { action: 'exit-fullscreen' as const, collapsed: null as boolean | null, nextCollapsed: false, nextFullScreen: false, fitToDisplay: true },
]);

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
  const restorePills = new Map<string, MacRestorePillHandle>();
  let preserveRecordsOnClose = false;
  let lastFocusedWindowId: string | null = null;

  function buildWindowInstances(): MacWindowInstanceSummary[] {
    const list: MacWindowInstanceSummary[] = [];
    for (const [winId, win] of windows.entries()) {
      if (win.isDestroyed()) continue;
      const rec = records.get(winId);
      const ctx = options.resolveDisplayContextForWindow?.(win, rec);
      const summary = windowSummaries.get(winId);
      const displayId = ctx?.displayId ?? rec?.displayId ?? null;
      const displayLabel = ctx?.displayLabel || '当前屏幕';
      const baseTitle = summary?.activeAppTabTitle?.trim() || rec?.title || 'ZTerm';
      list.push({
        windowId: winId,
        title: baseTitle,
        displayId,
        displayLabel,
        layoutPreset: summary?.layoutPreset ?? rec?.layoutPreset,
        collapsed: collapsedWindowIds.has(winId),
        fullScreen: isWindowFullScreen(winId, win),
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
      if (!win.isDestroyed()) {
        win.webContents.send?.('zterm:window:instances-changed', instances);
      }
    }
  }

  function destroyRestorePill(windowId: string) {
    const pill = restorePills.get(windowId);
    if (!pill) return;
    restorePills.delete(windowId);
    if (!pill.isDestroyed()) {
      pill.close();
    }
  }

  function isWindowFullScreen(windowId: string, win?: MacManagedWindow): boolean {
    if (win && typeof win.isFullScreen === 'function') {
      return Boolean(win.isFullScreen()) || fullScreenWindowIds.has(windowId);
    }
    return fullScreenWindowIds.has(windowId);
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
    return {
      windowId,
      displayId: displayMeta.displayId,
      displayLabel: displayMeta.displayLabel,
      collapsed: collapsedWindowIds.has(windowId),
      fullScreen: isWindowFullScreen(windowId, win),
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
    if (!win.isDestroyed()) {
      win.webContents.send?.('zterm:window:display-state', state);
    }
    return state;
  }

  function getWindowIdForWebContents(webContents: unknown): string | null {
    for (const [windowId, win] of windows.entries()) {
      if (!win.isDestroyed() && win.webContents === webContents) {
        return windowId;
      }
    }
    return null;
  }

  function applyWindowDisplayAction(
    windowId: string,
    action: MacWindowActionName,
    displayContext: MacWindowDisplayContext,
  ): MacWindowDisplayState | null {
    const win = windows.get(windowId);
    if (!win || win.isDestroyed()) {
      return null;
    }
    const currentlyCollapsed = collapsedWindowIds.has(windowId);
    const currentlyFullScreen = isWindowFullScreen(windowId, win);
    const canonicalAction =
      action === 'toggle-collapse'
        ? (currentlyCollapsed ? 'expand' : 'collapse')
        : action === 'toggle-fullscreen'
          ? (currentlyFullScreen ? 'exit-fullscreen' : 'enter-fullscreen')
          : action;
    const plan = decideRow(
      MAIN_WINDOW_ACTION_TRANSITIONS,
      (row) => row.action === canonicalAction && (row.collapsed === null || row.collapsed === currentlyCollapsed),
    );

    if (plan.nextCollapsed) {
      destroyRestorePill(windowId);
      if (currentlyFullScreen) {
        fullScreenWindowIds.delete(windowId);
        win.setFullScreen?.(false);
      }
      if (win.isMinimized?.()) {
        win.restore?.();
      }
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
    }

    if (plan.fitToDisplay) {
      destroyRestorePill(windowId);
      if (win.isMinimized?.()) {
        win.restore?.();
      }
      if (currentlyFullScreen && !plan.nextFullScreen) {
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
        ...(typeof displayContext.displayId === 'number' ? { displayId: displayContext.displayId } : {}),
        lastFocusedAt: now(),
      });
    }

    if (plan.nextFullScreen && !currentlyFullScreen) {
      destroyRestorePill(windowId);
      if (win.isMinimized?.()) {
        win.restore?.();
      }
      collapsedWindowIds.delete(windowId);
      win.setAlwaysOnTop?.(false, 'normal');
      win.setResizable?.(true);
      win.setMinimumSize?.(640, 420);
      fullScreenWindowIds.add(windowId);
      win.setFullScreen?.(true);
      win.show();
      win.focus();
    } else if (!plan.nextFullScreen && currentlyFullScreen) {
      fullScreenWindowIds.delete(windowId);
      win.setFullScreen?.(false);
    }

    const nextState = emitWindowDisplayState(windowId, win, displayContext);
    broadcastWindowInstances();
    return nextState;
  }

  function persistRecords() {
    options.recordStore?.save(Array.from(records.values()));
  }

  function updateRecord(windowId: string, updates: Partial<MacWindowRecord>) {
    const current = records.get(windowId);
    if (!current) {
      return;
    }
    records.set(windowId, {
      ...current,
      ...updates,
    });
    persistRecords();
  }

  function loadRenderer(
    window: MacManagedWindow,
    windowId: string,
    extra?: { displayId?: number; layoutPreset?: string },
  ) {
    const target = buildMacRendererLoadTarget({
      devServerUrl: options.getDevServerUrl(),
      rendererIndexPath: options.rendererIndexPath,
      windowId,
      displayId: extra?.displayId,
      layoutPreset: extra?.layoutPreset,
    });
    if (target.kind === 'url') {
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

  function createWindowWithRecord(restoredRecord?: MacWindowRecord) {
    const windowId = restoredRecord?.windowId || createWindowId();
    const explicitBounds = restoredRecord?.bounds;
    const window = options.createBrowserWindow({
      ...createMainWindowOptions(),
      ...(explicitBounds ? {
        x: explicitBounds.x,
        y: explicitBounds.y,
        width: explicitBounds.width,
        height: explicitBounds.height,
      } : {}),
      webPreferences: {
        preload: options.preloadPath,
        webviewTag: true,
      },
    });
    windows.set(windowId, window);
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
      if (explicitBounds && window.setBounds) {
        window.setBounds(explicitBounds);
      } else {
        window.maximize();
      }
      window.show();
      window.focus();
      updateRecord(windowId, {
        bounds: window.getBounds(),
        lastFocusedAt: now(),
      });
    });
    window.on('focus', () => {
      lastFocusedWindowId = windowId;
      if (collapsedWindowIds.has(windowId)) {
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
    window.on('minimize', () => {
      if (collapsedWindowIds.has(windowId) || !options.createRestorePillWindow) {
        return;
      }
      destroyRestorePill(windowId);
      const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
      if (!ctx) return;
      const pill = options.createRestorePillWindow({
        windowId,
        displayLabel: ctx.displayLabel,
        bounds: computeCollapsedPillRect(ctx.workArea),
        onRestore: () => {
          const latestCtx = options.resolveDisplayContextForWindow?.(window, records.get(windowId)) ?? ctx;
          applyWindowDisplayAction(windowId, 'fit-display', latestCtx);
        },
      });
      restorePills.set(windowId, pill);
    });
    window.on('restore', () => {
      destroyRestorePill(windowId);
      emitWindowDisplayState(windowId, window);
    });
    window.on('enter-full-screen', () => {
      destroyRestorePill(windowId);
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.add(windowId);
      emitWindowDisplayState(windowId, window);
    });
    window.on('leave-full-screen', () => {
      fullScreenWindowIds.delete(windowId);
      emitWindowDisplayState(windowId, window);
    });
    const syncMovedDisplayContext = () => {
      if (window.isDestroyed() || collapsedWindowIds.has(windowId)) {
        return;
      }
      const nextBounds = window.getBounds();
      const ctx = options.resolveDisplayContextForWindow?.(window, records.get(windowId));
      updateRecord(windowId, {
        bounds: nextBounds,
        ...(typeof ctx?.displayId === 'number' ? { displayId: ctx.displayId } : {}),
      });
      if (ctx) {
        emitWindowDisplayState(windowId, window, ctx);
        broadcastWindowInstances();
      }
    };
    window.on('moved', syncMovedDisplayContext);
    window.on('resize', syncMovedDisplayContext);
    window.on('closed', () => {
      destroyRestorePill(windowId);
      collapsedWindowIds.delete(windowId);
      fullScreenWindowIds.delete(windowId);
      windowSummaries.delete(windowId);
      windows.delete(windowId);
      if (lastFocusedWindowId === windowId) {
        lastFocusedWindowId = null;
      }
      if (!preserveRecordsOnClose) {
        records.delete(windowId);
        persistRecords();
      }
      broadcastWindowInstances();
    });

    wireDiagnostics(window);
    loadRenderer(window, windowId, {
      displayId: restoredRecord?.displayId,
      layoutPreset: restoredRecord?.layoutPreset,
    });
    broadcastWindowInstances();
    return { windowId, window };
  }

  function createWindow() {
    return createWindowWithRecord();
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
      if (!win.isDestroyed()) {
        emitWindowDisplayState(winId, win);
      }
    }
  }

  function getProjectedDisplayWindowMap(): Record<number, string> {
    const map: Record<number, string> = {};
    for (const [winId, rec] of records.entries()) {
      const liveWin = windows.get(winId);
      if (typeof rec.displayId === 'number' && liveWin && !liveWin.isDestroyed()) {
        map[rec.displayId] = winId;
      }
    }
    return map;
  }

  function projectDisplays(targets: MacDisplayProjectionRequest[]): MacDisplayProjectionResult[] {
    const results: MacDisplayProjectionResult[] = [];
    for (const target of targets) {
      const existingByDisplay = Array.from(records.values()).find(
        (rec) => rec.displayId === target.displayId && windows.get(rec.windowId) && !windows.get(rec.windowId)!.isDestroyed(),
      );
      const preferredId = existingByDisplay?.windowId ?? target.windowId ?? `display-proj-${Math.trunc(target.displayId)}`;
      const live = windows.get(preferredId);
      if (live && !live.isDestroyed()) {
        destroyRestorePill(preferredId);
        if (live.isMinimized?.()) {
          live.restore?.();
        }
        collapsedWindowIds.delete(preferredId);
        live.setAlwaysOnTop?.(false, 'normal');
        live.setResizable?.(true);
        live.setMinimumSize?.(640, 420);
        live.unmaximize?.();
        live.setBounds?.(target.bounds);
        live.show();
        live.focus();
        updateRecord(preferredId, {
          title: target.title || records.get(preferredId)?.title || 'ZTerm',
          bounds: target.bounds,
          displayId: target.displayId,
          layoutPreset: target.layoutPreset,
          lastFocusedAt: now(),
        });
        emitWindowDisplayState(preferredId, live, {
          displayId: target.displayId,
          displayLabel: target.title?.replace(/^ZTerm\s*·\s*/, '') || '当前屏幕',
        });
        results.push({ windowId: preferredId, displayId: target.displayId, reused: true });
        continue;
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
    if (!match) return false;
    const win = windows.get(match.windowId);
    if (!win || win.isDestroyed()) {
      windows.delete(match.windowId);
      records.delete(match.windowId);
      persistRecords();
      return false;
    }
    win.close?.();
    return true;
  }

  function focusLastFocusedWindow() {
    const candidates = Array.from(records.values())
      .sort((left, right) => right.lastFocusedAt - left.lastFocusedAt);
    for (const record of candidates) {
      const window = windows.get(record.windowId);
      if (!window || window.isDestroyed()) {
        windows.delete(record.windowId);
        records.delete(record.windowId);
        continue;
      }
      window.focus();
      updateRecord(record.windowId, {
        bounds: window.getBounds(),
        lastFocusedAt: now(),
      });
      return { windowId: record.windowId, window };
    }
    return null;
  }

  function reportWindowSummary(
    windowId: string,
    summary: { panes: MacWindowPaneSummary[]; layoutPreset?: string; activeAppTabTitle?: string },
  ): MacWindowInstanceSummary[] {
    if (!windows.has(windowId)) {
      return buildWindowInstances();
    }
    windowSummaries.set(windowId, summary);
    if (summary.layoutPreset && records.has(windowId)) {
      updateRecord(windowId, { layoutPreset: summary.layoutPreset });
    }
    broadcastWindowInstances();
    return buildWindowInstances();
  }

  function listWindowInstances(): MacWindowInstanceSummary[] {
    return buildWindowInstances();
  }

  function highlightWindow(windowId: string): boolean {
    const win = windows.get(windowId);
    if (!win || win.isDestroyed()) {
      return false;
    }
    if (collapsedWindowIds.has(windowId)) {
      const ctx = options.resolveDisplayContextForWindow?.(win, records.get(windowId));
      if (ctx) {
        applyWindowDisplayAction(windowId, 'expand', ctx);
      }
    }
    if (win.isMinimized?.()) {
      win.restore?.();
    }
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
    if (!win || win.isDestroyed()) {
      return false;
    }
    const existingSummary = windowSummaries.get(windowId);
    if (existingSummary) {
      windowSummaries.set(windowId, { ...existingSummary, layoutPreset });
    }
    updateRecord(windowId, { layoutPreset });
    win.webContents.send?.('zterm:window:apply-layout-preset', { windowId, layoutPreset });
    broadcastWindowInstances();
    return true;
  }

  return {
    createWindow,
    createWindowOnDisplay,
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
      if (storedRecords.length === 0) {
        return [createWindow()];
      }
      return storedRecords.map((record) => createWindowWithRecord(record));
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
      for (const windowId of Array.from(restorePills.keys())) {
        destroyRestorePill(windowId);
      }
      preserveRecordsOnClose = true;
      persistRecords();
    },
  };
}

export function resolveDefaultRendererIndexPath(electronDirname: string) {
  return path.join(electronDirname, '../../dist/index.html');
}
