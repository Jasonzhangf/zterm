// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Host } from '../lib/types';
import { recordRemoteStreamHistory } from '@zterm/shared';
import { ConnectionsPage, type ConnectionsHomeActiveSession } from './ConnectionsPage';

function makeSavedHost(overrides: Partial<Host> = {}): Host {
  return {
    id: overrides.id || 'host-tailscale-a',
    createdAt: overrides.createdAt || 1,
    name: overrides.name || 'Mac Studio Tailscale',
    bridgeHost: overrides.bridgeHost ?? '100.66.1.82',
    bridgePort: overrides.bridgePort ?? 3333,
    daemonHostId: overrides.daemonHostId ?? 'mac-studio',
    sessionName: overrides.sessionName ?? '',
    authToken: overrides.authToken ?? 'token-a',
    authType: overrides.authType ?? 'password',
    password: overrides.password,
    privateKey: overrides.privateKey,
    autoCommand: overrides.autoCommand ?? '',
    tags: overrides.tags ?? ['tailscale'],
    pinned: overrides.pinned ?? false,
    lastConnected: overrides.lastConnected ?? 2,
    relayEndpointCandidates: overrides.relayEndpointCandidates ?? [],
  };
}

function makeActiveSession(overrides: Partial<ConnectionsHomeActiveSession> = {}): ConnectionsHomeActiveSession {
  return {
    id: overrides.id || 'session-live-a',
    title: overrides.title || 'zterm',
    connectionName: overrides.connectionName || 'Mac Studio Tailscale',
    bridgeHost: overrides.bridgeHost || '100.66.1.82',
    bridgePort: overrides.bridgePort || 3333,
    daemonHostId: overrides.daemonHostId || 'mac-studio',
    sessionName: overrides.sessionName || 'zterm',
    state: overrides.state || 'connected',
    resolvedEndpoint: overrides.resolvedEndpoint,
    resolvedPath: overrides.resolvedPath,
    customName: overrides.customName,
  };
}

