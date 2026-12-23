import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MacTerminalPane } from './MacTerminalPane';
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
