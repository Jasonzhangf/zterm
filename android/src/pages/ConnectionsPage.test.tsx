// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Host, RemoteWindowStreamTargetManifest } from '../lib/types';
import { recordRemoteStreamHistory } from '@zterm/shared';
import { ConnectionsPage, type ConnectionsHomeActiveSession } from './ConnectionsPage';
import { resolveWorkspaceStreamTarget } from './workspace-stream-target';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';
import { useWorkspaceEditorBack } from '../hooks/useWorkspaceEditorBack';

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

  it('offers one terminal action per server and wraps long names without hiding controls', () => {
    const name = 'Workstation'.repeat(10);
    const host = makeSavedHost({ name, id: 'long-label', daemonHostId: 'long-label' });
    const onOpen = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} onOpenSavedConnection={onOpen} onOpenSettings={vi.fn()} />);

    const card = within(screen.getByTestId('saved-connection-row'));
    const primary = card.getByRole('button', { name: `打开 ${name}` });
    expect(card.getAllByRole('button', { name: /^(打开|终端) / })).toHaveLength(1);
    expect(primary.textContent).toContain('终端');
    expect(card.getByText(name).style.overflowWrap).toBe('anywhere');
    expect(screen.getByTestId('saved-connection-list').style.gridTemplateColumns).toContain('auto-fit');
    fireEvent.click(primary);
    expect(onOpen.mock.calls).toEqual([[host]]);
  });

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
    const row = screen.getByTestId('saved-connection-row');
    expect(row.querySelector('button button')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: '设为常用 Mac Studio Tailscale' }));
    expect(within(row).getByRole('button', { name: '取消常用 Mac Studio Tailscale' })).toBeTruthy();
    expect(onOpenSavedConnection).not.toHaveBeenCalled();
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
    expect(targetRow.style.height).toBe('auto');
    expect(within(targetRow).getByText('Antigravity').style.overflowWrap).toBe('anywhere');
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

