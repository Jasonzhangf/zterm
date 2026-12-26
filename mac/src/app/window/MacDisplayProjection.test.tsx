// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBridgeServerPresetIdentityId, type BridgeSettings, type Host } from '@zterm/shared';

vi.mock('@zterm/shared', async () => {
  const actual = await vi.importActual<typeof import('@zterm/shared')>('@zterm/shared');
  return {
    ...actual,
    fetchHostRemoteWindowSharedGroup: vi.fn(async () => ({
      status: 'none' as const,
      subscriberCount: 0,
      members: [],
      checkedAt: 0,
    })),
  };
});
import { MacAppShell } from '../MacAppShell';
import { createInitialWorkbenchState, type MacWorkbenchState } from '../workbench';

vi.mock('../runtime/MacRuntimeRegistry', () => ({
  createMacRuntimeRegistry: () => ({
    ensureRuntime: vi.fn(),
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
    setActiveRuntimeKey: vi.fn(),
    reconnectRuntime: vi.fn(() => true),
    disconnectRuntime: vi.fn(() => true),
    sendInput: vi.fn(() => true),
    updateViewport: vi.fn(() => true),
    resizeTerminal: vi.fn(() => true),
    disposeRuntime: vi.fn(),
    releaseRuntime: vi.fn(),
    dispose: vi.fn(),
  }),
  useMacRuntimeState: () => ({
    connection: { status: 'idle', error: '', connectedSessionId: '', title: '', activeTarget: null } as any,
    buffer: { canonicalBuffer: {} as any, renderBuffer: { lines: [], cols: 80, rows: 24 } as any },
    render: { lines: [], cols: 80, rows: 24 } as any,
    schedule: { jobs: [], loading: false } as any,
    head: null,
  }),
}));

vi.mock('../MacPaneWorkbench', () => ({
  MacPaneWorkbench: ({ workbench, splitVisible }: { workbench: MacWorkbenchState; splitVisible: boolean }) => (
    <main data-testid={splitVisible ? 'pane-stage-split' : 'pane-stage-single'}>
      {workbench.workspace.panes.map((p, i) => (
        <div
          key={p.id}
          data-testid="pane-stage-frame"
          data-pane-id={p.id}
          data-pane-index={i}
        />
      ))}
    </main>
  ),
}));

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

