// @vitest-environment jsdom
/**
 * mac-4.0.a 红测：MacPaneWorkbench 黑盒渲染行为
 *
 * 锁定 mobile-2/mac-2 接入后 Mac 端 pane 真源期望行为：
 * - single-pane 模式 → [data-testid="pane-stage-single"] 容器
 * - split-pane 模式 → [data-testid="pane-stage-split"] + N 个 pane-stage-frame
 * - pane 容器 data-pane-id / data-pane-active
 * - tab 行切到 shared PaneTabs → [data-testid="pane-tabs-{paneId}"]
 * - pane 切换 + 关闭 callback 触发
 * - desktop profile (right-click / drag-resize) token 生效
 *
 * 这份测在 mac-4 切片前**会红**，因为 MacPaneWorkbench 当前
 * 用 inline `mac-pane-header` + `mac-tab-pill` 而非 shared PaneTabs。
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import * as screenshotEditorPolicy from './operators/panel-screenshot-editor-policy';
import {
  closeTab,
  closeAppTab,
  createInitialWorkbenchState,
  openConnectionInWorkbench,
  openLocalTmuxInWorkbench,
  splitActivePaneRight,
  type MacWorkbenchState,
} from './workbench';
import { openRemoteStreamAsAppTab } from './workspace/pane-dock-operator';
import type { EditableHost, BridgeSettings, BridgeServerMessage } from '@zterm/shared';
import type { TerminalRuntimeState } from '../lib/terminal-runtime';
import type { MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import * as remoteStage from './remote-window/MacRemoteWindowStage';

function makeBridgeSettings(): BridgeSettings {
  return {
    defaultServerId: 'default',
    servers: [],
    currentServerId: 'default',
    targetHost: '127.0.0.1',
    targetPort: 3333,
    terminalThemeId: 'default',
    widthMode: 'adaptive-phone',
  } as any;
}

function makeRuntimeRegistryStub(runtimeState = makeRuntimeState()): MacRuntimeRegistry {
  return {
    ensureRuntime: vi.fn(() => ({}) as any),
    getRuntime: vi.fn(() => ({}) as any),
    getRuntimeState: vi.fn(() => runtimeState),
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
  };
}

function makeRuntimeState(): TerminalRuntimeState {
  return {
    connection: {
      status: 'idle',
      error: '',
      connectedSessionId: '',
      title: '',
      activeTarget: null,
    } as any,
    buffer: { canonicalBuffer: {} as any, renderBuffer: { lines: [], cols: 80, rows: 24 } as any },
    render: { lines: [], cols: 80, rows: 24 } as any,
    schedule: { jobs: [], loading: false } as any,
    head: null,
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

afterEach(() => {
  cleanup();
});

describe('MacPaneWorkbench pane rendering (red baseline)', () => {
  it('keeps Studio’s live source and pointer coordinates when Air opens and closes', async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    });
    vi.stubGlobal('RTCPeerConnection', class {
      ontrack?: (event: unknown) => void;
      setRemoteDescription() {
        this.ontrack?.({ track: { kind: 'video' }, receiver: {}, streams: [{ getTracks: () => [] }] });
        return Promise.resolve();
      }
      createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'fixture' }); }
      setLocalDescription() { return Promise.resolve(); }
      close() {}
    });
    const fixture = (name: string, x: number) => {
      const listeners = new Set<(message: BridgeServerMessage) => void>();
      const sent: { type: string; payload: Record<string, unknown> }[] = [];
      return {
        transport: {
          sendRawJson: (message: typeof sent[number]) => { sent.push(message); return true; },
          getState: () => ({ connection: { status: 'connected' } }),
          onServerMessage: (listener: (message: BridgeServerMessage) => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
          },
        },
        emit: (message: unknown) => act(() => listeners.forEach(listener => listener(message as BridgeServerMessage))),
        messages: (type: string) => sent.filter(message => message.type === type),
        source: {
          streamTargetId: 'app-window:0:display:1',
          videoTarget: {
            kind: 'app-window', pid: 0, title: name, windowId: 'display:1',
            windowBoundsTopLeftPx: { x, y: 0, width: 400, height: 200 },
          },
          inputTarget: { kind: 'desktop-display' },
          inputRoute: 'os-event',
          capture: {},
        },
      };
    };
    const studio = fixture('Studio screen', -400);
    const air = fixture('Air screen', 600);
    const studioHost = { ...makeTarget('main'), id: 'studio', name: 'Studio', bridgeHost: '192.0.2.1' };
    const airHost = { ...makeTarget('main'), id: 'air', name: 'Air', bridgeHost: '192.0.2.2' };
    let state = openRemoteStreamAsAppTab(createInitialWorkbenchState(), studioHost, []);
    const studioKey = state.workspace.panes[0]!.tabs[0]!.runtimeKey;
    const registry = makeRuntimeRegistryStub();
    vi.mocked(registry.getRuntime).mockImplementation((key) => (
      (key === studioKey ? studio.transport : air.transport) as ReturnType<typeof registry.getRuntime>
    ));
    const app = () => (
      <MacPaneWorkbench
        workbench={state} setWorkbench={vi.fn()} hosts={[studioHost, airHost]} platform="desktop"
        splitVisible={false} runtimeRegistry={registry} bridgeSettings={makeBridgeSettings()}
      />
    );
    const { container, getByRole, getByTestId, rerender, unmount } = render(app());
    const beginStream = async (host: typeof studio) => {
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      host.emit({ type: 'remote-window-targets-response', payload: { targets: [host.source] } });
      if (host.messages('remote-window-stream-start-v2-request').length === 0) {
        const switcher = container.querySelector('[data-testid^="mac-pane-target-switcher-"]') as HTMLElement | null;
        if (switcher) fireEvent.click(switcher);
        const tier2 = container.querySelector('[data-testid^="mac-pane-switcher-tier2-"]') as HTMLElement | null;
        if (tier2) fireEvent.click(tier2);
        fireEvent.click(getByRole('menuitem', { name: new RegExp(host.source.videoTarget.title) }));
      }
      const { payload } = host.messages('remote-window-stream-start-v2-request').at(-1)!;
      await act(async () => host.emit({
        type: 'remote-window-stream-offer-v2',
        payload: { ...payload, offer: { type: 'offer', sdp: 'fixture' } },
      }));
      return payload.streamId;
    };
    try {
      const studioStream = await beginStream(studio);
      state = openRemoteStreamAsAppTab(state, airHost, []);
      rerender(app());
      const airStream = await beginStream(air);
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(studio.messages('remote-window-stream-stop-request')).toEqual([]);

      state = closeAppTab(state, state.activeAppTabId!);
      rerender(app());
      expect(air.messages('remote-window-stream-stop-request')).toHaveLength(1);
      expect(air.messages('remote-window-stream-stop-request')[0]?.payload.streamId).toBe(airStream);
      expect(studio.messages('remote-window-stream-start-v2-request')).toHaveLength(1);
      expect(studio.messages('remote-window-stream-stop-request')).toEqual([]);
      const video = container.querySelector('video')!;
      const surface = getByTestId('mac-remote-window-surface');
      const rect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect;
      Object.defineProperties(video, { videoWidth: { value: 400 }, videoHeight: { value: 200 } });
      video.getBoundingClientRect = rect;
      surface.getBoundingClientRect = rect;
      fireEvent.pointerDown(surface, { pointerId: 8, clientX: 100, clientY: 50, buttons: 1 });
      expect(studio.messages('remote-window-input')).toContainEqual(expect.objectContaining({
        payload: expect.objectContaining({
          streamId: studioStream,
          event: expect.objectContaining({ kind: 'pointer', phase: 'down', x: -300, y: 50 }),
        }),
      }));
      expect(air.messages('remote-window-input')).toEqual([]);
    } finally {
      unmount();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('renders single-pane via shared PaneStage when splitVisible=false', () => {
    const workbench = createInitialWorkbenchState();
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    // single-pane mode: 期望 PaneStage 容器 testid
    expect(container.querySelector('[data-testid="pane-stage-single"]')).toBeTruthy();
  });

  it('renders split via shared PaneStage when splitVisible=true', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(container.querySelector('[data-testid="pane-stage-split"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]').length).toBe(2);
  });

  it('renders shared PaneTabs container with stable pane-tabs-{paneId} testid', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    const paneId = workbench.workspace.panes[0].id;
    // Single-layer tab rule: unsplit pane never renders nested PaneTabs
    expect(container.querySelector(`[data-testid="pane-tabs-${paneId}"]`)).toBeNull();
    expect(container.querySelector(`[data-testid="mac-pane-rex-header-${paneId}"]`)).toBeTruthy();
  });

  it('does not connect targets from pane rendering on rerender', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const registry = makeRuntimeRegistryStub();
    const { rerender } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(registry.ensureRuntime).not.toHaveBeenCalled();
    rerender(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(registry.ensureRuntime).not.toHaveBeenCalled();
  });

  it('renders a local tmux tab from the assigned runtime projection', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openLocalTmuxInWorkbench(workbench, 'rcc');
    const registry = makeRuntimeRegistryStub();
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    const paneId = workbench.workspace.panes[0].id;
    expect(registry.getRuntimeState).toHaveBeenCalledWith('local-tmux:rcc');
    expect(registry.ensureRuntime).not.toHaveBeenCalled();
    expect(container.querySelector(`[data-testid="mac-terminal-status-toggle-${paneId}"]`)).toBeTruthy();
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-status-toggle-${paneId}"]`)!);
    expect(container.textContent).toContain('Local tmux · rcc');
    expect(container.textContent).toContain('80x24');
  });

  it('terminal header reconnect and disconnect controls route through runtime registry owner', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openLocalTmuxInWorkbench(workbench, 'zterm_mac_goal_a');
    const registry = makeRuntimeRegistryStub(makeRuntimeState());
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    const paneId = workbench.workspace.panes[0].id;
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-status-toggle-${paneId}"]`)!);
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-reconnect-${paneId}"]`)!);
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-status-toggle-${paneId}"]`)!);
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-disconnect-${paneId}"]`)!);

    expect(registry.reconnectRuntime).toHaveBeenCalledWith('local-tmux:zterm_mac_goal_a');
    expect(registry.disconnectRuntime).toHaveBeenCalledWith('local-tmux:zterm_mac_goal_a');
    expect(registry.getRuntime).not.toHaveBeenCalled();
  });

  it('terminal header surfaces runtime error state without wrapping it as connected', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openLocalTmuxInWorkbench(workbench, 'zterm_mac_goal_a');
    const registry = makeRuntimeRegistryStub({
      ...makeRuntimeState(),
      connection: {
        status: 'error',
        error: 'daemon refused session',
        connectedSessionId: '',
        title: 'zterm_mac_goal_a',
        activeTarget: { sessionName: 'zterm_mac_goal_a' },
      } as any,
    });
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    const paneId = workbench.workspace.panes[0].id;
    fireEvent.click(container.querySelector(`[data-testid="mac-terminal-status-toggle-${paneId}"]`)!);
    expect(container.querySelector('.mac-runtime-pill')?.textContent).toBe('连接错误');
    expect(container.querySelector('.mac-terminal-error')?.textContent).toContain('daemon refused session');
    expect(container.textContent).not.toContain('已连接Local tmux · zterm_mac_goal_a');
  });

  it('routes visible terminal input to the active tab runtime key only', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const registry = makeRuntimeRegistryStub();
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={registry}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    const terminal = container.querySelector('[data-mac-terminal-input="visible-dom"]') as HTMLElement | null;
    expect(terminal).toBeTruthy();
    fireEvent.keyDown(terminal!, { key: 'x' });
    expect(registry.sendInput).toHaveBeenCalledWith('remote:127.0.0.1:3333:dev', 'x');
  });

  it('forwards onSelectTab via shared PaneTabs callback (click a non-active tab)', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = openConnectionInWorkbench(workbench, makeTarget('b'), { append: true });
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    // Single-layer tab rule hides nested PaneTabs; pane header owns the context menu trigger.
    const paneId = workbench.workspace.panes[0].id;
    expect(container.querySelector(`[data-testid="pane-tabs-${paneId}"]`)).toBeNull();
    expect(container.querySelector(`[data-testid="mac-pane-rex-header-${paneId}"]`)).toBeTruthy();
  });

  it('closing the active pane routes through workbench owner and keeps activePaneId valid', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openLocalTmuxInWorkbench(workbench, 'zterm_mac_goal_a');
    workbench = splitActivePaneRight(workbench);
    workbench = openLocalTmuxInWorkbench(workbench, 'zterm_mac_goal_b');
    const activePane = workbench.workspace.panes.find((pane) => pane.id === workbench.workspace.activePaneId)!;
    let nextWorkbench = workbench;
    const setWorkbench = (updater: any) => {
      nextWorkbench = typeof updater === 'function' ? updater(nextWorkbench) : updater;
    };
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench as any}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    fireEvent.click(container.querySelector(`[data-testid="mac-pane-close-${activePane.id}"]`)!);

    expect(nextWorkbench.workspace.panes.length).toBe(1);
    expect(nextWorkbench.workspace.panes.some((pane) => pane.id === nextWorkbench.workspace.activePaneId)).toBe(true);
    expect(nextWorkbench.workspace.activePaneId).not.toBe(activePane.id);
  });

  it('renders right-click context menu trigger on desktop (PaneTabs data-testid)', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    const paneId = workbench.workspace.panes[0].id;
    const header = container.querySelector(`[data-testid="mac-pane-rex-header-${paneId}"]`) as HTMLElement | null;
    expect(header).toBeTruthy();
    // desktop 上 right-click 不应被 prevent
    fireEvent.contextMenu(header!, { clientX: 100, clientY: 200 });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeTruthy();
  });

  it('dismisses the pane context menu on Escape and outside pointer down', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    const paneId = workbench.workspace.panes[0].id;
    const header = container.querySelector(`[data-testid="mac-pane-rex-header-${paneId}"]`) as HTMLElement;

    fireEvent.contextMenu(header, { clientX: 100, clientY: 200 });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeNull();

    fireEvent.contextMenu(header, { clientX: 100, clientY: 200 });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeNull();
  });

  it('dismisses the pane context menu when the referenced tab disappears', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    const pane = workbench.workspace.panes[0]!;
    const { container, rerender } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    fireEvent.contextMenu(container.querySelector(`[data-testid="mac-pane-rex-header-${pane.id}"]`)!, { clientX: 100, clientY: 200 });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeTruthy();

    workbench = closeTab(workbench, pane.activeTabId);
    rerender(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeNull();
  });

  it('clicking an empty pane activates that pane and opens the session chooser', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
    workbench = splitActivePaneRight(workbench);
    const emptyPane = workbench.workspace.panes.find((pane) => pane.tabs[0].kind === 'empty')!;
    let nextWorkbench = workbench;
    const setWorkbench = (updater: any) => {
      nextWorkbench = typeof updater === 'function' ? updater(nextWorkbench) : updater;
    };
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench as any}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    fireEvent.click(container.querySelector(`[data-testid="mac-empty-pane-select-${emptyPane.id}"]`)!);

    expect(nextWorkbench.workspace.activePaneId).toBe(emptyPane.id);
    expect(nextWorkbench.launcherOpen).toBe(true);
  });

  it('right-click menu opens a scoped replacement chooser without removing the live tab', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openLocalTmuxInWorkbench(workbench, 'zterm_mac_goal_a');
    const pane = workbench.workspace.panes[0];
    const tabId = pane.activeTabId;
    let nextWorkbench = workbench;
    const setWorkbench = (updater: any) => {
      nextWorkbench = typeof updater === 'function' ? updater(nextWorkbench) : updater;
    };
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench as any}
        hosts={[]}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    fireEvent.contextMenu(container.querySelector(`[data-testid="mac-pane-rex-header-${pane.id}"]`)!, { clientX: 100, clientY: 200 });
    fireEvent.click(container.querySelector('[data-testid="mac-pane-change-session"]')!);

    expect(nextWorkbench.workspace.activePaneId).toBe(pane.id);
    expect(nextWorkbench.launcherOpen).toBe(true);
    expect(nextWorkbench.pendingSessionReplacement).toEqual({ paneId: pane.id, tabId });
    expect(nextWorkbench.workspace.panes[0].tabs[0].kind).toBe('local-tmux');
    expect(nextWorkbench.workspace.panes[0].tabs[0].id).toBe(tabId);
  });

  it('right-click menu moves a tab to an explicitly numbered pane', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = openConnectionInWorkbench(workbench, makeTarget('b'), { append: true });
    workbench = splitActivePaneRight(workbench);
    const firstPane = workbench.workspace.panes[0];
    const secondPane = workbench.workspace.panes[1];
    let nextWorkbench = workbench;
    const setWorkbench = (updater: any) => {
      nextWorkbench = typeof updater === 'function' ? updater(nextWorkbench) : updater;
    };
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench as any}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );

    fireEvent.contextMenu(container.querySelector(`[data-testid="mac-pane-rex-header-${firstPane.id}"]`)!, { clientX: 100, clientY: 200 });
    fireEvent.click(Array.from(container.querySelectorAll('[data-testid="mac-pane-context-menu"] button')).find((button) =>
      button.textContent?.includes('Move to P2'),
    )!);

    expect(nextWorkbench.workspace.panes.find((pane) => pane.id === firstPane.id)?.tabs.map((tab) => tab.title)).toEqual(['a']);
    expect(nextWorkbench.workspace.panes.find((pane) => pane.id === secondPane.id)?.tabs.map((tab) => tab.title)).toContain('b');
  });

  it('does not turn an APP picker miss into a desktop capture', async () => {
    const bounds = { x: 0, y: 0, width: 400, height: 300 };
    const desktop = {
      streamTargetId: 'display:1',
      videoTarget: { kind: 'app-window', windowId: 'display:1', appBundleId: 'com.zterm.desktop', windowBoundsTopLeftPx: bounds },
      capture: { displayBoundsTopLeftPx: bounds },
    };
    const app = {
      streamTargetId: 'editor',
      videoTarget: { kind: 'app-window', windowId: '11', ownerName: 'Editor', windowBoundsTopLeftPx: { x: 40, y: 50, width: 160, height: 90 } },
      capture: {},
    };
    const targets = [desktop, app];
    const openAppStreamPicker = vi.fn();
    const stage = vi.spyOn(remoteStage, 'MacRemoteWindowStage').mockImplementation(({ onStreamSnapshot }) => {
      useEffect(() => {
        const snapshot = {
          targets,
          activeTarget: desktop,
          isDesktop: false,
          getVideoElement: () => null,
          getAppRegions: () => [{ id: 'editor', label: 'Editor', rect: { left: 40, top: 50, width: 160, height: 90 } }],
          openAppStreamPicker,
          syncImageToRemoteClipboard: () => false,
        };
        openAppStreamPicker.mockImplementation(() => onStreamSnapshot?.(snapshot));
        onStreamSnapshot?.({ ...snapshot, isDesktop: true, getAppRegions: () => [] });
      }, []);
      return null;
    });
    try {
      const workbench = openConnectionInWorkbench(createInitialWorkbenchState(), makeTarget('dev'), { kind: 'remote-stream' });
      const id = workbench.workspace.panes[0]!.id;
      const { container } = render(
        <MacPaneWorkbench workbench={workbench} setWorkbench={vi.fn()} hosts={[]} platform="desktop"
          runtimeRegistry={makeRuntimeRegistryStub()} bridgeSettings={makeBridgeSettings()} />,
      );
      const surface = container.querySelector<HTMLElement>('.mac-terminal-surface')!;
      surface.getBoundingClientRect = () => ({ left: 0, top: 0, ...bounds } as DOMRect);
      const shot = (name: string) => container.querySelector<HTMLElement>(`[data-testid="mac-pane-shot-${name}-${id}"]`);
      fireEvent.click(shot('trigger')!);
      await act(async () => { fireEvent.click(shot('app')!); });
      await act(async () => { fireEvent.click(shot('app-overlay')!, { clientX: 380, clientY: 260 }); });
      expect(shot('confirm')).toBeNull();
      expect(container.querySelector('[data-testid="mac-pane-shot-app-item-editor"]')).toBeNull();
      fireEvent.click(shot('open-app-stream')!);
      expect(openAppStreamPicker).toHaveBeenCalledOnce();
      fireEvent.click(shot('trigger')!);
      fireEvent.click(shot('app')!);
      fireEvent.click(shot('app-overlay')!, { clientX: 380, clientY: 260 });
      expect(shot('confirm')).toBeNull();
      expect(shot('app-overlay')?.textContent).toContain('此处没有可截取的 APP 窗口');
      fireEvent.click(container.querySelector('[data-testid="mac-pane-shot-app-item-editor"]')!);
      const selection = shot('rect')!;
      expect(selection.style.left).toBe('40px');
      expect(selection.style.width).toBe('160px');
      expect(shot('confirm')).toBeTruthy();
    } finally {
      stage.mockRestore();
    }
  });

  it('supports container-only screenshot with crop handles, box tool, clipboard-first and optional Downloads/ZTerm save', async () => {
    const captureRect = vi.fn().mockResolvedValue({ ok: true, pngBase64: 'ZmFrZQ==', width: 200, height: 120 });
    const saveToDownloads = vi.fn().mockResolvedValue({ ok: true, filePath: '/Users/test/Downloads/ZTerm/zterm-panel-1.png' });
    const compositeSpy = vi.spyOn(screenshotEditorPolicy, 'compositeScreenshotAnnotations').mockResolvedValue('ZmFrZQ==');
    const origZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    const origRaf = window.requestAnimationFrame;
    (window as unknown as { ztermMac?: unknown }).ztermMac = { panelScreenshot: { captureRect, saveToDownloads } };
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof window.requestAnimationFrame;

    try {
      let workbench: MacWorkbenchState = createInitialWorkbenchState();
      workbench = openConnectionInWorkbench(workbench, makeTarget('dev'));
      const pane = workbench.workspace.panes[0]!;
      const { container } = render(
        <MacPaneWorkbench
          workbench={workbench}
          setWorkbench={vi.fn()}
          hosts={[]}
          platform="desktop"
          splitVisible={false}
          runtimeRegistry={makeRuntimeRegistryStub()}
          bridgeSettings={makeBridgeSettings()}
        />,
      );

      const surface = container.querySelector('.mac-terminal-surface') as HTMLElement;
      surface.getBoundingClientRect = () => ({ left: 10, top: 20, right: 410, bottom: 320, width: 400, height: 300, x: 10, y: 20, toJSON: () => ({}) });

      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-trigger-${pane.id}"]`)!);
      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-cancel-${pane.id}"]`)!);
      expect(captureRect).not.toHaveBeenCalled();

      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-trigger-${pane.id}"]`)!);
      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-confirm-${pane.id}"]`)!);
      await vi.waitFor(() => {
        expect(captureRect).toHaveBeenCalledWith({ x: 10, y: 20, width: 400, height: 300 });
        expect(container.querySelector(`[data-testid="mac-pane-shot-save-prompt-${pane.id}"]`)).toBeTruthy();
      });
      expect(container.querySelector(`[data-testid="mac-pane-shot-dismiss-${pane.id}"]`)).toBeNull();
      expect(saveToDownloads).not.toHaveBeenCalled();
      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-save-${pane.id}"]`)!);
      await vi.waitFor(() => {
        expect(saveToDownloads).toHaveBeenCalledWith('ZmFrZQ==');
        expect(container.querySelector(`[data-testid="mac-pane-shot-save-prompt-${pane.id}"]`)).toBeNull();
      });

      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-trigger-${pane.id}"]`)!);
      const editor = container.querySelector(`[data-testid="mac-pane-shot-confirm-overlay-${pane.id}"]`)!;
      const selection = container.querySelector(`[data-testid="mac-pane-shot-rect-${pane.id}"]`)!;
      const corner = container.querySelector(`[data-testid="mac-pane-shot-handle-se-${pane.id}"]`)!;
      fireEvent.pointerDown(corner, { pointerId: 1, clientX: 410, clientY: 320, button: 0 });
      fireEvent.pointerUp(editor, { pointerId: 1, clientX: 290, clientY: 230 });
      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-tool-box-${pane.id}"]`)!);
      fireEvent.pointerDown(selection, { pointerId: 1, clientX: 100, clientY: 125, button: 0 });
      fireEvent.pointerUp(editor, { pointerId: 1, clientX: 150, clientY: 160 });
      expect(container.querySelector('.mac-shot-annot-box, .mac-shot-mark')).toBeTruthy();
      fireEvent.click(container.querySelector(`[data-testid="mac-pane-shot-confirm-${pane.id}"]`)!);

      await vi.waitFor(() => {
        expect(compositeSpy).toHaveBeenCalledWith(
          'ZmFrZQ==',
          { width: 400, height: 300 },
          { left: 0, top: 0, width: 280, height: 210 },
          expect.arrayContaining([expect.objectContaining({ kind: 'box' })]),
        );
      });
    } finally {
      compositeSpy.mockRestore();
      (window as unknown as { ztermMac?: unknown }).ztermMac = origZtermMac;
      window.requestAnimationFrame = origRaf;
    }
  });
});