describe('ConnectionsPage workspace picker', () => {
  afterEach(cleanup);

  const host = makeSavedHost({ id: 'picker-host', name: 'Picker Mac', daemonHostId: 'picker-daemon' });
  const session = makeActiveSession({ id: 'picker-session', connectionName: host.name, daemonHostId: host.daemonHostId });
  const target = (id: string, appBundleId = 'com.google.Chrome', windowId = id): RemoteWindowStreamTargetManifest => ({
    streamTargetId: id, streamMode: 'interactive', inputRoute: 'os-event', focusPolicy: 'no-focus-steal',
    videoTarget: { kind: 'app-window', windowId, pid: 42, appBundleId, title: id,
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 1280, height: 800 } },
    inputTarget: { kind: 'app-window' },
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 2,
      createdAt: '2026-12-12T00:00:00Z', displayId: '1',
      displayBoundsTopLeftPx: { x: 0, y: 0, width: 3024, height: 1964 } },
  });

  it('resumes the saved target when a retrying control session connects before its deadline', async () => {
    const saved = target('app');
    const requestTargets = vi.fn(async () => ({ targets: [saved] }));
    const renderRemoteWindow = vi.fn(() => null);
    const props = {
      slot: 'left', workspaceHosts: [host], onPrepareStreamHost: () => session.id, select: vi.fn(),
      content: { kind: 'stream', connectionRef: host.id, targetRef: 'app' },
      overlay: { requestTargets }, renderRemoteWindow, onRequestRemoteWindowStreamStart: vi.fn(),
    } as unknown as React.ComponentProps<typeof WorkspaceStreamPane>;
    const waiting = { ...session, state: 'reconnecting', lastError: 'waiting for handshake' } as import('../lib/types').Session;
    const pane = render(<WorkspaceStreamPane {...props} workspaceControls={[waiting]} />);
    expect(requestTargets).not.toHaveBeenCalled();
    await act(async () => pane.rerender(<WorkspaceStreamPane {...props}
      workspaceControls={[{ ...waiting, state: 'connected', lastError: undefined }]} />));
    expect(requestTargets).toHaveBeenCalledWith(session.id);
    expect(renderRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({
      pendingStreamLaunchIntent: expect.objectContaining({ sessionId: session.id, target: saved }),
    }));
  });

  it('keeps a restored control refusal past the deadline and times out only the pending pane', () => {
    vi.useFakeTimers();
    try {
      const prepare = vi.fn(() => session.id);
      const props = {
        slot: 'left', workspaceHosts: [host], onPrepareStreamHost: prepare, select: vi.fn(),
        content: { kind: 'stream', connectionRef: host.id, targetRef: 'app' },
        overlay: { requestTargets: vi.fn() }, renderRemoteWindow: vi.fn(), onRequestRemoteWindowStreamStart: vi.fn(),
      } as unknown as React.ComponentProps<typeof WorkspaceStreamPane>;
      const left = render(<WorkspaceStreamPane {...props} />);
      render(<WorkspaceStreamPane {...props} slot="right" />);
      const refused = { ...session, state: 'error', lastError: '401 Unauthorized' } as import('../lib/types').Session;
      left.rerender(<WorkspaceStreamPane {...props} workspaceControls={[refused]} />);
      act(() => vi.advanceTimersByTime(13000));
      expect(within(left.container).getByRole('alert').textContent).toBe(refused.lastError);
      expect(screen.getByText('连接主机超时')).toBeTruthy();
      expect(prepare).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the control session failure in the originating picker without waiting for a generic timeout', async () => {
    const failed = { ...session, state: 'error' as const, lastError: '远端主机拒绝连接' };
    const edit = vi.fn();
    render(<ConnectionsPage workspacePicker savedConnections={[host]} streamControlSessions={[failed]}
      onEditConnection={edit}
      onPrepareStreamHost={() => failed.id} onRequestStreamTargets={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    expect((await screen.findByRole('alert')).textContent).toContain(failed.lastError);
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '编辑主机' }));
    expect(edit).toHaveBeenCalledWith(host);
    expect(screen.getByTestId('workspace-picker-host-list')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not treat a connecting control-directory diagnostic in lastError as a picker error', () => {
    const connecting = {
      ...session,
      state: 'connecting' as const,
      lastConnectStage: 'connecting' as const,
      lastError: 'opening confirmed control directory generation 145 target jason-hw-desktop',
    };
    render(<ConnectionsPage workspacePicker savedConnections={[host]} streamControlSessions={[connecting]}
      onPrepareStreamHost={() => connecting.id} onRequestStreamTargets={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: '浏览器' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('正在读取主机目录');
  });

  it('shows sources before content choices, then catalog selection, with cancellation and no home recovery controls', async () => {
    const connect = vi.fn();
    const requestTargets = vi.fn(async () => ({ requestId: 'picker-catalog', targets: [target('browser'), target('editor', 'com.example.Editor')] }));
    const dismiss = vi.fn();
    const view = render(<ConnectionsPage workspacePicker onDismissPicker={dismiss} savedConnections={[host]}
      streamControlSessions={[{ ...session, resolvedEndpoint: '100.66.1.82:3333', resolvedPath: 'tailscale' }]} onPrepareStreamHost={vi.fn(() => session.id)}
      onRequestStreamTargets={requestTargets} onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);

    expect(screen.queryByTestId('workspace-picker-types')).toBeNull();
    const source = screen.getByRole('button', { name: /Picker Mac/ });
    expect(source.textContent).toContain('已连接');
    expect(source.textContent).toContain('Tailscale · 100.66.1.82:3333');
    fireEvent.click(source);
    expect(requestTargets).not.toHaveBeenCalled();
    const choices = screen.getByTestId('workspace-picker-types');
    expect(within(choices).getAllByRole('button').map((button) => button.textContent?.trim()))
      .toEqual(['TUI', '串流', '浏览器']);
    expect(screen.queryByTestId('resume-last-stream-card')).toBeNull();
    expect(screen.queryByTestId('home-network-policy-bar')).toBeNull();
    expect(screen.queryByTestId('saved-connection-open')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '浏览器' }));
    await screen.findByTestId('workspace-picker-target-list');
    expect(requestTargets).toHaveBeenCalledWith(session.id);
    expect(screen.getAllByTestId('workspace-picker-target')).toHaveLength(1);
    expect(screen.getByTestId('workspace-picker-preview').style.aspectRatio).toBe('16 / 9');
    expect(screen.getByTestId('workspace-picker-target').textContent).toContain('browser');
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    expect(screen.getAllByTestId('workspace-picker-target')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '浏览器' }));
    expect(requestTargets).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('workspace-picker-target'));
    expect(connect).toHaveBeenCalledWith(session.id, target('browser'), 'host-browser',
      [target('browser'), target('editor', 'com.example.Editor')]);

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    view.rerender(<ConnectionsPage workspacePicker onDismissPicker={vi.fn()} savedConnections={[host]}
      streamControlSessions={[session]} onRequestStreamTargets={requestTargets}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    expect(screen.getByTestId('workspace-picker-host-list')).toBeTruthy();
    expect(requestTargets).toHaveBeenCalledTimes(1);
  });

  it('backs out of content, discards a late directory and returns to overview before the editor', async () => {
    let resolveNames!: (names: string[]) => void;
    const pending = new Promise<string[]>(resolve => { resolveNames = resolve; });
    const dismiss = vi.fn();
    const back = vi.fn();
    function Editor() {
      useWorkspaceEditorBack(true, true, back);
      return <ConnectionsPage workspacePicker savedConnections={[host]} onDismissPicker={dismiss}
        onListWorkspaceSessions={() => pending} onOpenSettings={vi.fn()} />;
    }
    const view = render(<Editor />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    expect(screen.getByRole('status').textContent).toContain('正在读取终端会话');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('workspace-picker-host-list')).toBeTruthy();
    expect(dismiss).not.toHaveBeenCalled();
    await act(async () => resolveNames(['late TUI']));
    expect(screen.queryByText('late TUI')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
    view.unmount();
  });

  it('hands an existing host TUI session to the originating-pane attach callback', () => {
    const resume = vi.fn();
    const openHost = vi.fn();
    render(<ConnectionsPage workspacePicker onDismissPicker={vi.fn()} savedConnections={[host]}
      activeSessions={[session]} onResumeSession={resume} onOpenSavedConnection={openHost}
      onRequestStreamTargets={vi.fn()} onConnectStreamTarget={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    expect(resume).toHaveBeenCalledWith(session.id);
    expect(openHost).not.toHaveBeenCalled();
  });

  it('shows the remote directory and a create action even with a single connected TUI', async () => {
    const open = vi.fn();
    const resume = vi.fn();
    const cancel = vi.fn();
    render(<ConnectionsPage workspacePicker savedConnections={[host]} activeSessions={[session]}
      onListWorkspaceSessions={async () => [session.sessionName, 'remote-second']}
      onCancelWorkspaceSession={cancel} onOpenSavedConnection={open}
      onResumeSession={resume} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'remote-second' }));
    expect(resume).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(host, { name: 'remote-second' });
    fireEvent.click(screen.getByRole('button', { name: '新建终端会话' }));
    expect(open).toHaveBeenLastCalledWith(host, { create: true });
    cancel.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '返回主机' }));
    expect(cancel).toHaveBeenCalled();
    expect(screen.getByTestId('workspace-picker-host-list')).toBeTruthy();
    expect(screen.queryByText('remote-second')).toBeNull();
  });

  it('lets two terminal panes choose different sessions on one host', () => {
    const resume = vi.fn();
    const other = { ...session, id: 'another', sessionName: 'another', title: 'another' };
    render(<ConnectionsPage workspacePicker savedConnections={[host]} activeSessions={[session, other]}
      onResumeSession={resume} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    expect(resume).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /another/ }));
    expect(resume).toHaveBeenCalledWith('another');
  });

  it('does not attach a control transport as a terminal', () => {
    const resume = vi.fn();
    const open = vi.fn();
    render(<ConnectionsPage workspacePicker savedConnections={[host]} streamControlSessions={[session]}
      onResumeSession={resume} onOpenSavedConnection={open} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    expect(resume).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(host);
  });

  it('waits for the selected control connection and reads its catalog exactly once', async () => {
    const prepare = vi.fn(() => session.id);
    const request = vi.fn(async () => ({ requestId: 'catalog', targets: [target('editor')] }));
    const props = { workspacePicker: true, savedConnections: [host], onPrepareStreamHost: prepare,
      onRequestStreamTargets: request, onOpenSettings: vi.fn() };
    const view = render(<ConnectionsPage {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    expect(prepare).toHaveBeenCalledWith(host);
    view.rerender(<ConnectionsPage {...props} streamControlSessions={[{ ...session, id: 'wrong' }]} />);
    expect(request).not.toHaveBeenCalled();
    view.rerender(<ConnectionsPage {...props} streamControlSessions={[session]} />);
    await screen.findByTestId('workspace-picker-target');
    expect(request).toHaveBeenCalledWith(session.id);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps virtual display candidates out of TUI selection and requires an explicit supported virtual target', () => {
    const virtual = { ...target('app-window:0:display:virtual:800x1280', 'com.zterm.virtual-display', 'display:virtual:800x1280'), videoTarget: { ...target('x').videoTarget, windowId: 'display:virtual:800x1280', pid: 0, appBundleId: 'com.zterm.virtual-display', windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 } }, capture: { ...target('x').capture, displayBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 } } };
    const app = target('editor', 'com.example.Editor');
    expect(resolveWorkspaceStreamTarget([app, virtual], virtual.streamTargetId, 'stream')).toBe(virtual);
    expect(resolveWorkspaceStreamTarget([virtual], virtual.streamTargetId, 'host-browser')).toBeNull();
    expect(resolveWorkspaceStreamTarget([virtual], virtual.streamTargetId, 'stream')).toBe(virtual);
    expect(resolveWorkspaceStreamTarget([virtual], 'missing', 'stream')).toBeNull();
  });

  it('hides virtual display controls and apology banner when host lacks virtual display support', async () => {
    render(<ConnectionsPage workspacePicker onDismissPicker={vi.fn()} savedConnections={[host]}
      streamControlSessions={[session]} onRequestStreamTargets={async () => ({ requestId: 'old-mac', targets: [target('editor', 'com.example.Editor')] })}
      onConnectStreamTarget={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    await screen.findByTestId('workspace-picker-target-list');
    expect(screen.queryByText(/需要新版 Mac 主机支持/)).toBeNull();
    expect(screen.queryByTestId('workspace-virtual-display-size')).toBeNull();
  });

  it('submits the selected virtual display dimensions and rejects invalid values', async () => {
    const virtual = { ...target('app-window:0:display:virtual:800x1280', 'com.zterm.virtual-display', 'display:virtual:800x1280'), videoTarget: { ...target('x').videoTarget, windowId: 'display:virtual:800x1280', pid: 0, appBundleId: 'com.zterm.virtual-display', windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 } }, capture: { ...target('x').capture, displayBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 } } };
    const connect = vi.fn();
    render(<ConnectionsPage workspacePicker onDismissPicker={vi.fn()} savedConnections={[host]}
      streamControlSessions={[session]} onRequestStreamTargets={async () => ({ requestId: 'virtual', targets: [virtual] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    await screen.findByTestId('workspace-picker-target-list');
    fireEvent.click(screen.getByTestId('workspace-picker-target'));
    expect(screen.getByLabelText('宽度')).toBeTruthy();
    expect(screen.queryByText('按当前面板比例')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '返回目标' }));
    expect(screen.queryByLabelText('宽度')).toBeNull();
    fireEvent.click(screen.getByTestId('workspace-picker-target'));
    expect(connect).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('宽度'), { target: { value: '333' } });
    fireEvent.click(screen.getByRole('button', { name: /选择 / }));
    expect(screen.getByText(/偶数且范围为 320–4096/)).toBeTruthy();
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '竖屏 1080×1440' }));
    expect((screen.getByLabelText('宽度') as HTMLInputElement).value).toBe('1080');
    expect((screen.getByLabelText('高度') as HTMLInputElement).value).toBe('1440');
    fireEvent.change(screen.getByLabelText('宽度'), { target: { value: '1440' } });
    fireEvent.change(screen.getByLabelText('高度'), { target: { value: '2560' } });
    fireEvent.click(screen.getByRole('button', { name: /选择 / }));
    expect(connect).toHaveBeenCalledWith(session.id, expect.objectContaining({
      streamTargetId: 'app-window:0:display:virtual:1440x2560',
      videoTarget: expect.objectContaining({ windowId: 'display:virtual:1440x2560',
        windowBoundsTopLeftPx: expect.objectContaining({ width: 1440, height: 2560 }) }),
    }), 'stream', expect.any(Array), {
      routingMode: 'standalone-virtual-display',
      virtualDisplaySizeMode: 'manual',
      explicitVirtualSize: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '竖屏 800×1000' }));
    expect((screen.getByLabelText('宽度') as HTMLInputElement).value).toBe('800');
    expect((screen.getByLabelText('高度') as HTMLInputElement).value).toBe('1000');
  });

  it('lists live iTerm2 terminal windows alongside tmux sessions in TUI picker and binds as stream', async () => {
    const connect = vi.fn();
    const baseIterm = target('app-window:466:71', 'com.googlecode.iterm2', '71');
    const itermTarget = {
      ...baseIterm,
      videoTarget: {
        ...baseIterm.videoTarget,
        pid: 466,
        title: 'Default (pi) — ~/code/humanagent',
        ownerName: 'iTerm',
      },
    };
    const chromeTarget = target('app-window:99:12', 'com.google.Chrome', '12');
    render(<ConnectionsPage workspacePicker onDismissPicker={vi.fn()} savedConnections={[host]}
      streamControlSessions={[session]} onPrepareStreamHost={vi.fn(() => session.id)}
      onListWorkspaceSessions={async () => ['main']}
      onRequestStreamTargets={async () => ({ requestId: 'tui-win', targets: [itermTarget, chromeTarget] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Picker Mac/ }));
    fireEvent.click(screen.getByRole('button', { name: 'TUI' }));
    expect(await screen.findByRole('button', { name: 'main' })).toBeTruthy();
    const itermBtn = await screen.findByTestId('workspace-picker-tui-window-target');
    expect(itermBtn.textContent).toContain('iTerm');
    expect(itermBtn.textContent).toContain('Default (pi)');
    expect(screen.getAllByTestId('workspace-picker-tui-window-target')).toHaveLength(1);

    fireEvent.click(itermBtn);
    expect(connect).toHaveBeenCalledWith(session.id, itermTarget, 'stream', [itermTarget, chromeTarget]);
  });
});

