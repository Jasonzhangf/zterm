// @vitest-environment jsdom
/**
 * mac-4.0.c 红测：MacAppShell layout 组合 (header + PaneWorkbench)
 *
 * 验证：
 * - MacAppShell 渲染 header + PaneWorkbench
 * - 单 pane mode → [data-testid="pane-stage-single"]
 * - split mode → [data-testid="pane-stage-split"]
 * - 顶栏 Split 按钮在 pane 数 >= 4 时禁用
 * - 顶栏 + Tab 按钮触发 setWorkbench appendEmptyTab
 * - active pane state 在 split mode 下从 workbench.workspace.activePaneId 读取
 *
 * mac-2 接入 shared 后会转绿。
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacAppShell, sanitizeRestoredAppTabs } from './MacAppShell';
import { restoreMacSessionTwoLayer } from './workspace/mac-session-layout-persistence';
import { createRemoteStreamTab, openConnectionInWorkbench, splitActivePaneRight, splitPaneInDirection, createInitialWorkbenchState, type MacWorkbenchState } from './workbench';
import { buildBridgeServerPresetIdentityId } from '@zterm/shared';
import {
  LEGACY_SHELL_WORKSPACE_STORAGE_KEY,
  MAC_WORKSPACE_STORAGE_PREFIX,
} from './workspace/workspace-store';
import { writeMacRelayAccount } from './server-directory/MacRelayAccount';

const ensureRuntimeMock = vi.fn();
const setActiveRuntimeKeyMock = vi.fn();
const releaseRuntimeMock = vi.fn();
const disposeRegistryMock = vi.fn();
const { fetchLiveSnapshotMock, fetchSharedGroupMock } = vi.hoisted(() => ({
  fetchLiveSnapshotMock: vi.fn(),
  fetchSharedGroupMock: vi.fn(async () => ({
    status: 'none' as const,
    subscriberCount: 0,
    members: [],
    checkedAt: 0,
  })),
}));

vi.mock('./runtime/MacRuntimeRegistry', () => ({
  createMacRuntimeRegistry: () => ({
    ensureRuntime: ensureRuntimeMock,
    getRuntime: vi.fn(() => null),
    getRuntimeState: vi.fn(() => ({
      connection: { status: 'idle', error: '', connectedSessionId: '', title: '', activeTarget: null } as any,
      buffer: { canonicalBuffer: {} as any, renderBuffer: { lines: [], cols: 80, rows: 24 } as any },
      render: { lines: [], cols: 80, rows: 24 } as any,
      schedule: { jobs: [], loading: false } as any,
      head: null,
    })),
    subscribeRuntime: vi.fn(() => () => {}),
    getActiveRuntimeKey: vi.fn(() => null),
    subscribeActiveRuntimeKey: vi.fn(() => () => {}),
    setActiveRuntimeKey: setActiveRuntimeKeyMock,
    reconnectRuntime: vi.fn(() => true),
    disconnectRuntime: vi.fn(() => true),
    sendInput: vi.fn(() => true),
    updateViewport: vi.fn(() => true),
    resizeTerminal: vi.fn(() => true),
    disposeRuntime: vi.fn(),
    releaseRuntime: releaseRuntimeMock,
    dispose: disposeRegistryMock,
  }),
  useMacRuntimeState: () => ({
    connection: { status: 'idle', error: '', connectedSessionId: '', title: '', activeTarget: null } as any,
    buffer: { canonicalBuffer: {} as any, renderBuffer: { lines: [], cols: 80, rows: 24 } as any },
    render: { lines: [], cols: 80, rows: 24 } as any,
    schedule: { jobs: [], loading: false } as any,
    head: null,
  }),
}));
vi.mock('./server-directory/MacServerDirectory', async () => {
  const actual = await vi.importActual<typeof import('./server-directory/MacServerDirectory')>('./server-directory/MacServerDirectory');
  return {
    ...actual,
    fetchMacServerDirectoryLiveSessionSnapshot: fetchLiveSnapshotMock,
  };
});
vi.mock('@zterm/shared', async () => {
  const actual = await vi.importActual<typeof import('@zterm/shared')>('@zterm/shared');
  return {
    ...actual,
    fetchHostRemoteWindowSharedGroup: fetchSharedGroupMock,
  };
});
import type { EditableHost, Host, BridgeSettings } from '@zterm/shared';

vi.mock('./MacPaneWorkbench', () => ({
  MacPaneWorkbench: ({
    workbench,
    splitVisible,
    platform,
    runtimeRegistry,
    hosts,
    onBindPaneHost,
    onFloatPane,
    onOrbPane,
    floatingSwitcherOpen,
    onPaneContentAspectChange,
  }: {
    workbench: MacWorkbenchState;
    splitVisible: boolean;
    platform: string;
    runtimeRegistry: unknown;
    hosts?: Host[];
    onBindPaneHost?: (paneId: string, host: Host, mode: 'stream:fullscreen' | 'stream:standalone' | 'tui') => boolean | void;
    onFloatPane?: (paneId: string, info: {
      tab: unknown;
      aspectRatio: number;
      contentWidth: number;
      contentHeight: number;
      orientation: 'portrait' | 'landscape' | 'square';
    }) => void;
    onOrbPane?: (paneId: string, info: {
      tab: unknown;
      aspectRatio: number;
      contentWidth: number;
      contentHeight: number;
      orientation: 'portrait' | 'landscape' | 'square';
    }) => void;
    floatingSwitcherOpen?: boolean;
    onToggleFloatingSwitcherMenu?: (open: boolean) => void;
    onPaneContentAspectChange?: (paneId: string, info: {
      aspectRatio: number;
      contentWidth: number;
      contentHeight: number;
      orientation: 'portrait' | 'landscape' | 'square';
      label: string;
    }) => void;
  }) => {
    const frames = workbench.workspace.panes.map((p, i) => (
      <div
        key={p.id}
        data-testid="pane-stage-frame"
        data-pane-id={p.id}
        data-pane-active={p.id === workbench.workspace.activePaneId ? 'true' : 'false'}
        data-pane-index={i}
      >
        {floatingSwitcherOpen && p.id === workbench.workspace.activePaneId ? (
          <div data-testid={`mac-pane-target-menu-${p.id}`} role="menu" />
        ) : null}
        {onPaneContentAspectChange ? (
          <button
            type="button"
            data-testid={`mac-test-aspect-change-${p.id}`}
            onClick={() => onPaneContentAspectChange(p.id, {
              aspectRatio: 16 / 9,
              contentWidth: 1920,
              contentHeight: 1080,
              orientation: 'landscape',
              label: '16:9',
            })}
          />
        ) : null}
        {onFloatPane ? (
          <button
            type="button"
            data-testid={`mac-pane-float-${p.id}`}
            onClick={() => onFloatPane(p.id, {
              tab: p.tabs[0],
              aspectRatio: 420 / 600,
              contentWidth: 420,
              contentHeight: 600,
              orientation: 'portrait',
            })}
          />
        ) : null}
        {onOrbPane ? (
          <button
            type="button"
            data-testid={`mac-pane-orb-${p.id}`}
            onClick={() => onOrbPane(p.id, {
              tab: p.tabs[0],
              aspectRatio: 420 / 600,
              contentWidth: 420,
              contentHeight: 600,
              orientation: 'portrait',
            })}
          />
        ) : null}
      </div>
    ));
    const firstHost = hosts?.[0];
    return (
      <main
        data-testid={splitVisible ? 'pane-stage-split' : 'pane-stage-single'}
        data-platform={platform}
        data-has-runtime-registry={runtimeRegistry ? 'true' : 'false'}
      >
        {frames}
        {firstHost && onBindPaneHost ? (
          <>
            <button
              type="button"
              data-testid={`mock-bind-fullscreen-${firstHost.id}`}
              onClick={() => onBindPaneHost(workbench.workspace.activePaneId, firstHost, 'stream:fullscreen')}
            />
            <button
              type="button"
              data-testid={`mock-bind-standalone-${firstHost.id}`}
              onClick={() => onBindPaneHost(workbench.workspace.activePaneId, firstHost, 'stream:standalone')}
            />
          </>
        ) : null}
      </main>
    );
  },
}));

const { connectionLauncherSessionFetcherMock } = vi.hoisted(() => ({
  connectionLauncherSessionFetcherMock: vi.fn(),
}));

vi.mock('../components/ConnectionLauncher', async () => {
  const actual = await vi.importActual<typeof import('../components/ConnectionLauncher')>('../components/ConnectionLauncher');
  return {
    ...actual,
    ConnectionLauncher: (props: any) => (
      <actual.ConnectionLauncher
        {...props}
        sessionFetcher={connectionLauncherSessionFetcherMock}
      />
    ),
  };
});

function makeHost(id: string, name: string): Host {
  return {
    id,
    name,
    bridgeHost: '100.64.0.10',
    bridgePort: 3333,
    sessionName: name,
    authType: 'password',
    hostPlatform: 'darwin',
    tags: ['online'],
    pinned: false,
  };
}

function makeBridgeSettings(): BridgeSettings {
  const serverId = buildBridgeServerPresetIdentityId('100.64.0.10', 3333);
  return {
    defaultServerId: serverId,
    servers: [
      {
        id: serverId,
        name: 'Remote daemon',
        targetHost: '100.64.0.10',
        targetPort: 3333,
        authToken: 'token-a',
      },
    ],
    targetHost: '100.64.0.10',
    targetPort: 3333,
    targetAuthToken: 'token-a',
    terminalThemeId: 'default',
    widthMode: 'adaptive-phone',
  } as any;
}

function makeTarget(name: string): EditableHost {
  return {
    name,
    bridgeHost: '100.64.0.10',
    bridgePort: 3333,
    sessionName: name,
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

beforeEach(() => {
  (window as any).ztermMac = {
    windowManager: {
      createWindow: vi.fn().mockResolvedValue({ ok: true, windowId: 'window-new' }),
    },
    localTmux: {
      listSessions: vi.fn().mockResolvedValue([]),
    },
  };
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete (window as any).ztermMac;
  delete (window as any).__ztermAlphaSmoke;
  ensureRuntimeMock.mockClear();
  setActiveRuntimeKeyMock.mockClear();
  releaseRuntimeMock.mockClear();
  disposeRegistryMock.mockClear();
  fetchLiveSnapshotMock.mockReset();
  connectionLauncherSessionFetcherMock.mockReset();
});

function renderShell(initialState: MacWorkbenchState) {
  const setWorkbench = vi.fn();
  return {
    setWorkbench,
    ...render(
      // @ts-expect-error partial props
      <MacAppShell
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={initialState}
        __workbenchSetter={setWorkbench}
      />,
    ),
  };
}

describe('MacAppShell layout (red baseline)', () => {
  it('renders header + single-pane stage when only one pane', () => {
    const { container } = renderShell(createInitialWorkbenchState());
    expect(container.querySelector('.mac-shell-header')).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-server-directory"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pane-stage-single"]')).toBeTruthy();
    expect(container.querySelector('[data-has-runtime-registry="true"]')).toBeTruthy();
  });

  it('renders split stage after splitActivePaneRight', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    const { container } = renderShell(state);
    expect(container.querySelector('[data-testid="pane-stage-split"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]').length).toBe(2);
  });

  it('Split 按钮在 4+ panes 时仍保持启用，且恢复布局保留每格目标', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    // 此时 panes=4，允许继续多次分屏
    const { container } = renderShell(state);
    const splitBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent && b.textContent.includes('Split'),
    ) as HTMLButtonElement | undefined;
    expect(splitBtn).toBeTruthy();
    expect(splitBtn!.disabled).toBe(false);

    const sanitized = sanitizeRestoredAppTabs([
      {
        id: 'app-1',
        title: 'Studio',
        workspace: {
          activePaneId: 'p1',
          panes: [
            {
              id: 'p1',
              size: 1,
              activeTabId: 't1',
              tabs: [{
                id: 't1',
                kind: 'remote-stream',
                title: 'Cell 1',
                remoteStreamTargetId: 'win-1',
                remoteStreamIsolation: 'standalone',
                remoteStreamSelectedTargetIds: ['win-1'],
                remoteStreamSourceKey: 'missing-primary',
                remoteStreamMode: 'fullscreen-app',
                remoteStreamSlot: {
                  targetId: 'win-1',
                  pid: 1,
                  windowId: 10,
                  nx: 0,
                  ny: 0,
                  nw: 0.5,
                  nh: 1,
                  origWidth: 800,
                  origHeight: 600,
                  title: 'Cell 1',
                },
              }],
            },
          ],
        },
      },
    ]);
    const restoredTab = sanitized[0]!.workspace.panes[0]!.tabs[0]!;
    expect(restoredTab.remoteStreamTargetId).toBe('win-1');
    expect(restoredTab.remoteStreamIsolation).toBe('standalone');
    expect(restoredTab.remoteStreamSelectedTargetIds).toEqual(['win-1']);
    expect(restoredTab.remoteStreamSlot).toBeUndefined();
    expect(restoredTab.remoteStreamSourceKey).toBeUndefined();
    expect(restoredTab.remoteStreamMode).toBe('fullscreen-app');
  });

  it('Split 按钮在 <4 panes 时启用', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    // 此时 panes=2
    const { container } = renderShell(state);
    const splitBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent && b.textContent.includes('Split'),
    ) as HTMLButtonElement | undefined;
    expect(splitBtn).toBeTruthy();
    expect(splitBtn!.disabled).toBe(false);
  });

  it('active pane data-pane-active=true 在 pane-stage-frame 级别唯一', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    state = openConnectionInWorkbench(state, makeTarget('b'));
    const { container } = renderShell(state);
    const active = container.querySelectorAll('[data-testid="pane-stage-frame"][data-pane-active="true"]');
    expect(active.length).toBe(1);
  });

  it('prepares restored hidden runtime targets but only eager-connects the active tab', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    renderShell(state);

    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:100.64.0.10:3333:a',
    }), { connect: false });
    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:100.64.0.10:3333:b',
    }), { connect: true });
    expect(setActiveRuntimeKeyMock).toHaveBeenCalledWith('remote:100.64.0.10:3333:b');
  });

  it('records alpha smoke active-only runtime decisions only when diagnostics are enabled', () => {
    (window as any).__ztermAlphaSmoke = { runtimeEnsureCalls: [] };
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    renderShell(state);

    expect((window as any).__ztermAlphaSmoke.runtimeEnsureCalls).toEqual([
      expect.objectContaining({
        runtimeKey: 'remote:100.64.0.10:3333:a',
        sessionName: 'a',
        connect: false,
      }),
      expect.objectContaining({
        runtimeKey: 'remote:100.64.0.10:3333:b',
        sessionName: 'b',
        connect: true,
      }),
    ]);
  });

  it('renders server directory saved sessions without opening tabs during projection', () => {
    const setBridgeSettings = vi.fn();
    const addHost = vi.fn();
    const { container } = render(
      <MacAppShell
        hosts={[makeHost('h1', 'host-a'), makeHost('h2', 'host-b')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={setBridgeSettings as any}
        addHost={addHost as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    expect(container.querySelector('[data-testid="mac-server-directory"]')?.textContent).toContain('host-a');
    expect(container.querySelector('[data-testid="mac-server-directory"]')?.textContent).toContain('host-b');
    expect(ensureRuntimeMock).not.toHaveBeenCalled();
    expect(addHost).not.toHaveBeenCalled();
    expect(setBridgeSettings).not.toHaveBeenCalled();
  });

  it('opens a server directory session only after explicit click', () => {
    const { container } = render(
      <MacAppShell
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    const sessionButton = Array.from(container.querySelectorAll('.mac-server-session-button')).find((button) =>
      button.textContent?.includes('host-a'),
    ) as HTMLButtonElement | undefined;
    expect(sessionButton).toBeTruthy();
    fireEvent.click(sessionButton!);
    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:h1:host-a',
    }), { connect: true });
  });

  it('persists workbench identity by renderer windowId without writing legacy shell storage', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    render(
      <MacAppShell
        windowId="window-a"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={state}
      />,
    );

    expect(window.localStorage.getItem(`${MAC_WORKSPACE_STORAGE_PREFIX}window-a`)).toBeNull();
    cleanup();

    render(
      <MacAppShell
        windowId="window-a"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );
    fireEvent.click(document.querySelector('[data-testid="mac-app-tab-add"]')!);

    const stored = JSON.parse(window.localStorage.getItem(`${MAC_WORKSPACE_STORAGE_PREFIX}window-a`) || '{}');
    expect(stored.windowId).toBe('window-a');
    expect(document.querySelectorAll('[data-testid^="mac-app-tab-"]').length).toBeGreaterThanOrEqual(3); // 2 app tabs + add button
    expect(stored.panes[0].tabs.every((tab: { runtimeState?: unknown }) => tab.runtimeState === undefined)).toBe(true);
    expect(window.localStorage.getItem(LEGACY_SHELL_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it('restores all app tabs including fullscreen display and multi-app group across random windowId restarts', () => {
    const host = makeHost('h-studio', 'Studio');
    window.localStorage.setItem(
      'zterm:mac-app-tabs-layout:v1:last-session',
      JSON.stringify({
        activeAppTabId: 'app-tab-fullscreen',
        appTabs: [
          {
            id: 'app-tab-group',
            title: 'Studio · Group',
            workspace: {
              activePaneId: 'pane-g',
              panes: [{
                id: 'pane-g',
                size: 1,
                activeTabId: 'tab-g',
                tabs: [{
                  id: 'tab-g',
                  kind: 'remote-stream',
                  title: 'Studio · Group',
                  persistedHostId: host.id,
                  remoteStreamSourceKind: 'group',
                  remoteStreamIsolation: 'merged',
                  remoteStreamSelectedTargetIds: ['app-window:10:101', 'app-window:20:202'],
                }],
              }],
            },
          },
          {
            id: 'app-tab-fullscreen',
            title: 'Studio · 全屏',
            workspace: {
              activePaneId: 'pane-f',
              panes: [{
                id: 'pane-f',
                size: 1,
                activeTabId: 'tab-f',
                tabs: [{
                  id: 'tab-f',
                  kind: 'remote-stream',
                  title: 'Studio · 全屏',
                  persistedHostId: host.id,
                  remoteStreamTargetId: 'app-window:0:display:1',
                }],
              }],
            },
          },
        ],
      }),
    );

    render(
      <MacAppShell
        windowId="window-brand-new-uuid"
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    const saved = JSON.parse(window.localStorage.getItem('zterm:mac-app-tabs-layout:v1:window-brand-new-uuid') || '{}');
    expect(saved.version).toBe(2);
    expect(saved.layout.appTabs).toHaveLength(2);
    expect(saved.layout.activeAppTabId).toBe('app-tab-fullscreen');
    const restored = restoreMacSessionTwoLayer(saved)!;
    expect(restored.appTabs).toHaveLength(2);
    expect(restored.activeAppTabId).toBe('app-tab-fullscreen');
    const restoredGroup = restored.appTabs.find((t: any) => t.id === 'app-tab-group')!.workspace.panes[0]!.tabs[0]!;
    const restoredFullscreen = restored.appTabs.find((t: any) => t.id === 'app-tab-fullscreen')!.workspace.panes[0]!.tabs[0]!;
    expect(restoredGroup.remoteStreamSourceKind).toBe('group');
    expect(restoredFullscreen.remoteStreamSourceKind).toBe('fullscreen');
    expect(restoredFullscreen.remoteStreamMode).toBe('desktop');
    expect(restoredFullscreen.remoteStreamIsolation).toBe('standalone');
  });

  it('restores a shared workspace into the current app tab while retaining the other app tab', async () => {
    renderShell(createInitialWorkbenchState());
    fireEvent.click(screen.getByTestId('mac-settings-button'));
    fireEvent.click(screen.getByRole('button', { name: '保存当前标签页为共享工作台' }));
    expect(screen.getByRole('status').textContent).toContain('已保存');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByTestId('mac-app-tab-add'));
    const otherTabs = document.querySelectorAll('[data-testid^="mac-app-tab-"]').length;
    expect(otherTabs).toBeGreaterThanOrEqual(3);
    fireEvent.click(screen.getByTestId('mac-settings-button'));
    fireEvent.click(screen.getByRole('button', { name: '恢复共享工作台到当前标签页' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('已恢复'));
    expect(document.querySelectorAll('[data-testid^="mac-app-tab-"]').length).toBe(otherTabs);
  });

  it('routes New Window button through the Mac window owner IPC bridge', () => {
    const { container } = renderShell(createInitialWorkbenchState());
    fireEvent.click(container.querySelector('[data-testid="mac-settings-button"]')!);
    const settingsMenu = container.querySelector('[data-testid="mac-settings-menu"]')!;
    const newWindowButton = Array.from(settingsMenu.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('新建窗口'),
    ) as HTMLButtonElement | undefined;

    expect(newWindowButton).toBeTruthy();
    fireEvent.click(newWindowButton!);

    expect((window as any).ztermMac.windowManager.createWindow).toHaveBeenCalledTimes(1);
  });

  it('opens the local file browser only from an explicit shell command without touching runtime connect', () => {
    const { container } = renderShell(createInitialWorkbenchState());
    const filesButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.getAttribute('data-testid') === 'mac-files-button',
    ) as HTMLButtonElement | undefined;

    expect(filesButton).toBeTruthy();
    fireEvent.click(filesButton!);

    expect(container.querySelector('[data-testid="mac-file-browser-panel"]')).toBeTruthy();
    expect(ensureRuntimeMock).not.toHaveBeenCalled();
  });

  it('refreshes one server directory group into live session projection without opening workspace tabs', async () => {
    const serverId = buildBridgeServerPresetIdentityId('100.64.0.10', 3333);
    fetchLiveSnapshotMock.mockResolvedValue({
      serverId,
      sessionNames: ['remote-live-a', 'remote-live-b'],
    });
    const addHost = vi.fn();
    const setBridgeSettings = vi.fn();
    const { container, findByText } = render(
      <MacAppShell
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={setBridgeSettings as any}
        addHost={addHost as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    const refreshButton = container.querySelector(`[data-testid="mac-server-refresh-${serverId}"]`) as HTMLButtonElement | null;
    expect(refreshButton).toBeTruthy();
    fireEvent.click(refreshButton!);

    expect(await findByText('remote-live-a')).toBeTruthy();
    expect(container.querySelector('[data-session-name="remote-live-b"]')).toBeTruthy();
    expect(fetchLiveSnapshotMock).toHaveBeenCalledTimes(1);
    expect(addHost).not.toHaveBeenCalled();
    expect(setBridgeSettings).not.toHaveBeenCalled();
    expect(ensureRuntimeMock).not.toHaveBeenCalled();
  });

  it('opens a live server rail session only after refresh plus explicit click', async () => {
    const serverId = buildBridgeServerPresetIdentityId('100.64.0.10', 3333);
    fetchLiveSnapshotMock.mockResolvedValue({
      serverId,
      sessionNames: ['remote-live-a'],
    });
    const { container, findByText } = render(
      <MacAppShell
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    const refreshButton = container.querySelector(`[data-testid="mac-server-refresh-${serverId}"]`) as HTMLButtonElement | null;
    expect(refreshButton).toBeTruthy();
    fireEvent.click(refreshButton!);

    const liveSession = await findByText('remote-live-a');
    expect(liveSession).toBeTruthy();
    expect(ensureRuntimeMock).not.toHaveBeenCalled();

    fireEvent.click(Array.from(container.querySelectorAll('.mac-server-session-button')).find((button) =>
      button.textContent?.includes('remote-live-a'),
    )!);

    await waitFor(() => expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:100.64.0.10:3333:remote-live-a',
      target: expect.objectContaining({
        bridgeHost: '100.64.0.10',
        bridgePort: 3333,
        sessionName: 'remote-live-a',
        authToken: 'token-a',
      }),
    }), { connect: true }));
  });

  it('shows server refresh errors without clearing saved open sessions or converting failure to empty success', async () => {
    const serverId = buildBridgeServerPresetIdentityId('100.64.0.10', 3333);
    fetchLiveSnapshotMock.mockRejectedValue(new Error('daemon refused list-sessions'));
    const state = openConnectionInWorkbench(createInitialWorkbenchState(), makeTarget('host-a'));
    ensureRuntimeMock.mockClear();
    const { container, findByText } = render(
      <MacAppShell
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={state}
      />,
    );
    ensureRuntimeMock.mockClear();

    const refreshButton = container.querySelector(`[data-testid="mac-server-refresh-${serverId}"]`) as HTMLButtonElement | null;
    expect(refreshButton).toBeTruthy();
    fireEvent.click(refreshButton!);

    expect(await findByText(/daemon refused list-sessions/)).toBeTruthy();
    expect(container.querySelector('[data-session-name="remote-live-a"]')).toBeNull();
    expect(ensureRuntimeMock).not.toHaveBeenCalled();
  });

  it('discovers remote sessions in the launcher and opens only after explicit Save & connect', async () => {
    connectionLauncherSessionFetcherMock.mockResolvedValue(['alpha', 'beta']);
    const addHost = vi.fn((draft: EditableHost) => ({
      id: 'saved-beta',
      createdAt: Date.now(),
      ...draft,
    } as Host));
    const { container, findByText } = render(
      <MacAppShell
        hosts={[{ ...makeHost('old-beta', 'beta'), lastConnected: 20 }]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={addHost as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    fireEvent.click(container.querySelector('[data-testid="mac-settings-button"]')!);
    const settingsMenu = container.querySelector('[data-testid="mac-settings-menu"]')!;
    const newConnBtn = Array.from(settingsMenu.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('管理/添加机器'),
    )!;
    fireEvent.click(newConnBtn);
    ensureRuntimeMock.mockClear();

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('发现会话'),
    )!);

    await waitFor(() => {
      expect(container.querySelector('input[name="mac-quick-session-beta"]')).toBeTruthy();
    });
    expect(ensureRuntimeMock).not.toHaveBeenCalled();

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('保存并连接'),
    )!);

    await waitFor(() => expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:saved-beta:beta',
    }), { connect: true }));
  });

  it('decouples TUI terminal runtime key from remote-stream control-only runtime key on the same host', () => {
    const host = makeHost('studio', 'main');
    const target = makeTarget('main');
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, target, { persistedHostId: host.id, append: false });
    const streamTab = createRemoteStreamTab(target, host.id, { sourceKind: 'fullscreen' });
    state = splitPaneInDirection(state, state.workspace.activePaneId, 'right', streamTab);
    ensureRuntimeMock.mockClear();

    render(
      <MacAppShell
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={state}
      />,
    );

    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:studio:main',
      connectionPlane: 'terminal',
    }), expect.anything());
    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote-control:studio',
      connectionPlane: 'control-only',
    }), expect.anything());
  });

  it('does not re-probe host shared groups on unrelated workbench updates', async () => {
    fetchSharedGroupMock.mockClear();
    const host: Host = {
      ...makeHost('studio', 'main'),
      bridgeHost: '100.66.1.82',
      tailscaleHost: '100.66.1.82',
      tags: ['relay', 'online'],
    };
    const state = createInitialWorkbenchState();

    const { rerender } = render(
      <MacAppShell
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={state}
      />,
    );

    await waitFor(() => expect(fetchSharedGroupMock).toHaveBeenCalledTimes(1));

    const updatedState = {
      ...state,
      launcherOpen: true,
    };
    rerender(
      <MacAppShell
        hosts={[{ ...host }]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={updatedState}
      />,
    );

    expect(fetchSharedGroupMock).toHaveBeenCalledTimes(1);
  });

  it('propagates relay hostCapabilities to existing hosts during syncRelayHosts', () => {
    const existingHost: Host = {
      ...makeHost('studio', 'main'),
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      relayHostId: 'studio-host',
      daemonHostId: 'studio-host',
      tags: ['relay', 'online'],
    };
    const updateHostMock = vi.fn();
    writeMacRelayAccount({
      relayBaseUrl: 'https://relay.example/relay/',
      username: 'tester',
      accessToken: 'tok',
      updatedAt: 1,
      directory: {
        devices: [
          {
            deviceId: 'dev-studio',
            deviceName: 'Mac Studio',
            platform: 'darwin',
            appVersion: '0.1.0.108',
            status: 'online',
            daemon: {
              hostId: 'studio-host',
              status: 'online',
              sessions: [{ name: 'main' }],
              endpoints: [
                { kind: 'tailscale', host: '100.66.1.82', port: 3333, authToken: 'secret' },
              ],
              apps: [
                {
                  appId: 'zterm-media',
                  version: '0.1.0',
                  protocolVersion: 1,
                  status: 'online',
                  capabilities: ['remote-window-stream', 'codec:h264', 'codec:hevc', 'codec-negotiation:v1'],
                  updatedAt: '2026-12-21T00:00:00Z',
                },
              ],
            },
          },
        ],
      },
    } as any);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in test'));
    try {
      render(
        <MacAppShell
          hosts={[existingHost]}
          isLoaded={true}
          bridgeSettings={makeBridgeSettings()}
          setBridgeSettings={vi.fn() as any}
          addHost={vi.fn() as any}
          updateHost={updateHostMock}
          __initialWorkbench={createInitialWorkbenchState()}
        />,
      );
      expect(updateHostMock).toHaveBeenCalledWith(
        existingHost.id,
        expect.objectContaining({
          hostCapabilities: expect.arrayContaining(['codec:h264', 'codec:hevc', 'codec-negotiation:v1']),
        }),
      );
    } finally {
      fetchSpy.mockRestore();
      writeMacRelayAccount(null);
    }
  });

  it('auto-restores floating window saved virtual display tab on reopen without overwriting last-session', async () => {
    const floatWinId = 'mac-window-float-restore-test';
    const host = {
      id: 'h-win',
      name: 'Windows PC',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      tags: [],
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };
    window.localStorage.setItem(
      'zterm:mac-app-tabs-layout:v1:last-session',
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'main-tab',
          appTabs: [{
            id: 'main-tab',
            title: 'Main',
            activePaneId: 'main-pane',
            panes: [{ id: 'main-pane', activeTabId: 'main-stream' }],
          }],
        },
        content: {
          'main-tab': {
            'main-pane': [{
              id: 'main-stream',
              kind: 'remote-stream',
              title: 'Main Display',
              persistedHostId: 'h-win',
              sourceKind: 'fullscreen',
              targetId: 'app-window:0:display:1',
              mode: 'desktop',
              isolation: 'standalone',
            }],
          },
        },
      }),
    );
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${floatWinId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'float-tab',
          appTabs: [{
            id: 'float-tab',
            title: '触控扩展屏',
            activePaneId: 'float-pane',
            panes: [{ id: 'float-pane', activeTabId: 'float-stream' }],
          }],
        },
        content: {
          'float-tab': {
            'float-pane': [{
              id: 'float-stream',
              kind: 'remote-stream',
              title: '触控扩展屏',
              persistedHostId: 'h-win',
              sourceKind: 'fullscreen',
              targetId: 'app-window:0:display:virtual:800x1066',
              appBundleId: 'com.zterm.virtual-display',
              mode: 'desktop',
              isolation: 'standalone',
            }],
          },
        },
      }),
    );

    const setFloatingAspectRatio = vi.fn(async (opts: { aspectRatio: number; chromeHeight?: number }) => ({
      ok: true,
      state: { floating: true, alwaysOnTop: true, floatingOrb: false, aspectRatio: opts.aspectRatio, chromeHeight: opts.chromeHeight },
    }));
    const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      ...(prevZtermMac && typeof prevZtermMac === 'object' ? prevZtermMac : {}),
      windowManager: {
        ...((prevZtermMac as { windowManager?: Record<string, unknown> } | undefined)?.windowManager ?? {}),
        setFloatingAspectRatio,
      },
    };
    try {
      render(
        <MacAppShell
          windowId={floatWinId}
          initialFloating
          initialAspectRatio={0.75}
          hosts={[host]}
          isLoaded={true}
          bridgeSettings={makeBridgeSettings()}
          setBridgeSettings={vi.fn() as any}
          addHost={vi.fn() as any}
          updateHost={vi.fn()}
        />,
      );

      expect(screen.getByTestId('mac-app-tab-float-tab').textContent).toContain('触控扩展屏');
      expect(document.querySelector('[data-floating="true"]')).toBeTruthy();
      const lastSession = JSON.parse(window.localStorage.getItem('zterm:mac-app-tabs-layout:v1:last-session') || '{}');
      expect(lastSession.layout.activeAppTabId).toBe('main-tab');
      const savedFloat = JSON.parse(window.localStorage.getItem(`zterm:mac-app-tabs-layout:v1:${floatWinId}`) || '{}');
      expect(savedFloat.content['float-tab']['float-pane'][0].targetId).toBe('app-window:0:display:virtual:800x1066');

      // Clicking the active top-left tab in floating mode toggles the pane source switcher (切源).
      fireEvent.click(screen.getByTestId('mac-app-tab-float-tab'));
      expect(screen.getByTestId('mac-pane-target-menu-float-pane')).toBeTruthy();
      fireEvent.pointerDown(screen.getByTestId('mac-app-tab-float-tab'));
      fireEvent.click(screen.getByTestId('mac-app-tab-float-tab'));
      expect(screen.queryByTestId('mac-pane-target-menu-float-pane')).toBeNull();

      // Changing floating content aspect ratio automatically syncs Electron window ratio.
      fireEvent.click(screen.getByTestId('mac-test-aspect-change-float-pane'));
      await waitFor(() => {
        expect(setFloatingAspectRatio).toHaveBeenCalledWith(expect.objectContaining({ aspectRatio: 16 / 9 }));
      });
    } finally {
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
    }
  });

  it('flushes all appTabs (active and inactive) synchronously on pagehide and visibilitychange hidden', () => {
    const winId = 'mac-flush-test-win';
    const host = {
      id: 'h-flush',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'main',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    };
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${winId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'tab-a',
          appTabs: [
            {
              id: 'tab-a',
              title: 'Alpha',
              customTitle: true,
              activePaneId: 'pane-a',
              panes: [{ id: 'pane-a', size: 1, activeTabId: 't-a1' }],
            },
            {
              id: 'tab-b',
              title: 'Beta',
              customTitle: true,
              activePaneId: 'pane-b',
              panes: [{ id: 'pane-b', size: 1, activeTabId: 't-b1' }],
            },
          ],
        },
        content: {
          'tab-a': {
            'pane-a': [{ id: 't-a1', kind: 'connection', title: 'Alpha SSH', persistedHostId: host.id, sessionName: 'alpha' }],
          },
          'tab-b': {
            'pane-b': [{ id: 't-b1', kind: 'connection', title: 'Beta SSH', persistedHostId: host.id, sessionName: 'beta' }],
          },
        },
      }),
    );

    render(
      <MacAppShell
        windowId={winId}
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    window.localStorage.removeItem(`zterm:mac-app-tabs-layout:v1:${winId}`);
    // Trigger synchronous unload flush
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));

    const saved = JSON.parse(window.localStorage.getItem(`zterm:mac-app-tabs-layout:v1:${winId}`) || '{}');
    expect(saved.layout.appTabs.map((t: { id: string }) => t.id)).toEqual(['tab-a', 'tab-b']);
    expect(saved.content['tab-b']['pane-b'][0].sessionName).toBe('beta');
  });

  it('detaches an app tab into a normal window or compact floating window via context menu and removes it from source', async () => {
    const winId = 'mac-detach-tab-test-win';
    const host = {
      id: 'h-win-detach',
      name: 'Windows PC',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      tags: ['online'],
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${winId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'tab-alpha',
          appTabs: [
            { id: 'tab-alpha', title: 'Alpha', activePaneId: 'p-a', panes: [{ id: 'p-a', activeTabId: 't-a' }] },
            { id: 'tab-beta', title: 'Beta', activePaneId: 'p-b', panes: [{ id: 'p-b', activeTabId: 't-b' }] },
          ],
        },
        content: {
          'tab-alpha': { 'p-a': [{ id: 't-a', kind: 'connection', title: 'Alpha SSH', persistedHostId: host.id, sessionName: 'alpha' }] },
          'tab-beta': { 'p-b': [{ id: 't-b', kind: 'connection', title: 'Beta SSH', persistedHostId: host.id, sessionName: 'beta' }] },
        },
      }),
    );

    const detachTabToWindow = vi.fn().mockResolvedValue({ ok: true, windowId: 'detached-win-1' });
    const detachPaneToFloatingWindow = vi.fn().mockResolvedValue({ ok: true, windowId: 'detached-float-1' });
    const toggleFloating = vi.fn().mockResolvedValue({ ok: true, state: { floating: true } });
    const setFloatingOrb = vi.fn().mockResolvedValue({ ok: true, state: { floating: true, floatingOrb: true } });
    (window as any).ztermMac.windowManager = {
      ...((window as any).ztermMac.windowManager ?? {}),
      detachTabToWindow,
      detachPaneToFloatingWindow,
      toggleFloating,
      setFloatingOrb,
    };

    render(
      <MacAppShell
        windowId={winId}
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    // Right-click Beta tab -> 移出为独立窗口
    fireEvent.contextMenu(screen.getByTestId('mac-app-tab-tab-beta'));
    expect(screen.getByTestId('mac-app-tab-context-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mac-app-tab-detach-window'));
    await waitFor(() => expect(detachTabToWindow).toHaveBeenCalledTimes(1));
    expect(detachTabToWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Beta',
        layout: expect.objectContaining({ version: 2 }),
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('mac-app-tab-tab-beta')).toBeNull());

    // Pane-level float button detaches only that pane to a floating window (never hides/floats main window).
    const alphaTabBtn = screen.getByTestId('mac-app-tab-tab-alpha').querySelector('button');
    expect(alphaTabBtn).toBeTruthy();
    fireEvent.click(alphaTabBtn!);
    await waitFor(() => expect(screen.getByTestId('mac-pane-float-p-a')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mac-pane-float-p-a'));
    await waitFor(() => expect(detachPaneToFloatingWindow).toHaveBeenCalledTimes(1));
    expect(detachPaneToFloatingWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Alpha SSH' }),
    );
    expect(toggleFloating).not.toHaveBeenCalled();
    expect(setFloatingOrb).not.toHaveBeenCalled();

    // Empty sole tab disables layout-menu float and orb buttons so main window is never hidden/floated.
    fireEvent.click(screen.getByTestId('mac-window-layout-menu-toggle'));
    const floatBtn = screen.getByTestId('mac-window-float-button') as HTMLButtonElement;
    const orbBtn = screen.getByTestId('mac-window-orb-button') as HTMLButtonElement;
    expect(floatBtn.disabled).toBe(true);
    expect(orbBtn.disabled).toBe(true);
    fireEvent.click(floatBtn);
    fireEvent.click(orbBtn);
    expect(detachPaneToFloatingWindow).toHaveBeenCalledTimes(1);
    expect(toggleFloating).not.toHaveBeenCalled();
    expect(setFloatingOrb).not.toHaveBeenCalled();
  });

  it('detaches only the targeted tab/pane into an independent floating orb without hiding the main window', async () => {
    const winId = 'mac-detach-orb-test-win';
    const host = {
      id: 'h-win-orb',
      name: 'Windows PC',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      tags: ['online'],
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${winId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'tab-one',
          appTabs: [
            { id: 'tab-one', title: 'One', activePaneId: 'p-1', panes: [{ id: 'p-1', activeTabId: 't-1' }] },
            { id: 'tab-two', title: 'Two', activePaneId: 'p-2', panes: [{ id: 'p-2', activeTabId: 't-2' }] },
            { id: 'tab-three', title: 'Three', activePaneId: 'p-3', panes: [{ id: 'p-3', activeTabId: 't-3' }] },
          ],
        },
        content: {
          'tab-one': { 'p-1': [{ id: 't-1', kind: 'connection', title: 'One SSH', persistedHostId: host.id, sessionName: 'one' }] },
          'tab-two': { 'p-2': [{ id: 't-2', kind: 'connection', title: 'Two SSH', persistedHostId: host.id, sessionName: 'two' }] },
          'tab-three': { 'p-3': [{ id: 't-3', kind: 'connection', title: 'Three SSH', persistedHostId: host.id, sessionName: 'three' }] },
        },
      }),
    );

    const detachPaneToFloatingWindow = vi.fn().mockResolvedValue({ ok: true, windowId: 'orb-win-1' });
    const setFloatingOrb = vi.fn().mockResolvedValue({ ok: true, state: { floating: true, floatingOrb: true } });
    const toggleFloating = vi.fn().mockResolvedValue({ ok: true, state: { floating: true } });
    (window as any).ztermMac.windowManager = {
      ...((window as any).ztermMac.windowManager ?? {}),
      detachPaneToFloatingWindow,
      setFloatingOrb,
      toggleFloating,
    };

    render(
      <MacAppShell
        windowId={winId}
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    // 1. Pane orb button detaches ONLY p-1 to an independent orb; tab-two and tab-three remain.
    await waitFor(() => expect(screen.getByTestId('mac-pane-orb-p-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mac-pane-orb-p-1'));
    await waitFor(() => expect(detachPaneToFloatingWindow).toHaveBeenCalledTimes(1));
    expect(detachPaneToFloatingWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'One SSH', initialOrb: true }),
    );
    await waitFor(() => expect(screen.queryByTestId('mac-app-tab-tab-one')).toBeNull());
    expect(screen.getByTestId('mac-app-tab-tab-two')).toBeTruthy();
    expect(screen.getByTestId('mac-app-tab-tab-three')).toBeTruthy();
    expect(setFloatingOrb).not.toHaveBeenCalled();

    // 2. App-tab context menu 缩成悬浮球 detaches ONLY tab-three to an orb; tab-two remains.
    fireEvent.contextMenu(screen.getByTestId('mac-app-tab-tab-three'));
    fireEvent.click(screen.getByTestId('mac-app-tab-detach-orb'));
    await waitFor(() => expect(detachPaneToFloatingWindow).toHaveBeenCalledTimes(2));
    expect(detachPaneToFloatingWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Three', initialOrb: true }),
    );
    await waitFor(() => expect(screen.queryByTestId('mac-app-tab-tab-three')).toBeNull());
    expect(screen.getByTestId('mac-app-tab-tab-two')).toBeTruthy();
    expect(setFloatingOrb).not.toHaveBeenCalled();

    // 3. Layout menu 缩球 button detaches ONLY active tab-two to an orb; never calls setFloatingOrb on main window.
    fireEvent.click(screen.getByTestId('mac-window-layout-menu-toggle'));
    fireEvent.click(screen.getByTestId('mac-window-orb-button'));
    await waitFor(() => expect(detachPaneToFloatingWindow).toHaveBeenCalledTimes(3));
    expect(detachPaneToFloatingWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Two SSH', initialOrb: true }),
    );
    expect(setFloatingOrb).not.toHaveBeenCalled();
    expect(toggleFloating).not.toHaveBeenCalled();
  });

  it('deduplicates fullscreen desktop to existing tab with notice while allowing multi-instance standalone app tabs', async () => {
    const winId = 'mac-fs-dedup-test-win';
    const host = {
      id: 'h-win-dedup',
      name: 'Windows PC',
      daemonHostId: 'win-box-dedup',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      hostPlatform: 'win32',
      tags: ['online'],
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${winId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'tab-fs',
          appTabs: [
            { id: 'tab-fs', title: 'Win FS', activePaneId: 'p-fs', panes: [{ id: 'p-fs', activeTabId: 't-fs' }] },
          ],
        },
        content: {
          'tab-fs': {
            'p-fs': [{
              id: 't-fs',
              kind: 'remote-stream',
              title: 'Windows PC 全屏桌面',
              persistedHostId: host.id,
              sourceKind: 'fullscreen',
              targetId: 'app-window:0:display:1',
            }],
          },
        },
      }),
    );

    render(
      <MacAppShell
        windowId={winId}
        hosts={[host]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    // Open a new blank tab and bind fullscreen desktop on the same host
    fireEvent.click(screen.getByTestId('mac-app-tab-add'));
    const fsBtn = await screen.findByTestId('mock-bind-fullscreen-h-win-dedup');
    fireEvent.click(fsBtn);

    // Should focus existing fullscreen tab, close the redundant blank tab, and show non-blocking notice
    await waitFor(() => expect(screen.getByTestId('mac-shell-notice').textContent).toContain('全屏默认单实例'));
    expect(screen.getByTestId('mac-app-tab-tab-fs').getAttribute('data-active')).toBe('true');

    // Opening standalone app stream on the same host in a new tab MUST still be allowed
    fireEvent.click(screen.getByTestId('mac-app-tab-add'));
    const appBtn = await screen.findByTestId('mock-bind-standalone-h-win-dedup');
    fireEvent.click(appBtn);
    await waitFor(() => {
      const tabs = document.querySelectorAll('[data-testid^="mac-app-tab-"]');
      expect(Array.from(tabs).filter((el) => el.classList.contains('mac-window-card')).length).toBe(2);
    });
  });

  it('never overwrites a window with its own saved tabs using a stale floating bootstrap payload', async () => {
    const winId = 'mac-stale-payload-guard-win';
    const host = {
      id: 'h-studio-guard',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      tags: [],
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };
    window.localStorage.setItem(
      `zterm:mac-app-tabs-layout:v1:${winId}`,
      JSON.stringify({
        version: 2,
        layout: {
          activeAppTabId: 'tab-studio',
          appTabs: [{ id: 'tab-studio', title: 'Mac Studio', activePaneId: 'p-studio', panes: [{ id: 'p-studio', activeTabId: 't-studio' }] }],
        },
        content: {
          'tab-studio': {
            'p-studio': [{
              id: 't-studio',
              kind: 'remote-stream',
              title: 'Mac Studio 全屏',
              persistedHostId: host.id,
              sourceKind: 'fullscreen',
              targetId: 'app-window:0:display:4',
            }],
          },
        },
      }),
    );
    const getFloatingPayload = vi.fn().mockResolvedValue({
      ok: true,
      payload: {
        title: 'Other PC Float',
        aspectRatio: 0.75,
        chromeHeight: 32,
        tab: { id: 't-other', kind: 'remote-stream', title: 'Other PC Virtual Screen' },
      },
    });
    const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      ...(prevZtermMac as Record<string, unknown> | undefined),
      windowManager: { getFloatingPayload },
    };
    try {
      render(
        <MacAppShell
          windowId={winId}
          hosts={[host]}
          isLoaded={true}
          bridgeSettings={makeBridgeSettings()}
          setBridgeSettings={vi.fn() as any}
          addHost={vi.fn() as any}
          updateHost={vi.fn()}
        />,
      );
      await waitFor(() => expect(screen.getByTestId('mac-app-tab-tab-studio')).toBeTruthy());
      expect(getFloatingPayload).not.toHaveBeenCalled();
      expect(screen.queryByText('Other PC Virtual Screen')).toBeNull();
    } finally {
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
    }
  });
});
