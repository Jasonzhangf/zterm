// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Host } from '@zterm/shared';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import { MacNewTabHome } from './MacNewTabHome';

function makeHost(id: string, name: string): Host {
  return {
    id,
    createdAt: 1,
    name,
    bridgeHost: '100.64.0.10',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    hostPlatform: 'darwin',
    tags: ['online'],
    pinned: false,
  };
}

const mockCloudGroup = {
  id: 'cloud-1',
  name: '手机同步工作台',
  version: 3,
  updatedAt: '2026-12-20T00:00:00Z',
  windows: [{ panes: [{}, {}] }],
} as unknown as SyncedWindowGroup;

afterEach(() => {
  cleanup();
});

describe('MacNewTabHome', () => {
  it('switches between wide and narrow layout modes based on container width', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[makeHost('h1', 'coder2')]}
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={vi.fn()}
        onOpenConnectionLauncher={vi.fn()}
        onCommitMultiPaneBatch={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mac-empty-pane-chooser-p1').getAttribute('data-layout-mode')).toBe('wide');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 480 });
    cleanup();
    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[makeHost('h1', 'coder2')]}
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={vi.fn()}
        onOpenConnectionLauncher={vi.fn()}
        onCommitMultiPaneBatch={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mac-empty-pane-chooser-p1').getAttribute('data-layout-mode')).toBe('narrow');
  });

  it('hides cloud shared-group auto-restore and allows one-shot multi-pane batch expansion', () => {
    const onCommitMultiPaneBatch = vi.fn();
    const onOpenConnectionLauncher = vi.fn();
    const onOpenNewTab = vi.fn();

    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[makeHost('h1', 'mac-studio'), makeHost('h2', 'coder2')]}
        cloudLayouts={[mockCloudGroup]}
        relayUsername="jason"
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={vi.fn()}
        onOpenConnectionLauncher={onOpenConnectionLauncher}
        onOpenNewTab={onOpenNewTab}
        onCommitMultiPaneBatch={onCommitMultiPaneBatch}
      />,
    );

    expect(screen.queryByTestId('mac-new-tab-cloud-section')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-cloud-layout-cloud-1')).toBeNull();

    fireEvent.click(screen.getByTestId('mac-new-tab-add-host'));
    expect(onOpenConnectionLauncher).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-new-tab-open-another'));
    expect(onOpenNewTab).toHaveBeenCalledTimes(1);

    // Switch to multi-pane mode, select 2 items, and expand atomically in one shot.
    fireEvent.click(screen.getByTestId('mac-new-tab-mode-multi'));
    fireEvent.click(screen.getByTestId('mac-new-tab-host-tui-h1'));
    fireEvent.click(screen.getByTestId('mac-empty-pane-web-p1'));
    fireEvent.change(screen.getByTestId('mac-new-tab-batch-preset'), { target: { value: 'horizontal' } });

    const commitBtn = screen.getByTestId('mac-new-tab-batch-commit') as HTMLButtonElement;
    expect(commitBtn.disabled).toBe(false);
    expect(commitBtn.textContent).toContain('2');
    fireEvent.click(commitBtn);

    expect(onCommitMultiPaneBatch).toHaveBeenCalledTimes(1);
    const [items, preset] = onCommitMultiPaneBatch.mock.calls[0]!;
    expect(items).toHaveLength(2);
    expect(preset).toBe('horizontal');
  });

  it('defaults host stream actions to fullscreen desktop, hides self/loopback/offline/linux, and omits saved shared groups', () => {
    const studioHost: Host = {
      ...makeHost('h-studio', 'Mac Studio'),
      daemonHostId: 'mac-studio',
      bridgeHost: '100.66.1.82',
      hostPlatform: 'darwin',
      tags: ['online'],
    };
    const mbaHost: Host = {
      ...makeHost('h-mba', 'macbookair'),
      daemonHostId: 'macbookair',
      bridgeHost: '100.86.84.63',
      hostPlatform: 'darwin',
      tags: ['online'],
    };
    const loopHost: Host = {
      ...makeHost('h-loop', 'localhost'),
      bridgeHost: '127.0.0.1',
      hostPlatform: 'darwin',
      tags: ['online'],
    };
    const otherHost: Host = {
      ...makeHost('h-win', 'Windows PC'),
      daemonHostId: 'win-box',
      bridgeHost: '100.75.122.121',
      hostPlatform: 'win32',
      tags: ['online'],
    };
    const offlineMac: Host = {
      ...makeHost('h-offline', 'Offline Mac'),
      bridgeHost: '100.66.1.99',
      hostPlatform: 'darwin',
      tags: ['offline'],
    };
    const linuxHost: Host = {
      ...makeHost('h-linux', 'Linux VPS'),
      bridgeHost: '100.66.1.100',
      hostPlatform: 'linux',
      tags: ['online'],
    };
    const onBindHost = vi.fn();

    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[studioHost, mbaHost, loopHost, otherHost, offlineMac, linuxHost]}
        localSelfIdentity={{ daemonHostId: 'mac-studio' }}
        hostSharedGroups={{
          'h-win': {
            status: 'saved',
            groupId: 'saved-app-group:abc',
            title: 'App 组合 (2 个窗口)',
            subscriberCount: 0,
            members: [
              { targetId: 'w1', title: 'Chrome' },
              { targetId: 'w2', title: 'WeChat' },
            ],
            checkedAt: 5000,
          },
        }}
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={onBindHost}
        onOpenConnectionLauncher={vi.fn()}
        onCommitMultiPaneBatch={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('mac-new-tab-cloud-section')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-host-h-studio')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-host-h-loop')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-host-h-offline')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-host-h-linux')).toBeNull();
    expect(screen.getByTestId('mac-new-tab-host-h-mba')).toBeTruthy();
    expect(screen.getByTestId('mac-new-tab-host-h-win')).toBeTruthy();

    // Saved shared groups are NOT shown on host cards.
    expect(screen.queryByTestId('mac-new-tab-host-stream-h-win')).toBeNull();

    expect(screen.queryByTestId('mac-new-tab-open-window')).toBeNull();
    // Default stream button launches fullscreen desktop; standalone button launches standalone picker.
    fireEvent.click(screen.getByTestId('mac-new-tab-host-fullscreen-h-mba'));
    expect(onBindHost).toHaveBeenCalledWith(mbaHost, 'stream:fullscreen');
    fireEvent.click(screen.getByTestId('mac-new-tab-host-standalone-h-mba'));
    expect(onBindHost).toHaveBeenCalledWith(mbaHost, 'stream:standalone');
  });

  it('opens new window ONLY from right-click context menu on host cards', () => {
    const mbaHost: Host = {
      ...makeHost('h-mba', 'MacBook Air'),
      daemonHostId: 'mba-box',
      bridgeHost: '100.66.1.90',
      hostPlatform: 'darwin',
      tags: ['online'],
    };
    const onOpenHostInNewWindow = vi.fn();
    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[mbaHost]}
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={vi.fn()}
        onOpenConnectionLauncher={vi.fn()}
        onOpenHostInNewWindow={onOpenHostInNewWindow}
        onCommitMultiPaneBatch={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('mac-new-tab-open-window')).toBeNull();
    fireEvent.contextMenu(screen.getByTestId('mac-new-tab-host-h-mba'));
    expect(screen.getByTestId('mac-new-tab-host-context-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mac-new-tab-host-menu-open-fullscreen'));
    expect(onOpenHostInNewWindow).toHaveBeenCalledWith(mbaHost, 'stream:fullscreen');
  });

  it('shows direct floating window launch button for touch-screen android-host targets', () => {
    const androidHost: Host = {
      ...makeHost('h-plz', 'OnePlus PLZ110'),
      daemonHostId: 'plz-box',
      bridgeHost: '192.168.0.56',
      bridgePort: 3333,
      hostCapabilities: ['android-host', 'codec:h264'],
      tags: ['online'],
    };
    const onOpenHostInFloatingPortal = vi.fn();
    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[androidHost]}
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={vi.fn()}
        onOpenConnectionLauncher={vi.fn()}
        onOpenHostInFloatingPortal={onOpenHostInFloatingPortal}
        onCommitMultiPaneBatch={vi.fn()}
      />,
    );

    const floatBtn = screen.getByTestId('mac-new-tab-host-floating-h-plz');
    expect(floatBtn.textContent).toBe('悬浮窗打开');
    fireEvent.click(floatBtn);
    expect(onOpenHostInFloatingPortal).toHaveBeenCalledWith(androidHost);
  });
});