describe('ConnectionsPage active stream selection', () => {
  const host = makeSavedHost();
  const session = makeActiveSession();
  const makeTarget = (id: string, windowId: string): RemoteWindowStreamTargetManifest => ({
    streamTargetId: id,
    streamMode: 'interactive', inputRoute: 'os-event', focusPolicy: 'bring-to-focus',
    videoTarget: {
      kind: 'app-window', windowId, pid: 42, appBundleId: 'app.editor', title: 'Same title',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
    },
    inputTarget: { kind: 'app-window' },
    capture: {
      source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-12T00:00:00Z',
      displayId: '1', displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
    },
  });
  const first = makeTarget('app-window:42:101', '101');
  const second = makeTarget('app-window:42:102', '102');
  const streams = [first, second].map((target, index) => ({
    streamId: `live-${index}`, targetId: target.streamTargetId,
    targetPid: 42, targetWindowId: Number(target.videoTarget.windowId),
    targetTitle: 'Same title', bitrateBps: 1_000_000, fps: 30,
  }));
  const mockHealth = (activeStreams: unknown[] = streams) => {
    localStorage.clear();
    localStorage.setItem('zterm:last-stream-target-by-host:v1', JSON.stringify({
      'mac-studio': { streamTargetId: first.streamTargetId, updatedAtMs: Date.now() },
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ daemonHostId: host.daemonHostId, mediaAvailable: true, mediaLoad: { activeStreams } }),
    })));
  };
  const clickSecond = async (surface: string) => {
    await screen.findAllByTestId('active-stream-row');
    const rows = surface === 'activity'
      ? screen.getAllByTestId('active-stream-row')
      : within(screen.getByTestId('server-active-streams-strip')).getAllByRole('button');
    fireEvent.click(rows[1]!);
  };
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

  it.each(['activity', 'server-strip'])('opens only the second exact target from %s once, despite a remembered first target and identical titles', async (surface) => {
    mockHealth();
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={async () => ({ requestId: 'catalog', targets: [first, second] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    await clickSecond(surface);
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, second]]);
    expect(screen.queryByText('接管 →')).toBeNull();
    fireEvent.click(screen.getByTestId('stream-entry-refresh-targets'));
    await act(async () => {});
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing', [first]],
    ['empty', []],
    ['ambiguous', [first, second, { ...second }]],
  ] as const)('does not launch a default for a %s active target', async (_reason, targets) => {
    mockHealth();
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={async () => ({ requestId: 'catalog', targets: [...targets] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    await clickSecond('activity');
    await screen.findByText(/活跃串流目标.*请.*选择/);
    expect(connect).not.toHaveBeenCalled();
  });

  it('leaves old health rows without IDs in the catalog for manual selection', async () => {
    mockHealth(streams.map(({ targetId: _id, ...stream }) => stream));
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={async () => ({ requestId: 'catalog', targets: [first, second] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    await clickSecond('server-strip');
    const rows = await screen.findAllByTestId('stream-entry-target-row');
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(rows[1]!);
    expect(connect.mock.calls).toEqual([[session.id, second]]);
  });

  it('keeps the ordinary server entry on its successfully entered host App', async () => {
    mockHealth();
    localStorage.setItem('zterm:remote-window:host-apps-v1', JSON.stringify([
      { hostId: host.daemonHostId, appBundleId: 'app.editor', streamTargetId: second.streamTargetId, active: true },
    ]));
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={async () => ({ requestId: 'catalog', targets: [first, second] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, second]]);
  });

  it('keeps the saved legacy target when Antigravity is also available', async () => {
    mockHealth();
    const antigravity = { ...second, streamTargetId: 'antigravity', videoTarget: { ...second.videoTarget, appBundleId: 'com.google.antigravity' } };
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={async () => ({ requestId: 'catalog', targets: [first, antigravity] })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, first]]);
    expect(JSON.parse(localStorage.getItem('zterm:last-stream-target-by-host:v1')!)['mac-studio'].streamTargetId).toBe(first.streamTargetId);
  });

  it.each(['dismiss', 'ordinary-entry', 'new-active-intent'])('invalidates an outstanding active selection on %s', async (nextAction) => {
    mockHealth();
    let complete!: (value: { requestId: string; targets: RemoteWindowStreamTargetManifest[] }) => void;
    const catalog = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockResolvedValue({ requestId: 'new', targets: [first, second] });
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={catalog} onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    await clickSecond('activity');
    if (nextAction === 'dismiss') fireEvent.click(screen.getByRole('button', { name: '收起' }));
    if (nextAction === 'ordinary-entry') fireEvent.click(screen.getByTestId('saved-connection-open-stream'));
    if (nextAction === 'new-active-intent') fireEvent.click(screen.getAllByTestId('active-stream-row')[0]!);
    await act(async () => { complete({ requestId: 'old', targets: [first, second] }); });
    expect(connect.mock.calls).toEqual(nextAction === 'dismiss' ? [] : [[session.id, first]]);
  });

  it('does not apply an old host selection to another host with the same target IDs', async () => {
    mockHealth();
    const otherHost = makeSavedHost({ id: 'host-b', daemonHostId: 'daemon-b', name: 'Other host' });
    const otherSession = makeActiveSession({ id: 'session-b', daemonHostId: 'daemon-b' });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, json: async () => ({ mediaAvailable: true, mediaLoad: { activeStreams: streams } }),
    })));
    let complete!: (value: { requestId: string; targets: RemoteWindowStreamTargetManifest[] }) => void;
    const catalog = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockResolvedValue({ requestId: 'host-b', targets: [first, second] });
    const connect = vi.fn();
    render(<ConnectionsPage savedConnections={[host, otherHost]} streamControlSessions={[session, otherSession]}
      onRequestStreamTargets={catalog} onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    await screen.findAllByTestId('active-stream-row');
    const rows = screen.getAllByTestId('active-stream-row');
    fireEvent.click(rows.filter((row) => row.textContent?.includes('Mac Studio Tailscale'))[1]!);
    fireEvent.click(rows.find((row) => row.textContent?.includes('Other host'))!);
    await act(async () => { complete({ requestId: 'old-host', targets: [first, second] }); });
    expect(connect.mock.calls).toEqual([[otherSession.id, first]]);
  });
});

