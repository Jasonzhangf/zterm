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

  it('shows simplified single-window launcher with saved layouts and floating toggle', () => {
    const onOpenConnectionLauncher = vi.fn();
    const onOpenNewTab = vi.fn();
    const onOpenLocalProfile = vi.fn();
    const onBindHost = vi.fn();
    const onOpenHostInFloatingWindow = vi.fn();
    const h1 = makeHost('h1', 'mac-studio');
    const h2 = makeHost('h2', 'coder2');

    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[h1, h2]}
        cloudLayouts={[mockCloudGroup]}
        layoutProfiles={[{ id: 'prof-1', name: '双屏工作台', appTabs: [], activeAppTabId: '', updatedAt: 1 }]}
        relayUsername="jason"
        onSelectTuiQuick={vi.fn()}
        onSelectStreamQuick={vi.fn()}
        onSelectWebQuick={vi.fn()}
        onSelectLocalQuick={vi.fn()}
        onBindHost={onBindHost}
        onOpenHostInFloatingWindow={onOpenHostInFloatingWindow}
        onOpenConnectionLauncher={onOpenConnectionLauncher}
        onOpenNewTab={onOpenNewTab}
        onOpenLocalProfile={onOpenLocalProfile}
      />,
    );

    expect(screen.queryByTestId('mac-new-tab-cloud-section')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-mode-multi')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-batch-preset')).toBeNull();

    fireEvent.click(screen.getByTestId('mac-new-tab-open-local-profile-prof-1'));
    expect(onOpenLocalProfile).toHaveBeenCalledWith('prof-1');

    fireEvent.click(screen.getByTestId('mac-new-tab-add-host'));
    expect(onOpenConnectionLauncher).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mac-new-tab-open-another'));
    expect(onOpenNewTab).toHaveBeenCalledTimes(1);

    // Default docked mode binds into current single window.
    fireEvent.click(screen.getByTestId('mac-new-tab-host-standalone-h1'));
    expect(onBindHost).toHaveBeenCalledWith(h1, 'stream:standalone');

    // Switching to floating mode opens host directly as a floating window.
    fireEvent.click(screen.getByTestId('mac-home-launch-mode-floating'));
    fireEvent.click(screen.getByTestId('mac-new-tab-host-standalone-h2'));
    expect(onOpenHostInFloatingWindow).toHaveBeenCalledWith(h2, 'stream:standalone');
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
});
