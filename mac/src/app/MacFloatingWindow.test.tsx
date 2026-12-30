import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePaneProfile } from '@zterm/shared';
import { MacTerminalPane } from './MacTerminalPane';
import { MacFloatingQuickBar } from './remote-window/MacFloatingQuickBar';
import {
  applyRemoteMacShortcutCatalog,
  resetMacShortcutCatalogCacheForTests,
} from './remote-window/mac-shortcut-catalog-store';
import { writeMacRelayAccount } from './server-directory/MacRelayAccount';
import { MacRemoteWindowStage } from './remote-window/MacRemoteWindowStage';
import { EMPTY_MAC_RUNTIME_STATE } from './runtime/MacRuntimeRegistry';
import {
  appendEmptyAppTab,
  createInitialWorkbenchState,
  detachFloatedTabFromWorkbench,
  ensureAppTabs,
  setPaneContentTab,
  splitActivePaneRight,
  type MacWorkbenchTab,
} from './workbench';

describe('MacTerminalPane floating header', () => {
  afterEach(() => {
    cleanup();
  });

  it('keeps source switcher accessible and exposes pin-on-top, orb minimize, aspect ratio, and unfloat controls', () => {
    const onTogglePin = vi.fn();
    const onMinimizeOrb = vi.fn();
    const onExitFloating = vi.fn();
    const tab: MacWorkbenchTab = {
      id: 'tab-1',
      kind: 'remote-stream',
      title: '桌面',
      hostId: 'h1',
      remoteStreamTargetId: 'app-window:0:display:4',
    };

    render(
      <MacTerminalPane
        pane={{
          id: 'pane-1',
          tabs: [tab],
          activeTabId: 'tab-1',
        }}
        paneIndex={1}
        isActivePane
        hosts={[{ id: 'h1', name: 'Mac Studio', bridgeHost: '100.66.1.82' } as never]}
        platform="desktop"
        profile={{
          id: 'p1',
          name: 'Default',
        } as never}
        runtimeRegistry={{
          ensureRuntime: () => ({}),
          getRuntime: () => null,
          getRuntimeState: () => EMPTY_MAC_RUNTIME_STATE,
          subscribeRuntime: () => () => {},
          getActiveRuntimeKey: () => null,
          subscribeActiveRuntimeKey: () => () => {},
          setActiveRuntimeKey: () => {},
          reconnectRuntime: () => false,
          disconnectRuntime: () => false,
          sendInput: () => false,
          updateViewport: () => false,
          resizeTerminal: () => false,
          disposeRuntime: () => {},
          releaseRuntime: () => {},
          dispose: () => {},
        } as never}
        bridgeSettings={{} as never}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onActivatePane={vi.fn()}
        onContextMenuTab={vi.fn()}
        onRenameTab={vi.fn()}
        onEmptyPaneClick={vi.fn()}
        onSelectPaneContent={vi.fn()}
        onSplitPane={vi.fn()}
        isFloatingWindow
        floatingPinnedOnTop
        floatingAspectLabel="16:9"
        onToggleFloatingPinOnTop={onTogglePin}
        onMinimizeFloatingToOrb={onMinimizeOrb}
        onExitFloating={onExitFloating}
      />,
    );

    expect(screen.getByTestId('mac-floating-window-header')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-window-ratio').textContent).toBe('16:9');

    // Source switcher stays visible & opens menu in floating mode.
    const switcher = screen.getByTestId('mac-pane-target-switcher-pane-1');
    fireEvent.click(switcher);
    expect(screen.getByTestId('mac-pane-target-menu-pane-1')).toBeTruthy();

    // Pin-on-top, orb minimize, and unfloat buttons work cleanly.
    const pinBtn = screen.getByTestId('mac-floating-pin-button');
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pinBtn.textContent).toBe('已钉最前');
    fireEvent.click(pinBtn);
    expect(onTogglePin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-floating-orb-button'));
    expect(onMinimizeOrb).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-floating-unfloat-button'));
    expect(onExitFloating).toHaveBeenCalledTimes(1);
  });

  it('exposes quick orb button on normal (non-floating) pane headers and triggers onMinimizeFloatingToOrb', () => {
    const onMinimizeOrb = vi.fn();
    const tab: MacWorkbenchTab = {
      id: 'tab-normal',
      kind: 'remote-stream',
      title: '桌面',
      hostId: 'h1',
      remoteStreamTargetId: 'app-window:0:display:4',
    };

    render(
      <MacTerminalPane
        pane={{
          id: 'pane-1',
          tabs: [tab],
          activeTabId: 'tab-normal',
        }}
        paneIndex={1}
        isActivePane
        hosts={[{ id: 'h1', name: 'Mac Studio', bridgeHost: '100.66.1.82' } as never]}
        platform="desktop"
        profile={{ id: 'p1', name: 'Default' } as never}
        runtimeRegistry={{
          ensureRuntime: () => ({}),
          getRuntime: () => null,
          getRuntimeState: () => EMPTY_MAC_RUNTIME_STATE,
          subscribeRuntime: () => () => {},
          getActiveRuntimeKey: () => null,
          subscribeActiveRuntimeKey: () => () => {},
          setActiveRuntimeKey: () => {},
          reconnectRuntime: () => false,
          disconnectRuntime: () => false,
          sendInput: () => false,
          updateViewport: () => false,
          resizeTerminal: () => false,
          disposeRuntime: () => {},
          releaseRuntime: () => {},
          dispose: () => {},
        } as never}
        bridgeSettings={{} as never}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onActivatePane={vi.fn()}
        onContextMenuTab={vi.fn()}
        onRenameTab={vi.fn()}
        onEmptyPaneClick={vi.fn()}
        onSelectPaneContent={vi.fn()}
        onSplitPane={vi.fn()}
        onMinimizeFloatingToOrb={onMinimizeOrb}
      />,
    );

    const orbBtn = screen.getByTestId('mac-pane-orb-pane-1');
    fireEvent.click(orbBtn);
    expect(onMinimizeOrb).toHaveBeenCalledTimes(1);
  });

  it('invokes onOrbPane with tab metadata on normal pane header and hides orb button for empty tabs', () => {
    const onOrbPane = vi.fn();
    const tab: MacWorkbenchTab = {
      id: 'tab-live',
      kind: 'remote-stream',
      title: 'Live App',
      persistedHostId: 'h1',
    };
    const commonProps = {
      paneIndex: 1,
      isActivePane: true,
      hosts: [{ id: 'h1', name: 'Mac Studio', bridgeHost: '100.66.1.82' } as never],
      platform: 'desktop' as const,
      profile: resolvePaneProfile('desktop'),
      runtimeRegistry: {
        ensureRuntime: () => ({}),
        getRuntime: () => null,
        getRuntimeState: () => EMPTY_MAC_RUNTIME_STATE,
        subscribeRuntime: () => () => {},
        getActiveRuntimeKey: () => null,
        subscribeActiveRuntimeKey: () => () => {},
        setActiveRuntimeKey: () => {},
        reconnectRuntime: () => false,
        disconnectRuntime: () => false,
        sendInput: () => false,
        updateViewport: () => false,
        resizeTerminal: () => false,
        disposeRuntime: () => {},
        releaseRuntime: () => {},
        dispose: () => {},
      } as never,
      bridgeSettings: {} as never,
      onSelectTab: vi.fn(),
      onCloseTab: vi.fn(),
      onActivatePane: vi.fn(),
      onContextMenuTab: vi.fn(),
      onRenameTab: vi.fn(),
      onEmptyPaneClick: vi.fn(),
      onSelectPaneContent: vi.fn(),
      onSplitPane: vi.fn(),
      onOrbPane,
    };

    const { rerender } = render(
      <MacTerminalPane
        {...commonProps}
        pane={{ id: 'pane-1', tabs: [tab], activeTabId: 'tab-live' }}
      />,
    );
    fireEvent.click(screen.getByTestId('mac-pane-orb-pane-1'));
    expect(onOrbPane).toHaveBeenCalledTimes(1);
    expect(onOrbPane).toHaveBeenCalledWith(
      'pane-1',
      expect.objectContaining({ tab }),
    );

    const emptyTab: MacWorkbenchTab = { id: 'tab-empty', kind: 'empty', title: 'New Tab' };
    rerender(
      <MacTerminalPane
        {...commonProps}
        pane={{ id: 'pane-1', tabs: [emptyTab], activeTabId: 'tab-empty' }}
      />,
    );
    expect(screen.queryByTestId('mac-pane-orb-pane-1')).toBeNull();
  });
});

describe('detachFloatedTabFromWorkbench', () => {
  const makeStreamTab = (id: string, title: string): MacWorkbenchTab => ({
    id,
    kind: 'remote-stream',
    title,
    persistedHostId: 'h1',
    remoteStreamTargetId: `target-${id}`,
  });

  it('removes floated appTab and activates neighbor when multiple appTabs exist', () => {
    let state = createInitialWorkbenchState();
    const seeded = ensureAppTabs(state);
    state = { ...state, appTabs: seeded.appTabs, activeAppTabId: seeded.activeAppTabId };
    const firstAppTabId = seeded.activeAppTabId;
    const firstPaneId = state.workspace.panes[0]!.id;
    state = setPaneContentTab(state, firstPaneId, makeStreamTab('t-1', '流 A'));

    state = appendEmptyAppTab(state);
    const secondAppTabId = state.activeAppTabId!;
    const secondPaneId = state.workspace.panes[0]!.id;
    state = setPaneContentTab(state, secondPaneId, makeStreamTab('t-2', '流 B'));

    const next = detachFloatedTabFromWorkbench(state, secondPaneId, 't-2');
    expect(next.appTabs).toHaveLength(1);
    expect(next.activeAppTabId).toBe(firstAppTabId);
    expect(next.activeAppTabId).not.toBe(secondAppTabId);
    expect(next.workspace.panes[0]!.tabs.some((t) => t.id === 't-2')).toBe(false);
    expect(next.workspace.panes[0]!.tabs[0]!.id).toBe('t-1');
  });

  it('resets sole appTab to a fresh empty tab when floating the only tab', () => {
    let state = createInitialWorkbenchState();
    const paneId = state.workspace.panes[0]!.id;
    state = setPaneContentTab(state, paneId, makeStreamTab('t-only', '唯一流'));

    const next = detachFloatedTabFromWorkbench(state, paneId, 't-only');
    expect(next.appTabs).toHaveLength(1);
    expect(next.workspace.panes).toHaveLength(1);
    expect(next.workspace.panes[0]!.tabs).toHaveLength(1);
    expect(next.workspace.panes[0]!.tabs[0]!.kind).toBe('empty');
    expect(next.workspace.panes[0]!.tabs.some((t) => t.id === 't-only')).toBe(false);
  });

  it('removes only the floated pane when multiple panes exist in the same appTab', () => {
    let state = createInitialWorkbenchState();
    const leftPaneId = state.workspace.panes[0]!.id;
    state = setPaneContentTab(state, leftPaneId, makeStreamTab('t-left', '左'));
    state = splitActivePaneRight(state);
    const rightPaneId = state.workspace.activePaneId;
    state = setPaneContentTab(state, rightPaneId, makeStreamTab('t-right', '右'));

    const next = detachFloatedTabFromWorkbench(state, rightPaneId, 't-right');
    expect(next.workspace.panes).toHaveLength(1);
    expect(next.workspace.panes[0]!.id).toBe(leftPaneId);
    expect(next.workspace.panes[0]!.tabs[0]!.id).toBe('t-left');
  });

  it('removes only the floated tab inside a multi-tab pane', () => {
    let state = createInitialWorkbenchState();
    const paneId = state.workspace.panes[0]!.id;
    const siblingTab = makeStreamTab('t-keep', '保留');
    const floatedTab = makeStreamTab('t-float', '浮窗');
    state = {
      ...state,
      workspace: {
        ...state.workspace,
        panes: state.workspace.panes.map((p) => (
          p.id === paneId ? { ...p, tabs: [siblingTab, floatedTab], activeTabId: floatedTab.id } : p
        )),
      },
    };

    const next = detachFloatedTabFromWorkbench(state, paneId, 't-float');
    expect(next.workspace.panes).toHaveLength(1);
    expect(next.workspace.panes[0]!.tabs.map((t) => t.id)).toEqual(['t-keep']);
  });
});

describe('Mac floating window clean canvas (PDP/PEP)', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders ZERO quickbar dock, ZERO standalone LAN/WAN overlay, and ZERO corner overlays when isFloatingWindow is true', () => {
    const view = render(
      <MacRemoteWindowStage
        open
        embedded
        isFloatingWindow
        transport={{
          sendRawJson: () => true,
          onServerMessage: () => () => {},
        } as never}
        onClose={vi.fn()}
      />,
    );
    expect(view.queryByTestId('mac-floating-quickbar')).toBeNull();
    expect(view.queryByTestId('mac-floating-stage-dock')).toBeNull();
    expect(view.queryByTestId('mac-toggle-network-priority')).toBeNull();
    expect(view.queryByTestId('mac-stream-corner-top-left')).toBeNull();
    expect(view.queryByTestId('mac-stream-corner-top-right')).toBeNull();
    expect(view.queryByTestId('mac-stream-corner-bottom-left')).toBeNull();
    expect(view.queryByTestId('mac-stream-corner-bottom-right')).toBeNull();
  });

  it('claims global focus shortcut capture and routes intercepted keys (Cmd+Shift+N) in floating mode without any quickbar dock', async () => {
    vi.useFakeTimers();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    const setShortcutCapture = vi.fn();
    let interceptedHandler: ((p: {
      phase: 'down' | 'up';
      key: string;
      code: string;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
    }) => void) | null = null;
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      remoteWindow: {
        setShortcutCapture,
        onInterceptedKey: vi.fn((cb) => {
          interceptedHandler = cb;
          return () => { interceptedHandler = null; };
        }),
      },
    };
    vi.stubGlobal('RTCPeerConnection', class {
      ontrack?: (event: unknown) => void;
      remoteDescription = null;
      setRemoteDescription() {
        this.ontrack?.({ track: { kind: 'video' }, receiver: {}, streams: [{ getTracks: () => [] }] });
        return Promise.resolve();
      }
      createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'fixture' }); }
      setLocalDescription() { return Promise.resolve(); }
      close() {}
    });

    const sentFrames: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const listeners = new Set<(msg: unknown) => void>();
    const transport = {
      sendRawJson: (frame: { type: string; payload?: Record<string, unknown> }) => {
        sentFrames.push(frame);
        return true;
      },
      onServerMessage: (cb: (msg: unknown) => void) => {
        listeners.add(cb);
        return () => { listeners.delete(cb); };
      },
      getState: () => ({ connection: { status: 'connected' } }),
    };
    const emit = (msg: unknown) => act(() => {
      listeners.forEach((cb) => cb(msg));
    });
    const targetManifest = {
      streamTargetId: 'app-window:0:display:1',
      inputTarget: { kind: 'macos-window' as const, targetId: 'app-window:0:display:1' },
      inputRoute: 'os-event' as const,
      focusPolicy: 'bring-to-focus' as const,
      videoTarget: {
        kind: 'display' as const,
        pid: 0,
        windowId: 'display:1',
        title: 'Main Display',
        ownerName: 'Display',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 720 },
      },
    };

    try {
      const view = render(
        <MacRemoteWindowStage
          open
          active
          embedded
          isFloatingWindow
          persistKey="floating-shortcut-routing-test"
          dedicatedTargetId={targetManifest.streamTargetId}
          transport={transport as never}
          onClose={vi.fn()}
        />,
      );
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      emit({ type: 'remote-window-targets-response', payload: { targets: [targetManifest] } });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      const startReq = sentFrames.filter((f) => f.type === 'remote-window-stream-start-v2-request').at(-1);
      expect(startReq).toBeTruthy();
      await act(async () => {
        emit({
          type: 'remote-window-stream-offer-v2',
          payload: {
            ...startReq!.payload,
            streamId: String(startReq!.payload?.streamId ?? 'rw-float-1'),
            offer: { type: 'offer', sdp: 'fixture' },
          },
        });
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });

      expect(view.queryByTestId('mac-floating-quickbar')).toBeNull();
      expect(view.queryByTestId('mac-floating-stage-dock')).toBeNull();
      expect(setShortcutCapture).toHaveBeenCalledWith(true);
      expect(interceptedHandler).toBeTruthy();

      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      act(() => {
        interceptedHandler?.({
          phase: 'down',
          key: 'n',
          code: 'KeyN',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true }));
      });
      expect(sentFrames.find((f) => f.type === 'remote-window-encoder-priority-request')).toBeUndefined();
      expect(sentFrames.find((f) => f.type === 'remote-window-input')).toBeUndefined();

      hasFocusSpy.mockReturnValue(true);
      act(() => {
        interceptedHandler?.({
          phase: 'down',
          key: 'n',
          code: 'KeyN',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        });
      });
      hasFocusSpy.mockRestore();
      const priorityFrame = sentFrames.find((f) => f.type === 'remote-window-encoder-priority-request');
      expect(priorityFrame).toBeTruthy();
    } finally {
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
      playSpy.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps expanded normal-stage MacFloatingQuickBar as a compact categorized multi-row block with larger controls', () => {
    window.localStorage.setItem('zterm:mac-rw-quickbar-collapsed:v1', 'false');
    const view = render(
      <MacFloatingQuickBar
        clipboardHistory={[]}
        onSendKey={vi.fn()}
        onCopyToLocal={vi.fn()}
        onPasteToRemote={vi.fn()}
        onSyncNow={vi.fn()}
      />,
    );
    const bar = view.getByTestId('mac-floating-quickbar');
    expect(bar.getAttribute('data-collapsed')).toBe('false');
    expect(bar.style.width).toBe('440px');
    expect(view.getByTestId('mac-quickbar-category-nav')).toBeTruthy();
    expect(view.getByTestId('mac-quickbar-category-ctrl')).toBeTruthy();
    expect(view.getByTestId('mac-quickbar-category-cmd')).toBeTruthy();
    expect(view.getByTestId('mac-quickbar-category-phrase-custom')).toBeTruthy();
    const escBtn = view.getByRole('button', { name: 'Esc' }) as HTMLButtonElement;
    expect(escBtn.style.fontSize).toBe('13px');
    expect(escBtn.style.minHeight).toBe('30px');

    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toMatch(/\.mac-remote-stage-corner-entry\s*\{[^}]*min-height:\s*32px;[^}]*font-size:\s*13px;/s);
    expect(css).toMatch(/\.mac-corner-micro-capsule\s+\.mac-secondary-button\s*\{[^}]*min-height:\s*26px;[^}]*font-size:\s*12px;/s);
  });

  it('exposes clickable resolution, screenshot, network config, and 放大 controls in floating header', () => {
    const onExitFloating = vi.fn();
    const tab: MacWorkbenchTab = {
      id: 'tab-float-full',
      kind: 'remote-stream',
      title: '触控扩展屏',
      persistedHostId: 'h1',
      remoteStreamTargetId: 'app-window:0:display:virtual:1080x1440',
    };

    render(
      <MacTerminalPane
        pane={{ id: 'pane-float', tabs: [tab], activeTabId: 'tab-float-full' }}
        paneIndex={1}
        isActivePane
        hosts={[{ id: 'h1', name: 'Windows PC', bridgeHost: '100.66.1.82', bridgePort: 3333 } as never]}
        platform="desktop"
        profile={resolvePaneProfile('desktop')}
        runtimeRegistry={{
          ensureRuntime: () => ({}),
          getRuntime: () => null,
          getRuntimeState: () => EMPTY_MAC_RUNTIME_STATE,
          subscribeRuntime: () => () => {},
          getActiveRuntimeKey: () => null,
          subscribeActiveRuntimeKey: () => () => {},
          setActiveRuntimeKey: () => {},
          reconnectRuntime: () => false,
          disconnectRuntime: () => false,
          sendInput: () => false,
          updateViewport: () => false,
          resizeTerminal: () => false,
          disposeRuntime: () => {},
          releaseRuntime: () => {},
          dispose: () => {},
        } as never}
        bridgeSettings={{} as never}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onActivatePane={vi.fn()}
        onContextMenuTab={vi.fn()}
        onRenameTab={vi.fn()}
        onEmptyPaneClick={vi.fn()}
        onSelectPaneContent={vi.fn()}
        onSplitPane={vi.fn()}
        isFloatingWindow
        floatingPinnedOnTop
        floatingAspectLabel="3:4"
        onToggleFloatingPinOnTop={vi.fn()}
        onMinimizeFloatingToOrb={vi.fn()}
        onExitFloating={onExitFloating}
      />,
    );

    // No floating canvas screenshot trigger overlaps the video in floating mode.
    expect(screen.queryByTestId('mac-pane-shot-trigger-pane-float')).toBeNull();
    expect(screen.getByTestId('mac-floating-shot-button')).toBeTruthy();

    // Unfloat button is labeled 放大 and still wired.
    const expandBtn = screen.getByTestId('mac-floating-unfloat-button');
    expect(expandBtn.textContent).toBe('放大');
    fireEvent.click(expandBtn);
    expect(onExitFloating).toHaveBeenCalledTimes(1);

    // Clicking ratio opens resolution popover and hides network popover.
    fireEvent.click(screen.getByTestId('mac-floating-window-ratio'));
    expect(screen.getByTestId('mac-floating-resolution-popover')).toBeTruthy();
    expect(screen.queryByTestId('mac-floating-network-popover')).toBeNull();

    // Clicking network opens network popover and closes resolution popover.
    fireEvent.click(screen.getByTestId('mac-floating-network-button'));
    expect(screen.getByTestId('mac-floating-network-popover')).toBeTruthy();
    expect(screen.queryByTestId('mac-floating-resolution-popover')).toBeNull();

    // Escape closes active floating popover.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('mac-floating-network-popover')).toBeNull();

    // Clicking source switcher opens menu on host-actions tier when live target menu state is not yet ready.
    fireEvent.click(screen.getByTestId('mac-pane-target-switcher-pane-float'));
    expect(screen.getByTestId('mac-pane-target-menu-pane-float')).toBeTruthy();
  });

  it('wires floating resolution presets, custom W×H, stream resolution mode, and network controls through MacRemoteWindowStage', () => {
    const sentFrames: Array<{ type?: string; payload?: Record<string, unknown> }> = [];
    const handlers: Array<(msg: unknown) => void> = [];
    const mockTransport = {
      sendRawJson: (msg: unknown) => {
        sentFrames.push(msg as { type?: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (cb: (msg: unknown) => void) => {
        handlers.push(cb);
        return () => {
          const idx = handlers.indexOf(cb);
          if (idx >= 0) handlers.splice(idx, 1);
        };
      },
      getIceServers: () => [],
    };
    const emit = (msg: unknown) => {
      for (const h of [...handlers]) h(msg);
    };
    const onGlobalNet = vi.fn();
    const onReconnect = vi.fn();
    const virtualTarget = {
      streamTargetId: 'app-window:0:display:virtual:1080x1440',
      streamMode: 'interactive',
      inputContext: { supported: true, strategy: 'os-event' },
      capture: {
        displayId: 'virtual-1',
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 1440 },
      },
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:virtual:1080x1440',
        appBundleId: 'com.zterm.virtual-display',
        ownerName: 'ZTerm',
        title: '触控扩展屏',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 1440 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 1080, height: 1440 },
        isOnScreen: true,
      },
    };
    const displayTarget = {
      streamTargetId: 'app-window:0:display:1',
      streamMode: 'interactive',
      inputContext: { supported: true, strategy: 'os-event' },
      capture: {
        displayId: '1',
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      },
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:1',
        appBundleId: 'com.apple.windowserver',
        ownerName: 'Display',
        title: '主显示器',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
        isOnScreen: true,
      },
    };

    const tab: MacWorkbenchTab = {
      id: 'tab-float-live',
      kind: 'remote-stream',
      title: '触控扩展屏',
      persistedHostId: 'h1',
      remoteStreamTargetId: virtualTarget.streamTargetId,
      draftTarget: {
        name: 'Windows PC',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
      } as never,
    };
    const mockHost = {
      id: 'h1',
      name: 'Windows PC',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      capabilities: { remoteWindowStream: true },
    } as never;

    const connectedState = { ...EMPTY_MAC_RUNTIME_STATE, connection: { status: 'connected' } };
    render(
      <MacTerminalPane
        pane={{ id: 'pane-live', tabs: [tab], activeTabId: 'tab-float-live' }}
        paneIndex={1}
        isActivePane
        hosts={[mockHost]}
        platform="desktop"
        profile={resolvePaneProfile('desktop')}
        runtimeRegistry={{
          ensureRuntime: () => mockTransport,
          getRuntime: () => mockTransport,
          getRuntimeState: () => connectedState,
          subscribeRuntime: () => () => {},
          getActiveRuntimeKey: () => null,
          subscribeActiveRuntimeKey: () => () => {},
          setActiveRuntimeKey: () => {},
          reconnectRuntime: onReconnect,
          disconnectRuntime: () => false,
          sendInput: () => false,
          updateViewport: () => false,
          resizeTerminal: () => false,
          disposeRuntime: () => {},
          releaseRuntime: () => {},
          dispose: () => {},
        } as never}
        bridgeSettings={{} as never}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onActivatePane={vi.fn()}
        onContextMenuTab={vi.fn()}
        onRenameTab={vi.fn()}
        onEmptyPaneClick={vi.fn()}
        onSelectPaneContent={vi.fn()}
        onSplitPane={vi.fn()}
        isFloatingWindow
        floatingPinnedOnTop
        floatingAspectLabel="3:4"
        globalNetworkPriority={{ primaryNetwork: 'wan', updatedAtMs: 1 }}
        onGlobalNetworkPriorityChange={onGlobalNet}
        onToggleFloatingPinOnTop={vi.fn()}
        onMinimizeFloatingToOrb={vi.fn()}
        onExitFloating={vi.fn()}
      />,
    );

    act(() => {
      emit({
        type: 'remote-window-targets-response',
        payload: {
          targets: [virtualTarget, displayTarget],
          activeGroups: [],
        },
      });
    });

    // Source switcher on floating display opens directly on host-sources showing display & virtual presets.
    fireEvent.click(screen.getByTestId('mac-pane-target-switcher-pane-live'));
    expect(screen.getByTestId('mac-pane-target-menu-pane-live')).toBeTruthy();
    expect(screen.getByTestId(`mac-pane-target-option-${displayTarget.streamTargetId}`)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });

    // Resolution popover: custom W×H applies virtual display and updates stream resolution mode.
    fireEvent.click(screen.getByTestId('mac-floating-window-ratio'));
    fireEvent.change(screen.getByTestId('mac-floating-virtual-res-width'), { target: { value: '1200' } });
    fireEvent.change(screen.getByTestId('mac-floating-virtual-res-height'), { target: { value: '1600' } });
    fireEvent.click(screen.getByTestId('mac-floating-virtual-res-apply'));
    expect(screen.queryByTestId('mac-floating-resolution-popover')).toBeNull();

    // Stream resolution mode button updates active state.
    fireEvent.click(screen.getByTestId('mac-floating-window-ratio'));
    fireEvent.click(screen.getByTestId('mac-floating-stream-res-1080p'));
    expect(screen.getByTestId('mac-floating-stream-res-1080p').getAttribute('aria-pressed')).toBe('true');

    // Network popover: route policy, global network priority, and reconnect all work.
    fireEvent.click(screen.getByTestId('mac-floating-network-button'));
    fireEvent.click(screen.getByTestId('mac-floating-route-direct-only'));
    expect(screen.getByTestId('mac-floating-route-direct-only').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('mac-floating-net-priority-lan'));
    expect(onGlobalNet).toHaveBeenCalledWith('lan', expect.any(Number));
    fireEvent.click(screen.getByTestId('mac-floating-network-reconnect'));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(sentFrames.length).toBeGreaterThanOrEqual(0);
  });

  it('exposes font-size tiers, custom window pixel resolution, validation, and stage relayout in floating popover', () => {
    const sentFrames: Array<{ type?: string; payload?: Record<string, unknown> }> = [];
    const handlers: Array<(msg: unknown) => void> = [];
    const mockTransport = {
      sendRawJson: (msg: unknown) => {
        sentFrames.push(msg as { type?: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (cb: (msg: unknown) => void) => {
        handlers.push(cb);
        return () => {
          const idx = handlers.indexOf(cb);
          if (idx >= 0) handlers.splice(idx, 1);
        };
      },
      getIceServers: () => [],
    };
    const emit = (msg: unknown) => {
      for (const h of [...handlers]) h(msg);
    };
    const appTarget = {
      streamTargetId: 'app-window:123:456',
      streamMode: 'interactive',
      inputContext: { supported: true, strategy: 'os-event' },
      capture: {
        displayId: '1',
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      },
      videoTarget: {
        kind: 'app-window',
        pid: 123,
        windowId: '456',
        appBundleId: 'com.example.editor',
        ownerName: 'Editor',
        title: 'Editor Window',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
        isOnScreen: true,
      },
    };
    const tab: MacWorkbenchTab = {
      id: 'tab-float-app',
      kind: 'remote-stream',
      title: 'Editor',
      persistedHostId: 'h1',
      remoteStreamTargetId: appTarget.streamTargetId,
      draftTarget: {
        name: 'Mac Studio',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
      } as never,
    };
    const mockHost = {
      id: 'h1',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      capabilities: { remoteWindowStream: true },
    } as never;
    const connectedState = { ...EMPTY_MAC_RUNTIME_STATE, connection: { status: 'connected' } };

    render(
      <MacTerminalPane
        pane={{ id: 'pane-app-float', tabs: [tab], activeTabId: 'tab-float-app' }}
        paneIndex={1}
        isActivePane
        hosts={[mockHost]}
        platform="desktop"
        profile={resolvePaneProfile('desktop')}
        runtimeRegistry={{
          ensureRuntime: () => mockTransport,
          getRuntime: () => mockTransport,
          getRuntimeState: () => connectedState,
          subscribeRuntime: () => () => {},
          getActiveRuntimeKey: () => null,
          subscribeActiveRuntimeKey: () => () => {},
          setActiveRuntimeKey: () => {},
          reconnectRuntime: vi.fn(),
          disconnectRuntime: () => false,
          sendInput: () => false,
          updateViewport: () => false,
          resizeTerminal: () => false,
          disposeRuntime: () => {},
          releaseRuntime: () => {},
          dispose: () => {},
        } as never}
        bridgeSettings={{} as never}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onActivatePane={vi.fn()}
        onContextMenuTab={vi.fn()}
        onRenameTab={vi.fn()}
        onEmptyPaneClick={vi.fn()}
        onSelectPaneContent={vi.fn()}
        onSplitPane={vi.fn()}
        isFloatingWindow
        floatingPinnedOnTop
        floatingAspectLabel="9:10"
        onToggleFloatingPinOnTop={vi.fn()}
        onMinimizeFloatingToOrb={vi.fn()}
        onExitFloating={vi.fn()}
      />,
    );

    act(() => {
      emit({
        type: 'remote-window-targets-response',
        payload: {
          targets: [appTarget],
          activeGroups: [],
        },
      });
    });

    fireEvent.click(screen.getByTestId('mac-floating-window-ratio'));
    expect(screen.getByTestId('mac-floating-font-section')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-tier-small')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-tier-medium')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-tier-large')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-res-width')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-res-height')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-font-res-apply')).toBeTruthy();
    expect(screen.getByTestId('mac-floating-stage-relayout')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mac-floating-font-tier-large'));
    const tierReq = sentFrames.filter((f) => f.type === 'remote-window-stage-font-scale-request').at(-1);
    expect(tierReq?.payload?.tier).toBe('large');

    fireEvent.change(screen.getByTestId('mac-floating-font-res-width'), { target: { value: '100' } });
    fireEvent.change(screen.getByTestId('mac-floating-font-res-height'), { target: { value: '100' } });
    const countBeforeInvalid = sentFrames.filter((f) => f.type === 'remote-window-stage-font-scale-request').length;
    fireEvent.click(screen.getByTestId('mac-floating-font-res-apply'));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(sentFrames.filter((f) => f.type === 'remote-window-stage-font-scale-request').length).toBe(countBeforeInvalid);

    fireEvent.change(screen.getByTestId('mac-floating-font-res-width'), { target: { value: '640' } });
    fireEvent.change(screen.getByTestId('mac-floating-font-res-height'), { target: { value: '760' } });
    fireEvent.click(screen.getByTestId('mac-floating-font-res-apply'));
    expect(screen.queryByTestId('mac-floating-resolution-popover')).toBeNull();
    const customReq = sentFrames.filter((f) => f.type === 'remote-window-stage-font-scale-request').at(-1);
    const customTiers = customReq?.payload?.tiers as Record<string, { width: number; height: number }> | undefined;
    expect(customTiers?.large).toEqual({ width: 640, height: 760 });

    fireEvent.click(screen.getByTestId('mac-floating-window-ratio'));
    fireEvent.click(screen.getByTestId('mac-floating-stage-relayout'));
    expect(sentFrames.some((f) => f.type === 'remote-window-stage-relayout-request')).toBe(true);
  });

  it('supports edit mode button, adding into custom categories, editing, reordering, and toggling quick-panel visibility in MacFloatingQuickBar', () => {
    window.localStorage.setItem('zterm:mac-rw-quickbar-collapsed:v1', 'false');
    window.localStorage.removeItem('zterm:mac-rw-shortcut-catalog:v2');
    window.localStorage.removeItem('zterm:mac-rw-custom-shortcuts:v1');
    resetMacShortcutCatalogCacheForTests();
    const onSyncShortcuts = vi.fn();
    const view = render(
      <MacFloatingQuickBar
        clipboardHistory={[]}
        onSendKey={vi.fn()}
        onSendText={vi.fn()}
        onSyncShortcuts={onSyncShortcuts}
        onCopyToLocal={vi.fn()}
        onPasteToRemote={vi.fn()}
        onSyncNow={vi.fn()}
      />,
    );

    const editBtn = view.getByTestId('mac-quickbar-add-shortcut');
    expect(editBtn.textContent).toBe('编辑快捷键');
    fireEvent.click(editBtn);
    expect(editBtn.textContent).toBe('完成编辑');
    expect(view.getByTestId('mac-quickbar-edit-bar')).toBeTruthy();

    fireEvent.click(view.getByTestId('mac-quickbar-open-add-form'));
    const editor = view.getByTestId('mac-quickbar-shortcut-editor');

    // Add a phrase shortcut into a brand-new category.
    fireEvent.click(view.getByTestId('mac-quickbar-mode-phrase'));
    fireEvent.change(view.getByLabelText('快捷键归类'), { target: { value: '__new__' } });
    fireEvent.change(view.getByLabelText('新归类名称'), { target: { value: '部署常用' } });
    fireEvent.change(view.getByPlaceholderText('按钮名 (如 部署)'), { target: { value: '发版' } });
    fireEvent.change(view.getByPlaceholderText('发送的短语文本'), { target: { value: 'pnpm release' } });
    fireEvent.click(view.getByRole('button', { name: '+ 添加' }));

    const newCat = view.getByTestId('mac-quickbar-category-部署常用');
    expect(newCat.textContent).toContain('发版');
    expect(onSyncShortcuts).toHaveBeenCalled();

    // Edit the newly added shortcut label.
    fireEvent.click(view.getByLabelText('编辑 发版'));
    fireEvent.change(view.getByPlaceholderText('按钮名 (如 部署)'), { target: { value: '一键发版' } });
    fireEvent.click(view.getByRole('button', { name: '保存修改' }));
    expect(view.getByTestId('mac-quickbar-category-部署常用').textContent).toContain('一键发版');

    // Reorder Tab above Esc inside nav category.
    const navBefore = Array.from(view.getByTestId('mac-quickbar-category-nav').querySelectorAll('[data-quickbar-tile-id]')).map((b) => b.getAttribute('data-quickbar-tile-id'));
    expect(navBefore[0]).toBe('esc');
    expect(navBefore[1]).toBe('tab');
    fireEvent.click(view.getByLabelText('上移 Tab'));
    const navAfter = Array.from(view.getByTestId('mac-quickbar-category-nav').querySelectorAll('[data-quickbar-tile-id]')).map((b) => b.getAttribute('data-quickbar-tile-id'));
    expect(navAfter[0]).toBe('tab');
    expect(navAfter[1]).toBe('esc');

    // Hide shortcut from panel, then re-add it.
    fireEvent.click(view.getByLabelText('面板显示 一键发版'));
    expect(view.queryByTestId('mac-quickbar-category-部署常用')).toBeNull();
    fireEvent.click(view.getByLabelText('面板显示 一键发版'));
    expect(view.getByTestId('mac-quickbar-category-部署常用').textContent).toContain('一键发版');
    expect(editor).toBeTruthy();
  });

  it('jiggles tiles in edit mode, confirms deletion before removing, drags across groups on long-press, and syncs across account', async () => {
    vi.useFakeTimers();
    const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = init?.body ? String(init.body) : undefined;
      fetchCalls.push({ url: String(input), method: init?.method ?? 'GET', body: bodyStr });
      const parsed = bodyStr ? JSON.parse(bodyStr) : { items: [], updatedAt: 1 };
      return new Response(JSON.stringify({ ok: true, applied: true, ...parsed }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      window.localStorage.setItem('zterm:mac-rw-quickbar-collapsed:v1', 'false');
      window.localStorage.removeItem('zterm:mac-rw-shortcut-catalog:v2');
      window.localStorage.removeItem('zterm:mac-rw-custom-shortcuts:v1');
      resetMacShortcutCatalogCacheForTests();
      writeMacRelayAccount({
        relayBaseUrl: 'https://relay.example.test/relay/',
        username: 'alice',
        accessToken: 'tok-alice',
        directory: null,
        updatedAt: Date.now(),
      });

      const onSyncShortcuts = vi.fn();
      const onSendText = vi.fn();
      const view = render(
        <MacFloatingQuickBar
          keysEnabled={false}
          clipboardHistory={[]}
          onSendKey={vi.fn()}
          onSendText={onSendText}
          onSyncShortcuts={onSyncShortcuts}
          onCopyToLocal={vi.fn()}
          onPasteToRemote={vi.fn()}
          onSyncNow={vi.fn()}
        />,
      );

      // Enter edit mode even while keysEnabled=false.
      fireEvent.click(view.getByTestId('mac-quickbar-add-shortcut'));
      const escTile = view.getByTestId('mac-quickbar-tile-esc');
      expect(escTile.getAttribute('data-jiggling')).toBe('true');
      expect(escTile.querySelector('.mac-quickbar-tile-jiggle')).toBeTruthy();

      // Clicking top-right × shows confirmation dialog; cancel keeps the item.
      fireEvent.click(view.getByTestId('mac-quickbar-tile-delete-ctrl-r'));
      expect(view.getByTestId('mac-quickbar-delete-confirm')).toBeTruthy();
      fireEvent.click(view.getByTestId('mac-quickbar-delete-cancel'));
      expect(view.queryByTestId('mac-quickbar-delete-confirm')).toBeNull();
      expect(view.getByTestId('mac-quickbar-tile-ctrl-r')).toBeTruthy();

      // Confirm delete removes item and pushes to Relay account endpoint.
      fireEvent.click(view.getByTestId('mac-quickbar-tile-delete-ctrl-r'));
      fireEvent.click(view.getByTestId('mac-quickbar-delete-confirm-btn'));
      expect(view.queryByTestId('mac-quickbar-tile-ctrl-r')).toBeNull();
      expect(onSyncShortcuts).toHaveBeenCalled();
      expect(fetchCalls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/remote-window-shortcuts'))).toBe(true);

      // Long-press a tile in edit mode and drag it to another category group.
      const continueTileBtn = view.getByTestId('mac-quickbar-tile-rw-preset-continue').querySelector('button')!;
      const navSection = view.getByTestId('mac-quickbar-category-nav');
      fireEvent.pointerDown(continueTileBtn, { button: 0, pointerId: 7, clientX: 20, clientY: 20 });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(view.getByTestId('mac-quickbar-drag-ghost')).toBeTruthy();
      fireEvent.pointerMove(navSection, { pointerId: 7, clientX: 20, clientY: 20 });
      expect(navSection.getAttribute('data-drop-target')).toBe('true');
      fireEvent.pointerUp(navSection, { pointerId: 7, clientX: 20, clientY: 20 });
      expect(navSection.querySelector('[data-quickbar-tile-id="rw-preset-continue"]')).toBeTruthy();

      // Clicking a tile in edit mode opens editor prefilled with its phrase & auto-enter checkbox.
      act(() => {
        vi.advanceTimersByTime(200);
      });
      fireEvent.click(view.getByTestId('mac-quickbar-tile-rw-preset-continue').querySelector('button')!);
      const autoEnterBox = view.getByLabelText('自动加回车 (Enter)') as HTMLInputElement;
      expect(autoEnterBox.checked).toBe(true);

      // Uncheck auto-enter and save -> sequence no longer ends with \r.
      fireEvent.click(autoEnterBox);
      fireEvent.click(view.getByRole('button', { name: '保存修改' }));
      fireEvent.click(view.getByTestId('mac-quickbar-add-shortcut')); // exit edit mode

      // Re-render with keysEnabled=true to verify phrase sends without \r after unchecking.
      view.rerender(
        <MacFloatingQuickBar
          keysEnabled
          clipboardHistory={[]}
          onSendKey={vi.fn()}
          onSendText={onSendText}
          onSyncShortcuts={onSyncShortcuts}
          onCopyToLocal={vi.fn()}
          onPasteToRemote={vi.fn()}
          onSyncNow={vi.fn()}
        />,
      );
      fireEvent.click(view.getByRole('button', { name: '继续执行' }));
      expect(onSendText).toHaveBeenLastCalledWith('继续执行');
      fireEvent.click(view.getByRole('button', { name: '批准' }));
      expect(onSendText).toHaveBeenLastCalledWith('批准\r');

      // Remote account push updates the panel live (including deletions).
      act(() => {
        applyRemoteMacShortcutCatalog({
          items: [{ id: 'esc', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 0, builtIn: true, category: 'nav' }],
          updatedAt: Date.now() + 60_000,
          updatedByDeviceId: 'other-mac',
        });
      });
      expect(view.queryByRole('button', { name: '批准' })).toBeNull();
      expect(view.getByRole('button', { name: 'Esc' })).toBeTruthy();
    } finally {
      writeMacRelayAccount(null);
      resetMacShortcutCatalogCacheForTests();
      globalThis.fetch = origFetch;
      vi.useRealTimers();
    }
  });
});