describe('ConnectionsPage successful host app recovery', () => {
  const host = makeSavedHost();
  const session = makeActiveSession();
  const target = (id: string, bundle: string): RemoteWindowStreamTargetManifest => ({
    streamTargetId: id, streamMode: 'interactive', inputRoute: 'os-event', focusPolicy: 'bring-to-focus',
    videoTarget: { kind: 'app-window', windowId: id, pid: 42, appBundleId: bundle, title: bundle,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 } },
    inputTarget: { kind: 'app-window' },
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1,
      createdAt: '2026-12-12T00:00:00Z', displayId: '1',
      displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  const old = target('old', 'com.google.antigravity');
  const success = target('new-window', 'app.success');
  const seed = (active = false, hostId = 'mac-studio') => {
    localStorage.setItem('zterm:last-stream-session:v1', JSON.stringify({
      machineKey: 'mac-studio', machineLabel: host.name, hostId: host.id,
      streamTargetId: old.streamTargetId, appBundleId: old.videoTarget.appBundleId, title: 'Old App', savedAt: 1,
    }));
    localStorage.setItem('zterm:remote-window:host-apps-v1', JSON.stringify([
      { hostId, appBundleId: success.videoTarget.appBundleId, active },
    ]));
  };
  const mount = (targets = [old, success], controlSession = session) => {
    const connect = vi.fn();
    const page = render(<ConnectionsPage savedConnections={[host]} streamControlSessions={[controlSession]}
      onRequestStreamTargets={async () => ({ requestId: 'recovery', targets })}
      onConnectStreamTarget={connect} onOpenSettings={vi.fn()} />);
    return { ...page, connect };
  };
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ daemonHostId: host.daemonHostId, mediaAvailable: true }),
    })));
  });
  afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

  it('never launches another Mac’s global legacy App when this host has no history', async () => {
    localStorage.clear();
    localStorage.setItem('zterm:remote-window-last-target:v1', JSON.stringify({ appBundleId: old.videoTarget.appBundleId }));
    const { connect } = mount();
    fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['host', 'resume'])('reloads the component and opens the last successful App from %s even when inactive', async (entry) => {
    seed();
    mount().unmount();
    const { connect } = mount();
    fireEvent.click(await screen.findByTestId(entry === 'host' ? 'saved-connection-open-stream' : 'resume-last-stream-button'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, success]]);
  });

  it.each(['host', 'resume'])('keeps the catalog when the successful App vanished from %s', async (entry) => {
    seed();
    const { connect } = mount([old]);
    fireEvent.click(await screen.findByTestId(entry === 'host' ? 'saved-connection-open-stream' : 'resume-last-stream-button'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByText(/上次成功串流的 App.*选择/)).toBeTruthy();
  });

  it('ignores success stored under the saved connection ID instead of the daemon identity', async () => {
    seed(false, host.id);
    const { connect } = mount();
    fireEvent.click(await screen.findByTestId('resume-last-stream-button'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, old]]);
  });

  it('does not replace successful memory or legacy recovery records on a launch intent', async () => {
    seed();
    const before = localStorage.getItem('zterm:last-stream-session:v1');
    mount();
    fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
    const rows = await screen.findAllByTestId('stream-entry-target-row');
    fireEvent.click(rows[0]!);
    expect(localStorage.getItem('zterm:last-stream-session:v1')).toBe(before);
    expect(JSON.parse(localStorage.getItem('zterm:remote-window:host-apps-v1')!)[0].appBundleId).toBe('app.success');
  });

  it('uses the TerminalPage session hostId when daemonHostId is absent', async () => {
    seed(false, 'legacy-session-host');
    const { connect } = mount([old, success], { ...session, daemonHostId: undefined, hostId: 'legacy-session-host' });
    fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, success]]);
  });

  it('keeps an explicit active stream ahead of the successful App', async () => {
    seed();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
      daemonHostId: host.daemonHostId, mediaAvailable: true,
      mediaLoad: { activeStreams: [{ streamId: 'live', targetId: old.streamTargetId,
        targetTitle: 'Explicit active App', bitrateBps: 1_000_000, fps: 30 }] },
    }) })));
    const { connect } = mount();
    fireEvent.click((await screen.findAllByTestId('active-stream-row'))[0]!);
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, old]]);
  });

  it('shows the successful App on the recovery card', async () => {
    seed(); mount();
    const card = await screen.findByTestId('resume-last-stream-card');
    expect(card.textContent).toContain('app.success');
    expect(card.textContent).not.toContain('Old App');
  });

  it('does not auto-open an inactive successful App but still permits manual recovery', async () => {
    seed(false);
    localStorage.setItem('zterm:auto-resume-last-stream:v1', '1');
    const { connect } = mount();
    await act(async () => {});
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByTestId('stream-entry-target-row')).toBeNull();
    fireEvent.click(await screen.findByTestId('resume-last-stream-button'));
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, success]]);
  });

  it('shows streamable saved hosts on exit without automatically resuming on mount or foreground', async () => {
    seed(true);
    localStorage.setItem('zterm:auto-resume-last-stream:v1', '1');
    const request = vi.fn(async () => ({ requestId: 'manual', targets: [success] }));
    const settings = vi.fn();
    render(<ConnectionsPage initialEntryMode="stream" savedConnections={[host]} streamControlSessions={[session]}
      onRequestStreamTargets={request} onOpenSettings={settings} />);
    const chip = await screen.findByTestId('stream-entry-machine-chip');
    expect(chip.textContent).toContain('Mac Studio');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      for (const value of ['hidden', 'visible'] as const) {
        visibility.mockReturnValue(value);
        fireEvent(document, new Event('visibilitychange'));
      }
      expect(request).not.toHaveBeenCalled();
      expect(settings).not.toHaveBeenCalled();
      expect(screen.getByTestId('auto-resume-last-stream-toggle').getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(chip);
      await screen.findByTestId('stream-entry-target-row');
      fireEvent.click(screen.getByRole('button', { name: '设置和升级' }));
      expect(settings).toHaveBeenCalledTimes(1);
    } finally {
      visibility.mockRestore();
    }
  });

  it('uses the successful App on cold start', async () => {
    seed(true);
    localStorage.setItem('zterm:auto-resume-last-stream:v1', '1');
    const { connect } = mount();
    await screen.findAllByTestId('stream-entry-target-row');
    expect(connect.mock.calls).toEqual([[session.id, success]]);
  });
});