describe('MacAppShell multi-display projection', () => {
  beforeEach(() => {
    window.localStorage.clear();
    (window as any).ztermMac = {
      windowManager: {
        createWindow: vi.fn().mockResolvedValue({ ok: true, windowId: 'window-new' }),
        createWindowOnDisplay: vi.fn().mockResolvedValue({ ok: true, windowId: 'mac-window-2', displayId: 202 }),
        listDisplays: vi.fn().mockResolvedValue({
          ok: true,
          displays: [
            {
              displayId: 101,
              label: '内建显示器',
              isBuiltIn: true,
              isPrimary: true,
              bounds: { x: 0, y: 0, width: 1470, height: 956 },
              workArea: { x: 0, y: 25, width: 1470, height: 870 },
              scaleFactor: 2,
              recommendedLayout: 'split-horizontal',
              projectedWindowId: null,
            },
            {
              displayId: 202,
              label: '外接显示器 1',
              isBuiltIn: false,
              isPrimary: false,
              bounds: { x: 1470, y: 0, width: 2560, height: 1440 },
              workArea: { x: 1470, y: 25, width: 2560, height: 1415 },
              scaleFactor: 2,
              recommendedLayout: 'grid-2x2',
              projectedWindowId: null,
            },
            {
              displayId: 303,
              label: '外接显示器 2',
              isBuiltIn: false,
              isPrimary: false,
              bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
              workArea: { x: -2560, y: 25, width: 2560, height: 1415 },
              scaleFactor: 2,
              recommendedLayout: 'grid-2x2',
              projectedWindowId: null,
            },
          ],
        }),
        projectDisplays: vi.fn().mockResolvedValue({ ok: true, projected: [], displays: [] }),
        closeProjectedDisplay: vi.fn().mockResolvedValue({ ok: true, displays: [] }),
        onDisplaysChanged: vi.fn(() => () => {}),
        getDisplayState: vi.fn().mockResolvedValue({
          ok: true,
          state: {
            windowId: 'display-202',
            displayId: 202,
            displayLabel: '外接显示器 1',
            collapsed: false,
            fullScreen: false,
            recommendedLayout: 'grid-2x2',
          },
        }),
        toggleCollapse: vi.fn().mockImplementation(async () => {
          const prevCollapsed = (window as any).__pillCollapsed ?? false;
          const nextCollapsed = !prevCollapsed;
          (window as any).__pillCollapsed = nextCollapsed;
          return {
            ok: true,
            state: {
              windowId: 'display-202',
              displayId: 202,
              displayLabel: '外接显示器 1',
              collapsed: nextCollapsed,
              fullScreen: false,
            },
          };
        }),
        fitToDisplay: vi.fn().mockResolvedValue({
          ok: true,
          state: {
            windowId: 'display-202',
            displayId: 202,
            displayLabel: '外接显示器 1',
            collapsed: false,
            fullScreen: false,
          },
        }),
        snapHalf: vi.fn().mockResolvedValue({
          ok: true,
          state: {
            windowId: 'display-202',
            displayId: 202,
            displayLabel: '外接显示器 1',
            collapsed: false,
            fullScreen: false,
          },
        }),
        autoFitTargets: vi.fn().mockResolvedValue({
          ok: true,
          state: {
            windowId: 'display-202',
            displayId: 202,
            displayLabel: '外接显示器 1',
            collapsed: false,
            fullScreen: false,
          },
        }),
        toggleFullScreen: vi.fn().mockResolvedValue({
          ok: true,
          state: {
            windowId: 'display-202',
            displayId: 202,
            displayLabel: '外接显示器 1',
            collapsed: false,
            fullScreen: true,
          },
        }),
        onDisplayStateChanged: vi.fn(() => () => {}),
      },
      localTmux: {
        listSessions: vi.fn().mockResolvedValue([]),
      },
    };
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete (window as any).__pillCollapsed;
    delete (window as any).ztermMac;
  });

  it('removes redundant display projection, apply-layout, and new-window buttons from the topbar', () => {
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

    expect(container.querySelector('[data-testid="mac-display-projection-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-window-apply-display-layout-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-new-window-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-open-connection-hub"]')).toBeNull();
  });

  it('initializes projected window panes by initialDisplayLayout independently per window', () => {
    const { container } = render(
      <MacAppShell
        windowId="display-202"
        initialDisplayLayout="split-horizontal"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-testid="pane-stage-split"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]').length).toBe(2);
    expect((window as any).ztermMac.windowManager.createWindow).not.toHaveBeenCalled();
  });

  it('collapses to a per-display pill keeping workspace mounted, expands back, fits display, and toggles fullscreen', async () => {
    const { container } = render(
      <MacAppShell
        windowId="display-202"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    const workspaceMain = container.querySelector('.mac-workspace-main') as HTMLElement;
    expect(workspaceMain).toBeTruthy();

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-collapse-button"]')!);
    await waitFor(() => {
      expect(container.querySelector('[data-testid="mac-display-collapsed-pill"]')).toBeTruthy();
      expect(container.textContent).toContain('外接显示器 1');
      expect(workspaceMain.style.display).toBe('none');
    });

    fireEvent.click(container.querySelector('[data-testid="mac-display-collapsed-expand"]')!);
    await waitFor(() => {
      expect(container.querySelector('[data-testid="mac-display-collapsed-pill"]')).toBeNull();
      expect(workspaceMain.style.display).not.toBe('none');
    });

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-fit-display-button"]')!);
    await waitFor(() => {
      expect((window as any).ztermMac.windowManager.fitToDisplay).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-snap-half-left-button"]')!);
    await waitFor(() => {
      expect((window as any).ztermMac.windowManager.snapHalf).toHaveBeenCalledWith('left');
    });

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-snap-half-right-button"]')!);
    await waitFor(() => {
      expect((window as any).ztermMac.windowManager.snapHalf).toHaveBeenCalledWith('right');
    });

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-auto-fit-button"]')!);
    await waitFor(() => {
      expect((window as any).ztermMac.windowManager.autoFitTargets).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    fireEvent.click(container.querySelector('[data-testid="mac-window-fullscreen-button"]')!);
    await waitFor(() => {
      expect((window as any).ztermMac.windowManager.toggleFullScreen).toHaveBeenCalledWith(undefined);
    });
  });

  it('transitions cleanly from isLoaded=false to isLoaded=true without React hook ordering errors', () => {
    const hosts = [makeHost('h1', 'host-a')];
    const bridgeSettings = makeBridgeSettings();
    const { container, rerender } = render(
      <MacAppShell
        windowId="display-202"
        hosts={hosts}
        isLoaded={false}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );
    expect(container.querySelector('.mac-shell-loading')).toBeTruthy();

    rerender(
      <MacAppShell
        windowId="display-202"
        hosts={hosts}
        isLoaded={true}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
      />,
    );

    expect(container.querySelector('.mac-shell-root')).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-display-projection-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-testid="mac-window-layout-menu-toggle"]')!);
    expect(container.querySelector('[data-testid="mac-window-collapse-button"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-window-fit-display-button"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-window-fullscreen-button"]')).toBeTruthy();
  });

  it('keeps redundant layout/new-window buttons absent from the shell header', () => {
    const { container } = render(
      <MacAppShell
        windowId="mac-window-1"
        hosts={[makeHost('h1', 'host-a')]}
        isLoaded={true}
        bridgeSettings={makeBridgeSettings()}
        setBridgeSettings={vi.fn() as any}
        addHost={vi.fn() as any}
        updateHost={vi.fn()}
        __initialWorkbench={createInitialWorkbenchState()}
      />,
    );

    expect(container.querySelector('[data-testid="mac-new-window-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-window-apply-display-layout-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-display-projection-button"]')).toBeNull();
  });
});
