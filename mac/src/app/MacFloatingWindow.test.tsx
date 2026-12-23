import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MacTerminalPane } from './MacTerminalPane';
import { EMPTY_MAC_RUNTIME_STATE } from './runtime/MacRuntimeRegistry';
import type { MacWorkbenchTab } from './workbench';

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
    fireEvent.click(pinBtn);
    expect(onTogglePin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-floating-orb-button'));
    expect(onMinimizeOrb).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-floating-unfloat-button'));
    expect(onExitFloating).toHaveBeenCalledTimes(1);
  });
});