describe('ConnectionsPage workspace app & browser routing policy', () => {
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('defaults browser and sole app to phone-adapted virtual display and prompts when host already has active apps', async () => {
    const host = makeSavedHost();
    const session = makeActiveSession();
    const browserTarget: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'app-window:11:201',
      streamMode: 'interactive',
      inputRoute: 'os-event',
      focusPolicy: 'bring-to-focus',
      videoTarget: {
        kind: 'app-window',
        windowId: '201',
        pid: 11,
        appBundleId: 'com.google.Chrome',
        title: 'Chrome',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-12-12T00:00:00Z',
        displayId: '1',
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      },
    };
    const appTarget: RemoteWindowStreamTargetManifest = {
      ...browserTarget,
      streamTargetId: 'app-window:12:202',
      videoTarget: { ...browserTarget.videoTarget, windowId: '202', pid: 12, appBundleId: 'com.example.App', title: 'App' },
    };
    const virtualTemplate: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'app-window:0:display:virtual:800x1280',
      streamMode: 'interactive',
      inputRoute: 'os-event',
      focusPolicy: 'bring-to-focus',
      videoTarget: {
        kind: 'app-window',
        windowId: 'display:virtual:800x1280',
        pid: 0,
        appBundleId: 'com.zterm.virtual-display',
        title: '触控扩展屏',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-12-12T00:00:00Z',
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 },
      },
    };

    // 1. Existing host app count = 0 -> sole app routes directly (no forced virtual display)
    const onConnect = vi.fn();
    let appCount = 0;
    const { rerender } = render(
      <ConnectionsPage
        workspacePicker
        savedConnections={[host]}
        streamControlSessions={[session]}
        onRequestStreamTargets={async () => ({ requestId: 'r1', targets: [appTarget, browserTarget, virtualTemplate] })}
        onConnectStreamTarget={onConnect}
        workspaceExistingHostApps={{
          hostAppCount: () => appCount,
          hostVirtualDisplayInUse: () => false,
        }}
        onOpenSettings={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText(host.name));
    fireEvent.click(screen.getByRole('button', { name: '串流' }));
    const targets = await screen.findAllByTestId('workspace-picker-target');
    fireEvent.click(targets[0]!);
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0]![1]).toEqual(appTarget);
    expect(onConnect.mock.calls[0]![4]).toEqual({ routingMode: 'direct-solo-app' });

    // 2. Existing host app count = 1 -> binds directly without popping post-click modal;
    //    merge vs standalone choice happens pre-stream in WorkspaceLayoutEditor.
    onConnect.mockClear();
    appCount = 1;
    rerender(
      <ConnectionsPage
        workspacePicker
        savedConnections={[host]}
        streamControlSessions={[session]}
        onRequestStreamTargets={async () => ({ requestId: 'r1', targets: [appTarget, browserTarget, virtualTemplate] })}
        onConnectStreamTarget={onConnect}
        workspaceExistingHostApps={{
          hostAppCount: () => appCount,
          hostVirtualDisplayInUse: () => false,
        }}
        onOpenSettings={vi.fn()}
      />,
    );
    const updatedTargets = await screen.findAllByTestId('workspace-picker-target');
    fireEvent.click(updatedTargets[0]!);
    expect(screen.queryByTestId('workspace-app-stream-mode-prompt')).toBeNull();
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0]![1]).toEqual(appTarget);
    expect(onConnect.mock.calls[0]![4]).toEqual({ routingMode: 'direct-solo-app' });
  });

  it('preserves multi-select items across stream, browser, and TUI tabs on a single host and commits in one batch', async () => {
    const host: Host = {
      id: 'h-batch',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      authType: 'password',
      authToken: 'tok',
      sessionName: 'main',
      tags: [],
      pinned: false,
      createdAt: 1,
      lastConnected: 1,
    };
    const session = {
      id: 'ctrl-batch',
      hostId: host.id,
      connectionName: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: '__zterm_stream_control__',
      title: 'control',
      state: 'connected' as const,
      hasReceivedBuffer: false,
      createdAt: 1,
      lastActivity: 1,
    };
    const appTarget = {
      streamTargetId: 'app-window:10:1',
      videoTarget: {
        kind: 'app-window' as const,
        pid: 10,
        windowId: '1',
        appBundleId: 'com.google.antigravity',
        ownerName: 'Antigravity',
        title: 'Antigravity',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
      },
      inputTarget: { kind: 'app-window' as const },
      streamMode: 'interactive' as const,
      focusPolicy: 'bring-to-focus' as const,
      inputRoute: 'os-event' as const,
      capture: { source: 'ScreenCaptureKit' as const, coordinateSpace: 'macos-top-left-px' as const, scale: 1, createdAt: '2026-12-19T00:00:00Z' },
    };
    const browserTarget = {
      ...appTarget,
      streamTargetId: 'app-window:20:2',
      videoTarget: {
        ...appTarget.videoTarget,
        pid: 20,
        windowId: '2',
        appBundleId: 'com.google.Chrome',
        ownerName: 'Google Chrome',
        title: 'Docs',
      },
    };
    const onCommitBatch = vi.fn();
    render(
      <ConnectionsPage
        workspacePicker
        workspacePickerMultiSelect
        onCommitWorkspaceBatch={onCommitBatch}
        savedConnections={[host]}
        streamControlSessions={[session]}
        onListWorkspaceSessions={async () => ['main', 'dev']}
        onRequestStreamTargets={async () => ({ requestId: 'r-batch', targets: [appTarget, browserTarget] })}
        onOpenSettings={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText(host.name));
    const appCards = await screen.findAllByTestId('workspace-picker-target');
    fireEvent.click(appCards[0]!);

    fireEvent.click(screen.getByRole('button', { name: /浏览器/ }));
    const browserCards = await screen.findAllByTestId('workspace-picker-target');
    fireEvent.click(browserCards[0]!);

    fireEvent.click(screen.getByRole('button', { name: /TUI/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^dev$/ }));

    expect(screen.getByRole('button', { name: '串流 (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '浏览器 (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'TUI (1)' })).toBeTruthy();

    fireEvent.click(screen.getByTestId('workspace-picker-batch-apply'));
    await vi.waitFor(() => expect(onCommitBatch).toHaveBeenCalledOnce());
    const [items, opts] = onCommitBatch.mock.calls[0]!;
    expect(opts).toEqual({ autoApply: true });
    expect(items.map((item: { category: string }) => item.category)).toEqual(['stream', 'host-browser', 'tui']);
  });

  it('does not query TUI sessions when selecting a host in stream mode until TUI tab is clicked', async () => {
    const host: Host = {
      id: 'h-lazy-tui',
      name: 'OnePlus PLZ110',
      bridgeHost: '192.168.0.56',
      bridgePort: 3333,
      authType: 'password',
      authToken: 'tok',
      sessionName: '',
      tags: [],
      pinned: false,
      createdAt: 1,
      lastConnected: 1,
    };
    const onListWorkspaceSessions = vi.fn(async () => ['main']);
    render(
      <ConnectionsPage
        workspacePicker
        workspacePickerMultiSelect
        savedConnections={[host]}
        streamControlSessions={[makeActiveSession({
          id: 'ctrl-lazy-tui',
          connectionName: host.name,
          bridgeHost: host.bridgeHost,
          bridgePort: host.bridgePort,
          sessionName: '__zterm_stream_control__',
          title: 'control',
          state: 'connected',
        })]}
        onListWorkspaceSessions={onListWorkspaceSessions}
        onRequestStreamTargets={async () => ({ requestId: 'r-lazy', targets: [] })}
        onOpenSettings={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText(host.name));
    expect(onListWorkspaceSessions).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /TUI/ }));
    await vi.waitFor(() => expect(onListWorkspaceSessions).toHaveBeenCalledTimes(1));
  });

  it('offers direct floating window launch button for android touch-screen stream targets', async () => {
    const androidHost: Host = {
      id: 'h-android-touch',
      name: 'OnePlus PLZ110',
      bridgeHost: '192.168.0.56',
      bridgePort: 3333,
      daemonHostId: 'daemon-android-touch',
      authType: 'password',
      authToken: 'tok',
      sessionName: '',
      hostCapabilities: ['android-host'],
      tags: [],
      pinned: false,
      createdAt: 1,
      lastConnected: 1,
    };
    const androidTarget = {
      streamTargetId: 'android-display:0:display:0',
      streamMode: 'interactive' as const,
      focusPolicy: 'bring-to-focus' as const,
      inputRoute: 'os-event' as const,
      displayRotationDeg: 0 as const,
      sourcePixelWidth: 1080,
      sourcePixelHeight: 2400,
      videoTarget: {
        kind: 'android-display' as const,
        appBundleId: 'com.zterm.android.display',
        pid: 0,
        windowId: 'display:0',
        title: 'Phone Screen',
        ownerName: 'OnePlus',
        displayId: '0',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 2400 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 1080, height: 2400 },
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 2400 },
      },
      inputTarget: { kind: 'android-display' as const, windowId: 'display:0' },
      capture: {
        source: 'MediaProjection' as const,
        coordinateSpace: 'android-display-px' as const,
        scale: 1,
        createdAt: '2026-12-25T00:00:00.000Z',
      },
    };
    const onConnectStreamTarget = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ daemonHostId: 'daemon-android-touch', mediaAvailable: true, mediaLoad: { activeStreams: [] } }),
    })));
    try {
      render(
        <ConnectionsPage
          savedConnections={[androidHost]}
          streamControlSessions={[makeActiveSession({
            id: 'ctrl-android-touch',
            connectionName: androidHost.name,
            daemonHostId: 'daemon-android-touch',
            bridgeHost: androidHost.bridgeHost,
            bridgePort: androidHost.bridgePort,
            sessionName: '__zterm_stream_control__',
            title: 'control',
            state: 'connected',
          })]}
          activeSessionId="ctrl-android-touch"
          onRequestStreamTargets={async () => ({ requestId: 'r-android', targets: [androidTarget as unknown as RemoteWindowStreamTargetManifest] })}
          onConnectStreamTarget={onConnectStreamTarget}
          onOpenSettings={vi.fn()}
        />,
      );

      fireEvent.click(await screen.findByTestId('saved-connection-open-stream'));
      const floatBtn = await screen.findByTestId('stream-entry-target-floating-btn');
      fireEvent.click(floatBtn);
      expect(onConnectStreamTarget).toHaveBeenCalledWith(
        'ctrl-android-touch',
        androidTarget,
        'stream',
        [androidTarget],
        { openInFloatingWindow: true },
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hides draft-only 加入布局 button and formats CTA label for add-pane and new-tab commit modes', async () => {
    const host: Host = {
      id: 'h-modes',
      name: 'Mode Host',
      bridgeHost: '100.64.0.9',
      bridgePort: 3333,
      authType: 'password',
      authToken: 'tok',
      sessionName: 'main',
      tags: [],
      pinned: false,
      createdAt: 1,
      lastConnected: 1,
    };
    const session = {
      id: 'sess-modes',
      hostId: host.id,
      connectionName: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: '__zterm_stream_control__',
      title: 'control',
      state: 'connected' as const,
      hasReceivedBuffer: false,
      createdAt: 1,
      lastActivity: 1,
    };
    const appTarget = {
      streamTargetId: 'app-window:30:3',
      videoTarget: {
        kind: 'app-window' as const,
        pid: 30,
        windowId: '3',
        appBundleId: 'com.google.antigravity',
        ownerName: 'Antigravity',
        title: 'Antigravity',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
      },
      inputTarget: { kind: 'app-window' as const },
      streamMode: 'interactive' as const,
      focusPolicy: 'bring-to-focus' as const,
      inputRoute: 'os-event' as const,
      capture: { source: 'ScreenCaptureKit' as const, coordinateSpace: 'macos-top-left-px' as const, scale: 1, createdAt: '2026-12-19T00:00:00Z' },
    };
    const { rerender } = render(
      <ConnectionsPage
        workspacePicker
        workspacePickerMultiSelect
        workspacePickerCommitMode="add-pane"
        onCommitWorkspaceBatch={vi.fn()}
        savedConnections={[host]}
        streamControlSessions={[session]}
        onRequestStreamTargets={async () => ({ requestId: 'r-mode', targets: [appTarget] })}
        onOpenSettings={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText(host.name));
    const cards = await screen.findAllByTestId('workspace-picker-target');
    fireEvent.click(cards[0]!);
    expect(screen.queryByTestId('workspace-picker-batch-add')).toBeNull();
    expect(screen.getByTestId('workspace-picker-batch-apply').textContent).toBe('添加窗口（1 项）');

    rerender(
      <ConnectionsPage
        workspacePicker
        workspacePickerMultiSelect
        workspacePickerCommitMode="new-tab"
        onCommitWorkspaceBatch={vi.fn()}
        savedConnections={[host]}
        streamControlSessions={[session]}
        onRequestStreamTargets={async () => ({ requestId: 'r-mode', targets: [appTarget] })}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workspace-picker-batch-add')).toBeNull();
    expect(screen.getByTestId('workspace-picker-batch-apply').textContent).toBe('创建并打开（1 项）');
  });
});
