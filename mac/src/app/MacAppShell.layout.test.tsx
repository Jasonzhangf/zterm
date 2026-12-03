// @vitest-environment jsdom
/**
 * mac-4.0.c 红测：MacAppShell layout 组合 (header + PaneWorkbench)
 *
 * 验证：
 * - MacAppShell 渲染 header + PaneWorkbench
 * - 单 pane mode → [data-testid="pane-stage-single"]
 * - split mode → [data-testid="pane-stage-split"]
 * - 顶栏 Split 按钮在 pane 数 >= 4 时禁用
 * - 顶栏 + Tab 经类型和主机选择打开工作台 Tab
 * - active pane state 在 split mode 下从 workbench.workspace.activePaneId 读取
 *
 * mac-2 接入 shared 后会转绿。
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacAppShell } from './MacAppShell';
import { openConnectionInWorkbench, openLocalTmuxInWorkbench, splitActivePaneRight, createInitialWorkbenchState, type MacWorkbenchState } from './workbench';
import { buildBridgeServerPresetIdentityId } from '@zterm/shared';
import { WORKSPACE_PROFILE_KEY, type WorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import {
  LEGACY_SHELL_WORKSPACE_STORAGE_KEY,
  MAC_WORKSPACE_STORAGE_PREFIX,
} from './workspace/workspace-store';

const ensureRuntimeMock = vi.fn();
const setActiveRuntimeKeyMock = vi.fn();
const releaseRuntimeMock = vi.fn();
const disposeRegistryMock = vi.fn();
const { fetchLiveSnapshotMock } = vi.hoisted(() => ({
  fetchLiveSnapshotMock: vi.fn(),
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
import type { EditableHost, Host, BridgeSettings } from '@zterm/shared';

vi.mock('./MacPaneWorkbench', () => ({
  MacPaneWorkbench: ({ workbench, splitVisible, platform, runtimeRegistry }: { workbench: MacWorkbenchState; splitVisible: boolean; platform: string; runtimeRegistry: unknown }) => {
    const frames = workbench.workspace.panes.map((p, i) => (
      <div
        key={p.id}
        data-testid="pane-stage-frame"
        data-pane-id={p.id}
        data-pane-active={p.id === workbench.workspace.activePaneId ? 'true' : 'false'}
        data-pane-index={i}
      />
    ));
    return (
      <main
        data-testid={splitVisible ? 'pane-stage-split' : 'pane-stage-single'}
        data-platform={platform}
        data-has-runtime-registry={runtimeRegistry ? 'true' : 'false'}
      >
        {frames}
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
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: name,
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

function makeBridgeSettings(): BridgeSettings {
  const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
  return {
    defaultServerId: serverId,
    servers: [
      {
        id: serverId,
        name: 'Local daemon',
        targetHost: '127.0.0.1',
        targetPort: 3333,
        authToken: 'token-a',
      },
    ],
    targetHost: '127.0.0.1',
    targetPort: 3333,
    targetAuthToken: 'token-a',
    terminalThemeId: 'default',
    widthMode: 'adaptive-phone',
  } as any;
}

function makeTarget(name: string): EditableHost {
  return {
    name,
    bridgeHost: '127.0.0.1',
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

  it('shows the active local tmux session in the header without a remote endpoint', () => {
    const state = openLocalTmuxInWorkbench(createInitialWorkbenchState(), 'local-work');
    const { container } = renderShell(state);
    const header = container.querySelector('.mac-shell-header')!;
    expect(header.textContent).toContain('Local tmux · local-work');
    expect(header.querySelector('.mac-endpoint-pill')).toBeNull();
  });

  it('saves and restores a split workspace with the tab session selected on its host', async () => {
    const opening = openConnectionInWorkbench(createInitialWorkbenchState(), makeTarget('chosen-session'), {
      persistedHostId: 'h1',
    });
    const split = splitActivePaneRight(opening);
    const savedView = renderShell(split);
    fireEvent.click(savedView.getByRole('button', { name: 'Save Workspace' }));
    expect(savedView.getByText('Workspace saved.')).toBeTruthy();
    const saved = localStorage.getItem(WORKSPACE_PROFILE_KEY)!;
    const profile = JSON.parse(saved) as WorkspaceProfile;
    expect(profile.layout).toMatchObject({ type: 'split', direction: 'row' });
    expect(profile.panes[0].tabs[0].target).toEqual({
      type: 'remote-tui', hostId: 'h1', sessionName: 'chosen-session',
    });
    expect(saved).not.toContain('authToken');
    savedView.unmount();

    const restoredView = renderShell(createInitialWorkbenchState());
    fireEvent.click(restoredView.getByRole('button', { name: 'Restore Workspace' }));
    expect(await restoredView.findByText('Workspace restored.')).toBeTruthy();
    expect(restoredView.getAllByTestId('pane-stage-frame')).toHaveLength(2);
    expect(restoredView.container.querySelector('[data-pane-active="true"]'))
      ?.toHaveAttribute('data-pane-id', split.workspace.activePaneId);
  });

  it('keeps the current workbench when a saved local tmux target is missing', async () => {
    const saved = renderShell(openLocalTmuxInWorkbench(createInitialWorkbenchState(), 'missing-local-tmux'));
    fireEvent.click(saved.getByRole('button', { name: 'Save Workspace' }));
    expect(saved.getByText('Workspace saved.')).toBeTruthy();
    saved.unmount();

    const current = openLocalTmuxInWorkbench(createInitialWorkbenchState(), 'current-local-tmux');
    const view = renderShell(current);
    fireEvent.click(view.getByRole('button', { name: 'Restore Workspace' }));
    expect(await view.findByText(/Local tmux session .missing-local-tmux. is unavailable/)).toBeTruthy();
    expect(view.container.querySelector('[data-pane-active="true"]'))
      ?.toHaveAttribute('data-pane-id', current.workspace.activePaneId);
    expect(releaseRuntimeMock).not.toHaveBeenCalledWith('local-tmux:current-local-tmux');
  });

  it('Split 按钮在 4 panes 时禁用', () => {
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    // 此时 panes=4
    const { container } = renderShell(state);
    const splitBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent && b.textContent.includes('Split'),
    ) as HTMLButtonElement | undefined;
    expect(splitBtn).toBeTruthy();
    expect(splitBtn!.disabled).toBe(true);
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
      runtimeKey: 'remote:127.0.0.1:3333:a',
    }), { connect: false });
    expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:127.0.0.1:3333:b',
    }), { connect: true });
    expect(setActiveRuntimeKeyMock).toHaveBeenCalledWith('remote:127.0.0.1:3333:b');
  });

  it('records alpha smoke active-only runtime decisions only when diagnostics are enabled', () => {
    (window as any).__ztermAlphaSmoke = { runtimeEnsureCalls: [] };
    let state = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    renderShell(state);

    expect((window as any).__ztermAlphaSmoke.runtimeEnsureCalls).toEqual([
      expect.objectContaining({
        runtimeKey: 'remote:127.0.0.1:3333:a',
        sessionName: 'a',
        connect: false,
      }),
      expect.objectContaining({
        runtimeKey: 'remote:127.0.0.1:3333:b',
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

    const bridgeSettings = makeBridgeSettings();
    const setBridgeSettings = vi.fn()
      .mockReturnValueOnce({ ok: false, error: new Error('bridge settings write failed'), persistedKeys: [] })
      .mockReturnValue({ ok: true, settings: bridgeSettings, persistedKeys: [] });
    render(
      <MacAppShell
        windowId="window-a"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={setBridgeSettings}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );
    const readWorkspace = () => JSON.parse(window.localStorage.getItem(`${MAC_WORKSPACE_STORAGE_PREFIX}window-a`) || '{}');
    fireEvent.click(screen.getByRole('button', { name: '+ Tab' }));
    expect(screen.getByText('Choose a type')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(screen.getByText('Choose a host')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(readWorkspace().panes[0].tabs).toHaveLength(1);
    expect(readWorkspace().panes[0].tabs[0].kind).toBe('empty');

    function openSavedHost() {
      fireEvent.click(screen.getByRole('button', { name: '+ Tab' }));
      fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
      fireEvent.click(screen.getByRole('button', { name: 'host-a · host-a' }));
    }
    openSavedHost();
    expect(screen.getByRole('status').textContent).toContain('bridge settings write failed');
    expect(readWorkspace().panes[0].tabs[0].kind).toBe('empty');
    fireEvent.click(screen.getByRole('button', { name: 'host-a · host-a' }));
    const savedTabId = readWorkspace().panes[0].tabs[0].id;
    openSavedHost();

    const stored = readWorkspace();
    expect(stored.windowId).toBe('window-a');
    expect(stored.panes[0].tabs).toHaveLength(1);
    expect(stored.panes[0].tabs[0]).toMatchObject({ serverId: 'h1', sessionName: 'host-a', id: savedTabId });
    expect(stored.panes[0].tabs.every((tab: { runtimeState?: unknown }) => tab.runtimeState === undefined)).toBe(true);
    expect(window.localStorage.getItem(LEGACY_SHELL_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it('routes New Window button through the Mac window owner IPC bridge', () => {
    const { container } = renderShell(createInitialWorkbenchState());
    const newWindowButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('New Window'),
    ) as HTMLButtonElement | undefined;

    expect(newWindowButton).toBeTruthy();
    fireEvent.click(newWindowButton!);

    expect((window as any).ztermMac.windowManager.createWindow).toHaveBeenCalledTimes(1);
  });

  it('opens the local file browser only from an explicit shell command without touching runtime connect', () => {
    const { container } = renderShell(createInitialWorkbenchState());
    const filesButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Files'),
    ) as HTMLButtonElement | undefined;

    expect(filesButton).toBeTruthy();
    fireEvent.click(filesButton!);

    expect(container.querySelector('[data-testid="mac-file-browser-panel"]')).toBeTruthy();
    expect(ensureRuntimeMock).not.toHaveBeenCalled();
  });

  it('refreshes one server directory group into live session projection without opening workspace tabs', async () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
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
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    fetchLiveSnapshotMock.mockResolvedValue({
      serverId,
      sessionNames: ['remote-live-a'],
    });
    const { container, findByText } = render(
      <MacAppShell
        hosts={[]}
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
      runtimeKey: 'remote:127.0.0.1:3333:remote-live-a',
      target: expect.objectContaining({
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'remote-live-a',
        authToken: 'token-a',
      }),
    }), { connect: true }));
  });

  it('shows server refresh errors without clearing saved open sessions or converting failure to empty success', async () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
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

    expect(await findByText('daemon refused list-sessions')).toBeTruthy();
    expect(container.querySelector('[data-session-name="host-a"]')).toBeTruthy();
    expect(container.querySelector('[data-session-name="host-a"]')?.textContent).toContain('open');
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

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Open connection'),
    )!);
    ensureRuntimeMock.mockClear();

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Discover sessions'),
    )!);

    await waitFor(() => {
      expect(container.querySelector('input[name="mac-quick-session-beta"]')).toBeTruthy();
    });
    expect(ensureRuntimeMock).not.toHaveBeenCalled();

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save & connect'),
    )!);

    await waitFor(() => expect(ensureRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remote',
      runtimeKey: 'remote:saved-beta:beta',
    }), { connect: true }));
  });
});
