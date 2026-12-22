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

  it('shows cloud-synced layouts and allows one-shot multi-pane batch expansion', () => {
    const onOpenCloudLayout = vi.fn();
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
        onOpenCloudLayout={onOpenCloudLayout}
        onCommitMultiPaneBatch={onCommitMultiPaneBatch}
      />,
    );

    expect(screen.getByTestId('mac-new-tab-cloud-layout-cloud-1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(onOpenCloudLayout).toHaveBeenCalledWith('cloud-1');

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

  it('shows one canonical shared group card per stream-capable host and deduplicates/hides superseded cloud layouts', () => {
    const studioHost: Host = {
      ...makeHost('h-studio', 'Mac Studio'),
      daemonHostId: 'mac-studio',
      bridgeHost: '100.66.1.82',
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
    const olderStudioCloud = {
      id: 'cloud-studio-v1',
      name: 'Studio Old',
      version: 1,
      updatedAt: 1000,
      primaryItemId: 'i1',
      items: [{ id: 'i1', host: { daemonHostId: 'mac-studio', hostname: '100.66.1.82' }, target: { kind: 'window', appName: 'Safari' } }],
    } as unknown as SyncedWindowGroup;
    const newerOtherCloudV1 = {
      id: 'cloud-other-v1',
      name: 'Other v1',
      version: 1,
      updatedAt: 2000,
      primaryItemId: 'i1',
      items: [{ id: 'i1', host: { daemonHostId: 'linux-box', hostname: '100.77.0.9' }, target: { kind: 'terminal', sessionName: 'main' } }],
    } as unknown as SyncedWindowGroup;
    const newerOtherCloudV2 = {
      id: 'cloud-other-v2',
      name: 'Other v2',
      version: 2,
      updatedAt: 3000,
      primaryItemId: 'i1',
      items: [{ id: 'i1', host: { daemonHostId: 'linux-box', hostname: '100.77.0.9' }, target: { kind: 'terminal', sessionName: 'main' } }],
    } as unknown as SyncedWindowGroup;
    const onBindHost = vi.fn();

    render(
      <MacNewTabHome
        paneId="p1"
        hosts={[studioHost, otherHost, offlineMac, linuxHost]}
        cloudLayouts={[olderStudioCloud, newerOtherCloudV1, newerOtherCloudV2]}
        hostSharedGroups={{
          'h-studio': {
            status: 'live',
            groupId: 'app-group:-10:1:0',
            title: 'App 组合 (2 个窗口)',
            subscriberCount: 2,
            members: [
              { targetId: 't1', title: 'Safari' },
              { targetId: 't2', title: 'iTerm2' },
            ],
            checkedAt: 5000,
          },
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

    const studioCard = screen.getByTestId('mac-new-tab-host-shared-group-h-studio');
    expect(studioCard.textContent).toContain('Safari · iTerm2');
    expect(studioCard.textContent).toContain('正在共享编码 · 2 端');
    fireEvent.click(screen.getByTestId('mac-new-tab-open-shared-group-h-studio'));
    expect(onBindHost).toHaveBeenCalledWith(studioHost, 'remote-stream');

    const winCard = screen.getByTestId('mac-new-tab-host-shared-group-h-win');
    expect(winCard.textContent).toContain('Chrome · WeChat');
    expect(winCard.textContent).toContain('已保存组合');

    expect(screen.queryByTestId('mac-new-tab-host-h-offline')).toBeNull();
    expect(screen.queryByTestId('mac-new-tab-host-h-linux')).toBeNull();
    // Legacy cloud layout for Mac Studio is hidden because Mac Studio has a canonical host shared group.
    expect(screen.queryByTestId('mac-new-tab-cloud-layout-cloud-studio-v1')).toBeNull();
    // Multiple legacy cloud layouts for the same other host collapse to the single newest version.
    expect(screen.queryByTestId('mac-new-tab-cloud-layout-cloud-other-v1')).toBeNull();
    expect(screen.getByTestId('mac-new-tab-cloud-layout-cloud-other-v2')).toBeTruthy();
  });
});