describe('ConnectionsPage server home', () => {
  afterEach(cleanup);

  it('shows configured servers and active sessions without embedding Relay login on Home', () => {
    const onResumeSession = vi.fn();
    const onOpenSavedConnection = vi.fn();
    const onOpenSettings = vi.fn();
    const onAddConnection = vi.fn();
    const savedHost = makeSavedHost();
    const activeSession = makeActiveSession();

    render(
      <ConnectionsPage
        savedConnections={[savedHost]}
        activeSessions={[activeSession]}
        activeSessionId={activeSession.id}
        onResumeSession={onResumeSession}
        onOpenSavedConnection={onOpenSavedConnection}
        onOpenSettings={onOpenSettings}
        onAddConnection={onAddConnection}
      />,
    );

    expect(screen.getByTestId('connections-home')).toBeTruthy();
    expect(screen.getByTestId('connections-home-header')).toBeTruthy();
    expect(screen.getByTestId('active-session-list')).toBeTruthy();
    expect(screen.getByTestId('saved-connection-list')).toBeTruthy();
    expect(screen.getByText('Mac Studio Tailscale')).toBeTruthy();
    expect(screen.getByText('100.66.1.82:3333')).toBeTruthy();
    expect(screen.getAllByText('Tailscale 线路').length).toBeGreaterThan(0);
    expect(screen.getByTestId('saved-connection-row')).toBeTruthy();
    expect(screen.getByTestId('active-session-row')).toBeTruthy();
    expect(screen.getByRole('button', { name: '设置和升级' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '配置服务器' })).toBeTruthy();
    expect(screen.queryByLabelText('Relay account')).toBeNull();
    expect(screen.queryByLabelText('Relay password')).toBeNull();
    expect(screen.queryByTestId('relay-fixed-host')).toBeNull();
    expect(screen.queryByText('Relay routes')).toBeNull();
    expect(screen.queryByText('All servers')).toBeNull();
    expect(screen.queryByText('Open selected groups')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '恢复 zterm' }));
    expect(onResumeSession).toHaveBeenCalledWith(activeSession.id);
    fireEvent.click(screen.getByRole('button', { name: '打开 Mac Studio Tailscale' }));
    expect(onOpenSavedConnection).toHaveBeenCalledWith(savedHost);
    fireEvent.click(screen.getByRole('button', { name: '配置服务器' }));
    expect(onAddConnection).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
  });

  it('opens a route-aware saved server row directly when it has relay-rtc candidates', () => {
    const onOpenSavedConnection = vi.fn();
    const savedHost = makeSavedHost({
      relayHostId: 'mac-studio',
      relayEndpointCandidates: [
        {
          id: 'direct:tailscale:mac-studio',
          kind: 'tailscale',
          host: 'mac-studio.tailnet.ts.net',
          port: 3333,
          authRequired: true,
          lastSeenAt: '2026-07-16T10:00:00.000Z',
        },
        {
          id: 'relay-rtc:mac-studio',
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
          authRequired: true,
          lastSeenAt: '2026-07-16T10:00:00.000Z',
        },
      ],
    });

    render(
      <ConnectionsPage
        savedConnections={[savedHost]}
        onOpenSavedConnection={onOpenSavedConnection}
        onOpenSettings={vi.fn()}
      />,
    );

    expect(screen.getAllByText('自动线路').length).toBeGreaterThan(0);
    expect(screen.queryByText('Relay 可用')).toBeNull();
    expect(screen.getAllByText('自动线路').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('saved-connection-relay-button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Mac Studio Tailscale with Relay' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '打开 Mac Studio Tailscale' }));
    expect(onOpenSavedConnection).toHaveBeenCalledWith(savedHost);
  });

  it('renders a relay-only server row with daemon identity instead of an empty endpoint', () => {
    render(
      <ConnectionsPage
        savedConnections={[makeSavedHost({
          id: 'relay-device-a',
          name: 'Windows Office',
          bridgeHost: '',
          daemonHostId: 'windows-office',
          relayHostId: 'windows-office',
          bridgePort: 3333,
          tags: [],
          relayEndpointCandidates: [{
            id: 'relay-rtc:windows-office',
            kind: 'relay-rtc',
            relayHostId: 'windows-office',
            authRequired: true,
            lastSeenAt: '2026-07-16T10:00:00.000Z',
          }],
        })]}
        onOpenSettings={vi.fn()}
      />,
    );

    expect(screen.getByText('Windows Office')).toBeTruthy();
    expect(screen.getByText('windows-office:3333')).toBeTruthy();
    expect(screen.getAllByText('自动线路').length).toBeGreaterThan(0);
  });

  it('keeps Home useful when no server has been configured yet', () => {
    const onOpenSettings = vi.fn();
    render(<ConnectionsPage onOpenSettings={onOpenSettings} />);

    expect(screen.getByText('暂无已配置服务器')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '设置和升级' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('sorts pinned and frequently used servers first and supports inline alias editing', () => {
    window.localStorage.setItem('zterm:server-usage:v1', JSON.stringify({
      'host-often': { count: 12, lastUsedAt: Date.now() },
      'host-rare': { count: 1, lastUsedAt: Date.now() - 86_400_000 },
    }));
    render(
      <ConnectionsPage
        savedConnections={[
          makeSavedHost({ id: 'host-rare', name: 'Rare Server', bridgeHost: '10.0.0.1' }),
          makeSavedHost({ id: 'host-often', name: 'Often Server', bridgeHost: '10.0.0.2' }),
          makeSavedHost({ id: 'host-pinned', name: 'Pinned Server', bridgeHost: '10.0.0.3', pinned: true }),
        ]}
        onOpenSettings={vi.fn()}
      />,
    );

    const openButtons = screen.getAllByTestId('saved-connection-open');
    expect(openButtons[0]?.getAttribute('aria-label')).toContain('Pinned Server');
    expect(openButtons[1]?.getAttribute('aria-label')).toContain('Often Server');
    expect(openButtons[2]?.getAttribute('aria-label')).toContain('Rare Server');

    fireEvent.click(screen.getAllByRole('button', { name: '设置 Pinned Server 别名' })[0]!);
    const aliasInput = screen.getAllByLabelText('服务器别名')[0]!;
    fireEvent.change(aliasInput, { target: { value: '主开发机' } });
    fireEvent.click(screen.getAllByRole('button', { name: '确定' })[0]!);

    expect(screen.getAllByText('主开发机').length).toBeGreaterThan(0);
    expect(window.localStorage.getItem('zterm:server-aliases:v1')).toContain('主开发机');
  });

  it('splits TUI and Stream entry directions, marks connected machines as streamable, and connects directly to a selected stream target', async () => {
    const target = {
      streamTargetId: 'app-antigravity',
      streamMode: 'interactive' as const,
      inputRoute: 'os-event' as const,
      focusPolicy: 'bring-to-focus' as const,
      videoTarget: {
        kind: 'app-window' as const,
        windowId: 'w-1',
        pid: 123,
        appBundleId: 'com.google.antigravity',
        title: 'Antigravity',
        displayId: 'display-1',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 900 },
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      },
      inputTarget: { kind: 'app-window' as const, windowId: 'w-1', pid: 123 },
      capture: {
        source: 'ScreenCaptureKit' as const,
        coordinateSpace: 'macos-top-left-px' as const,
        scale: 2,
        createdAt: '2026-11-29T00:00:00.000Z',
      },
    };
    const otherTarget = {
      ...target, streamTargetId: 'app-chatgpt',
      videoTarget: { ...target.videoTarget, appBundleId: 'com.openai.chat', ownerName: 'ChatGPT', title: 'ChatGPT', windowId: 'w-2' },
      inputTarget: { ...target.inputTarget, windowId: 'w-2' },
    };
    recordRemoteStreamHistory({
      hostKey: 'daemon-mac', hostId: 'host-mac', hostLabel: 'Mac Studio',
      targetId: otherTarget.streamTargetId, targetTitle: 'ChatGPT', targetKind: 'app-window',
    });
    const onRequestStreamTargets = vi.fn(async () => ({ requestId: 'req-1', targets: [target] }));
    const onConnectStreamTarget = vi.fn();
    const macHost = {
      id: 'host-mac',
      name: 'Mac Studio',
      bridgeHost: '192.168.0.10',
      bridgePort: 8765,
      daemonHostId: 'daemon-mac',
      sessionName: 'main',
      authType: 'password' as const,
      tags: [],
      pinned: false,
      createdAt: 1,
    };
    const linuxVpsHost = {
      id: 'host-vps',
      name: 'Linux VPS',
      bridgeHost: '192.168.0.20',
      bridgePort: 8765,
      daemonHostId: 'daemon-vps',
      sessionName: 'main',
      authType: 'password' as const,
      tags: [],
      pinned: false,
      createdAt: 2,
    };

    render(
      <ConnectionsPage
        savedConnections={[macHost, linuxVpsHost]}
        streamControlSessions={[makeActiveSession({
          id: 'session-other-host',
          connectionName: 'Mac Studio',
          daemonHostId: 'daemon-other-host',
          bridgeHost: '192.168.0.99',
        })]}
        activeSessions={[
          {
            id: 'session-mac',
            title: 'Mac Studio',
            connectionName: 'Mac Studio',
            bridgeHost: '192.168.0.10',
            bridgePort: 8765,
            daemonHostId: 'daemon-mac',
            sessionName: 'main',
            state: 'connected',
          },
        ]}
        relayDevices={[
          {
            deviceId: 'dev-mac',
            deviceName: 'Mac Studio',
            platform: 'darwin',
            appVersion: '0.1.6',
            updatedAt: '2026-12-09T00:00:00Z',
            client: { connected: false, lastSeenAt: '2026-12-09T00:00:00Z' },
            daemon: { hostId: 'daemon-mac', version: '0.1.6', connected: true, lastSeenAt: '2026-12-09T00:00:00Z', endpoints: [] },
          },
          {
            deviceId: 'dev-vps',
            deviceName: 'Linux VPS',
            platform: 'linux',
            appVersion: '0.1.6',
            updatedAt: '2026-12-09T00:00:00Z',
            client: { connected: false, lastSeenAt: '2026-12-09T00:00:00Z' },
            daemon: { hostId: 'daemon-vps', version: '0.1.6', connected: true, lastSeenAt: '2026-12-09T00:00:00Z', endpoints: [] },
          },
        ]}
        activeSessionId="session-mac"
        onRequestStreamTargets={onRequestStreamTargets}
        onConnectStreamTarget={onConnectStreamTarget}
        onOpenSettings={vi.fn()}
      />,
    );

    // TUI active session row must not couple a stream quick-entry button
    expect(screen.queryByTestId('active-session-stream-entry')).toBeNull();
    // Only the stream-capable Mac host exposes the stream button (headless Linux VPS is excluded)
    const streamButtons = screen.getAllByTestId('saved-connection-open-stream');
    expect(streamButtons).toHaveLength(1);
    expect(streamButtons[0].getAttribute('aria-label')).toContain('Mac Studio');
    fireEvent.click(streamButtons[0]);

    const targetRow = await screen.findByTestId('stream-entry-target-row');
    expect(targetRow.textContent).toContain('Antigravity');
    expect(onConnectStreamTarget).not.toHaveBeenCalled();
    fireEvent.click(targetRow);
    expect(screen.getAllByTestId('history-stream-chip')).toHaveLength(1);
    expect(onRequestStreamTargets).toHaveBeenCalledTimes(1);
    expect(onRequestStreamTargets).toHaveBeenCalledWith('session-mac');
    expect(onConnectStreamTarget).toHaveBeenCalledWith('session-mac', target);

    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    onConnectStreamTarget.mockClear();
    let completeRequest: (response: { requestId: string; targets: (typeof target)[] }) => void = () => {};
    onRequestStreamTargets.mockImplementationOnce(() => new Promise((resolve) => { completeRequest = resolve; }));
    fireEvent.click(screen.getByTestId('saved-connection-open-stream'));
    expect(onRequestStreamTargets).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('stream-entry-target-row')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    await act(async () => completeRequest({ requestId: 'late-response', targets: [target] }));
    expect(onConnectStreamTarget).not.toHaveBeenCalled();

    // Picking history must override the host's more recent Antigravity selection.
    onRequestStreamTargets.mockResolvedValueOnce({ requestId: 'history', targets: [target, otherTarget] });
    const clickChat = () => fireEvent.click(screen.getAllByTestId('history-stream-chip')
      .find(button => button.textContent?.includes('ChatGPT'))!);
    await act(async () => { clickChat(); });
    expect(onConnectStreamTarget.mock.calls).toEqual([['session-mac', otherTarget]]);
    onConnectStreamTarget.mockClear();
    await act(async () => { clickChat(); });
    expect(onConnectStreamTarget).not.toHaveBeenCalled();
    expect(screen.getByTestId('stream-entry-target-row').textContent).toContain('Antigravity');
  });

  it('offers a verified direct stream entry before a terminal or Relay session exists', async () => {
    const host = makeSavedHost({ daemonHostId: '', relayEndpointCandidates: [] });
    const onPrepareStreamHost = vi.fn(() => 'stream-control');
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ daemonHostId: 'direct-daemon', mediaAvailable: true }),
    })));
    try {
      render(
        <ConnectionsPage
          savedConnections={[host]}
          onPrepareStreamHost={onPrepareStreamHost}
          onRequestStreamTargets={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );
      fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
      expect(onPrepareStreamHost).toHaveBeenCalledWith(host);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens the online stream shortcut without accepting a different daemon at the same address', async () => {
    const host = makeSavedHost();
    const expected = makeActiveSession();
    const other = makeActiveSession({ id: 'other-session', daemonHostId: 'other-daemon' });
    const requestCatalog = vi.fn(async () => ({ requestId: 'empty-catalog', targets: [] }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        daemonHostId: host.daemonHostId,
        mediaAvailable: true,
        mediaLoad: { activeStreams: [{ streamId: 'live', targetTitle: 'Editor', bitrateBps: 1_000_000 }] },
      }),
    })));
    const renderPage = (sessions: ConnectionsHomeActiveSession[]) => (
      <ConnectionsPage
        savedConnections={[host]}
        streamControlSessions={sessions}
        onPrepareStreamHost={() => other.id}
        onRequestStreamTargets={requestCatalog}
        onOpenSettings={vi.fn()}
      />
    );
    try {
      const { rerender } = render(renderPage([other]));
      fireEvent.click(await screen.findByRole('button', { name: 'Editor · 1.0M' }));
      expect(requestCatalog).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '收起' }));
      rerender(renderPage([other, expected]));
      fireEvent.click(screen.getByRole('button', { name: 'Editor · 1.0M' }));
      await screen.findByText(/暂无可用串流目标/);
      expect(requestCatalog.mock.calls).toEqual([[expected.id]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resumes only the recorded daemon when another online host has the same name', async () => {
    const savedHosts = [
      makeSavedHost({ id: 'other-host', name: 'Shared label', daemonHostId: 'other-daemon', bridgeHost: '192.0.2.11' }),
      makeSavedHost({ id: 'recorded-host', name: 'Shared label', daemonHostId: 'recorded-daemon', bridgeHost: '192.0.2.12' }),
    ];
    const sessions = savedHosts.map((host) => makeActiveSession({
      id: `session-${host.id}`, connectionName: host.name, daemonHostId: host.daemonHostId, bridgeHost: host.bridgeHost,
    }));
    const relayDevices = savedHosts.map((host) => ({
      deviceId: host.id,
      deviceName: 'Shared label',
      platform: 'darwin',
      appVersion: '0.1.6',
      updatedAt: '2026-12-09T00:00:00Z',
      client: { connected: false, lastSeenAt: '2026-12-09T00:00:00Z' },
      daemon: { hostId: host.daemonHostId!, version: '0.1.6', connected: true, lastSeenAt: '2026-12-09T00:00:00Z', endpoints: [] },
    }));
    localStorage.setItem('zterm:last-stream-session:v1', JSON.stringify({
      machineKey: 'recorded-daemon', machineLabel: 'Shared label', hostId: 'recorded-host', streamTargetId: 'saved-window',
    }));
    const requestCatalog = vi.fn(async () => ({ requestId: 'empty-catalog', targets: [] }));
    const onOpenSettings = vi.fn();
    const renderConnections = (recordedOnline: boolean) => (
      <ConnectionsPage
        savedConnections={savedHosts}
        activeSessions={recordedOnline ? sessions : sessions.slice(0, 1)}
        relayDevices={recordedOnline ? relayDevices : relayDevices.slice(0, 1)}
        onRequestStreamTargets={requestCatalog}
        onOpenSettings={onOpenSettings}
      />
    );
    try {
      const { rerender } = render(renderConnections(true));
      fireEvent.click(screen.getByTestId('resume-last-stream-button'));
      await screen.findByText(/暂无可用串流目标/);
      expect(requestCatalog.mock.calls).toEqual([['session-recorded-host']]);
      fireEvent.click(screen.getByRole('button', { name: '收起' }));
      rerender(renderConnections(false));
      expect(screen.queryByTestId('resume-last-stream-button')).toBeNull();
      expect(requestCatalog).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem('zterm:last-stream-session:v1');
    }
  });
});
